"""GitHub, Gmail and Docs answers keep what a person reads, drop the machinery, and give times in local time."""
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
import base64
b = lambda t: base64.urlsafe_b64encode(t.encode()).decode().rstrip('=')
msg = {'id': 'm1', 'threadId': 't1', 'labelIds': ['INBOX'], 'snippet': 'Hi', 'internalDate': '1797910000000', 'payload': {
    'mimeType': 'multipart/alternative', 'headers': [{'name': 'Received', 'value': 'by x' * 200}, {'name': 'DKIM-Signature', 'value': 'v=1' * 300},
        {'name': 'From', 'value': 'Dana <dana@example.com>'}, {'name': 'Subject', 'value': 'Frames'}, {'name': 'To', 'value': 'me@example.com'}],
    'parts': [{'mimeType': 'text/plain', 'body': {'data': b('The new frame list is attached.')}},
              {'mimeType': 'application/pdf', 'filename': 'frames.pdf', 'body': {}}]}}
out = accounts.slim_google('gmail', 'users.messages.get', {}, msg)
assert out['headers'] == {'from': 'Dana <dana@example.com>', 'to': 'me@example.com', 'subject': 'Frames'}, out
assert out['text'] == 'The new frame list is attached.' and out['attachments'] == ['frames.pdf'] and out['received'].endswith('local time'), out
assert len(json.dumps(out)) < len(json.dumps(msg)) / 4
assert accounts.slim_google('gmail', 'users.messages.get', {'format': 'metadata'}, msg) is msg, 'an explicit format is left alone'
assert accounts.slim_google('gmail', 'users.messages.get', {'fields': 'id'}, msg) is msg, 'explicit fields are left alone'
doc = {'documentId': 'd1', 'title': 'Plan', 'body': {'content': [{'endIndex': 1},
    {'paragraph': {'elements': [{'textRun': {'content': 'Goals\n', 'textStyle': {'bold': True}}}]}, 'endIndex': 7},
    {'table': {'tableRows': [{'tableCells': [{'content': [{'paragraph': {'elements': [{'textRun': {'content': 'A\n'}}]}}]},
                                             {'content': [{'paragraph': {'elements': [{'textRun': {'content': 'B\n'}}]}}]}]}]}, 'endIndex': 20}]}}
assert accounts.slim_google('docs', 'documents.get', {}, doc) == {'documentId': 'd1', 'title': 'Plan', 'endIndex': 20, 'text': 'Goals\nA | B\n'}
print('GitHub, Gmail and Docs answers: what a person reads, local times.')
