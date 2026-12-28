"""Use the bundled Rust routines in-process, with the portable NumPy path as fallback."""
import ctypes as c
from pathlib import Path
import sys


def load():
    if sys.platform != 'win32':
        return None
    library = Path(__file__).resolve().parents[2] / 'runtime/robin_audio.dll'
    try:
        dll = c.CDLL(str(library))
        dll.robin_echo.argtypes = [c.c_void_p, c.c_size_t, c.c_void_p, c.c_size_t]
        dll.robin_clean.argtypes = [c.c_void_p, c.c_size_t]
        return dll
    except (OSError, AttributeError):
        return None


native = load()


def subtract(samples, reference):
    import numpy as np
    mic = np.array(samples, dtype='f', order='C', copy=True)
    ref = np.ascontiguousarray(reference, dtype='f')
    if mic.ndim != 1 or ref.ndim != 1:
        return None
    if native.robin_echo(mic.ctypes.data, mic.size, ref.ctypes.data, ref.size) < 0:
        return None
    return mic


def clean(samples):
    import numpy as np
    audio = np.array(samples, dtype='f', order='C', copy=True)
    if audio.ndim != 1 or native.robin_clean(audio.ctypes.data, audio.size) != 0:
        return None
    return audio
