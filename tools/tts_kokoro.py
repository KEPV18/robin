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
MODEL = "kokoro-v1.0.onnx"
VOICES = "voices-v1.0.bin"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--voice", default=os.environ.get("ROBIN_KOKORO_VOICE", "bf_emma"))
    ap.add_argument("--speed", type=float, default=float(os.environ.get("ROBIN_KOKORO_SPEED", "1.15")))
    ap.add_argument("--lang", default="en-gb")
    ap.add_argument("--dir", default=os.environ.get("ROBIN_KOKORO_DIR", DEFAULT_DIR))
    ap.add_argument("--list-voices", action="store_true")
    ap.add_argument("--sentence-pause", type=float, default=0.08)
    ap.add_argument("--clause-pause", type=float, default=0.03)
    args = ap.parse_args()

    model = os.path.join(args.dir, MODEL)
    voices = os.path.join(args.dir, VOICES)
    for f in (model, voices):
        if not os.path.exists(f):
            sys.stderr.write("missing model file: %s\n" % f)
            return 2

    text = sys.stdin.read().strip()
    if args.list_voices:
        from kokoro_onnx import Kokoro

        k = Kokoro(model, voices)
        names = sorted(getattr(k, "voices", {}) or {})
        print("\n".join(names))
        return 0
    if not text:
        sys.stderr.write("nothing to say\n")
        return 2

    import numpy as np
    from kokoro_onnx import Kokoro

    k = Kokoro(model, voices)
    samples, sr = k.create(
        text,
        voice=args.voice,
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
