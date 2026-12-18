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
print('Requests with several parts need a plan; single ones do not; the reminder stops after two.')
