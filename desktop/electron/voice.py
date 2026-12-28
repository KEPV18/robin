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
sys.path.insert(0, str(Path(__file__).resolve().parent))
from dictionary import Dictionary  # noqa: E402
from voiceprint import Voiceprint  # noqa: E402
import hearing_model  # noqa: E402
import local_models  # noqa: E402
import voice_dsp  # noqa: E402

BRITISH = ('robin', 'bf_isabella', 'bf_emma', 'bf_alice', 'bf_lily')
terms = Dictionary(Path(os.environ.get('ROBIN_DATA', '.')) / 'dictionary.json')


_output = threading.Lock()


def emit(state, **kw):
    with _output:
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
    if sys.platform == 'win32':
        return hearing_model.load(local_models.ensure(root.parent, 'base'), 4, False)
    from faster_whisper import WhisperModel
    folder = root / 'base'
    folder.mkdir(parents=True, exist_ok=True)
    for filename in ('config.json', 'model.bin', 'tokenizer.json', 'vocabulary.txt'):
        download('https://huggingface.co/Systran/faster-whisper-base/resolve/main/' + filename, folder / filename)
    return WhisperModel(str(folder), device='cpu', compute_type='int8', cpu_threads=4)


def recognisers(language, quality, card=True):
    if sys.platform == 'win32' and language == 'en':
        emit('speech-model')
        for name in (('small.en', 'base.en') if quality == 'accurate' else ('base.en',)):
            try:
                folder = local_models.ensure(root.parent, name)
                model = hearing_model.load(folder, 6 if name == 'small.en' else 4, card)
                # Keep just one recogniser resident even for wake and follow-up.
                return model, model, name
            except (RuntimeError, OSError, ValueError):
                if name == 'base.en' and not (root / 'base/model.bin').exists():
                    raise
        emit('speech-fallback')
    wake = english_model(None, card) if (root/'base.en/model.bin').is_file() else None
    main = multilingual_model(None, card) or setup()
    return main, wake or main, 'base.en' if wake else 'base'


COMMON_PHRASES=("I'm listening.", "Good morning, Boss!", "صباح النور يا ريس!", "I'm good, Boss.", "How are you?", "Hey, Boss!",
                "You're welcome.", "I'm here.", "أنا معاك", "تمام يا ريس، وإنت؟")


def warm_speaker(speaker):
    for phrase in COMMON_PHRASES:
        if speaker.arabic.name=='off' and re.search('[ء-ي]',phrase):
            continue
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
        self.name=os.environ.get('ROBIN_ARABIC_VOICE') or 'Yasmin'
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
        folder.mkdir(parents=True, exist_ok=True)
        model = folder / 'kokoro-v1.0.onnx'
        if sys.platform == 'win32':
            # Reuse a verified full model after an upgrade. New installs use the smaller int8 build.
            full = local_models.FILES['kokoro-full/kokoro-v1.0.onnx']
            if local_models.matches(model, full):
                local_models.fetch(folder/'voices-v1.0.bin', local_models.FILES['kokoro/voices-v1.0.bin'])
            else:
                local_models.ensure(root.parent, 'kokoro')
                model = folder / 'kokoro-v1.0.int8.onnx'
        else:
            for name in ['kokoro-v1.0.onnx', 'voices-v1.0.bin']:
                download('https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/' + name, folder/name)
        opt = ort.SessionOptions()
        opt.intra_op_num_threads = 4
        opt.add_session_config_entry('session.intra_op.allow_spinning', '0')
        self.model = ort.InferenceSession(str(model), opt, providers=['CPUExecutionProvider'])
        with np.load(folder / 'voices-v1.0.bin', allow_pickle=False) as voices:
            self.styles = {k: voices[k] for k in BRITISH[1:] if k in voices}
        self.styles['robin'] = .58*self.styles['bf_isabella'] + .42*self.styles['bf_emma']
        self.configure(os.environ.get('ROBIN_ENGLISH_VOICE', 'robin'), os.environ.get('ROBIN_SPEECH_RATE', '1.02'))

    def configure(self, voice, rate):
        with self.render_lock:
            self.name = voice if voice in self.styles else 'robin'
            self.style = self.styles[self.name]
            self.speed = max(.85, min(1.2, float(rate)))
            self.cache.clear()

    def render(self, line):
        with self.render_lock:
            key=(line,self.arabic.name) if re.search('[ء-ي]',line) else line
            if key in self.cache:
                return self.cache[key]
            rendered=self._render(line)
            if line in COMMON_PHRASES:
                self.cache[key]=rendered
            return rendered

    @staticmethod
    def _script_runs(line):
        """Split a line into Arabic and English runs so each voice reads its own script."""
        runs = []
        buf = ''
        kind = None
        pending = ''
        for ch in line:
            if '\u0621' <= ch <= '\u064a' or ch == '\u0640' or '\u064e' <= ch <= '\u065f':
                letter = 'ar'
            elif ch.isascii() and ch.isalpha():
                letter = 'en'
            else:
                pending += ch
                continue
            if kind is None:
                kind, buf, pending = letter, pending + ch, ''
            elif kind == letter:
                buf += pending + ch
                pending = ''
            else:
                if pending and not pending.isspace():
                    if kind == 'en':
                        buf += pending
                        runs.append((kind, buf))
                        buf = ch
                    else:
                        runs.append((kind, buf))
                        buf = pending + ch
                else:
                    buf += pending
                    runs.append((kind, buf))
                    buf = ch
                kind, pending = letter, ''
        buf += pending
        if buf.strip():
            runs.append((kind or 'en', buf))
        merged = []
        for k, text in runs:
            if merged and merged[-1][0] == k:
                merged[-1] = (k, merged[-1][1] + text)
            else:
                merged.append((k, text))
        return merged

    def _render(self, line):
        if re.search('[ء-ي]', line) and self.arabic.installed:
            runs = self._script_runs(line)
            if any(kind == 'en' and re.search('[A-Za-z]', text) for kind, text in runs):
                return self._render_mixed(runs)
            return self._render_arabic(line)
        if re.search('[ء-ي]', line):
            return self._render_espeak_arabic(line)
        return self._render_english(line)

    def _render_arabic(self, line):
        try:
            return self.arabic.render(line)
        except (OSError, ValueError, RuntimeError):
            self.arabic.close()
            # One clean restart. A voice that cannot run is reported, not replaced by the robotic one.
            return self.arabic.render(line)

    def _render_mixed(self, runs):
        import numpy as np
        pieces = []
        for kind, text in runs:
            text = text.strip()
            if not text:
                continue
            if kind == 'ar':
                pieces.append(self._render_arabic(text))
            elif re.search('[A-Za-z0-9]', text):
                pieces.append(self._render_english(text))
        if not pieces:
            return self._render_arabic(' '.join(text for _, text in runs))
        if len(pieces) == 1:
            return pieces[0]
        rate = max(r for r, _ in pieces)
        gap = np.zeros(max(1, int(rate * .12)), dtype='f')
        waves = []
        for piece_rate, pcm in pieces:
            wave = np.frombuffer(pcm, dtype='<i2').astype('f') / 32768
            if wave.size and piece_rate != rate:
                wave = np.interp(np.arange(0, len(wave), piece_rate / rate),
                                 np.arange(len(wave)), wave).astype('f')
            waves.append(wave)
        audio = waves[0]
        for wave in waves[1:]:
            audio = np.concatenate((audio, gap, wave))
        return rate, (np.clip(audio, -1, 1) * 32767).astype('<i2').tobytes()

    def _render_espeak_arabic(self, line):
        import ctypes as c
        chunks = []
        @c.CFUNCTYPE(c.c_int, c.c_void_p, c.c_int, c.c_void_p)
        def collect(samples, count, events):
            if samples and count:
                chunks.append(c.string_at(samples, count * 2))
            return 0
        self.synth.espeak_SetSynthCallback(collect)
        if self.synth.espeak_SetVoiceByName(b'ar'):
            raise RuntimeError('Arabic voice missing')
        raw = line.encode()
        self.synth.espeak_Synth(raw, len(raw) + 1, 0, 1, 0, 1, None, None)
        self.synth.espeak_SetSynthCallback(None)
        return self.rate, b''.join(chunks)

    def _render_english(self, line):
        import ctypes as c
        import numpy as np
        if self.synth.espeak_SetVoiceByName(b'English (Great Britain)') and self.synth.espeak_SetVoiceByName(b'en'):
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
            return 24000,self._render_english(line[:cut])[1]+self._render_english(line[cut:].strip())[1]
        if not ids:
            return 24000,b''
        audio = self.model.run(None, {'tokens':np.array([[0,*ids,0]],dtype='int64'),
                                     'style':self.style[len(ids)], 'speed':np.array([self.speed],dtype='f')})[0]
        return 24000, (np.clip(audio,-1,1)*32767).astype('<i2').tobytes()


def subtract_echo(samples, reference):
    """Locate the matching playback window without assuming a fixed audio device delay."""
    import numpy as np
    if reference is None or len(reference)<len(samples):
        return samples
    if voice_dsp.native:
        result = voice_dsp.subtract(samples, reference)
        if result is not None:
            return result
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
    # Subtract the fitted playback component even when correlation is strong.
    # Returning zeros for a strong match also erased the owner's voice speaking
    # over Robin, so barge-in never saw the owner. A close fit leaves only the
    # novel speech mixed on top of the reference.
    gain=np.float32(corr[pos]/max(energy[pos],1e-9))
    return samples-reference[pos:pos+length]*gain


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


# Scripts the English voice cannot read. It says "Chinese letter" for every Chinese character.
ARABIC='\u0590-\u06ff\u0750-\u077f'
FOREIGN='\u0370-\u058f\u0900-\u109f\u1100-\u11ff\u0e00-\u0eff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef'


def english_only(text, arabic=False):
    """Other languages quoted in a reply stay on the screen. ``arabic`` keeps Arabic for its own voice."""
    script=FOREIGN if arabic else FOREIGN+ARABIC
    if not re.search(f'[{script}]',text):
        return text
    kept=[]
    for line in text.split('\n'):
        for part in re.split(r'(?<=[.!?؟。])\s+',line):
            if re.search(f'[{script}]',part):
                part=re.sub(f'["“«(]?[{script}][{script}\\s،؛]*["”»)]?',' ',part)
                part=re.sub(r'\s+([,.;:!?])',r'\1',part)
                if len(re.findall('[A-Za-z]{2,}',part))<3 and not (arabic and re.search('[ء-ي]',part)):
                    continue
            kept.append(part)
    spoken=' '.join(' '.join(kept).split())
    return spoken if re.search(r'\w',spoken) else "It's on your screen, Boss."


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


# The owner's iPhone is open: Robin hears and speaks there, and the laptop does neither.
phone_on=False


def audio_process(mode, source=''):
    if sys.platform == 'win32':
        cmd = [sys.executable, '-I', '-X', 'utf8', '-u', str(Path(__file__).with_name('win_audio.py')), mode, source]
    elif mode == 'play':
        cmd = ['pw-play', '--latency=40ms', '--raw', '--rate=24000', '--channels=1', '--format=s16',
               *(['--target=robin_phone'] if phone_on else []), '-']
    else:
        cmd = ['pw-record', '--rate=16000', '--channels=1', '--format=s16', '--raw',
               *(['--target', source] if source else []), '-']
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == 'win32' else 0
    if mode == 'play':
        return subprocess.Popen(cmd, stdin=subprocess.PIPE, creationflags=flags)
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, stdin=subprocess.DEVNULL, creationflags=flags)


def phone_audio(samples, rate, cancelled):
    """The iPhone expects 44.1 kHz stereo S16. Only Robin's own voice enters this pipe."""
    import numpy as np
    if not len(samples):
        return
    mono = np.interp(np.arange(0, len(samples), rate / 44100),
                     np.arange(len(samples)), samples).astype('<i2')
    start = time.monotonic()
    for offset in range(0, len(mono), 1764):
        if not phone_on or cancelled.is_set():
            return
        stereo = np.repeat(mono[offset:offset + 1764], 2)
        emit('phone-pcm', pcm=base64.b64encode(stereo.tobytes()).decode('ascii'))
        cancelled.wait(max(0, start + (offset + len(stereo) / 2) / 44100 - time.monotonic()))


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
            if sys.platform == 'win32' and phone_on:
                while phone_on and not self.cancelled.is_set():
                    line=next(lines,None)
                    upcoming=pool.submit(speaker.render,line) if line else None
                    rate,pcm=audio
                    phone_audio(np.frombuffer(pcm,dtype='<i2'),rate,self.cancelled)
                    if not upcoming:
                        break
                    audio=upcoming.result()
                return
            with audio_process('play') as player:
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


WAKE = re.compile(r'(?:^|[.!?؟،,;]\s*)\s*(?:hey|hi|hay|hei|hello|hiya|yo|ya|ok|okay|هاي|هاى|هي|هى|يا|اهلا|أهلا)[\s,،.!-]+(?:(?:my|يا)\s+)?(?:robb?[ieya]+ns?|rub[iey]+ns?|rob\s?in|رو+[بپ][يى]?ن)(?!\w)[\s،,.!?؟:;-]*',re.I)
# Close to the name, said short: worth a second opinion from the strong recognizer.
ALMOST = re.compile(r"\b(?:r[aeou]+[bpv]+\w{0,4}|wr?ob\w{0,3}|r[ao]w? ?been|[ao]?robin\w*)\b|رو?[بپف]",re.I)


# What the owner can say over a song without “Hey Robin”. Anything else said over it needs the name.
MUSIC_ORDER = re.compile(
    r"(?:(?:hey |ok |okay )?robin )?(?:(?:can|could) you |please |just )*(?:"
    r"(?:stop|end|pause|resume|continue|unpause|play|start|turn (?:on|off)|shut (?:off|up)|mute)(?: (?:the|this|that|my))?(?: (?:music|songs?|it|track|playing))?|"
    r"(?:play |go to |skip to )?(?:the |a )?(?:next|previous|last|another|different)(?: (?:song|track|one))?|"
    r"(?:skip|change|switch)(?: (?:the|this|that))?(?: (?:song|track|music|it|one))?|"
    r"play (?:something|anything) (?:else|new|random|different)|surprise me|"
    r"(?:turn |make )?(?:the |it )?(?:music |volume |song )?(?:up|down|louder|quieter|lower|higher)|(?:turn|lower|raise) (?:up |down )?(?:the )?(?:music|volume|song)(?: up| down)?|"
    r"(?:وقفي?|اقفلي?|شغلي?|غيري?|كملي?|وطي|علي)(?: (?:المزيكا|الاغنية|الأغنية|الاغاني|الأغاني|الصوت))?|(?:الاغنية|الأغنية) اللي (?:بعدها|قبلها)"
    r")(?: (?:please|right now|now|robin|a bit|a little))*",re.I)


def music_order(text):
    plain=' '.join(re.sub(r"[.!?؟،,;:-]+",' ',text or '').split())
    # A verb of its own ("play", "start") is how a lyric sounds as well.
    return bool(MUSIC_ORDER.fullmatch(plain)) and plain.lower() not in ('play','start','continue','up','down','last','it','higher','lower')


END_CHAT = re.compile(
    r"(?:(?:hey[, ]+)?(?:robin[, ]+)?(?:stop listening|end (?:the )?(?:conversation|chat)|go to sleep|stand by|goodbye|that[’\x27]s all)(?:,? robin)?|"
    r"خلاص كده|خلاص كدا|وقف الاستماع|وقفي الاستماع|انهي المحادثة|تصبحي على خير)[.!?،؟ ]*", re.I)


def command(text, armed):
    if armed:
        return None if END_CHAT.fullmatch(text.strip()) else text.strip()
    match = WAKE.search(text)
    return text[match.end():].strip() if match else None


def clean_utterance(audio):
    """Apply gain only to admitted speech. Keep room noise out of the trigger."""
    import numpy as np
    if voice_dsp.native:
        result = voice_dsp.clean(audio)
        if result is not None:
            return result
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
ADMIT = {'music':(.006,4,0),'quiet':(.006,4,.12),'near':(.024,8,.28),'strict':(.045,12,.45)}


def admits(audio, floor, reference, mode, vad):
    """Judge a finished utterance as a whole: near, above the room, and really speech."""
    import numpy as np
    audio=audio[:len(audio)//512*512].astype('f')
    if not len(audio):
        return False
    levels=np.sqrt(np.mean(audio.reshape(-1,512)**2,axis=1))
    scores=np.asarray(vad(audio)).reshape(-1)[:len(levels)]
    sure=.35 if mode=='music' else .6
    spoken=levels[scores>sure]
    # Four 32 ms frames: shorter than any word, longer than a click or a cough.
    if len(spoken)<4 or float(np.median(scores[scores>.3]))<sure:
        return False
    loud=float(np.percentile(spoken,90))
    minimum,ratio,share=ADMIT.get(mode,ADMIT['near'])
    if reference:
        # Whoever woke Robin from across the room goes on speaking from there.
        minimum,ratio=min(minimum,max(ADMIT['quiet'][0],reference*.6)),min(ratio,5)
    return loud>=max(minimum,floor*ratio,reference*share)


def loudness(audio):
    import numpy as np
    levels=np.sqrt(np.mean(audio[:len(audio)//512*512].reshape(-1,512)**2,axis=1))
    return float(np.percentile(levels,90)) if len(levels) else 0.


def multilingual_model(default, card=True):
    """The strongest local recognizer present. Smaller ones guess English for Egyptian Arabic."""
    for name in ('turbo','small'):
        if (root/name/'model.bin').is_file():
            try:
                return hearing_model.load(root/name,8,card)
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
        if prompt is None and len(audio)<112000 and multilingual is not english and ALMOST.search(decode.heard):
            # An Arabic “هاي روبن” is often written as something else by the English model.
            for language in ('ar','en'):
                prompt,_=decode(multilingual,audio,False,{**options,'wake':language})
                if prompt is not None:
                    break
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
    match=WAKE.search(text) if text else None
    return (text[match.end():] if match else ADDRESS.sub('',text) if text else prompt),unclear or []


def english_model(default, card=True):
    folder=root/'base.en'
    if not folder.is_dir():
        return default
    return hearing_model.load(folder,4,card)


def decode(whisper, audio, armed, options, clean=False):
    decode.heard=''
    parts, _ = whisper.transcribe(audio if clean else clean_utterance(audio), beam_size=5 if clean else 2 if len(audio)<48000 else 4,
                                  temperature=0, condition_on_previous_text=False,
                                  language=options['language'] if armed else options.get('wake','en'),
                                  word_timestamps=options['coach'], hotwords=terms.hints() if clean else None)
    parts = list(parts)
    confident=[p for p in parts if p.no_speech_prob<.65 and p.avg_logprob> -1.1]
    if not confident or (armed and len(confident)!=len(parts)):
        return None,None
    # Looping text is the recognizer filling silence.
    if any(p.compression_ratio>2.4 for p in confident):
        return None,None
    text=decode.heard=''.join(p.text for p in confident)
    if armed and is_noise_text(text):
        return None,None
    if clean:
        text = terms.correct(text)
    prompt = command(text, armed)
    uncertain = [w.word.strip() for p in parts for w in (p.words or [])
                 if w.probability < .55 and w.word.strip().lower() in (prompt or '').lower()]
    return prompt, uncertain
decode.heard=''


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
        if mode=='music':
            # The song is already taken out, which also thins the voice that is left.
            return self.level>=(.0025 if continuing else .004) and (score>(.2 if continuing else .3) or self.level>.009)
        minimum={'quiet':.003,'near':.009,'strict':.018}.get(mode,.009)
        fraction={'quiet':.15,'near':.32,'strict':.52}.get(mode,.32)
        if self.reference:
            minimum=min(minimum,max(.003,self.reference*.5))
        threshold=max(minimum,self.floor*3.2,self.reference*fraction)
        if playing:
            # Residual echo after linear subtraction is already much quieter than
            # the owner's voice; demanding nearly twice the normal level made
            # barge-in effectively impossible over laptop speakers.
            threshold=max(1.35*threshold,self.floor*4)
        elif continuing:
            # Retain quiet syllables after a confirmed onset.
            threshold=max(minimum*.35,self.floor*2,self.reference*fraction*.4)
        elif mode=='near' and score>.88:
            # A quiet headset in a quiet room may never reach a laptop's floor.
            threshold=max(.0065,self.floor*4,self.reference*.24)
        return self.level>=threshold and score>(.72 if playing else .55)


def sounds_like(owner,frames):
    """Could this be the owner? A loose check: too short to be sure, long enough to leave out Robin's own voice."""
    import numpy as np
    if not owner.on or owner.print is None:
        return True
    try:
        return owner.match(owner.embed(np.concatenate(frames)))>=.1
    except Exception:
        # A broken check must not make it impossible to stop Robin.
        return True


def should_interrupt(recent):
    return len(recent)>=3 and recent[-1][1] and sum(int(v) for _,v in recent)>=3


class Segment:
    """160 ms chunks. Keep a short pre-roll and never decode silence."""
    def __init__(self, armed=False):
        self.armed = armed
        self.frames = deque(maxlen=160)
        self.elapsed = self.quiet = self.voiced = 0
        self.finish = False
        self.loud = []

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
        if self.finish and self.voiced>=2:
            return 'decode'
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
        self.clean=''
        self.phone=None
        self.rest=b''

    def use_phone(self,on):
        """Hear the iPhone instead of any microphone of this laptop."""
        with self.lock:
            self.phone=queue.Queue(maxsize=200) if on else None
            self.rest=b''
            child,self.child=self.child,None
        if child:
            child.terminate()
            try:
                child.wait(timeout=.5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            child.stdout.close()

    def feed(self,data):
        phone=self.phone
        if phone and not self.muted:
            try:
                phone.put_nowait(data)
            except queue.Full:
                pass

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

    def use_clean(self,name):
        """Listen to another source for now; the owner's own choice of microphone stays as it is."""
        with self.lock:
            if name==self.clean:
                return
            self.clean=name
            child,self.child=self.child,None
            if child:
                child.terminate()
                try:
                    child.wait(timeout=.5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
                child.stdout.close()

    def read(self):
        phone=self.phone
        if phone:
            while len(self.rest)<5120:
                try:
                    self.rest+=phone.get(timeout=.35)
                except queue.Empty:
                    # Nothing arrives: that is silence, or a sentence would stay open until the phone speaks again.
                    if self.muted or self.phone is not phone:
                        return None
                    self.rest=self.rest+bytes(5120-len(self.rest))
                if self.phone is not phone:
                    return None
            data,self.rest=self.rest[:5120],self.rest[5120:]
            return None if self.muted else data
        with self.lock:
            if not self.muted and not self.child:
                self.child=audio_process('record', self.clean or capture_source(self.source))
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


def capture_source(chosen):
    """The microphone to open. Listening through Bluetooth earphones would switch them from music
    to the low call mode, so the laptop's own microphone is taken while no other was chosen."""
    if chosen or sys.platform == 'win32':
        return chosen
    try:
        default=subprocess.run(['pactl','get-default-source'],capture_output=True,text=True,timeout=2).stdout.strip()
        if not default.startswith('bluez_'):
            return ''
        rows=subprocess.run(['pactl','list','short','sources'],capture_output=True,text=True,timeout=2).stdout.splitlines()
        own=[r.split('\t')[1] for r in rows if len(r.split('\t'))>1 and r.split('\t')[1].startswith('alsa_input.')]
        return own[0] if own else ''
    except Exception:
        return ''


class CleanMic:
    """While music plays: the microphone with the sound of this computer taken out of it."""
    NAME='robin_clean_mic'
    def __init__(self,mic):
        self.mic=mic
        self.child=None

    def start(self):
        if self.child and self.child.poll() is None:
            return
        if self.mic.muted or sys.platform == 'win32':
            return
        source=capture_source(self.mic.source)
        capture=f'target.object = {json.dumps(source)}' if source else ''
        conf=Path(__file__).with_name('clean-mic.conf').read_text().replace('ROBIN_CAPTURE',capture).replace('ROBIN_REFERENCE','')
        path=Path(os.environ.get('ROBIN_DATA','.'))/'clean-mic.conf'
        try:
            path.write_text(conf)
            self.child=child=subprocess.Popen(['setpriv','--pdeathsig','TERM','pipewire','-c',str(path.resolve())],
                                              stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        except OSError:
            self.child=None
            return
        threading.Thread(target=self._join,args=(child,),daemon=True).start()

    def _join(self,child):
        for _ in range(25):
            time.sleep(.2)
            if child is not self.child or child.poll() is not None:
                return
            try:
                found=subprocess.run(['pactl','list','short','sources'],capture_output=True,text=True,timeout=3).stdout
            except (OSError,subprocess.TimeoutExpired):
                return
            if self.NAME in found:
                self.mic.use_clean(self.NAME)
                return

    @property
    def ready(self):
        return bool(self.mic.clean) and self.child is not None and self.child.poll() is None

    def stop(self):
        child,self.child=self.child,None
        self.mic.use_clean('')
        if child:
            child.terminate()
            try:
                child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


def run():
    global phone_on
    language=os.environ.get('ROBIN_HEARING','en' if sys.platform == 'win32' else 'auto')
    quality=os.environ.get('ROBIN_HEARING_QUALITY', 'fast')
    whisper,english,model_name=recognisers(language, quality)
    testing=recording=False
    wake_level=0.
    refused,refused_at=None,-1e9
    owner=Voiceprint(root, Path(os.environ.get('ROBIN_DATA', '.')) / 'voiceprint.json')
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
    options = {'language':language,'coach':False,'output':True}
    # Open window: listen without the wake phrase. Closed: only “Hey Robin” is acted on.
    present = {'0':False,'1':True}.get(os.environ.get('ROBIN_PRESENT'))
    always = music = False
    commands = queue.SimpleQueue()
    mic=Capture()
    cleaner=CleanMic(mic)

    def control():
        for line in sys.stdin:
            cmd=json.loads(line)
            if 'mic' in cmd:
                mic.feed(base64.b64decode(cmd['mic']))
                continue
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
    over = deque(maxlen=8)
    first = True
    drain = 0
    tail_player=None
    tail_frames=0
    # What was being said when somebody spoke over it. Without headphones that is often Robin's own voice,
    # so it is only dropped once the words turn out to be the owner's; otherwise it is said after all.
    saying,held,calm_until=None,deque(),0.

    def resume():
        nonlocal interrupted,calm_until
        if not interrupted:
            return False
        interrupted=False
        # Only skip the tail of the rejected sound. A full lockout would make
        # Robin deaf to the owner's next interruption (and to a short retry).
        calm_until=time.monotonic()+.5
        waiting.extend(held)
        held.clear()
        return True

    def status():
        emit('muted' if mic.muted else ('listening' if armed else 'ready'), speaker=bool(speaker),
             followUp=follow_up, conversation=conversation, englishModel=model_name,testing=testing)

    emit('voiceprint',**owner.status())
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
                if cmd.get('finish'):
                    # The owner touched the orb: the sentence is complete, or a new one starts.
                    if armed and not playing and segment.voiced>=2:
                        segment.finish=True
                        continue
                    cmd={'listen':True}
                if 'muted' in cmd:
                    # Discard captured input, including a partial utterance. Keep
                    # the current player and every queued spoken reply intact.
                    recent.clear()
                    buffer.clear()
                    resume()
                    armed=follow_up=interrupted=False
                    segment=Segment()
                    # An open microphone with continuous conversation on needs no wake phrase.
                    conversation=armed=follow_up=not mic.muted and options.get('continuous',False)
                    # A closed microphone is not opened for the music either.
                    (cleaner.stop if mic.muted or not music or phone_on else cleaner.start)()
                    segment=Segment(armed)
                    tail_player=None
                    ended=mic.muted
                    gate=SpeechGate()
                    testing=False
                    data=None
                    if not playing:
                        status()
                elif cmd.get('language'):
                    always=bool(cmd.get('continuous',always))
                    opened=always and present and not music and not options.get('continuous')
                    options.update(cmd)
                    options['continuous']=always and present is not False and not music
                    if opened and not mic.muted and not ended and not testing:
                        conversation=True
                        if not playing and not armed:
                            armed=follow_up=True
                            segment=Segment(True)
                            status()
                    if speaker and cmd.get('englishVoice') and (
                            speaker.name != cmd['englishVoice'] or speaker.speed != cmd.get('speechRate', 1.02)):
                        speaker.configure(cmd['englishVoice'], cmd.get('speechRate', 1.02))
                    if speaker and cmd.get('arabicVoice'):
                        speaker.arabic.name=cmd['arabicVoice']
                        if speaker.arabic.name=='off':
                            speaker.arabic.close()
                    if not options.get('continuous',False):
                        conversation=False
                elif 'music' in cmd:
                    # Singing is speech as well. While a song plays, only “Hey Robin” starts a request.
                    music=bool(cmd['music'])
                    (cleaner.start if music and not phone_on else cleaner.stop)()
                    options['continuous']=always and present is not False and not music
                    if music:
                        conversation=armed=follow_up=False
                        segment=Segment()
                        buffer.clear()
                    elif options['continuous'] and not mic.muted and not testing:
                        ended=False
                        conversation=True
                        if not armed and not playing:
                            armed=follow_up=True
                            segment=Segment(True)
                    if not playing:
                        status()
                elif 'phone' in cmd:
                    if playing and phone_on != bool(cmd['phone']):
                        playing.stop()
                    phone_on=bool(cmd['phone'])
                    if phone_on:
                        # The phone takes its own sound out of what it hears.
                        cleaner.stop()
                    mic.use_phone(phone_on)
                    if music and not phone_on:
                        cleaner.start()
                    buffer.clear()
                    recent.clear()
                    gate=SpeechGate()
                    segment=Segment(armed)
                elif 'present' in cmd:
                    present=bool(cmd['present'])
                    options['continuous']=always and present and not music
                    if not present:
                        conversation=armed=follow_up=False
                        ended=True
                        segment=Segment()
                        buffer.clear()
                    elif always and not music and not mic.muted and not testing:
                        ended=False
                        conversation=True
                        if not armed and not playing:
                            armed=follow_up=True
                            segment=Segment(True)
                    if not playing:
                        status()
                elif 'voiceprint' in cmd:
                    what=cmd['voiceprint']
                    recording=False
                    if what.get('forget'):
                        owner.forget()
                    elif what.get('mine'):
                        # The owner pressed “That was me”: learn it, then do what was asked.
                        sentence,refused=refused,None
                        if sentence is not None and not mic.muted and owner.teach(sentence,vad):
                            prompt,unclear=understand(whisper,english,sentence,True,options)
                            named=WAKE.search(prompt or '')
                            prompt=(prompt or '')[named.end() if named else 0:]
                            if prompt:
                                clip=np.clip(sentence,-1,1)
                                emit('command',text=prompt,uncertain=unclear,interrupted=False,
                                     pcm=base64.b64encode((clip*32767).astype('<i2').tobytes()).decode('ascii'))
                    elif what.get('cancel'):
                        owner.clips=[]
                    elif what.get('record'):
                        try:
                            owner.fetch(download)
                            recording=not mic.muted
                        except Exception as exc:
                            emit('voiceprint',reason='download',**owner.status())
                        if recording and playing:
                            playing.stop()
                            playing=None
                            drain=2
                        waiting.clear()
                        recent.clear()
                        buffer.clear()
                        segment=Segment(True)
                    else:
                        owner.configure(what.get('on'),what.get('level'))
                    emit('voiceprint',recording=recording,**owner.status())
                elif cmd.get('say') or cmd.get('followUp'):
                    if interrupted:
                        held.append(cmd)
                    elif not testing and not recording:
                        waiting.append(cmd)
                else:
                    if playing:
                        playing.stop()
                        drain=2
                        playing=None
                    waiting.clear()
                    held.clear()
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
                if cmd.get('ask') and not mic.muted:
                    # Robin spoke first, so an answer is expected even with the window closed.
                    ended=False
                if cmd.get('followUp') and options.get('continuous') and not ended and not mic.muted:
                    conversation=True
                armed=follow_up=not mic.muted and not ended and (conversation or bool(cmd.get('followUp')))
                segment=Segment(armed)
                buffer.clear()
                recent.clear()
                if cmd.get('say') and speaker:
                    say,saying=cmd['say'],cmd
                    over.clear()
                    playing=Playback(speaker,english_only(say,speaker.arabic.name!='off'))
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
            speech=gate.accepts(samples,score,playing is not None,'music' if music and cleaner.ready and not playing else options.get('sensitivity','near') if armed or playing else 'quiet',continuing)
            if phone_on and not playing and speech:
                # A phone turns quiet rooms up, so voices further away would keep the sentence open.
                # Only what is about as loud as the sentence itself belongs to it.
                if continuing and len(segment.loud)>2 and gate.level<.22*float(np.median(segment.loud)):
                    speech=False
                else:
                    segment.loud.append(gate.level)
            if options.get('meter'):
                emit('level',value=min(1,gate.level*10))
            if playing:
                recent.append((samples,speech))
                over.append(samples)
                if time.monotonic()>=calm_until and should_interrupt(recent) and not sounds_like(owner,over):
                    # Robin hears itself through the loudspeaker. It goes on speaking, and listens again in a moment.
                    calm_until=time.monotonic()+.5
                elif time.monotonic()>=calm_until and should_interrupt(recent):
                    playing.stop()
                    playing=None
                    held.clear()
                    held.extend([saying,*waiting])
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
            if event=='reset' and recording:
                recording=False
                emit('voiceprint',**{**owner.status(),'ok':False,'reason':'short'})
            if event=='reset':
                # Quiet for 30 seconds. The owner wants Robin to keep listening until the
                # microphone is turned off, so only a one-off follow-up goes back to the wake phrase.
                if not conversation:
                    wake_level=0.
            if event=='decode':
                heard=np.concatenate(segment.frames)
                if recording:
                    result=owner.add_clip(heard,vad)
                    recording=False
                    emit('voiceprint',**{**owner.status(),**result,'recording':False})
                    segment=Segment(armed)
                    buffer.clear()
                    continue
                if not testing and not admits(heard,gate.floor,wake_level,'music' if music and cleaner.ready else options.get('sensitivity','near') if armed else 'quiet',vad):
                    # Room noise or a distant voice. Stay silent and do not extend the window.
                    resume()
                    remaining=segment.elapsed
                    segment=Segment(armed)
                    segment.elapsed=remaining
                    buffer.clear()
                    continue
                doubt,score=False,None
                if not testing:
                    try:
                        mine,score=owner.own(heard,vad)
                    except Exception:
                        # A broken voice check must not open the microphone to a stranger.
                        mine,score=None,0.
                    if mine is None and phone_on and not music and score is not None and score>=.1:
                        # The owner's own phone, held close. Its microphone changes a voice a little, so only a clear stranger is left out.
                        mine=heard
                    if mine is None:
                        owner.note(score,len(heard)/16000,'request' if armed else 'wake')
                        # “Hey Robin” is too short to be sure who said it, so it always opens the window.
                        # What is asked after it still needs the owner's voice.
                        doubt=not armed and len(heard)<96000
                    if mine is None and not doubt:
                        # A real voice over Robin that missed the strict owner threshold is still
                        # an interruption, not proof of self-echo. Keep listening instead of
                        # restarting the whole cut reply (which sounds like Robin never stopped).
                        if interrupted and score is not None and score >= .15:
                            interrupted=False
                            held.clear()
                            calm_until=0.
                        # Without the wake phrase nobody was talking to Robin, so there is nothing to report.
                        if not resume() and armed:
                            # A television would ask all evening; the kept sentence is always the one asked about.
                            ask=time.monotonic()-refused_at>(45 if score>=.15 else 600)
                            if ask:
                                refused,refused_at=heard,time.monotonic()
                            emit('stranger',score=round(score,2),ask=ask)
                        remaining=segment.elapsed
                        segment=Segment(armed)
                        segment.elapsed=remaining
                        buffer.clear()
                        continue
                    heard=heard if doubt else mine
                # Over a song, a clear music order in the owner's own voice needs no “Hey Robin”.
                # A singer fails the voice check, so the score has to be there.
                if music and not armed and not testing and not doubt and score is not None and len(heard)<96000:
                    order,unclear=understand(whisper,english,heard,True,options)
                    if music_order(order) and not mic.muted:
                        clip=np.clip(heard,-1,1)
                        emit('command',text=order,uncertain=[],interrupted=False,
                             pcm=base64.b64encode((clip*32767).astype('<i2').tobytes()).decode('ascii'))
                        segment=Segment()
                        buffer.clear()
                        status()
                        continue
                if armed:
                    emit('transcribing')
                try:
                    prompt,unclear=understand(whisper,english,heard,armed,options)
                except RuntimeError:
                    # The graphics card went away or is full. Go on without it, and hear this sentence again.
                    if not hearing_model.on_card(whisper) and not hearing_model.on_card(english):
                        raise
                    whisper,english,model_name=recognisers(options['language'], quality, False)
                    prompt,unclear=understand(whisper,english,heard,armed,options)
                if not armed and prompt is None and score is not None and len(heard)<48000:
                    owner.note(score,len(heard)/16000,'no-wake-phrase')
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
                    if not resume():
                        emit('unclear')
                    status()
                    continue
                if armed and prompt is None:
                    held.clear()
                    conversation=False
                    ended=True
                    waiting.clear()
                if prompt is not None and not armed:
                    ended=False
                    conversation=options.get('continuous',False)
                    gate.calibrate(heard)
                    wake_level=min(.15,loudness(heard))
                    emit('activated')
                    if doubt and prompt:
                        refused,refused_at=heard,time.monotonic()
                        emit('stranger',score=round(score,2),ask=True)
                        prompt=''
                if prompt=='' and not armed:
                    armed=True
                    segment=Segment(True)
                    # Listen at once. A spoken reply here would make the owner wait for it to finish.
                    buffer.clear()
                    status()
                    continue
                if prompt:
                    held.clear()
                    clip=np.clip(np.concatenate(segment.frames),-1,1)
                    emit('command',text=prompt,uncertain=unclear,interrupted=interrupted,
                         pcm=base64.b64encode((clip*32767).astype('<i2').tobytes()).decode('ascii'))
            if testing:
                emit('test-result',text='')
                testing=False
            was_armed=armed
            armed=follow_up=conversation and not mic.muted
            resume()
            segment=Segment(armed)
            buffer.clear()
            if was_armed or armed:
                status()
    finally:
        if playing:
            playing.stop()
        if speaker:
            speaker.arabic.close()
        cleaner.stop()
        mic.set_muted(True)

if __name__ == '__main__':
    try:
        run()
    except Exception as exc:
        emit('failed', reason=type(exc).__name__)
        sys.exit(1)
