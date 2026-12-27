"""Where the hearing models run. The graphics card understands a sentence about ten times faster than the
processor, which jumped to 100 °C for each one. On battery, or without the card, the efficient cores do it."""
import ctypes
import os
from pathlib import Path


def plugged_in(power=Path('/sys/class/power_supply')):
    """True on mains power, and on computers without a battery."""
    battery = False
    for supply in power.glob('*') if power.is_dir() else ():
        try:
            kind = (supply/'type').read_text().strip()
            if kind == 'Mains' and (supply/'online').read_text().strip() == '1':
                return True
            battery |= kind == 'Battery' and not supply.name.startswith('hid')
        except OSError:
            pass
    return not battery


def card_libraries(data):
    """CUDA libraries that already came with another part of Robin."""
    for base in sorted(Path(data).glob('voice-*/**/site-packages/nvidia')):
        files = [base/'cublas/lib/libcublas.so.12', base/'cudnn/lib/libcudnn.so.9']
        if all(f.is_file() for f in files):
            return files
    return []


def efficient_cores(path='/sys/devices/cpu_atom/cpus'):
    try:
        first, last = Path(path).read_text().strip().split('-')
        return set(range(int(first), int(last)+1))
    except (OSError, ValueError):
        return set()


def load(folder, threads, card=True):
    from faster_whisper import WhisperModel
    if card and os.environ.get('ROBIN_HEARING_DEVICE') != 'cpu' and plugged_in():
        try:
            for library in card_libraries(os.environ.get('ROBIN_DATA', '.')):
                ctypes.CDLL(str(library), mode=ctypes.RTLD_GLOBAL)
            import ctranslate2
            import numpy as np
            if ctranslate2.get_cuda_device_count():
                model = WhisperModel(str(folder), device='cuda', compute_type='int8_float16')
                # Missing libraries only show once something is heard.
                list(model.transcribe(np.zeros(16000, 'f'), language='en')[0])
                return model
        except (OSError, RuntimeError, ValueError):
            pass
    if not hasattr(os, 'sched_getaffinity'):
        return WhisperModel(str(folder), device='cpu', compute_type='int8', cpu_threads=threads)
    cool, usual = efficient_cores(), os.sched_getaffinity(0)
    # The threads of the model keep the cores that are allowed while it is created.
    if len(cool) >= 8:
        os.sched_setaffinity(0, cool)
        threads = min(len(cool), threads*2)
    try:
        return WhisperModel(str(folder), device='cpu', compute_type='int8', cpu_threads=threads)
    finally:
        os.sched_setaffinity(0, usual)


def on_card(model):
    return getattr(getattr(model, 'model', None), 'device', '') == 'cuda'
