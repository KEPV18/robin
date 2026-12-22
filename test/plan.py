"""The plan checklist is required for requests with several parts, and never blocks forever."""
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
import robin_workspace as r

one = ['What is the battery level?', 'Open the newest email from Ollama', 'افتح الشيت', 'آخر إيميل جالي من مين وعايز إيه؟', 'Find and Seek, what is it?',
       'شوف من المنصة حالة التاسكات دي : 11111111-2222-4333-8444-555555555555 66666666-7777-4888-9999-aaaaaaaaaaaa', 'Good morning\n[Morning briefing. Do this and send that]']
many = ['شوف حالة دول ايه في المنصة وحدثهم في الشيت حسب حالتهم', 'Read the email and tell me what it says', 'لخص الملف وبعدين ابعته', '- check the sheet\n- send the report']
assert [m for m in one if r.several(m)] == [], [m for m in one if r.several(m)]
assert all(r.several(m) for m in many), [m for m in many if not r.several(m)]

assert r.begin('t1', many[0], 'api_server')['context'] and r.unplanned('terminal', 't1', 'a') and r.unplanned('robin_workspace', 't1', 'a')
assert not r.unplanned('todo_list', 't1', 'b') and not r.unplanned('terminal', 't1', 'c')
assert r.begin('t2', one[0], 'api_server') is None
assert [r.unplanned('terminal', 't2', str(i)) for i in range(7)] == [False] * 3 + [True, True, False, False]
assert r.begin('t3', many[0], 'cron') is None and not r.unplanned('terminal', 't3', 'a')
# An old sign-in failure in the conversation must not stop a new try; without one nothing is added.
old = [{'role': 'tool', 'content': '{"error": "Google sign-in has expired or was revoked. Do not retry"}'}]
assert r.begin('t4', one[0], 'api_server', conversation_history=old)['context'] == r.TRY_AGAIN
assert r.begin('t5', one[0], 'api_server', conversation_history=[{'role': 'user', 'content': 'hello'}, {'role': 'assistant', 'content': None}]) is None
for said in ("I can't see your screen right now, Boss.", 'Screen capture is refusing the current model, so no picture gets taken.', 'الموديل ده مش بيشوف الشاشة'):
    assert r.begin('t6', 'can you see my screen now?', 'api_server', conversation_history=[{'role': 'assistant', 'content': said}])['context'] == r.LOOK_AGAIN, said
assert r.begin('t7', one[0], 'api_server', conversation_history=[{'role': 'assistant', 'content': 'The sheet has 87 rows.'}]) is None
# The engine is not needed here: only its config reader is asked, and an empty one will do.
import sys, types
sys.modules['hermes_cli'] = types.ModuleType('hermes_cli')
sys.modules['hermes_cli.config'] = types.ModuleType('hermes_cli.config')
sys.modules['hermes_cli.config'].load_config = dict
for i, (text, kept) in enumerate({'Remember this for this chat: the count is 47.': True, 'افتكر للمحادثة دي بس إن العدد 47': True,
                                  'Remember what we agreed in this chat.': False, 'Remember that the client is off on Sunday.': False}.items()):
    r.begin(f'm{i}', text, 'api_server')
    blocked = (r.guard('memory', {}, turn_id=f'm{i}') or {}).get('message') == r.KEEP_HERE
    assert blocked is kept, text
print('Requests with several parts need a plan; single ones do not; the reminder stops after two.')
