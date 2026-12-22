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
# A model that takes pictures (the live one may be NVIDIA, whose screenshots go in as words: test/screen-words.py).
with patch('socket.socket',return_value=client),patch('tools.vision_tools._should_use_native_vision_fast_path',return_value=True),\
     patch('hermes_cli.config.load_config',return_value={'model':{'provider':'openrouter'}}):
    client.makefile.return_value=io.BytesIO(b'{"image":"data:image/jpeg;base64,YWJj"}\n')
    result=registry.dispatch('robin_workspace',{'action':'screen','target':'test'})
    assert isinstance(result,dict) and result.get('_multimodal') is True,type(result)
    client.makefile.return_value=io.BytesIO(json.dumps({
        'images':['data:image/jpeg;base64,YWJj','data:image/jpeg;base64,ZGVm'],
        'labels':['eDP-1 · 2048×1280 at 0,0','HDMI-A-1 · 1920×1080 at 2048,0']}).encode()+b'\n')
    result=registry.dispatch('robin_workspace',{'action':'screen','target':'test'})
    assert isinstance(result,dict) and result.get('_multimodal') is True,type(result)
    urls=[part['image_url']['url'] for part in result['content'] if part.get('type')=='image_url']
    texts=[part['text'] for part in result['content'] if part.get('type')=='text']
    assert urls==['data:image/jpeg;base64,YWJj','data:image/jpeg;base64,ZGVm'],urls
    assert any('eDP-1' in t for t in texts) and any('HDMI-A-1' in t for t in texts),texts
    client.makefile.return_value=io.BytesIO(b'{"images":["not-an-image"],"labels":["bad"]}\n')
    result=json.loads(registry.dispatch('robin_workspace',{'action':'screen','target':'test'}))
    assert 'Unexpected screen format' in result['error'],result
    client.makefile.return_value=io.BytesIO(json.dumps({
        'ok':True,
        'images':['data:image/jpeg;base64,YWJj'],
        'labels':['HDMI-A-1 · 1920×1080 at 2048,0'],
        'note':'Dive observation of the owner\'s real selected screen.',
        'text_summary':'Dive observed 1 screen.',
        'details':{'selectedScreens':[{'name':'HDMI-A-1','width':1920,'height':1080}],'companion':[{'screen':'HDMI-A-1','x':1400,'y':760}]}}).encode()+b'\n')
    result=registry.dispatch('robin_workspace',{'action':'dive','method':'observe','params':'{}'})
    assert isinstance(result,dict) and result.get('_multimodal') is True,type(result)
    assert result.get('text_summary')=='Dive observed 1 screen.',result
    urls=[part['image_url']['url'] for part in result['content'] if part.get('type')=='image_url']
    texts=[part['text'] for part in result['content'] if part.get('type')=='text']
    assert urls==['data:image/jpeg;base64,YWJj'],urls
    assert any('HDMI-A-1' in t for t in texts) and any('Dive context' in t and 'selectedScreens' in t for t in texts),texts
    client.makefile.return_value=io.BytesIO(b'{"error":"Dive mode is not active."}\n')
    result=json.loads(registry.dispatch('robin_workspace',{'action':'dive','method':'observe','params':'{}'}))
    assert result['error']=='Dive mode is not active.',result
    client.makefile.return_value=io.BytesIO(b'{"error":"Denied"}\n')
    result=registry.dispatch('robin_workspace',{'action':'screen','target':'test'})
    assert json.loads(result)['error']=='Denied'
print('Sessions isolated, tool history filtered, screenshot routed through real tool registry and denial honored.')

# Mutations only run in an isolated profile, with the bundled engine.
with tempfile.TemporaryDirectory() as temp:
    root=Path(temp)
    os.environ['HERMES_HOME']=temp
    from hermes_state import SessionDB
    db=SessionDB(root/'state.db')
    db.create_session('robin-first','api_server')
    db.append_message('robin-first','user','Original prompt',timestamp=1)
    db.create_session('other','api_server')
    db.append_message('other','user','Other app')
    db.close()
    local=root/'local-turns.jsonl'
    local.write_text(''.join(json.dumps(dict(id=k,prompt='Hello',reply=k,at=t))+'\n' for k,t in [('first',2000),('second',3000)]))
    def edit(action,key='empty',value=None):
        return history(root,dict(action=action,id=key,value=value),runtime)
    assert edit('restore')['active']=='second'
    assert edit('select','first')['last']=='first'
    assert edit('restore','second')['active']=='first'
    assert edit('rename','first','مشروعي')['title']=='مشروعي'
    assert edit('restore')['title']=='مشروعي'
    edit('pin','first',True)
    item=history(root,{})[0]
    assert item['title']=='مشروعي' and item['pinned']
    edit('pin','first',False)
    assert history(root,{})[0]['id']=='second'
    for key,value in [('first',False),('../other',True)]:
        try:
            edit('delete',key,value)
            raise AssertionError('Unexpected deletion')
        except ValueError:
            pass
    assert edit('delete','first',True)['active']=='second'
    assert not history(root,{'id':'first'})
    with sqlite3.connect(root/'state.db') as db:
        assert db.execute('select session_id from messages').fetchall()==[('other',)]
    fresh=edit('new')['active']
    assert edit('restore')['active']==fresh
    assert edit('delete','second',True)['active']==fresh
    assert not history(root,{})
print('Session restore, rename, pin, unpin, confirmed deletion and empty session persistence passed.')

with tempfile.TemporaryDirectory() as temp:
    root=Path(temp)
    os.environ['HERMES_HOME']=temp
    db=SessionDB(root/'state.db')
    db.create_session('robin-meter','api_server')
    db.update_token_counts('robin-meter',model='before',input_tokens=100,cache_read_tokens=70,output_tokens=12,reasoning_tokens=7,api_call_count=1)
    def meter(action,**kw):
        return history(root,dict(action=action,id='meter',**kw),runtime)
    before=meter('baseline')
    assert before['counts']['total']==182
    db.append_message('robin-meter','user','Check my calendar')
    db.append_message('robin-meter','tool','private data',tool_name='calendar')
    db.update_token_counts('robin-meter',model='after',input_tokens=30,output_tokens=14,cache_write_tokens=2,api_call_count=1)
    db.record_auxiliary_usage('robin-meter','vision',model='eyes',input_tokens=8)
    assert meter('record',baseline=before)['recorded']
    report=meter('usage')
    assert report['counts']['total']==228 and report['turns'][0]['counts']['total']==46
    assert sum(m['total'] for m in report['models'] if m['task'])==8
    assert report['tools']==[{'name':'calendar','calls':1}]
    assert 'private data' not in json.dumps(report)
    file=root/'usage-meter.json'
    assert file.stat().st_mode&0o777==0o600 and 'calendar' not in file.read_text()
    assert not meter('record',baseline=meter('baseline'))['recorded']
    db.close()
    meter('restore')
    meter('delete',value=True)
    assert not file.exists()
print('Per-session usage, measured request changes, tool counts, cache, auxiliary tasks and deletion passed.')
