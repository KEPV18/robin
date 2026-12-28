"""Fetch only pinned public weights. Resume interrupted transfers and never load a partial model."""
import hashlib
import json
from pathlib import Path
import sys
import time
from urllib.request import Request, urlopen

FILES = json.loads(Path(__file__).with_name('local-models.json').read_text(encoding='utf8'))
CHUNK = 8 * 1024 * 1024


def matches(file, spec):
    if not file.is_file() or file.stat().st_size != spec['size']:
        return False
    with file.open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest() == spec['sha256']


def fetch(dest, spec, report=None, opener=urlopen, wait=time.sleep):
    if matches(dest, spec):
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    partial = dest.with_name(dest.name + '.download')
    size = spec['size']
    if partial.exists() and partial.stat().st_size >= size and not matches(partial, spec):
        partial.unlink()
    failures = 0
    while True:
        at = partial.stat().st_size if partial.exists() else 0
        if at == size:
            break
        end = min(size, at + CHUNK) - 1
        try:
            req = Request(spec['url'], headers={'Range': f'bytes={at}-{end}', 'Accept-Encoding': 'identity'})
            with opener(req, timeout=120) as response:
                if response.status == 206:
                    if response.headers.get('Content-Range') != f'bytes {at}-{end}/{size}':
                        raise OSError('Wrong model fragment')
                elif response.status == 200:
                    # Some servers answer a range with the complete file.
                    at, end = 0, size - 1
                else:
                    raise OSError('Download interrupted')
                remaining = end - at + 1
                with partial.open('ab' if at else 'wb') as output:
                    while remaining:
                        block = response.read(min(remaining, 512 * 1024))
                        if not block:
                            raise OSError('Incomplete download')
                        output.write(block)
                        remaining -= len(block)
            failures = 0
            if report:
                report(dest.name, end + 1, size)
        except (OSError, TimeoutError) as error:
            failures += 1
            if failures >= 4:
                raise RuntimeError(f'Could not download {dest.name}. Reconnect and retry.') from error
            wait(2 ** failures)
    if not matches(partial, spec):
        partial.unlink(missing_ok=True)
        raise RuntimeError(f'Invalid checksum for {dest.name}. Please retry.')
    partial.replace(dest)


def ensure(models, pack, report=None):
    files = [(name, spec) for name, spec in FILES.items() if name.startswith(pack + '/')]
    if not files:
        raise ValueError('Unknown local model')
    folder = models / ('' if pack in ('search', 'kokoro') else 'desktop') / pack
    # Commit the main recogniser last, after its vocabulary and tokenizer.
    for name, spec in sorted(files, key=lambda item: item[0].endswith('model.bin')):
        fetch(folder / Path(name).name, spec, report)
    return folder


if __name__ == '__main__':
    ensure(Path(sys.argv[1]), sys.argv[2], lambda item, n, total: print(
        json.dumps(dict(item=item, downloaded=n, total=total)), flush=True))
