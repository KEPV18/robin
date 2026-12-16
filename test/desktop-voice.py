"""Offline end-to-end check using generated speech and the actual desktop models."""
import os
from pathlib import Path
import sys
import numpy as np
from faster_whisper.vad import get_vad_model

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop/electron'))
import voice
from unittest.mock import patch, MagicMock

vad = get_vad_model()
model = voice.setup()
speaker = voice.Speaker()


def recognize(phrase, armed=False, coach=False):
    rate, raw = speaker.render(phrase)
    assert len(raw)>1000
    audio = np.frombuffer(raw,'<i2').astype('f') / 32768
    x = np.interp(np.arange(0,len(audio),rate/16000),np.arange(len(audio)),audio).astype('f')
    x = np.pad(x,(5120,30720))
    segment = voice.Segment(armed)
    for i in range(2560,len(x),2560):
        speech = max(vad(x[max(0,i-20480):i].copy())[-5:])>.42
        if segment.feed(x[i-2560:i],speech)=='decode':
            return voice.decode(model,np.concatenate(segment.frames),armed,{'language':'en','coach':coach})[0]
    raise AssertionError('no speech segment')


assert recognize('Hey Robin.') == ''
assert 'open google' in recognize('Hey Robin, open Google.').lower()
assert recognize("I'm listening.") is None
assert recognize('Yesterday I go to work.') is None
assert 'go to work' in recognize('Yesterday I go to work.',True,True).lower()
assert len(speaker.render('أنا معاك')[1])>1000
assert voice.command('They told me hey robin was a phrase.', False) is None
assert voice.command('Hey, Robin!',False)==''
assert voice.command('Hey Robert!',False) is None
assert voice.command('Open my files.',False) is None
assert voice.command('Stop listening.',True) is None
assert voice.command('خلاص كده',True) is None
assert voice.command('What does stop listening mean?', True)
capture=voice.Segment(True)
assert all(capture.feed(b'',False) is None for _ in range(187))
assert capture.feed(b'',False)=='reset'
print('Voice passed: local English and Arabic synthesis, VAD, wake, follow-up, command, negatives and silence timeout.')

from types import SimpleNamespace

def synth(text):
    rate,raw=speaker.render(text)
    x=np.frombuffer(raw,'<i2').astype('f')/32768
    return np.interp(np.arange(0,len(x),rate/16000),np.arange(len(x)),x).astype('f')

reference=synth('I am checking the terminal and looking for an answer.')
user=synth('Wait a second, I have a question.')
echo=.26*reference[2560:5120]
assert np.max(abs(voice.subtract_echo(echo,reference[:16000])))<.001

class Finish(Exception):
    pass

def exercise(interrupt,protected=False):
    expected=interrupt and not protected
    inbox=voice.queue.SimpleQueue()
    if not protected:
        inbox.put({'language':'en','interruptions':True})
    inbox.put({'say':'First answer','followUp':True})
    events=[]
    mic=MagicMock()
    mic.__enter__.return_value=mic
    frames=[bytes(5120)]
    for pos in range(0,len(user)-2560,2560):
        track=.15*reference[pos:pos+2560]
        if interrupt:
            track=track+user[pos:pos+2560]
        frames.append((np.clip(track,-1,1)*32767).astype('<i2').tobytes())
    frames.extend([bytes(5120)]*15)
    if protected:
        # Simulate a loud, delayed and clipped loudspeaker with room reflections.
        leak=np.clip(np.roll(reference,900)*3+np.roll(reference,1900),-.65,.65)
        frames=[bytes(5120)]+[(leak[i:i+2560]*32767).astype('<i2').tobytes()
                              for i in range(0,len(leak)-2560,2560)]
        frames.extend([frames[4],frames[5]]+[bytes(5120)]*12)
        def read(_):
            if len(frames)==15:
                player.done.set()
                events.append('finished')
            if not frames:
                raise Finish()
            return frames.pop(0)
        mic.stdout.read.side_effect=read
    else:
        mic.stdout.read.side_effect=frames
    def record(state,**fields):
        events.append(state)
        if state=='command':
            assert fields['interrupted'] and fields['text']
            raise Finish()
        if state=='listening' and not expected:
            assert fields['followUp'] and 'finished' in events
            if not protected:
                raise Finish()
    class Player:
        error=None
        def __init__(self,*args):
            global player
            player=self
            self.done=voice.threading.Event()
            self.offset=0
        def clean(self,data):
            self.offset+=2560
            if self.offset>=len(user)-5120:
                self.done.set()
                events.append('finished')
            return voice.subtract_echo(data,reference[:self.offset+2000])
        def stop(self):
            events.append('interrupted')
    with patch.object(voice,'setup',return_value=model),patch.object(voice,'Speaker',return_value=speaker), \
         patch.object(voice,'emit',side_effect=record),patch.object(voice.subprocess,'Popen',return_value=mic), \
         patch.object(voice.queue,'SimpleQueue',return_value=inbox),patch.object(voice.threading,'Thread'), \
         patch.object(voice,'Playback',Player):
        try:
            voice.run()
        except Finish:
            pass
    if protected:
        assert 'finished' in events and 'listening' in events and 'transcribing' not in events, events
    assert ('interrupted' in events)==expected, events
    assert ('command' in events)==expected, events
with patch.object(voice,'root',Path('/dev/null/fixture/models/desktop')),patch.dict(os.environ,ROBIN_MIC_MUTED='0'):
    exercise(False,True)
    exercise(False)
    exercise(True)
print('Generated playback echo ignored. Overlapping speech stopped playback and produced a follow-up command.')
long_answer=('Here is the next sentence. '*90)+'This is the last sentence.'
assert ' '.join(voice.speech_chunks(long_answer))==long_answer
print('Long spoken answer retains the final sentence.')
gate=voice.SpeechGate()
assert not gate.accepts(np.full(2560,.002,dtype='f'),.99)
assert not gate.accepts(np.full(2560,.010,dtype='f'),.99,True)
assert gate.accepts(np.full(2560,.025,dtype='f'),.98,True)
assert not gate.accepts(np.full(2560,.010,dtype='f'),.98,False,'strict')
assert not gate.accepts(np.full(2560,.04,dtype='f'),.10)
print('Speech level gate rejected distant and non-speech fixtures.')
gate.calibrate(np.full(5120,.065,dtype='f'))
assert not gate.accepts(np.full(2560,.025,dtype='f'),.99,True)
assert gate.accepts(np.full(2560,.055,dtype='f'),.99,True)
impact=np.zeros(2560,dtype='f')
impact[:512]=.5
assert not gate.accepts(impact,.99,True)
assert not voice.should_interrupt([(None,True),(None,True)])
assert not voice.should_interrupt([(None,True),(None,False),(None,False),(None,True)])
assert voice.should_interrupt([(None,True)]*3)
print('Short impacts and speech well below the wake reference did not interrupt playback.')

# Replace the hardware boundary only. The real playback queue must keep running
# across a mute, including when the app starts with capture disabled.
def verify_mute(start_muted):
    commands=voice.queue.SimpleQueue()
    commands.put({'say':'first','followUp':True})
    commands.put({'say':'second','followUp':True})
    events=[]
    players=[]
    input_device=MagicMock()
    input_device.stdout.read.return_value=bytes(5120)
    capture=voice.Capture()
    capture.muted=start_muted
    class Player:
        error=None
        def __init__(self,speaker,text):
            self.done=voice.threading.Event()
            self.text=text
            players.append(self)
        def stop(self):
            raise AssertionError('Mute stopped a spoken reply')
    def record(state,**fields):
        events.append(state)
        assert state not in ('command','listening','transcribing','activated')
        if state=='speaking':
            if not capture.muted:
                capture.set_muted(True)
                commands.put({'muted':True})
            players[-1].done.set()
        if state=='muted' and len(players)==2:
            raise Finish()
    with patch.object(voice,'Capture',return_value=capture),patch.object(voice,'setup',return_value=model), \
         patch.object(voice,'Speaker',return_value=speaker),patch.object(voice,'Playback',Player), \
         patch.object(voice.subprocess,'Popen',return_value=input_device) as spawn, \
         patch.object(voice,'emit',side_effect=record),patch.object(voice.threading,'Thread'), \
         patch.object(voice.queue,'SimpleQueue',return_value=commands):
        try:
            voice.run()
        except Finish:
            pass
        assert [p.text for p in players]==['first','second']
        assert spawn.call_count==int(not start_muted)
        assert input_device.terminate.call_count==int(not start_muted)
        capture.set_muted(False)
        assert capture.read()==bytes(5120)
        capture.set_muted(True)
        assert spawn.call_count==1+int(not start_muted)
verify_mute(True)
verify_mute(False)
print('Muted startup and mid-reply mute preserve speech, close capture and allow explicit unmute.')
prefs={'names':['Taylor','نور'],'en':'Boss','ar':'ريس'}
assert voice.spoken_address('Good morning, Taylor!',prefs)=='Good morning, Boss!'
assert voice.spoken_address('تمام يا نور.',prefs)=='تمام يا ريس.'
assert voice.spoken_address('Send this to Taylor.',prefs)=='Send this to Taylor.'
assert voice.spoken_address('Taylor sent the email.',prefs)=='Taylor sent the email.'
assert len(speaker.render('Good morning, Boss.')[1])>1000
print('Preferred address applies only in greeting and direct address fixtures.')

# Quiet USB input with room noise goes through the real detector and decoder.
eng=voice.english_model(model)
def recognition_test():
    audio=synth('How are you today?')*.071
    audio=np.pad(audio,(7680,2560-len(audio)%2560+38400))
    audio+=np.random.default_rng(9).normal(0,.0006,len(audio)).astype('f')
    commands=voice.queue.SimpleQueue()
    commands.put({'test':True})
    capture=MagicMock()
    capture.muted=False
    capture.read.side_effect=[np.clip(frame*32767,-32768,32767).astype('<i2').tobytes()
                              for frame in audio.reshape(-1,2560)]
    events=[]
    def record(state,**fields):
        events.append(state)
        if state=='test-result':
            assert 'how are you' in fields['text'].lower(),fields
            raise Finish()
    with patch.object(voice,'Capture',return_value=capture),patch.object(voice,'setup',return_value=model), \
         patch.object(voice,'english_model',return_value=eng),patch.object(voice,'Speaker',return_value=speaker), \
         patch.object(voice,'emit',side_effect=record),patch.object(voice.threading,'Thread'), \
         patch.object(voice.queue,'SimpleQueue',return_value=commands):
        try:voice.run()
        except Finish:pass
    assert 'test-result' in events and 'command' not in events
recognition_test()
short,long=voice.Segment(True),voice.Segment(True)
for _ in range(3):short.feed(None,True)
for _ in range(12):long.feed(None,True)
for _ in range(5):assert short.feed(None,False) is None
assert short.feed(None,False)=='decode'
for _ in range(7):assert long.feed(None,False) is None
assert long.feed(None,True) is None
assert np.max(np.abs(voice.clean_utterance(np.zeros(5120,dtype='f'))))==0
speaker.render("I'm good, Boss.")
with patch.object(speaker,'_render',side_effect=AssertionError('Should be cached')):
    assert speaker.render("I'm good, Boss.")[1]
print('Quiet headset fixture, local-only mic test, variable endpoint and warm speech cache passed.')

sentence=('This is one continuous sentence which should be spoken without a break '
          'in the middle just because it is longer than the old character limit.')
assert list(voice.speech_chunks(sentence.replace('middle ','middle\n')))==[sentence]
assert ' '.join(voice.speech_chunks(sentence*5))==sentence*5
if speaker.arabic.installed:speaker.arabic.start()  # its process is real; only the player is faked
with patch.object(voice.subprocess,'Popen') as spawn:
    player=spawn.return_value.__enter__.return_value
    player.wait.return_value=0
    player.poll.return_value=0
    playback=voice.Playback(speaker,sentence+' أنا معاك. All done.')
    assert playback.done.wait(40) and not playback.error,playback.error
    assert spawn.call_count==1 and player.stdin.write.call_count==3
    assert all(len(call.args[0])>1000 for call in player.stdin.write.call_args_list)
print('Continuous sentence and single player across mixed-rate English and Arabic replies passed.')

# Use the real gate, decoder and worker. A conversation survives a pause, but 30 quiet
# seconds return it to wake mode so later room talk is not taken as a command.
def continuous_fixture(quiet,expected):
    commands=voice.queue.SimpleQueue()
    commands.put({'language':'en','continuous':True,'output':False})
    segments=[]
    for phrase,quiet in [('Hey Robin.',quiet),('Open Google.',22),('Stop listening.',18),('Open Google.',12)]:
        a=np.pad(synth(phrase),(5120,2560*quiet))
        segments.extend((a[i:i+2560]*32767).astype('<i2').tobytes() for i in range(0,len(a)-2559,2560))
    capture=MagicMock(muted=False)
    capture.read.side_effect=[*segments,Finish()]
    heard=[]
    states=[]
    def record(state,**fields):
        states.append(state)
        if state=='command':heard.append(fields['text'])
    with patch.object(voice,'Capture',return_value=capture),patch.object(voice,'setup',return_value=model), \
         patch.object(voice,'english_model',return_value=model),patch.object(voice,'Speaker',return_value=speaker), \
         patch.object(voice,'emit',side_effect=record),patch.object(voice.threading,'Thread'), \
         patch.object(voice.queue,'SimpleQueue',return_value=commands):
        try:voice.run()
        except Finish:pass
    assert len(heard)==expected and all('open google' in h.lower() for h in heard),(heard,states)
    assert states[-1]=='ready' and states.count('activated')==1,states
continuous_fixture(120,1)
continuous_fixture(415,1)
print('One wake, a pause, follow-up, explicit standby and automatic standby passed.')

near=np.pad(.5*synth('Open my files please.'),(4000,4000))
assert voice.admits(near,.0015,0,'near',vad)
assert not voice.admits(near*.06,.0015,0,'near',vad),'distant speech'
assert not voice.admits(near*.3,.0015,.15,'near',vad),'much quieter than the wake phrase'
assert not voice.admits(near*.3,.012,0,'near',vad),'buried in room noise'
noise=np.random.default_rng(1)
assert not voice.admits(noise.normal(0,.05,48000).astype('f'),.0015,0,'quiet',vad)
assert not voice.admits((.2*np.sin(np.arange(48000)*2*np.pi*120/16000)).astype('f'),.0015,0,'quiet',vad)
for t in ('hmm','اممم','ترجمة نانسي قنقر','Thanks for watching!'):assert voice.is_noise_text(t),t
for t in ('آه','لا','تمام','No.','Thank you.','ابعته'):assert not voice.is_noise_text(t),t
print('Near voice admitted; distance, noise, hum and filler rejected.')

citation='([Robin Agent.nousresearch.com](https://Robin Agent.nousresearch.com/?trk=public_post_comment-text&utm_source=openai))'
assert list(voice.speech_chunks('I checked it '+citation+'.'))==['I checked it.']
assert not list(voice.speech_chunks(citation))
assert list(voice.speech_chunks('See [the guide](https://example.org/a_(b)).'))==['See the guide.']
assert list(voice.speech_chunks('تمام [1] https://example.org/?utm_source=a'))==['تمام']
assert list(voice.speech_chunks('Version 1.23 costs 4.50.'))==['Version 1.23 costs 4.50.']

def sheet_followup():
    commands=voice.queue.SimpleQueue()
    commands.put({'language':'en','continuous':True,'interruptions':True})
    commands.put({'say':'The sheet opened.','followUp':True})
    a=np.pad(synth('Open Google.'),(2560,2560*20))
    capture=MagicMock(muted=False)
    capture.read.side_effect=[*((a[i:i+2560]*32767).astype('<i2').tobytes() for i in range(0,len(a)-2559,2560)),Finish()]
    heard=[]
    def record(state,**fields):
        if state=='command':heard.append(fields)
    player=MagicMock(error=None)
    player.done.is_set.return_value=True
    player.clean.side_effect=lambda x:x
    with patch.object(voice,'Capture',return_value=capture),patch.object(voice,'setup',return_value=model), \
         patch.object(voice,'english_model',return_value=model),patch.object(voice,'Speaker',return_value=speaker), \
         patch.object(voice,'Playback',return_value=player),patch.object(voice,'emit',side_effect=record), \
         patch.object(voice.threading,'Thread'),patch.object(voice.queue,'SimpleQueue',return_value=commands):
        try:voice.run()
        except Finish:pass
    assert len(heard)==1 and 'open google' in heard[0]['text'].lower() and heard[0]['pcm']
sheet_followup()
print('Spoken citations filtered and immediate follow-up after a simulated sheet reply recognized.')

import subprocess, sys
arabic_check = '''
import importlib.util, os
spec=importlib.util.spec_from_file_location('voice_ar_check',os.environ['VOICE_AR_PATH'])
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
text=("جملة قصيرة من روبن. "*30).strip()
chunks=m.chunk_text(text,80)
assert len(chunks)>1 and all(len(c)<=80 for c in chunks),chunks
assert m.chunk_text("   ")==[]
assert m.chunk_text("كلمة "*80,40) and all(len(c)<=40 for c in m.chunk_text("كلمة "*80,40))
m.cache_put('Yasmin','hi',b'abc')
assert m.cache_get('Yasmin','hi')==b'abc'
m.CACHE.clear()
for i in range(20):m.cache_put('Yasmin',str(i),b'x'*10000)
assert len(m.CACHE)<=m.CACHE_ITEMS and sum(len(v) for v in m.CACHE.values())<=m.CACHE_BYTES
'''
check=subprocess.run([sys.executable,'-I','-B','-c',arabic_check],
                     env=dict(os.environ,VOICE_AR_PATH=str(Path(__file__).resolve().parents[1]/'desktop/electron/voice_ar.py')),
                     capture_output=True,text=True,timeout=30)
assert check.returncode==0,check.stderr
print('Arabic voice chunks long replies and keeps its audio cache bounded.')
