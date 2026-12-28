"""Speech in voice messages to text, on this computer only. Base64 sounds in, texts out, both as one JSON line."""
import base64
import json
import io
import os
from pathlib import Path
import sys

root = Path(os.environ.get('ROBIN_DATA', '.')) / 'models' / 'desktop'
sounds, out = json.loads(sys.stdin.readline()), []
sys.path.insert(0, str(Path(__file__).parent))
import hearing_model  # noqa: E402
name = next((n for n in ('turbo', 'small', 'small.en', 'base', 'base.en') if (root / n / 'model.bin').exists()), None)
if not name:
    print(json.dumps([{'error': 'the hearing model is missing'}] * len(sounds)))
    sys.exit()
model = hearing_model.load(root / name, 8)
for sound in sounds:
    try:
        from faster_whisper.audio import decode_audio
        audio = decode_audio(io.BytesIO(base64.b64decode(sound)))
        # Without earlier text the model does not repeat itself over noise.
        parts, info = model.transcribe(audio, vad_filter=True, beam_size=5, condition_on_previous_text=False)
        out.append({'text': ' '.join(p.text.strip() for p in parts).strip()[:6000], 'language': info.language, 'seconds': round(info.duration)})
    except Exception as error:
        out.append({'error': 'it could not be decoded (' + type(error).__name__ + ')'})
print(json.dumps(out, ensure_ascii=False))
