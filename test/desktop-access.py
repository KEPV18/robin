"""Run against the installed engine with a synthetic screen and isolated conversation history."""
from pathlib import Path
import json,sqlite3,sys,os,tempfile,io
from unittest.mock import MagicMock,patch
project=Path(__file__).resolve().parents[1]
runtime=Path.home()/'.local/opt/robin-agent/runtime'
sys.path[:0]=[str(project/'desktop/electron'),str(runtime/'engine')]
from history import history

with tempfile.TemporaryDirectory() as temp:
    path=Path(temp)
    with sqlite3.connect(path/'state.db') as db:
        db.execute('create table messages(id integer primary key, session_id text,role text,content text,timestamp real)')
        db.executemany('insert into messages(session_id,role,content,timestamp) values(?,?,?,?)',[
            ('robin-first','user','Hello\n\n[English Coach for this turn only.]',1),
            ('robin-first','tool','private tool preview',2),
            ('robin-first','assistant','Hello!',3),
            ('robin-second','user','Another session',4),
            ('another-app','user','other',5)])
    assert [i['id'] for i in history(path,{})]==['second','first']
    assert [i['text'] for i in history(path,{'id':'first'})]==['Hello','Hello!']
    (path/'local-turns.jsonl').write_text(json.dumps(dict(id='first',prompt='Thanks',reply='Welcome',at=6000))+'\n')
    assert [i['id'] for i in history(path,{})]==['first','second']
    assert [i['text'] for i in history(path,{'id':'first'})]==['Hello','Hello!','Thanks','Welcome']
    assert len(history(path,{'id':'second'}))==1
os.environ['HERMES_HOME']=str(Path.home()/'.local/share/robin/agent')
import hermes_bootstrap
from hermes_cli.plugins import discover_plugins
from tools.registry import registry
discover_plugins()
client=MagicMock()
client.__enter__.return_value=client
with patch('socket.socket',return_value=client),patch('tools.vision_tools._should_use_native_vision_fast_path',return_value=True):
    client.makefile.return_value=io.BytesIO(b'{"image":"data:image/jpeg;base64,YWJj"}\n')
    result=registry.dispatch('robin_workspace',{'action':'screen','target':'test'})
    assert isinstance(result,dict) and result.get('_multimodal') is True,type(result)
    client.makefile.return_value=io.BytesIO(b'{"error":"Denied"}\n')
    result=registry.dispatch('robin_workspace',{'action':'screen','target':'test'})
    assert json.loads(result)['error']=='Denied'
print('Sessions isolated, tool history filtered, screenshot routed through real tool registry and denial honored.')
