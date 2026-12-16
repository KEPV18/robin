"""Local only. Recognized command clips may be attached to local cards. Only wake or push-to-talk commands leave this process."""
import base64
from collections import deque
import json
import os
from pathlib import Path
import queue
import contextlib
import re
import subprocess
import sys
import threading
import time
import urllib.request

root = Path(os.environ.get('ROBIN_DATA', '.')) / 'models' / 'desktop'


def emit(state, **kw):
    print(json.dumps(dict(state=state, **kw)), flush=True)


def download(url, dest):
    if dest.is_file():
        return
    temp = dest.with_suffix('.part')
    with urllib.request.urlopen(url, timeout=90) as source, temp.open('wb') as f:
        while block := source.read(1024 * 512):
            f.write(block)
        if source.headers.get('Content-Length') and f.tell() != int(source.headers['Content-Length']):
            raise IOError('incomplete')
    temp.replace(dest)


def setup():
    emit('speech-model')
    from faster_whisper import WhisperModel
    folder = root / 'base'
    folder.mkdir(parents=True, exist_ok=True)
    for filename in ('config.json', 'model.bin', 'tokenizer.json', 'vocabulary.txt'):
        download('https://huggingface.co/Systran/faster-whisper-base/resolve/main/' + filename, folder / filename)
    return WhisperModel(str(folder), device='cpu', compute_type='int8', cpu_threads=4)


COMMON_PHRASES=("I'm listening.", "Good morning, Boss!", "صباح النور يا ريس!", "I'm good, Boss.", "How are you?", "Hey, Boss!",
                "You're welcome.", "I'm here.", "أنا معاك", "تمام يا ريس، وإنت؟")


def warm_speaker(speaker):
    for phrase in COMMON_PHRASES:
        try:
            speaker.render(phrase)
        except Exception:
            return
        time.sleep(.1)


class ArabicVoice:
    """The natural Egyptian voice, a separate local process because it needs its own packages."""
    def __init__(self):
        self.python=root.parent.parent/'voice-ar/venv/bin/python'
        self.installed=self.python.is_file() and (root.parent.parent/'voice-ar/VoiceTut-TTS/audio_tokenizer/model.safetensors').is_file()
        self.name='Yasmin'
        self.child=None

    def answer(self):
        if not self.child or not self.child.stdout:
            raise RuntimeError('Arabic voice')
        line=self.child.stdout.readline()
        if not line:
            raise RuntimeError('Arabic voice')
        head=json.loads(line)
        audio=b''
        if head.get('bytes'):
            audio=self.child.stdout.read(head['bytes'])
            if len(audio)!=head['bytes']:
                raise RuntimeError('Arabic voice')
        return head,audio

    def start(self):
        if self.child and self.child.poll() is None:
            return
        self.close()
        self.child=subprocess.Popen([str(self.python),'-I','-u',str(Path(__file__).with_name('voice_ar.py'))],
                                    stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        try:
            head,_=self.answer()
            if not head.get('ready'):
                raise RuntimeError('Arabic voice')
        except Exception:
            self.close()
            raise

    def render(self,line):
        for attempt in range(2):
            try:
                self.start()
                self.child.stdin.write((json.dumps({'text':str(line)[:4000],'speaker':self.name})+'\n').encode())
                self.child.stdin.flush()
                head,audio=self.answer()
                if head.get('error') or not audio:
                    raise RuntimeError('Arabic voice')
                return head['rate'],audio
            except (BrokenPipeError,OSError,ValueError,RuntimeError):
                self.close()
                if attempt:
                    raise RuntimeError('Arabic voice')
        raise RuntimeError('Arabic voice')

    def close(self):
        child=self.child
        self.child=None
        if not child:
            return
        if child.poll() is None:
            try:
                child.terminate()
                child.wait(timeout=2)
            except Exception:
                try:
                    child.kill()
                except Exception:
                    pass
        for stream in (child.stdin,child.stdout):
            try:
                if stream:
                    stream.close()
            except Exception:
                pass


class Speaker:
    def __init__(self):
        self.arabic=ArabicVoice()
        import ctypes as c
        import numpy as np
        import onnxruntime as ort
        self.render_lock=threading.Lock()
        self.cache={}
        lib = root / 'libespeak-ng.so'
        path = root
        if not lib.exists():
            import espeakng_loader
            lib = espeakng_loader.get_library_path()
            path = espeakng_loader.get_data_path()
        self.synth = c.CDLL(str(lib))
        self.rate = self.synth.espeak_Initialize(2, 0, os.fsencode(path), 0)
        if self.rate <= 0:
            raise RuntimeError('phonemes')
        self.synth.espeak_TextToPhonemes.restype = c.c_char_p
        folder = root.parent / 'kokoro'
        folder.mkdir(exist_ok=True)
        for name in ['kokoro-v1.0.onnx', 'voices-v1.0.bin']:
            download('https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/' + name,folder/name)
        opt = ort.SessionOptions()
        opt.intra_op_num_threads = 4
        self.model = ort.InferenceSession(str(folder / 'kokoro-v1.0.onnx'), opt, providers=['CPUExecutionProvider'])
        self.style = np.load(folder / 'voices-v1.0.bin')['bf_emma']

    def render(self, line):
        with self.render_lock:
            key=(line,self.arabic.name) if re.search('[ء-ي]',line) else line
            if key in self.cache:
                return self.cache[key]
            rendered=self._render(line)
            if line in COMMON_PHRASES:
                self.cache[key]=rendered
            return rendered

    def _render(self, line):
        import ctypes as c
        import numpy as np
        if re.search('[ء-ي]', line) and self.arabic.installed:
            try:
                return self.arabic.render(line)
            except (OSError,ValueError,RuntimeError):
                self.arabic.close()
                # One clean restart. A voice that cannot run is reported, not replaced by the robotic one.
                return self.arabic.render(line)
        if re.search('[ء-ي]', line):
            chunks = []
            @c.CFUNCTYPE(c.c_int,c.c_void_p,c.c_int,c.c_void_p)
            def collect(samples, count, events):
                if samples and count:
                    chunks.append(c.string_at(samples, count*2))
                return 0
            self.synth.espeak_SetSynthCallback(collect)
            if self.synth.espeak_SetVoiceByName(b'ar'):
                raise RuntimeError('Arabic voice missing')
            raw = line.encode()
            self.synth.espeak_Synth(raw, len(raw)+1, 0, 1, 0, 1, None, None)
            self.synth.espeak_SetSynthCallback(None)
            return self.rate, b''.join(chunks)
        if self.synth.espeak_SetVoiceByName(b'en'):
            raise RuntimeError('English voice missing')
        ptr = c.c_char_p(line.encode())
        phones = []
        while ptr.value:
            phone = self.synth.espeak_TextToPhonemes(c.byref(ptr), 1, 2)
            if not phone:
                break
            phones.append(phone.decode())
        ipa = ', '.join(phones).replace('tʃ','ʧ').replace('dʒ','ʤ').replace('g','ɡ')
        if line[-1:] in '.?!':
            ipa += line[-1:]
        # English subset of https://huggingface.co/hexgrad/Kokoro-82M/blob/main/config.json
        vocab = {ch:i for i,ch in enumerate('abcdefghijklmnopqrstuvwxyz',43)}
        vocab.update({ch:i for i,ch in enumerate(';:,.!?',1)})
        vocab.update(dict(zip(' ɑɐɒæɔðʤəɚɛɜɡɪŋθɹɾʃʧʊʌʒʔˈˌːᵻ',
                              [16,69,70,71,72,76,81,82,83,85,86,87,92,102,112,119,123,125,131,133,135,138,147,148,156,157,158,177])))
        ids = [vocab[ch] for ch in ipa if ch in vocab]
        if len(ids)>500:
            # Split only when the actual phoneme sequence exceeds the model limit.
            mid=len(line)//2
            cut=min((i for i,ch in enumerate(line) if ch.isspace() and i),key=lambda i:abs(i-mid),default=mid)
            if not cut:
                raise ValueError('Unsupported speech token')
            return 24000,self._render(line[:cut])[1]+self._render(line[cut:].strip())[1]
        if not ids:
            return 24000,b''
        audio = self.model.run(None, {'tokens':np.array([[0,*ids,0]],dtype='int64'),
                                     'style':self.style[len(ids)], 'speed':np.array([1.0],dtype='f')})[0]
        return 24000, (np.clip(audio,-1,1)*32767).astype('<i2').tobytes()


def subtract_echo(samples, reference):
    """Locate the matching playback window without assuming a fixed audio device delay."""
    import numpy as np
    if reference is None or len(reference)<len(samples):
        return samples
    length=len(samples)
    n=1<<(len(reference)+length-1).bit_length()
    corr=np.fft.irfft(np.fft.rfft(reference,n)*np.fft.rfft(samples[::-1],n),n)[length-1:len(reference)]
    energy=np.cumsum(np.r_[0.,reference.astype('d')**2])
    energy=energy[length:]-energy[:-length]
    norm=np.sqrt(energy*np.dot(samples,samples)+1e-12)
    score=np.abs(corr)/norm
    pos=int(score.argmax())
    if score[pos]<.24:
        return samples
    # Reject strong speaker leakage, retain novel speech mixed with the reference.
    if score[pos]>.78:
        return np.zeros_like(samples)
    return samples-reference[pos:pos+length]*np.float32(corr[pos]/max(energy[pos],1e-9))


def spoken_address(text,preferences):
    """Only substitute direct forms of address, never arbitrary name mentions."""
    names=preferences.get('names',[])
    if not names:
        return text
    options='|'.join(re.escape(s) for s in names if isinstance(s,str) and s)
    if not options:
        return text
    def replace(match):
        ar=bool(re.search('[ء-ي]',match.group()))
        label=preferences.get('ar' if ar else 'en')
        return match.group('intro')+label if label else match.group()
    return re.sub(r'(?P<intro>(?:\b(?:hi|hey|hello|thanks|okay|ok|sure|yes|right|good morning|good evening|يا|تمام|حاضر)\b[,،]?\s+|[,،]\s*))'
                  r'(?:'+options+r')(?=\s*(?:[.!?,،؟…]|$))',replace,text,flags=re.I)


def address_preferences():
    try:
        value=json.loads((root.parent.parent/'voice-address.json').read_text())
        return value if isinstance(value,dict) else {}
    except (OSError,ValueError):
        return {}


def speech_chunks(text):
    """Sentences to speak. Short Arabic ones are joined: said one by one they sound chopped."""
    held=''
    for line in sentences(text):
        arabic=re.search('[ء-ي]',line)
        if held and not arabic:
            yield held
        elif held:
            line=held+' '+line
        held=''
        if arabic and len(line)<45:
            held=line
        else:
            yield line
    if held:
        yield held


def sentences(text):
    text=spoken_address(text,address_preferences())
    # Strip citations before splitting on whitespace. Branded URLs may contain spaces.
    domain=r'(?i)\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|ai|dev|app|co|edu|gov|me|info|xyz|tech|cloud|site|uk|eg|de|fr|us)\b'
    def label(match):
        name=match[1].strip()
        return '' if re.search(domain,name) or re.match(r'(?i)(?:https?:|www\.|\d+$)',name) else name
    plain=re.sub(r'```[\s\S]*?(?:```|$)', ' ',text)
    plain=re.sub(r'!?\[([^\]\n]*)\]\(\s*(?:https?://|www\.)[^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)',label,plain,flags=re.I)
    plain=re.sub(r'(?i)<?(?:https?://|www\.)(?:Robin Agent\.)?[^\s<>]+>?',' ',plain)
    plain=re.sub(domain+r'(?:[/?#][^\s]*)?', ' ',plain)
    plain=re.sub(r'(?i)[?&]?(?:utm_\w+|trk|gclid|fbclid)=\S+|\[\d+(?:,\s*\d+)*\]|\(\s*\)|[*#_`]', '',plain)
    plain=re.sub(r'\s+([.!?؟،,])',r'\1',' '.join(plain.split()))
    if not re.search(r'\w',plain):
        return
    for sentence in re.split(r'(?<=[.!?؟])\s+',plain):
        while len(sentence)>360:
            cuts=[m.end() for m in re.finditer(r'[,،;؛:]\s+',sentence[:360]) if m.end()>140]
            cut=cuts[-1] if cuts else sentence.rfind(' ',0,360)
            if cut<=0:
                cut=360
            yield sentence[:cut].strip()
            sentence=sentence[cut:].strip()
        if sentence:
            yield sentence


class Playback:
    def __init__(self,speaker,text):
        self.player=None
        self.cancelled=threading.Event()
        self.done=threading.Event()
        self.reference=None
        self.error=None
        threading.Thread(target=self.play,args=(speaker,text),daemon=True).start()

    def play(self,speaker,text):
        import numpy as np
        from concurrent.futures import ThreadPoolExecutor
        pool=ThreadPoolExecutor(max_workers=1)
        try:
            lines=iter(speech_chunks(text))
            first=next(lines,None)
            if first is None:
                return
            audio=speaker.render(first)
            if self.cancelled.is_set():
                return
            with subprocess.Popen(['pw-play','--latency=40ms','--raw','--rate=24000',
                                   '--channels=1','--format=s16','-'],stdin=subprocess.PIPE) as player:
                self.player=player
                try:
                    tail=np.zeros(16000,dtype='f')
                    while not self.cancelled.is_set():
                        line=next(lines,None)
                        upcoming=pool.submit(speaker.render,line) if line else None
                        rate,pcm=audio
                        samples=np.frombuffer(pcm,dtype='<i2')
                        if samples.size:
                            if rate!=24000:
                                samples=np.interp(np.arange(0,len(samples),rate/24000),
                                                  np.arange(len(samples)),samples).astype('<i2')
                            ref=np.interp(np.arange(0,len(samples),1.5),np.arange(len(samples)),samples).astype('f')/32768
                            self.reference=(time.monotonic()-1,np.concatenate((tail,ref,np.zeros(2560,dtype='f'))))
                            tail=np.concatenate((tail,ref))[-16000:]
                            player.stdin.write(samples.tobytes())
                            player.stdin.flush()
                        if upcoming is None:
                            break
                        audio=upcoming.result()
                    if self.cancelled.is_set():
                        player.terminate()
                    player.stdin.close()
                    if player.wait(timeout=5) and not self.cancelled.is_set():
                        raise IOError('speaker')
                finally:
                    if player.poll() is None:
                        player.kill()
        except Exception as exc:
            if not self.cancelled.is_set():
                self.error=type(exc).__name__
        finally:
            pool.shutdown(wait=False,cancel_futures=True)
            self.done.set()

    def clean(self,samples):
        ref=self.reference
        if ref is None:
            return samples
        start,pcm=ref
        at=int((time.monotonic()-start)*16000)
        return subtract_echo(samples,pcm[max(0,at-16000):at+8000])

    def stop(self):
        self.cancelled.set()
        if self.player is not None and self.player.poll() is None:
            self.player.terminate()


WAKE = re.compile(r'^\s*(?:hey|hi|hay|ya|هاي|هي|هى|يا)[\s,،.!-]+(?:robb?[iy]ns?|rubin|روب[يى]?ن)(?!\w)[\s،,.!?؟:;-]*',re.I)


END_CHAT = re.compile(
    r"(?:(?:hey[, ]+)?(?:robin[, ]+)?(?:stop listening|end (?:the )?(?:conversation|chat)|go to sleep|stand by|goodbye|that[’\x27]s all)(?:,? robin)?|"
    r"خلاص كده|خلاص كدا|وقف الاستماع|وقفي الاستماع|انهي المحادثة|تصبحي على خير)[.!?،؟ ]*", re.I)


def command(text, armed):
    if armed:
        return None if END_CHAT.fullmatch(text.strip()) else text.strip()
    match = WAKE.match(text)
    return text[match.end():].strip() if match else None


def clean_utterance(audio):
    """Apply gain only to admitted speech. Keep room noise out of the trigger."""
    import numpy as np
    samples=audio.astype('f',copy=True)
    samples-=np.mean(samples)
    # Roll off desk rumble below the speech band. Preserve consonants.
    freq=np.fft.rfftfreq(len(samples),1/16000)
    rolloff=np.minimum(1,freq/85)**2
    samples=np.fft.irfft(np.fft.rfft(samples)*rolloff,len(samples)).astype('f')
    frames=samples[:len(samples)//512*512].reshape(-1,512)
    if len(frames):
        rms=np.sqrt(np.mean(frames**2,axis=1))
        high=float(np.percentile(rms,90))
        peak=float(np.max(np.abs(samples)))
        gain=min(8,.085/max(.001,high),.96/max(.001,peak))
        samples*=max(1,gain)
    return np.clip(samples,-1,1)


# What Whisper tends to write when it is given noise, and sounds that are not a request.
NOT_SPEECH = re.compile(
    r"(?:(?:thank you|thanks)(?: so much| very much)? for watching|(?:please )?(?:like and )?subscribe.*|you|"
    r"(?:u+h*m*|h*m+|a+h+|o+h+|e+h+|h+a+)|"
    r"ترجمة نانسي قنقر|اشتركوا في القناة|شكرا (?:على المشاهدة|للمشاهدة)|[اه]?م{2,})", re.I)


def is_noise_text(text):
    plain=re.sub('[ً-ْـ]','',text)
    plain=re.sub('[أإآ]','ا',plain)
    plain=' '.join(re.sub(r'[^\w\s]',' ',plain).split())
    return not plain or bool(NOT_SPEECH.fullmatch(plain))


# mode: (loudest syllables, ratio to room noise, share of the wake phrase's loudness)
# 'near' sits below every command recorded from the owner's microphones and well above
# the same voices at a distance.
ADMIT = {'quiet':(.006,4,.12),'near':(.024,8,.28),'strict':(.045,12,.45)}


def admits(audio, floor, reference, mode, vad):
    """Judge a finished utterance as a whole: near, above the room, and really speech."""
    import numpy as np
    audio=audio[:len(audio)//512*512].astype('f')
    if not len(audio):
        return False
    levels=np.sqrt(np.mean(audio.reshape(-1,512)**2,axis=1))
    scores=np.asarray(vad(audio)).reshape(-1)[:len(levels)]
    spoken=levels[scores>.6]
    # Four 32 ms frames: shorter than any word, longer than a click or a cough.
    if len(spoken)<4 or float(np.median(scores[scores>.3]))<.6:
        return False
    loud=float(np.percentile(spoken,90))
    minimum,ratio,share=ADMIT.get(mode,ADMIT['near'])
    return loud>=max(minimum,floor*ratio,reference*share)


def loudness(audio):
    import numpy as np
    levels=np.sqrt(np.mean(audio[:len(audio)//512*512].reshape(-1,512)**2,axis=1))
    return float(np.percentile(levels,90)) if len(levels) else 0.


def multilingual_model(default):
    """The strongest local recognizer present. Smaller ones guess English for Egyptian Arabic."""
    from faster_whisper import WhisperModel
    for name in ('turbo','small'):
        if (root/name/'model.bin').is_file():
            try:
                return WhisperModel(str(root/name),device='cpu',compute_type='int8',cpu_threads=8)
            except (RuntimeError,ValueError):
                continue
    return default


@contextlib.contextmanager
def listened(whisper, audio):
    """Encode an utterance once, for both language detection and decoding.

    Whisper normally encodes 30 seconds however short the speech is. A window just longer
    than the utterance is about twice as fast. Below 20 seconds Arabic spelling suffers."""
    import numpy as np
    features=whisper.feature_extractor(audio)[...,:-1]
    frames=features.shape[-1]
    if frames>2600:
        yield None
        return
    window=max(2000,(frames+300+499)//500*500)
    encoded=whisper.encode(np.pad(features,[(0,0),(0,window-frames)]))
    original=whisper.encode
    first=[encoded]
    whisper.encode=lambda f:first.pop() if first else original(f)
    try:
        yield encoded
    finally:
        del whisper.encode


def spoken_language(whisper, audio, encoded=None):
    """English or Arabic only: the two languages Robin answers in."""
    found=(whisper.model.detect_language(encoded)[0] if encoded is not None
           else whisper.detect_language(audio)[2])
    scores={name.strip('<|>'):value for name,value in found}
    return 'ar' if scores.get('ar',0)>scores.get('en',0) else 'en'


ADDRESS=re.compile(r'^\s*(?:(?:hey|hi|hay|ya|هاي|هي|يا|اهلا)[,،.!\s]*)?(?:robin|روبن|روبين)\b[,،.!?؟\s]*',re.I)


def understand(multilingual, english, audio, armed, options):
    """Wake on the light English model; take the request itself from the strong one."""
    if not armed:
        prompt,_=decode(english,audio,False,options)
        if not prompt:
            return prompt,[]
    clean=clean_utterance(audio)
    with listened(multilingual,clean) as encoded:
        language=options['language']
        if language=='auto':
            language=spoken_language(multilingual,clean,encoded)
        text,unclear=decode(multilingual,clean,True,{**options,'language':language},clean=True)
    if text is None and unclear is None and encoded is not None and len(clean)>=32000:
        # The short window can make the model loop on a long or repetitive sentence. Those seconds
        # were real speech, so listen once more with the full window before giving up on them.
        text,unclear=decode(multilingual,clean,True,{**options,'language':language},clean=True)
    if armed:
        return text,unclear
    return (ADDRESS.sub('',text) if text else prompt),unclear or []


def english_model(default):
    folder=root/'base.en'
    if not folder.is_dir():
        return default
    from faster_whisper import WhisperModel
    return WhisperModel(str(folder),device='cpu',compute_type='int8',cpu_threads=6)


def decode(whisper, audio, armed, options, clean=False):
    parts, _ = whisper.transcribe(audio if clean else clean_utterance(audio), beam_size=5 if clean else 2 if len(audio)<48000 else 4,
                                  temperature=0, condition_on_previous_text=False,
                                  language=options['language'] if armed else 'en',
                                  word_timestamps=options['coach'])
    parts = list(parts)
    confident=[p for p in parts if p.no_speech_prob<.65 and p.avg_logprob> -1.1]
    if not confident or (armed and len(confident)!=len(parts)):
        return None,None
    # Looping text is the recognizer filling silence.
    if any(p.compression_ratio>2.4 for p in confident):
        return None,None
    text=''.join(p.text for p in confident)
    if armed and is_noise_text(text):
        return None,None
    prompt = command(text, armed)
    uncertain = [w.word.strip() for p in parts for w in (p.words or [])
                 if w.probability < .55 and w.word.strip().lower() in (prompt or '').lower()]
    return prompt, uncertain


class SpeechGate:
    # Compare short-frame levels with room noise before admitting speech.
    # Distance itself is not measurable from one uncalibrated laptop mic.
    def __init__(self):
        self.floor=.0015
        self.level=0
        self.reference=0

    def calibrate(self,samples):
        import numpy as np
        frames=samples.reshape(-1,512)
        levels=np.sqrt(np.mean(frames*frames,axis=1))
        spoken=levels[levels>max(self.floor*2,.003)]
        if len(spoken)>4:
            self.reference=min(.1,float(np.median(spoken)))

    def accepts(self,samples,score,playing=False,mode='near',continuing=False):
        import numpy as np
        chunks=samples.reshape(-1,512)
        self.level=float(np.median(np.sqrt(np.mean(chunks*chunks,axis=1))))
        if score < .18 and not playing:
            self.floor=.97*self.floor+.03*min(self.level,.012)
        minimum={'quiet':.003,'near':.009,'strict':.018}.get(mode,.009)
        fraction={'quiet':.15,'near':.32,'strict':.52}.get(mode,.32)
        threshold=max(minimum,self.floor*3.2,self.reference*fraction)
        if playing:
            threshold=max(1.85*threshold,self.floor*5)
        elif continuing:
            # Retain quiet syllables after a confirmed onset.
            threshold=max(minimum*.35,self.floor*2,self.reference*fraction*.4)
        elif mode=='near' and score>.88:
            # A quiet headset in a quiet room may never reach a laptop's floor.
            threshold=max(.0065,self.floor*4,self.reference*.24)
        return self.level>=threshold and score>(.84 if playing else .55)


def should_interrupt(recent):
    return len(recent)>=3 and recent[-1][1] and sum(int(v) for _,v in recent)>=3


class Segment:
    """160 ms chunks. Keep a short pre-roll and never decode silence."""
    def __init__(self, armed=False):
        self.armed = armed
        self.frames = deque(maxlen=160)
        self.elapsed = self.quiet = self.voiced = 0

    def feed(self, samples, speech):
        self.frames.append(samples)
        self.elapsed += 1
        self.voiced += int(speech)
        self.quiet = 0 if speech else self.quiet + 1
        if not self.voiced and len(self.frames)>5:
            self.frames.popleft()
        # Short, complete utterances get a fast endpoint. Preserve pauses in longer instructions.
        # Arabic speech in real use pauses up to 1.1 s mid-sentence; 0.96 s and 1.28 s keep it whole.
        pause=6 if self.voiced<=7 else 8
        if self.voiced and (self.quiet>=pause or len(self.frames)==160):
            if self.voiced >= 2:
                return 'decode'
            # A single click or cough should not end the conversation.
            self.voiced = self.quiet = 0
            self.frames.clear()
        if self.armed and not self.voiced and self.elapsed>=188:
            return 'reset'


class Capture:
    """Own only pw-record. Playback can outlive multiple capture sessions."""
    def __init__(self):
        self.lock=threading.Lock()
        self.child=None
        self.muted=os.environ.get('ROBIN_MIC_MUTED')=='1'
        self.source=os.environ.get('ROBIN_MIC_SOURCE','')

    def set_muted(self,muted,source=None):
        with self.lock:
            if self.child and (muted or source is not None and source!=self.source):
                child,self.child=self.child,None
                child.terminate()
                try:
                    child.wait(timeout=.5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
                child.stdout.close()
            self.muted=muted
            if source is not None:
                self.source=source

    def read(self):
        with self.lock:
            if not self.muted and not self.child:
                args=['pw-record','--rate=16000','--channels=1','--format=s16','--raw']
                if self.source:
                    args+=['--target',self.source]
                self.child=subprocess.Popen([*args,'-'],stdout=subprocess.PIPE,stdin=subprocess.DEVNULL)
            child=self.child
        if child is None:
            time.sleep(.05)
            return None
        try:
            data=child.stdout.read(5120)
        except (ValueError,OSError):
            if child is self.child and not self.muted:
                raise
            return None
        if child is not self.child or self.muted:
            return None
        if len(data)!=5120:
            raise IOError('mic')
        return data


def run():
    whisper = setup()
    english = english_model(whisper)
    whisper = multilingual_model(whisper)
    testing=False
    wake_level=0.
    import numpy as np
    from faster_whisper.vad import get_vad_model
    vad = get_vad_model()
    emit('speaker')
    try:
        speaker = Speaker()
        threading.Thread(target=warm_speaker,args=(speaker,),daemon=True).start()
    except Exception as exc:
        speaker = None
        emit('speaker-error',reason=type(exc).__name__)
    options = {'language':'auto','coach':False,'output':True}
    commands = queue.SimpleQueue()
    mic=Capture()

    def control():
        for line in sys.stdin:
            cmd=json.loads(line)
            if 'muted' in cmd:
                mic.set_muted(cmd['muted'],cmd.get('source'))
            commands.put(cmd)
        os._exit(0)
    threading.Thread(target=control,daemon=True).start()
    conversation = ended = False
    armed = follow_up = interrupted = False
    gate=SpeechGate()
    playing = None
    waiting = deque()
    segment = Segment()
    buffer = deque(maxlen=8)
    recent = deque(maxlen=4)
    first = True
    drain = 0
    tail_player=None
    tail_frames=0

    def status():
        emit('muted' if mic.muted else ('listening' if armed else 'ready'), speaker=bool(speaker),
             followUp=follow_up, conversation=conversation, englishModel='base.en' if english is not whisper else 'base',testing=testing)

    if not mic.muted:
        emit('microphone')
    try:
        while True:
            data=mic.read()
            if first:
                status()
                first=False
            while not commands.empty():
                cmd=commands.get()
                if 'muted' in cmd:
                    # Discard captured input, including a partial utterance. Keep
                    # the current player and every queued spoken reply intact.
                    recent.clear()
                    buffer.clear()
                    armed=follow_up=interrupted=False
                    segment=Segment()
                    # An open microphone with continuous conversation on needs no wake phrase.
                    conversation=armed=follow_up=not mic.muted and options.get('continuous',False)
                    segment=Segment(armed)
                    tail_player=None
                    ended=mic.muted
                    gate=SpeechGate()
                    testing=False
                    data=None
                    if not playing:
                        status()
                elif cmd.get('language'):
                    options.update(cmd)
                    # Continuous mode keeps an already-open conversation listening; the first
                    # turn still starts from the wake phrase (or from switching the mic on).
                    if speaker and cmd.get('arabicVoice'):
                        speaker.arabic.name=cmd['arabicVoice']
                    if not options.get('continuous',False):
                        conversation=False
                elif cmd.get('say') or cmd.get('followUp'):
                    if not interrupted and not testing:
                        waiting.append(cmd)
                else:
                    if playing:
                        playing.stop()
                        drain=2
                        playing=None
                    waiting.clear()
                    recent.clear()
                    buffer.clear()
                    interrupted=follow_up=False
                    testing=not mic.muted and bool(cmd.get('test'))
                    # Stopping a reply keeps an always-listening conversation open; hiding Robin does not.
                    stay=options.get('continuous',False) and not cmd.get('standby')
                    armed=not mic.muted and (testing or bool(cmd.get('listen')) or stay)
                    follow_up=armed and not testing and not cmd.get('listen')
                    ended=not armed or testing
                    conversation=armed and not testing and options.get('continuous',False)
                    segment=Segment(armed)
                    if not drain:
                        status()
            # Keep the acoustic tail out of the next utterance, including
            # on devices that still have queued samples when pw-play exits.
            if drain:
                drain-=1
                if not drain and not waiting:
                    status()
                continue
            if playing and playing.done.is_set():
                # Keep the first syllables after playback. Suppress echo against
                # the last reference instead of dropping three capture frames.
                if playing.error:
                    emit('speaker-error',reason=playing.error)
                if conversation and not mic.muted and not ended:
                    armed=follow_up=True
                tail_player=playing if armed and options.get('interruptions') else None
                tail_frames=3 if tail_player else 0
                playing=None
                segment=Segment(armed)
                if tail_player and recent:
                    for frame,voiced in list(recent)[-2:]:
                        segment.feed(frame,voiced)
                recent.clear()
                buffer.clear()
                if not waiting:
                    status()
                if not armed or not options.get('interruptions'):
                    drain=2
                    continue
            if not playing and waiting:
                cmd=waiting.popleft()
                tail_player=None
                if cmd.get('followUp') and options.get('continuous') and not ended and not mic.muted:
                    conversation=True
                armed=follow_up=not mic.muted and not ended and (conversation or bool(cmd.get('followUp')))
                segment=Segment(armed)
                buffer.clear()
                recent.clear()
                if cmd.get('say') and speaker:
                    playing=Playback(speaker,cmd['say'])
                    emit('speaking')
                else:
                    status()
                continue
            if data is None or mic.muted:
                continue
            # With speaker protection, consume the capture stream but never
            # feed playback into the detector, pre-roll or recognizer.
            if playing and not options.get('interruptions',False):
                recent.clear()
                buffer.clear()
                continue
            samples=np.frombuffer(data,dtype='<i2').astype('f')/32768
            if playing:
                samples=playing.clean(samples)
            elif tail_player:
                samples=tail_player.clean(samples)
                tail_frames-=1
                if not tail_frames:
                    tail_player=None
            buffer.append(samples)
            votes=vad(np.concatenate(buffer))[-5:]
            continuing=segment.voiced>=2 and segment.quiet<8
            score=float(np.sort(votes)[-2] if continuing and not playing else np.median(votes))
            speech=gate.accepts(samples,score,playing is not None,options.get('sensitivity','near'),continuing)
            if options.get('meter'):
                emit('level',value=min(1,gate.level*10))
            if playing:
                recent.append((samples,speech))
                if should_interrupt(recent):
                    playing.stop()
                    playing=None
                    waiting.clear()
                    ended=False
                    conversation=options.get('continuous',False)
                    armed=follow_up=interrupted=True
                    segment=Segment(True)
                    for frame,voiced in recent:
                        segment.feed(frame,voiced)
                    recent.clear()
                    emit('listening',followUp=True,interrupted=True)
                continue
            event=segment.feed(samples,speech)
            if not event:
                continue
            if event=='reset':
                # Quiet for 30 seconds. The owner wants Robin to keep listening until the
                # microphone is turned off, so only a one-off follow-up goes back to the wake phrase.
                if not conversation:
                    wake_level=0.
            if event=='decode':
                heard=np.concatenate(segment.frames)
                if not testing and not admits(heard,gate.floor,wake_level,options.get('sensitivity','near'),vad):
                    # Room noise or a distant voice. Stay silent and do not extend the window.
                    remaining=segment.elapsed
                    segment=Segment(armed)
                    segment.elapsed=remaining
                    buffer.clear()
                    continue
                if armed:
                    emit('transcribing')
                prompt,unclear=understand(whisper,english,heard,armed,options)
                if mic.muted:
                    continue
                if testing:
                    emit('test-result',text=prompt or '')
                    testing=armed=follow_up=interrupted=False
                    segment=Segment()
                    buffer.clear()
                    status()
                    continue
                if armed and unclear is None:
                    # Do not execute fragments or silently abandon the follow-up.
                    remaining=segment.elapsed
                    segment=Segment(True)
                    segment.elapsed=remaining
                    buffer.clear()
                    emit('unclear')
                    status()
                    continue
                if armed and prompt is None:
                    conversation=False
                    ended=True
                    waiting.clear()
                if prompt is not None and not armed:
                    ended=False
                    conversation=options.get('continuous',False)
                    gate.calibrate(heard)
                    wake_level=min(.15,loudness(heard))
                    emit('activated')
                if prompt=='' and not armed:
                    armed=True
                    segment=Segment(True)
                    if options['output'] and speaker:
                        waiting.append({'say':"I'm listening." if options['language']!='ar' else 'أنا معاك','followUp':True})
                    else:
                        status()
                    continue
                if prompt:
                    clip=np.clip(np.concatenate(segment.frames),-1,1)
                    emit('command',text=prompt,uncertain=unclear,interrupted=interrupted,
                         pcm=base64.b64encode((clip*32767).astype('<i2').tobytes()).decode('ascii'))
            if testing:
                emit('test-result',text='')
                testing=False
            was_armed=armed
            armed=follow_up=conversation and not mic.muted
            interrupted=False
            segment=Segment(armed)
            buffer.clear()
            if was_armed or armed:
                status()
    finally:
        if playing:
            playing.stop()
        if speaker:
            speaker.arabic.close()
        mic.set_muted(True)

if __name__ == '__main__':
    try:
        run()
    except Exception as exc:
        emit('failed', reason=type(exc).__name__)
        sys.exit(1)
