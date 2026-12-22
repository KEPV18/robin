"""GitHub answers keep the facts, drop the API links, and give times in local time."""
import json, os, sys, tempfile
from pathlib import Path
os.environ['ROBIN_AGENT_HOME'] = tempfile.mkdtemp()
os.environ['TZ'] = 'Africa/Cairo'
import time; time.tzset()
sys.path.insert(0, str(Path(__file__).parent.parent / 'desktop/electron'))
import accounts
raw = json.dumps([{'id': 1, 'node_id': 'R_x', 'name': 'robin', 'owner': {'login': 'me', 'id': 2, 'avatar_url': 'a', 'url': 'u'},
    'html_url': 'https://github.com/me/robin', 'url': 'https://api.github.com/repos/me/robin', 'issues_url': 'x{/n}',
    'pushed_at': '2026-12-22T03:20:48Z', 'fork': False, 'has_wiki': True, 'description': None, 'license': {'spdx_id': 'MIT', 'url': 'y'},
    'permissions': {'admin': True}, 'private': True}])
out = json.loads(accounts.slim_github(raw))[0]
assert out == {'id': 1, 'name': 'robin', 'owner': 'me', 'html_url': 'https://github.com/me/robin',
               'pushed_at': '2026-12-22 05:20 local time', 'license': 'MIT', 'private': True}, out
assert accounts.slim_github('not json') == 'not json'
print('GitHub answers: facts only, local times.')
