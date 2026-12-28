"""Real Windows speech models, synthetic fixtures and in-memory capture. No mic, no network."""
import os
from pathlib import Path
import sys
import time
import wave

import numpy as np

app = Path(os.getenv('ROBIN_TEST_APP', Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(app/'desktop/electron'))
import voice
import voice_dsp

assert 'ROBIN_DATA' in os.environ, 'Use a private test data directory'
assert voice_dsp.native, 'Missing or unloadable Robin DSP'
os.environ['ROBIN_ARABIC_VOICE'] = 'off'
os.environ['ROBIN_HEARING_DEVICE'] = 'cpu'
speaker = voice.Speaker()
assert speaker.name == 'robin'
assert speaker.arabic.name == 'off'
assert not speaker.arabic.child


def synthesise(sentence, save=False):
    start = time.perf_counter()
    rate, raw = speaker.render(sentence)
    result = np.frombuffer(raw, '<i2').astype('f')/32768
    assert rate == 24000 and len(result) > rate//2 and np.max(abs(result)) > .05
    if save and os.getenv('ROBIN_TEST_PREVIEW'):
        with wave.open(os.environ['ROBIN_TEST_PREVIEW'], 'wb') as wav:
            wav.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
            wav.writeframes(raw)
    print(speaker.name, len(result)/rate, 'seconds in', round(time.perf_counter()-start, 2), flush=True)
    return np.pad(np.interp(np.arange(0, len(result), 1.5), np.arange(len(result)), result).astype('f'), (5120, 8100))


preview = synthesise("Good morning. I'm Robin. Shall we take a look at your day?", True)
hello = synthesise("Hey Robin, open the calendar.")
request = synthesise('Please remind me about the meeting tomorrow morning.')
names = set()
for name in voice.BRITISH:
    speaker.configure(name, 1.02)
    names.add(speaker.render("I'm listening.")[1])
    assert speaker.cache
assert len(names) == len(voice.BRITISH)
speaker.configure('robin', .9)
slow = speaker.render("I'm listening.")[1]
speaker.configure('robin', 1.2)
assert not speaker.cache and len(speaker.render("I'm listening.")[1]) < len(slow)
for profile, name in [('fast', 'base.en'), ('accurate', 'small.en')]:
    model, wake, label = voice.recognisers('en', profile)
    assert model is wake and label == name
    for armed, samples, required in ((False, hello, 'calendar'), (True, request, 'meeting')):
        start = time.perf_counter()
        words, _ = voice.understand(model, wake, samples, armed, {'language': 'en', 'coach': False})
        print(name, repr(words), round(time.perf_counter()-start, 2), flush=True)
        assert words and required in words.lower(), (words, required)
    del wake, model

# Remove delayed playback while preserving overlapping user speech.
rng = np.random.default_rng(775)
signal = rng.normal(0, .01, 2560).astype('f')
ref = preview[5000:22000]
echo = ref[4000:6560]*.72
recovered = voice.subtract_echo(signal+echo, ref)
assert np.mean((recovered-signal)**2) < .01*np.mean(signal**2)
assert voice.should_interrupt([(None, True)]*3)
assert not voice.should_interrupt([(None, True)]*2)
assert voice.english_only('أهلاً') == "It's on your screen, Boss."
assert not voice.command('I never asked Robin to do that.', False)
print('English speech OK')
