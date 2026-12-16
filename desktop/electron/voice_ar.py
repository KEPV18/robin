"""Robin's Egyptian Arabic voice: VoiceTut-TTS, entirely on this computer.

Runs in its own environment beside the recognizer. One JSON request per line on stdin
({"text": ..., "speaker": ...}); each answer is a JSON line {"rate", "bytes"} followed by that much 16-bit audio.
It ends when Robin closes its stdin, so it never holds the graphics card after Robin.
"""
from collections import OrderedDict
import gc
import json
import os
import re
from pathlib import Path
import sys

out = os.fdopen(os.dup(1), 'wb')
os.dup2(2, 1)  # libraries print freely; keep the answer stream clean
os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', USE_HUB_KERNELS='NO')
home = Path(os.environ.get('ROBIN_DATA', '.')) / 'voice-ar' / 'VoiceTut-TTS'
SPEAKER = 'Yasmin'
MAX_TEXT = 4000
CHUNK_CHARS = 180
CACHE_ITEMS = 12
CACHE_BYTES = 8 * 1024 * 1024
CACHE = OrderedDict()


def reply(audio=b'', **fields):
    out.write(json.dumps({**fields, 'bytes': len(audio)}).encode() + b'\n' + audio)
    out.flush()


def cache_get(name, text):
    key = (name, text)
    value = CACHE.get(key)
    if value is not None:
        CACHE.move_to_end(key)
    return value


def cache_put(name, text, audio):
    if not audio or len(audio) > CACHE_BYTES // 2:
        return
    key = (name, text)
    CACHE[key] = audio
    CACHE.move_to_end(key)
    while len(CACHE) > CACHE_ITEMS or sum(len(v) for v in CACHE.values()) > CACHE_BYTES:
        CACHE.popitem(last=False)


def chunk_text(text, limit=CHUNK_CHARS):
    """Split long lines into speakable pieces before synthesis so VRAM stays bounded."""
    text = re.sub(r'\s+', ' ', str(text or '')).strip()
    if not text:
        return []
    pieces = []
    for part in re.split(r'(?<=[.!?؟،,;؛:\n])\s+|\n+', text):
        part = part.strip()
        if not part:
            continue
        while len(part) > limit:
            cut = max(part.rfind(' ', 0, limit + 1), part.rfind('،', 0, limit + 1), part.rfind(',', 0, limit + 1))
            if cut < limit // 3:
                cut = limit
            pieces.append(part[:cut].strip())
            part = part[cut:].strip()
        if part:
            pieces.append(part)
    return pieces


def tighten(wave, rate, np):
    """The model leaves 0.3-0.5 s at every comma and 0.2 s at both ends, which sounds cut up."""
    step = rate // 100
    count = len(wave) // step
    if not count:
        return wave
    loud = np.sqrt((wave[:count * step].reshape(count, step) ** 2).mean(axis=1)) > .012
    heard = np.flatnonzero(loud)
    if not heard.size:
        return wave
    first, last = max(0, heard[0] - 3), min(count, heard[-1] + 6)
    keep = np.ones(count, dtype=bool)
    keep[:first] = keep[last:] = False
    for left, right in zip(heard[:-1], heard[1:]):
        if right - left - 1 > 12:  # more than 120 ms of silence: keep 60 ms on each side
            keep[left + 7:right - 6] = False
    return wave[:count * step][np.repeat(keep, step)]


def main():
    import numpy as np
    import torch
    from voicetut_tts import VoiceTutTTS
    gpu = torch.cuda.is_available()
    if not gpu and os.environ.get('ROBIN_ARABIC_CPU') != '1':
        # About 8 s of waiting per sentence on a fast processor: useless in a conversation.
        return reply(error='no graphics card')
    tts = VoiceTutTTS.from_pretrained(str(home), device='cuda' if gpu else 'cpu',
                                      dtype='float16' if gpu else 'float32')
    steps = 20 if gpu else 8
    prompts = {}

    def prompt(name):
        if name not in prompts:
            voice = tts.registry.get(name)
            prompts[name] = tts.model.create_voice_clone_prompt(ref_audio=voice.audio_path,
                                                                ref_text=voice.reference_text)
            if gpu:
                torch.cuda.empty_cache()
        return prompts[name]

    def is_oom(exc):
        return type(exc).__name__ == 'OutOfMemoryError' or 'out of memory' in str(exc).lower()

    def generate(piece, name):
        torch.manual_seed(7)  # the same voice colour every time
        with torch.inference_mode():
            wave = tts.model.generate(text=tts.normalizer.normalize(re.sub(r'\s*[،,!]\s*(?=يا\s)', ' ', piece)), language='arz',
                                      voice_clone_prompt=prompt(name), num_step=steps)[0]
        wave = np.asarray(wave, dtype='f').reshape(-1)
        peak = float(np.max(np.abs(wave))) if wave.size else 0
        if peak > .01:
            wave = tighten(wave * min(3, .8 / peak), tts.sampling_rate, np)
            wave = np.concatenate((wave, np.zeros(tts.sampling_rate * 8 // 100, dtype='f')))
        return wave

    def render_piece(piece, name):
        try:
            return generate(piece, name)
        except Exception as exc:
            if not is_oom(exc) and type(exc).__name__ != 'RuntimeError':
                raise
            # A long phrase or a fragmented CUDA cache can exhaust VRAM. Free it and retry;
            # if it is still too big, split the phrase rather than failing the whole reply.
            gc.collect()
            if gpu:
                torch.cuda.empty_cache()
            try:
                return generate(piece, name)
            except Exception as again:
                if not is_oom(again) or len(piece) <= 60:
                    raise
                middle = len(piece) // 2
                cut = piece.rfind(' ', 0, middle + 1)
                if cut < len(piece) // 4:
                    cut = middle
                gap = np.zeros(tts.sampling_rate * 4 // 100, dtype='f')
                return np.concatenate((render_piece(piece[:cut].strip(), name), gap,
                                       render_piece(piece[cut:].strip(), name)))

    def say(text, name=SPEAKER):
        text = str(text or '').strip()[:MAX_TEXT]
        if not text:
            return b'', False
        cached = cache_get(name, text)
        if cached is not None:
            return cached, True
        pieces = chunk_text(text)
        if not pieces:
            return b'', False
        waves = [render_piece(piece, name) for piece in pieces]
        gap = np.zeros(tts.sampling_rate * 4 // 100, dtype='f')
        wave = waves[0]
        for extra in waves[1:]:
            wave = np.concatenate((wave, gap, extra))
        audio = (np.clip(wave, -1, 1) * 32767).astype('<i2').tobytes()
        cache_put(name, text, audio)
        return audio, False

    say('أهلاً يا ريس، أنا جاهزة.')
    reply(ready=True, rate=tts.sampling_rate, device='gpu' if gpu else 'cpu')
    for line in sys.stdin:
        try:
            request = json.loads(line)
            audio, cached = say(request['text'], request.get('speaker') or SPEAKER)
            reply(audio, rate=tts.sampling_rate, cached=cached)
        except Exception as exc:
            reply(error=type(exc).__name__)


if __name__ == '__main__':
    main()
