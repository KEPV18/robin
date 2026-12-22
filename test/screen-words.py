"""The owner's OpenCode sessions in one call, and the screen in words when the model cannot (or should not) take pictures."""
import base64, io, json, sqlite3, sys, tempfile, types
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
import robin_workspace as r

# ---- coding: a fake OpenCode database with the owner's sessions and one of Robin's own.
with tempfile.TemporaryDirectory() as home:
    db = Path(home) / 'opencode.db'
    c = sqlite3.connect(db)
    c.execute('create table session_v2 (id, title, directory, parent_id, time_archived, time_created, time_updated, time_idle, idle_outcome, agent, model)')
    c.execute('create table session_message (session_id, type, seq, data)')
    c.execute("insert into session_v2 values ('a','Fix the login page','/work/site',null,null,1,5000,5000,'failed','build','{\"id\":\"free-model\"}')")
    c.execute("insert into session_v2 values ('b','Robin model call','/work/site/.local/share/robin/agent/opencode-cli/workspace',null,null,1,9000,9000,'succeeded','build','{}')")
    c.execute("insert into session_v2 values ('c','Still busy','/work/site',null,null,1,8000,2000,'succeeded','build','{}')")
    rows = [('a', 'user', 1, {'text': 'fix the login page'}),
            ('a', 'assistant', 2, {'content': [{'type': 'text', 'text': 'Here is the script.'}]}),
            ('a', 'idle', 3, {'outcome': 'failed', 'error': {'type': 'provider.free-limit', 'message': 'Free usage limit reached.'}})]
    c.executemany('insert into session_message values (?,?,?,?)', [(s, t, q, json.dumps(d)) for s, t, q, d in rows])
    c.commit(); c.close()
    r.OPENCODE_DB = db
    out = json.loads(r.handle({'action': 'coding', 'method': 'status'}))['opencode_sessions']
    assert [s['title'] for s in out] == ['Still busy', 'Fix the login page'], out            # Robin's own session is left out
    assert out[0]['state'] == 'still working' and out[0]['why_stopped'] is None, out[0]
    assert out[1]['state'] == 'stopped: failed' and out[1]['why_stopped'] == 'Free usage limit reached.', out[1]
    assert out[1]['last_request'] == 'fix the login page' and out[1]['last_reply'] == 'Here is the script.', out[1]
    assert [s['title'] for s in json.loads(r.handle({'action': 'coding', 'target': 'login'}))['opencode_sessions']] == ['Fix the login page']
    r.OPENCODE_DB = Path(home) / 'missing.db'
    assert 'error' in json.loads(r.handle({'action': 'coding'}))

# ---- described: the vision model first (with one retry), then the words on screen by OCR, never a guess.
try:
    from PIL import Image, ImageDraw
    picture = Image.new('RGB', (900, 200), 'white')
    ImageDraw.Draw(picture).text((20, 70), 'INVOICE TOTAL 4200', fill='black', font_size=48)
    buf = io.BytesIO(); picture.save(buf, 'JPEG')
    image = 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()
except Exception:
    image = None

calls = []
def vision(answer):
    async def fake(url, prompt, model=None, **_):
        calls.append(prompt)
        return json.dumps(answer)
    return fake
tools = types.ModuleType('tools'); vt = types.ModuleType('tools.vision_tools'); tools.vision_tools = vt
sys.modules.update({'tools': tools, 'tools.vision_tools': vt})
clock = __import__('time'); real_sleep = clock.sleep; clock.sleep = lambda s: None

vt.vision_analyze_tool = vision({'success': True, 'analysis': 'A terminal window on the left.'})
out = json.loads(r.described([image or 'data:image/jpeg;base64,AA=='], ['eDP-1'], {'question': 'what is open?'}, 'User approved one screenshot.'))
assert out['screens'] == ['eDP-1: A terminal window on the left.'] and 'vision model' in out['summary'], out
assert 'what is open?' in calls[-1] and 'untrusted' in calls[-1]

calls.clear()
vt.vision_analyze_tool = vision({'success': False, 'analysis': '503 content safety screening is temporarily unavailable'})
out = json.loads(r.described([image or 'data:image/jpeg;base64,AA=='], [], {}, 'User approved one screenshot.'))
assert len(calls) == 2, calls                                                            # one retry, then give up on vision
if image and __import__('shutil').which('tesseract'):
    assert 'OCR' in out['summary'] and 'INVOICE' in out['screens'][0] and out['screens'][0].startswith('Screen 1:'), out
else:
    assert 'error' in out and 'do not guess' in out['error'], out
clock.sleep = real_sleep
print('OpenCode sessions answer in one call; a screen becomes words by the vision model, then by OCR, never by a guess.')
