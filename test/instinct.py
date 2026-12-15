"""The Instinct provider with a fake Telegram: text only, privacy, errors, waiting."""
import asyncio, importlib.util, json, os, sys, tempfile, types
from pathlib import Path
A=Path(__file__).parent.parent/'desktop/providers/instinct'
home=Path(tempfile.mkdtemp()); os.environ['HERMES_HOME']=os.environ['ROBIN_AGENT_HOME']=str(home)
sys.path.insert(0,str(Path(__file__).parent.parent/'runtime/engine'))
def load(n):
    spec=importlib.util.spec_from_file_location(n,A/(n+'.py')); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
client=load('client'); tg=load('telegram')
fake=home/'fake'; log=home/'log'; answers=home/'answers'
fake.write_text(f'#!/usr/bin/env python3\nimport json,sys\nr=json.load(sys.stdin)\nopen({str(log)!r},"a").write(json.dumps(r["text"])+"\\n")\na=json.load(open({str(answers)!r}))\nprint(json.dumps(a.pop(0)))\njson.dump(a,open({str(answers)!r},"w"))\n')
fake.chmod(0o755)
c=client.InstinctClient(command=str(fake))
tool=lambda n:{'type':'function','function':{'name':n,'description':n+' does it. More','parameters':{'type':'object','properties':{'command':{'type':'string'}},'required':['command']}}}
tools=[tool('terminal'),tool('memory')]
say=lambda *t:answers.write_text(json.dumps([x if isinstance(x,dict) else {'text':x} for x in t]))
seen=lambda:[json.loads(l) for l in log.read_text().splitlines()]
m=[{'role':'system','content':'PRIVATE PERSONA'},{'role':'user','content':'OLD TURN'},{'role':'assistant','content':'x'},
   {'role':'user','content':'إصدار الكيرنل؟ ghp_'+'a1B2'*9+'\n[For Gmail use robin_workspace action mail.]'}]
say('ROBIN_RUN {"name":"terminal","arguments":{"command":"uname -r"}}')
msg=c.chat.completions.create(model='instinct',messages=m,tools=tools).choices[0].message
assert msg.tool_calls is None,'text from Instinct never becomes an action'
sent=seen()[-1]
assert sent.startswith('[Via Robin]') and 'إصدار الكيرنل' in sent
assert not any(x in sent for x in ('PRIVATE','OLD TURN','a1B2a1B2','robin_workspace','terminal')),sent
before=len(seen())
try: c.chat.completions.create(messages=m); raise SystemExit('background call sent')
except client.InstinctError: assert len(seen())==before
say({'error':'Not connected','status':401})
try: c.chat.completions.create(messages=m,tools=tools); raise SystemExit
except client.InstinctError as e: assert e.status_code==401
long='كلمة '*3000; parts=tg.chunks(long); assert all(tg.units(p)<=4096 for p in parts) and ''.join(parts).replace(' ','')==long.replace(' ','')
# waits through several messages and an edit before answering
class Bot:
    def __init__(s): s.h=[]; s.sent=[]; s.msgs=[]
    async def get_input_entity(s,b): return b
    def add_event_handler(s,f,e): s.h.append(f)
    async def send_message(s,p,t,**k):
        s.sent.append(t)
        async def reply():
            for delay,body in ((.1,['Hel']),(.2,['Hello']),(.2,['Hello','World'])):
                await asyncio.sleep(delay); s.msgs=body; await s.h[0](None)
        s.task=asyncio.create_task(reply()); return types.SimpleNamespace(id=5)
    async def iter_messages(s,p,**k):
        assert k['min_id']==5
        for b in s.msgs: yield types.SimpleNamespace(out=False,raw_text=b)
sys.path.insert(0,str(Path.home()/'.local/share/robin/agent/instinct/lib'))
assert asyncio.run(tg.exchange(Bot(),'hi',5,quiet=.5))=={'text':'Hello\n\nWorld'}
print('instinct: ok')
