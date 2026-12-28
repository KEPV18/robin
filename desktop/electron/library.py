"""Index only user-selected folders. Every filename, passage and vector is encrypted at rest."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import unicodedata

sys.path.insert(0, str(Path(__file__).resolve().parent))
import documents
import local_models
import private_store

MAX_PARTS = 5500
SKIP = re.compile(r'password|credential|private[_ -]?key|secret|oauth|api[_ -]?key|token\.|wallet|id_rsa|cookies\.|login data|recovery code', re.I)
SUPPORTED = ('.txt', '.md', '.rst', '.xlsx', '.csv', '.tsv', '.docx', '.pptx', '.pdf')
NO_ACCESS = 0x2 | 0x4 | 0x400 | 0x1000 | 0x40000 | 0x400000
MODEL = 'minilm-l12-int8-1'


def words(text):
    normal = unicodedata.normalize('NFKD', text.casefold())
    return re.findall(r'[^\W_]+', ''.join(c for c in normal if not unicodedata.combining(c)), re.UNICODE)


def regular(path, directory=False):
    meta = path.lstat()
    if (not (stat.S_ISDIR if directory else stat.S_ISREG)(meta.st_mode)
            or getattr(meta, 'st_file_attributes', 0) & NO_ACCESS
            or (not directory and (meta.st_nlink != 1 or not 0 < meta.st_size <= documents.MAX_BYTES))):
        raise ValueError('Unsupported file, link or offline item.')
    return meta


def approved(folder, relative, read=False):
    """Never follow a new symlink, junction, hard link or changed target from an old search hit."""
    part = Path(relative)
    if (not part.parts or part.is_absolute() or part.drive or part.root or ':' in relative or
            part.suffix.lower() not in SUPPORTED or any(p.startswith(('.', '~', '$')) or SKIP.search(p) for p in part.parts)):
        raise ValueError('Unsupported library path.')
    regular(folder, True)
    if folder.resolve(strict=True) != folder:
        raise ValueError('This location changed.')
    current = folder
    for piece in part.parts[:-1]:
        current /= piece
        regular(current, True)
    full = folder / part
    meta = regular(full)
    if full.resolve(strict=True) != full:
        raise ValueError('File moved outside the approved folder.')
    stamp = [meta.st_dev, meta.st_ino, meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns]
    if not read:
        return stamp
    with full.open('rb') as inp:
        actual = os.fstat(inp.fileno())
        if (not os.path.samestat(meta, actual) or actual.st_nlink != 1 or not stat.S_ISREG(actual.st_mode)
                or full.resolve(strict=True) != full):
            raise ValueError('File changed. Refresh the library.')
        data = inp.read(documents.MAX_BYTES + 1)
    if len(data) != meta.st_size or approved(folder, relative) != stamp:
        raise ValueError('File changed while reading.')
    return stamp, data


class Encoder:
    def __init__(self, models):
        import onnxruntime as ort
        from tokenizers import Tokenizer
        root = local_models.ensure(models, 'search')
        self.tokens = Tokenizer.from_file(str(root/'tokenizer.json'))
        self.tokens.enable_padding(pad_id=1, pad_token='<pad>')
        self.tokens.enable_truncation(max_length=128)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 3
        opts.inter_op_num_threads = 1
        opts.add_session_config_entry('session.intra_op.allow_spinning', '0')
        self.session = ort.InferenceSession(str(root/'model_quantized.onnx'), opts, providers=['CPUExecutionProvider'])

    def encode(self, lines):
        import numpy as np
        encoded = self.tokens.encode_batch(lines)
        ids = np.array([v.ids for v in encoded], dtype='int64')
        mask = np.array([v.attention_mask for v in encoded], dtype='int64')
        hidden = self.session.run(None, {'input_ids': ids, 'attention_mask': mask, 'token_type_ids': np.zeros_like(ids)})[0]
        pooled = (hidden*mask[:, :, None].astype('f')).sum(axis=1)
        return pooled / np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-8)


class Library:
    def __init__(self, data, entry):
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        self.folder = Path(entry['path'])
        self.id = entry['id']
        if not re.fullmatch(r'[a-f0-9-]{36}', self.id):
            raise ValueError('Invalid library identifier.')
        self.data = data
        self.store = data/'library'/self.id
        self.store.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.semantic = entry.get('semantic') is True
        keyfile = self.store/'library.key'
        if not keyfile.exists():
            private_store.write(keyfile, base64.b64encode(os.urandom(64)).decode('ascii'))
        key = base64.b64decode(private_store.unpack(keyfile.read_text(encoding='utf8'), keyfile.name), validate=True)
        self.cipher = AESGCM(key[:32])
        self.key = key[32:]
        self.db = sqlite3.connect(self.store/'private.sqlite', timeout=5)
        self.db.execute('PRAGMA trusted_schema=OFF')
        self.db.execute('PRAGMA temp_store=MEMORY')
        self.db.execute('CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, value BLOB NOT NULL)')
        self.db.commit()

    def unpack(self, ref, blob):
        return json.loads(self.cipher.decrypt(blob[:12], blob[12:], (self.id+ref).encode()))

    def store_file(self, ref, obj):
        nonce = os.urandom(12)
        record = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf8')
        sealed = nonce + self.cipher.encrypt(nonce, record, (self.id+ref).encode())
        self.db.execute('INSERT OR REPLACE INTO entries VALUES(?,?)', (ref, sealed))

    def refresh(self, scan, get_encoder):
        old = {k for k, in self.db.execute('SELECT id FROM entries')}
        count = total = reused = 0
        failed = scan['skipped']
        limited = scan['limited']
        version = MODEL if self.semantic else 'text-1'
        with self.db:
            for relative in scan['files']:
                if total >= MAX_PARTS:
                    limited = True
                    break
                ref = hmac.digest(self.key, relative.encode(), 'sha256').hex()
                try:
                    stamp = approved(self.folder, relative)
                    if ref in old:
                        blob = self.db.execute('SELECT value FROM entries WHERE id=?', (ref,)).fetchone()[0]
                        record = self.unpack(ref, blob)
                        if stamp == record['stamp'] and record.get('version') == version:
                            old.remove(ref)
                            count += 1
                            total += len(record['parts'])
                            reused += 1
                            continue
                    stamp, data = approved(self.folder, relative, True)
                    parts = documents.chunks(Path(relative).suffix.lower(), data)
                    if not parts:
                        raise ValueError('No readable text.')
                except (ImportError, MemoryError):
                    raise
                except Exception:
                    failed += 1
                    continue
                obj = dict(name=relative, stamp=stamp, parts=parts, version=version)
                if self.semantic:
                    encoder = get_encoder()
                    vectors = []
                    for i in range(0,len(parts),8):
                        batch = encoder.encode([part[1] for part in parts[i:i+8]])
                        vectors.append(batch.astype('<f2').tobytes())
                    obj['vectors'] = base64.b64encode(b''.join(vectors)).decode('ascii')
                self.store_file(ref, obj)
                old.discard(ref)
                total += len(parts)
                count += 1
            self.db.executemany('DELETE FROM entries WHERE id=?', ((ref,) for ref in old))
        return dict(files=count, passages=total, unchanged=reused, skipped=failed, limited=limited,
                    removed=len(old), semantic=self.semantic)

    def search(self, text, vector=None):
        terms = set(words(text))
        if not terms:
            return []
        hits = []
        for ref, blob in self.db.execute('SELECT id,value FROM entries'):
            record = self.unpack(ref, blob)
            try:
                if approved(self.folder, record['name']) != record['stamp']:
                    continue
            except (OSError, ValueError):
                continue
            scores = None
            if vector is not None and self.semantic and 'vectors' in record:
                import numpy as np
                matrix = np.frombuffer(base64.b64decode(record['vectors']), '<f2').reshape(-1, 384)
                scores = matrix.astype('f') @ vector
            filename = set(words(record['name']))
            matches = []
            for i, (label, body) in enumerate(record['parts']):
                tokens = set(words(body))
                literal = len(terms & tokens) / len(terms)
                title = len(terms & filename) / len(terms)
                similarity = float(scores[i]) if scores is not None else 0
                if not (literal or title or similarity >= .43):
                    continue
                score = .68*similarity + .42*literal + .33*title + (.18 if text.casefold() in body.casefold() else 0)
                matches.append(dict(root=self.id, ref=ref, name=record['name'], location=label,
                                    excerpt=body, score=round(score, 4), semantic=scores is not None))
            hits.extend(sorted(matches,key=lambda hit:-hit['score'])[:2])
        return sorted(hits,key=lambda hit:-hit['score'])[:12]

    def current(self, ref, watch=False):
        row = self.db.execute('SELECT value FROM entries WHERE id=?', (ref,)).fetchone()
        if not row:
            raise ValueError('File no longer indexed.')
        record = self.unpack(ref, row[0])
        stamp, data = approved(self.folder, record['name'], True)
        if not watch and stamp != record['stamp']:
            raise ValueError('File changed. Refresh the folder.')
        return record['name'], data


def scan_folder(folder, data):
    result = subprocess.run([str(private_store.TOOL), '--scan'],
        input=json.dumps(dict(root=str(folder), exclude=[str(data),str(Path(__file__).resolve().parents[2])])).encode(),
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=45, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if result.returncode or len(result.stdout)>1600000:
        raise ValueError('Choose a local folder outside Robin data.')
    return json.loads(result.stdout)


def run(data, request):
    action = request['action']
    if action == 'create':
        return documents.write_new(request['destination'], request['payload'])
    if action == 'verify':
        file = Path(request['destination'])
        regular(file)
        with file.open('rb') as inp:
            return dict(verified=hashlib.file_digest(inp, 'sha256').hexdigest()==request['sha256'])
    encoder = None
    def model():
        nonlocal encoder
        if not encoder:
            encoder = Encoder(data/'models')
        return encoder
    combined, vector = [], None
    query = str(request.get('query','')).strip()[:250]
    if action=='search' and len(query)<2:
        raise ValueError('Enter at least two characters.')
    for entry in request.get('roots', []):
        index = Library(data, entry)
        try:
            if action=='refresh':
                return index.refresh(scan_folder(index.folder, data), model)
            if action=='search':
                if index.semantic and vector is None:
                    vector = model().encode([query])[0]
                combined.extend(index.search(query, vector))
            elif action in ('compare', 'reveal', 'watch'):
                name, raw = index.current(request['ref'], watch=action=='watch')
                if action=='reveal':
                    return dict(file=str(index.folder / name))
                comparison = documents.compare(Path(name).suffix.lower(),raw,request.get('sheet',''),request['column'])
                return dict(name=name, **comparison)
            else:
                raise ValueError('Unknown library operation.')
        finally:
            index.db.close()
    if action=='search':
        return dict(matches=sorted(combined, key=lambda hit:-hit['score'])[:12])
    raise ValueError('Select an approved folder.')


if __name__=='__main__':
    try:
        command=json.loads(sys.stdin.buffer.readline(2_000_000))
        result=run(Path(os.environ['ROBIN_DATA']),command)
    except FileExistsError:
        result=dict(error='This file already exists. Choose a new name.')
    except (ValueError, RuntimeError) as exc:
        result=dict(error=str(exc)[:220] or 'Verification failed. Refresh this folder.')
    except Exception:
        result=dict(error='The document could not be processed. Check access and refresh the folder.')
    print(json.dumps(result, ensure_ascii=True))
