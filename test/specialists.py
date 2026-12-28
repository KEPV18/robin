"""Exercise the packaged Hermes/OpenAI adapters with synthetic reviews. No external model requests."""
from pathlib import Path
import os
import sys
import tempfile
import json
import threading
import time
from unittest.mock import patch
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler

app=Path(os.getenv('ROBIN_TEST_APP',Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(app/'desktop/electron'))
import specialists as team

requests=[]
active=peak=0
lock=threading.Lock()
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_POST(self):
        global active,peak
        assert self.path=='/v1/chat/completions'
        assert self.headers['Authorization']=='Bearer synthetic-token'
        payload=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        assert payload['model']=='test-model' and not payload.get('tools')
        assert 'synthetic-token' not in str(payload)
        with lock:
            active+=1
            peak=max(active,peak)
            requests.append(payload)
        time.sleep(.12)
        with lock:
            active-=1
        system,prompt=payload['messages']
        assert system['role']=='system' and prompt['role']=='user'
        data=json.loads(prompt['content'])
        assert data['evidence']=={'1':'Jan 40','2':'Feb 55'}
        assert data['objective']=='Check the change'
        if 'reviews' in data:
            assert len(data['reviews'])==4
            text='The increase was 15 [1] [2].'
        else:
            text='Check the figures [1] [999].'
        body=json.dumps(dict(id='test',model='test-model',object='chat.completion',created=1,
            choices=[{'index':0,'message':{'role':'assistant','content':text},'finish_reason':'stop'}])).encode()
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

with tempfile.TemporaryDirectory() as home,patch.dict(os.environ,{'HERMES_HOME':home}),ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    route={'provider':'custom','base':f'http://127.0.0.1:{server.server_port}/v1','key':'synthetic-token','model':'test-model'}
    request={'objective':'Check the change','roles':list(team.ROLES),'route':route,'sources':['Jan 40','Feb 55']}
    try:
        # Initialise imports once on the main thread.
        team.client(route).close()
        result=team.review(request)
        assert result['complete'] and len(result['reviews'])==4,result
        assert result['summary']=='The increase was 15 [1] [2].'
        assert peak==2 and len(requests)==5,(peak,len(requests))
        assert all('[source unavailable]' in answer for answer in result['reviews'].values())
        assert 'synthetic-token' not in str(result)
        assert team.clean('<think>private</think>Daily check',1)=='Daily check'
        try:team.clean('<tool_call>foo</tool_call>',2)
        except ValueError:pass
        else:raise AssertionError('Rejected tool block required.')
        for invalid in ([],['engineering','engineering'],['not-a-role']):
            try:team.review({**request,'roles':invalid})
            except ValueError:pass
            else:raise AssertionError('Rejected role list required.')
        for provider in ('opencode-cli','codex-cli'):
            model=team.client({'provider':provider})
            assert callable(model.chat.completions.create)
            model.close()
    finally:
        server.shutdown()
print('Four specialists, two simultaneous calls, one summary, isolated evidence and no tools passed.')
