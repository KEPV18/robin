"""Speech in voice messages to text, on this computer only. Base64 sounds in, texts out, both as one JSON line."""
import base64
import json
import os
from pathlib import Path
import subprocess
import sys

root = Path(os.environ.get('ROBIN_DATA', '.')) / 'models' / 'desktop'
sounds, out = json.loads(sys.stdin.readline()), []
import numpy as np  # noqa: E402
sys.path.insert(0, str(Path(__file__).parent))
import hearing_model  # noqa: E402
name = next((n for n in ('turbo', 'small', 'base') if (root / n / 'model.bin').exists()), None)
if not name:
    print(json.dumps([{'error': 'the hearing model is missing'}] * len(sounds)))
    sys.exit()
model = hearing_model.load(root / name, 8)
for sound in sounds:
    try:
        raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'],
                             input=base64.b64decode(sound), capture_output=True, check=True).stdout
        # Without earlier text the model does not repeat itself over noise.
        parts, info = model.transcribe(np.frombuffer(raw, np.float32), vad_filter=True, beam_size=5, condition_on_previous_text=False)
        out.append({'text': ' '.join(p.text.strip() for p in parts).strip()[:6000], 'language': info.language, 'seconds': round(info.duration)})
    except Exception as error:
        out.append({'error': 'it could not be decoded (' + type(error).__name__ + ')'})
print(json.dumps(out, ensure_ascii=False))
