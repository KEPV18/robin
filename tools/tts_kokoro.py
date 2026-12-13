#!/usr/bin/env python3
"""Kokoro voice for ROBIN.

Reads the line on stdin and writes a mono 16-bit wav. Local, free, no key.
Kokoro is a neural model that runs on the CPU through onnxruntime, so it
needs no GPU and no network once the two model files are on disk.

    echo "Good evening, Boss." | python3 tools/tts_kokoro.py --out /tmp/a.wav

Model files (one time, ~355 MB):
    ~/.local/share/robin/models/kokoro/kokoro-v1.0.onnx   (326 MB)
    ~/.local/share/robin/models/kokoro/voices-v1.0.bin    (28 MB)
Override the folder with ROBIN_KOKORO_DIR, the voice with ROBIN_KOKORO_VOICE,
the rate with ROBIN_KOKORO_SPEED.
"""
import argparse
import os
import sys
import wave

DEFAULT_DIR = os.path.expanduser("~/.local/share/robin/models/kokoro")

# Every voice she can wear. A blend is a weighted average of Kokoro's style
# vectors, so it is the same kind of thing as a stock voice, not a special case.
VOICE_TABLE = {
    "Emma": {"bf_emma": 1.0},
    "Isabella": {"bf_isabella": 1.0},
    "Alice": {"bf_alice": 1.0},
    "Lily": {"bf_lily": 1.0},
    "Emma 70 + Isabella 30": {"bf_emma": 0.7, "bf_isabella": 0.3},
    "Emma 60 + Alice 40": {"bf_emma": 0.6, "bf_alice": 0.4},
    "Emma 50 + Isabella 30 + Lily 20": {"bf_emma": 0.5, "bf_isabella": 0.3, "bf_lily": 0.2},
    "Alice 70 + Emma 30": {"bf_alice": 0.7, "bf_emma": 0.3},
}
MODEL = "kokoro-v1.0.onnx"
VOICES = "voices-v1.0.bin"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=False)
    ap.add_argument("--voice", default=os.environ.get("ROBIN_KOKORO_VOICE", "bf_emma"))
    ap.add_argument("--speed", type=float, default=float(os.environ.get("ROBIN_KOKORO_SPEED", "1.15")))
    ap.add_argument("--lang", default="en-gb")
    ap.add_argument("--dir", default=os.environ.get("ROBIN_KOKORO_DIR", DEFAULT_DIR))
    ap.add_argument("--list-voices", action="store_true")
    ap.add_argument("--sentence-pause", type=float, default=0.08)
    ap.add_argument("--clause-pause", type=float, default=0.03)
    args = ap.parse_args()

    if args.list_voices:
        print("\n".join(VOICE_TABLE))
        return 0
    if not args.out:
        sys.stderr.write("--out is required to synthesize\n")
        return 2

    model = os.path.join(args.dir, MODEL)
    voices = os.path.join(args.dir, VOICES)
    for f in (model, voices):
        if not os.path.exists(f):
            sys.stderr.write("missing model file: %s\n" % f)
            return 2

    text = sys.stdin.read().strip()
    if not text:
        sys.stderr.write("nothing to say\n")
        return 2

    import numpy as np
    from kokoro_onnx import Kokoro

    k = Kokoro(model, voices)
    weights = VOICE_TABLE.get(args.voice) or {args.voice: 1.0}
    if len(weights) == 1:
        voice = next(iter(weights))
    else:
        total = sum(weights.values())
        voice = None
        for name, w in weights.items():
            if name not in k.voices:
                sys.stderr.write("no such voice: %s\n" % name)
                return 2
            vec = np.asarray(k.voices[name], dtype=np.float32) * (w / total)
            voice = vec if voice is None else voice + vec
    samples, sr = k.create(
        text,
        voice=voice,
        speed=args.speed,
        lang=args.lang,
        sentence_pause=args.sentence_pause,
        clause_pause=args.clause_pause,
    )
    pcm = np.clip(np.asarray(samples, dtype="float32"), -1.0, 1.0)
    pcm = (pcm * 32767.0).astype("<i2")
    with wave.open(args.out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes(pcm.tobytes())
    return 0


if __name__ == "__main__":
    sys.exit(main())
