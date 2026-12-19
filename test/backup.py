"""Drive backup: what goes in the zip, what never does, and how old copies are trimmed. Fake Drive."""
import io, json, sys, tempfile, zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent.parent / 'desktop/electron'))
import backup

data = Path(tempfile.mkdtemp()); agent = data / 'agent'
(agent / 'memories').mkdir(parents=True); (agent / 'skills/email').mkdir(parents=True); (agent / 'cron').mkdir()
(data / 'memory.json').write_text('{"facts":[]}')
(data / 'dictionary.json').write_text('{}')
(data / 'phone.json').write_text('{"key":"secret"}')
(agent / 'SOUL.md').write_text('# Robin')
(agent / 'auth.json').write_text('{"token":"secret"}')
(agent / '.env').write_text('KEY=secret')
(agent / 'providers.json').write_text('{"custom":{"key":"secret"}}')
(agent / 'memories/USER.md').write_text('likes tea')
(agent / 'memories/USER.md.lock').write_text('')
(agent / 'skills/email/SKILL.md').write_text('triage')
(agent / 'skills/email/connections').mkdir(); (agent / 'skills/email/connections/x.json').write_text('secret')
(agent / 'cron/jobs.json').write_text('[]')
(agent / 'cron/executions.db').write_text('x')

blob, count = backup.build(data, agent)
archive = zipfile.ZipFile(io.BytesIO(blob))
names = sorted(archive.namelist())
assert names == ['ROBIN-BACKUP.txt', 'agent/SOUL.md', 'agent/cron/jobs.json', 'agent/memories/USER.md',
                 'agent/skills/email/SKILL.md', 'data/dictionary.json', 'data/memory.json'], names
assert count == 6
assert b'secret' not in b''.join(archive.read(n) for n in names)


class Call:
    def __init__(self, value): self.value = value
    def execute(self): return self.value


class Drive:
    def __init__(self, copies):
        self.files = {'old%d' % i: {} for i in range(copies)}
        self.folders = []; self.deleted = []; self.made = 0
    def list(self, q, **k):
        if 'vnd.google-apps.folder' in q:
            assert "appProperties has { key='robin' and value='backup' }" in q
            return Call({'files': [{'id': f} for f in self.folders]})
        assert "'folder' in parents" in q and k['orderBy'] == 'createdTime desc'
        newest = sorted((i for i in self.files if i.startswith('new')), reverse=True) + sorted(i for i in self.files if i.startswith('old'))
        return Call({'files': [{'id': i} for i in newest]})
    def create(self, body, media_body=None, fields=None):
        assert body['appProperties'] == {'robin': 'backup'}
        if media_body is None:
            self.folders.append('folder'); return Call({'id': 'folder'})
        assert body['parents'] == ['folder'] and media_body.mimetype() == 'application/zip'
        self.made += 1; self.files['new%d' % self.made] = body; return Call({'id': 'new%d' % self.made})
    def delete(self, fileId):
        self.deleted.append(fileId); self.files.pop(fileId); return Call({})


drive = Drive(12)
result = backup.run(drive, data, agent, now=1766140000)
assert drive.folders == ['folder'] and drive.made == 1
assert len(drive.deleted) == 3 and len(drive.files) == 10 and 'new1' in drive.files, drive.deleted
assert result['files'] == 6 and result['kept'] == 10 and result['name'].startswith('robin-'), result
state = json.loads((data / 'backup-state.json').read_text())
assert state['at'] == 1766140000 and state['files'] == 6

# The folder is found again, not made twice, and the newest copy is never the one removed.
backup.run(drive, data, agent)
assert drive.folders == ['folder'] and len(drive.files) == 10 and 'new2' in drive.files
small = Drive(2); backup.run(small, data, agent)
assert small.deleted == [] and len(small.files) == 3
print('backup: ok')
