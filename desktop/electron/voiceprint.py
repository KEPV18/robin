"""Recognize the owner's voice on this computer. No audio is stored or sent.

The gate, the enrollment rules and the audio features are ported to Python from
Cindy's voice-input-core (SpeakerGate.ts, speakerEnrollment.ts, kaldiFbank.ts).
Copyright 2026 XD Inc., Apache License 2.0. See NOTICE.
"""
import json
import os
import time
import sys
import private_store
from functools import lru_cache
from pathlib import Path

RATE = 16000
FRAME, SHIFT, FFT, MELS = 400, 160, 512, 80
CLIPS = 3
MIN_CLIP_SECONDS = 2.
MIN_SELF_SCORE = .6
WINDOW = int(1.5*RATE)
PREROLL = int(.5*RATE)
# A whole sentence must reach the first value. Less speech says less about who spoke, so “Hey Robin” needs less.
# Values: whole sentence, one part of a longer recording, under a second. Measured on the owner's own commands:
# other voices stayed under .31, and the owner's short phrases often fell between .4 and .5.
LEVELS = {'relaxed': (.37, .31, .26), 'standard': (.42, .35, .3), 'strict': (.52, .43, .4)}
# The voice as it sounds day to day, on any microphone, follows sentences that are surely the owner's.
LEARN_SCORE, LEARN_SECONDS, LEARN_RATE, LEARN_DRIFT = .6, 2.5, .05, .55
# How many sentences confirmed with “That was me” are kept.
MORE = 4
MODEL_URL = ('https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/'
             '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx')
MODEL_SHA256 = '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b'


@lru_cache(1)
def tables():
    import numpy as np
    window = (.5-.5*np.cos(2*np.pi*np.arange(FRAME)/(FRAME-1)))**.85
    mel = lambda f: 1127*np.log(1+np.asarray(f, 'd')/700)
    low, high = mel(20), mel(RATE/2-400)
    step = (high-low)/(MELS+1)
    bins = mel(RATE/FFT*np.arange(FFT//2))
    left = low+step*np.arange(MELS)[:, None]
    up, down = (bins-left)/step, (left+2*step-bins)/step
    banks = np.where((bins > left) & (bins < left+2*step), np.where(bins <= left+step, up, down), 0)
    return window, banks


def features(samples):
    """Kaldi log-mel filter banks with the mean removed."""
    import numpy as np
    samples = np.asarray(samples, 'd')
    count = (len(samples)+SHIFT//2)//SHIFT
    window, banks = tables()
    places = SHIFT*np.arange(count)[:, None]+SHIFT//2-FRAME//2+np.arange(FRAME)
    places = np.where(places < 0, -places-1, places)
    places = np.where(places >= len(samples), 2*len(samples)-1-places, places)
    frames = samples[places]
    frames = frames-frames.mean(1, keepdims=True)
    frames = (frames-.97*np.concatenate([frames[:, :1], frames[:, :-1]], 1))*window
    power = np.abs(np.fft.rfft(frames, FFT))**2
    logs = np.log(np.maximum(power[:, :FFT//2] @ banks.T, 1.1920928955078125e-7))
    return (logs-logs.mean(0)).astype('f')


def unit(vector):
    import numpy as np
    return vector/(float(np.linalg.norm(vector)) or 1)


def spoken(audio, vad):
    """Positions of the samples that hold speech, so silence never counts as a voice."""
    import numpy as np
    audio = audio[:len(audio)//512*512].astype('f')
    if not len(audio):
        return np.zeros(0, 'i8')
    scores = np.asarray(vad(audio)).reshape(-1)[:len(audio)//512]
    return np.flatnonzero(np.repeat(scores > .5, 512))


class Voiceprint:
    def __init__(self, folder, store):
        self.model = Path(folder)/'speaker/campplus.onnx'
        self.store = Path(store)
        self.log = self.store.with_name('voice-check.log')
        self.session = None
        self.print = None
        self.learned = None
        self.more = []
        self.on = False
        self.level = 'standard'
        self.clips = []
        self.load()

    def load(self):
        import numpy as np
        try:
            raw = self.store.read_text(encoding='utf8')
            data = json.loads(private_store.unpack(raw, self.store.name))
            vector = np.array(data['voiceprint'], 'f')
            if vector.shape != (192,) or not np.isfinite(vector).all() or not vector.any():
                raise ValueError('voiceprint')
            self.print, self.on = unit(vector), data.get('on') is True
            self.level = data['level'] if data.get('level') in LEVELS else 'standard'
            more = np.array(data.get('learned') or [], 'f')
            self.learned = unit(more) if more.shape == (192,) and np.isfinite(more).all() and more.any() else None
            extra = [np.array(v, 'f') for v in data.get('confirmed') or []]
            self.more = [unit(v) for v in extra if v.shape == (192,) and np.isfinite(v).all() and v.any()][-MORE:]
            if sys.platform == 'win32' and not raw.startswith(private_store.MARKER):
                self.save()
        except FileNotFoundError:
            if self.store.exists():
                raise
            self.print, self.learned, self.more, self.on = None, None, [], False
        except (OSError, ValueError, KeyError, TypeError) as exc:
            # A broken enrolled profile must never turn owner protection off.
            raise RuntimeError('Could not verify the stored voiceprint.') from exc

    def save(self):
        text = json.dumps({'on': self.on, 'level': self.level, 'voiceprint': [round(float(v), 6) for v in self.print],
                       **({} if self.learned is None else {'learned': [round(float(v), 6) for v in self.learned]}),
                       **({'confirmed': [[round(float(v), 6) for v in p] for p in self.more]} if self.more else {})})
        private_store.write(self.store, text)

    def forget(self):
        self.store.unlink(missing_ok=True)
        self.log.unlink(missing_ok=True)
        self.print, self.learned, self.more, self.on, self.clips = None, None, [], False, []

    def configure(self, on=None, level=None):
        if self.print is None:
            return
        self.on = self.on if on is None else bool(on)
        self.level = level if level in LEVELS else self.level
        self.save()

    def status(self):
        return {'ready': self.print is not None, 'on': self.on, 'level': self.level,
                'clips': len(self.clips), 'model': self.model.is_file()}

    def fetch(self, download):
        """Download the model once and check that it is the published file."""
        import hashlib
        if self.model.is_file():
            return
        self.model.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fresh = self.model.with_suffix('.new')
        fresh.unlink(missing_ok=True)
        download(MODEL_URL, fresh)
        if hashlib.sha256(fresh.read_bytes()).hexdigest() != MODEL_SHA256:
            fresh.unlink()
            raise IOError('voice model')
        fresh.replace(self.model)

    def embed(self, samples):
        if self.session is None:
            import onnxruntime
            options = onnxruntime.SessionOptions()
            options.intra_op_num_threads = 2
            options.log_severity_level = 3
            self.session = onnxruntime.InferenceSession(str(self.model), options, providers=['CPUExecutionProvider'])
        return unit(self.session.run(None, {self.session.get_inputs()[0].name: features(samples)[None]})[0][0])

    def add_clip(self, audio, vad):
        """Take one recording. Returns what is still needed, or the finished result."""
        speech = audio[spoken(audio, vad)]
        if len(speech) < MIN_CLIP_SECONDS*RATE:
            return {'ok': False, 'reason': 'short', 'clips': len(self.clips)}
        self.clips.append(self.embed(speech))
        if len(self.clips) < CLIPS:
            return {'ok': True, 'clips': len(self.clips)}
        total = sum(self.clips)
        scores = [float(clip @ unit(total-clip)) for clip in self.clips]
        worst = min(range(CLIPS), key=scores.__getitem__)
        if scores[worst] < MIN_SELF_SCORE:
            self.clips.pop(worst)
            return {'ok': False, 'reason': 'different', 'clips': len(self.clips)}
        self.print, self.learned, self.more, self.on, self.clips = unit(total), None, [], True, []
        self.save()
        return {'ok': True, 'done': True, 'clips': 0, 'score': round(scores[worst], 2)}

    def match(self, voice):
        return max(float(voice @ p) for p in [self.print, *([] if self.learned is None else [self.learned]), *self.more])

    def teach(self, audio, vad):
        """The owner said a refused sentence was theirs. Remember how the voice sounded in it."""
        speech = audio[spoken(audio, vad)]
        if self.print is None or len(speech) < RATE//2:
            return False
        # Short speech is a rough picture of a voice, so the known voice stays part of it.
        base = self.print if self.learned is None else self.learned
        self.more = [*self.more, unit(self.embed(speech)+.5*base)][-MORE:]
        self.save()
        return True

    def note(self, score, seconds, what):
        """Keep the score of a refusal, never its words or sound, so a wrong one can be explained."""
        try:
            lines = self.log.read_text().splitlines()[-199:] if self.log.is_file() else []
            lines.append(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {what} score={score:.2f} seconds={seconds:.1f}")
            with os.fdopen(os.open(self.log, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
                f.write('\n'.join(lines)+'\n')
        except OSError:
            pass

    def learn(self, voice, seconds):
        """Follow the owner's voice slowly, and never far from the three recordings."""
        if seconds < LEARN_SECONDS or float(voice @ self.print) < LEARN_SCORE:
            return
        fresh = unit((self.print if self.learned is None else self.learned)*(1-LEARN_RATE)+voice*LEARN_RATE)
        if float(fresh @ self.print) >= LEARN_DRIFT:
            self.learned = fresh
            self.save()

    def own(self, audio, vad):
        """The part of this audio the owner spoke, or None. Returns (audio, score)."""
        import numpy as np
        if not self.on or self.print is None:
            return audio, None
        places = spoken(audio, vad)
        if len(places) < RATE//5:
            return None, 0.
        first, later, brief = LEVELS[self.level]
        speech = audio[places]
        if len(speech) < RATE:
            score = self.match(self.embed(speech))
            return (audio if score >= brief else None), score
        starts = list(range(0, max(1, len(speech)-WINDOW+1), WINDOW//2))
        if starts[-1]+WINDOW < len(speech):
            starts.append(len(speech)-WINDOW)
        if len(speech) < WINDOW:
            first = (first+brief)/2
        scores = [self.match(self.embed(speech[s:s+WINDOW])) for s in starts]
        best = max(scores)
        if len(starts) > 1:
            voice = self.embed(speech)
            whole = self.match(voice)
            # One noisy 1.5 s window must not throw away a complete sentence that matches the owner.
            middle = sorted(scores)[len(scores)//2]
            if whole >= first and middle >= later-.1:
                self.learn(voice, len(speech)/RATE)
                return audio, whole
        if best < first:
            return None, best
        # Someone else, such as the television, spoke before or after: keep the owner's part.
        mine = [i for i, s in enumerate(scores) if s >= later]
        if not mine:
            return None, best
        begin, end = places[starts[mine[0]]], places[min(starts[mine[-1]]+WINDOW, len(places))-1]
        return audio[max(0, begin-(PREROLL if mine[0] else begin)):
                     end+PREROLL if mine[-1] < len(starts)-1 else len(audio)], best
