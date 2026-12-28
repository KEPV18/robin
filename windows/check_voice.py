"""Check the app-local audio stack under the same isolation as the worker."""
import ctypes
from pathlib import Path
import sys


def bootstrap():
    # Portable Windows Python installations can pick up an old system MSVCP.
    # Resolve only the runtime installed into this venv. Leave System32 and PATH alone.
    folder = Path(sys.prefix)
    runtime = ('msvcp140', 'msvcp140_1', 'msvcp140_2', 'msvcp140_atomic_wait')
    loaded = [ctypes.WinDLL(str(folder/(name+'.dll'))) for name in runtime]
    assert all(loaded)
    prelude = ("import ctypes,sys; _robin_runtime=[__import__('ctypes').WinDLL("
               "__import__('sys').prefix + '\\\\' + name + '.dll') for name in " + repr(runtime) + "]\n")
    (folder/'Lib/site-packages/robin-runtime.pth').write_text(prelude, encoding='ascii')


def check():
    import cryptography
    import ctranslate2
    import espeakng_loader
    import numpy
    import onnxruntime
    import qrcode
    import sounddevice
    from faster_whisper.vad import get_vad_model
    from tokenizers import Tokenizer
    assert get_vad_model()
    assert onnxruntime.__version__ == '1.22.1'
    assert ctranslate2.get_supported_compute_types('cpu')
    assert Path(espeakng_loader.get_library_path()).is_file()
    assert all((cryptography, numpy, qrcode, sounddevice, Tokenizer))


if __name__ == '__main__':
    if sys.argv[1:] == ['--bootstrap']:
        bootstrap()
    else:
        check()
