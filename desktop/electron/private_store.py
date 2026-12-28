"""Current-user secrets. Windows uses the same local Rust DPAPI adapter as Electron."""
import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

MARKER = 'ROBIN-DPAPI-1:'
TOOL = Path(__file__).resolve().parents[2] / 'runtime/robin-access.exe'


def pipe(value, decrypt=False):
    if not TOOL.is_file():
        raise RuntimeError('The Windows protection helper is missing. Repair Robin.')
    for attempt in range(2):
        proc = subprocess.run([str(TOOL), '--unprotect' if decrypt else '--protect'],
                              input=value, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              creationflags=subprocess.CREATE_NO_WINDOW, timeout=10)
        if not proc.returncode and proc.stdout:
            return proc.stdout
        # A Windows process can fail to initialise under load. No plaintext fallback.
        if attempt or proc.returncode == 1:
            raise RuntimeError(f'Cannot access protected data in this Windows account (helper exit {proc.returncode}).')
        time.sleep(0.2)


def pack(value, purpose):
    if sys.platform != 'win32':
        return value
    data = json.dumps([purpose, value], ensure_ascii=False).encode('utf8')
    return MARKER + base64.b64encode(pipe(data)).decode('ascii') + '\n'


def unpack(raw, purpose):
    if not raw.startswith(MARKER):
        return raw
    if sys.platform != 'win32':
        raise RuntimeError('Use the original Windows account.')
    label, value = json.loads(pipe(base64.b64decode(raw[len(MARKER):].strip(), validate=True), True))
    if label != purpose or not isinstance(value, str):
        raise ValueError('Wrong protected data type')
    return value


def write(file, text):
    encoded = pack(text, file.name)
    fd, temp = tempfile.mkstemp(dir=file.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf8', newline='\n') as out:
            out.write(encoded)
        os.replace(temp, file)
    finally:
        Path(temp).unlink(missing_ok=True)
