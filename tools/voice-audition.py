#!/usr/bin/env python3
"""Build an audition tape for the voice.

Every take speaks the same sentence, each one announced first, with a pause
between takes, so the whole thing can be played straight through or rewound.

    python3 tools/voice-audition.py --out /tmp/audition.wav
    python3 tools/voice-audition.py --text "your own line" --out /tmp/audition.wav
    python3 tools/voice-audition.py --single bf_isabella --out /tmp/isabella.wav

A blend is a weighted average of Kokoro's style vectors, e.g. 70% Emma and
30% Isabella. Kokoro has no blend of its own; this is arithmetic on the
vectors in voices-v1.0.bin.
"""
import argparse
import os
import sys
import wave

import numpy as np

DEFAULT_DIR = os.path.expanduser("~/.local/share/robin/models/kokoro")
DEFAULT_TEXT = (
    "Right then, Boss. Your morning is clear, the two calls moved to Thursday, "
    "and the backup finished without a single complaint. Brilliant, isn't it?"
)

TAKES = [
    ("one", {"bf_emma": 1.0}),
    ("two", {"bf_isabella": 1.0}),
    ("three", {"bf_alice": 1.0}),
    ("four", {"bf_lily": 1.0}),
    ("five", {"bf_emma": 0.7, "bf_isabella": 0.3}),
    ("six", {"bf_emma": 0.6, "bf_alice": 0.4}),
    ("seven", {"bf_emma": 0.5, "bf_isabella": 0.3, "bf_lily": 0.2}),
    ("eight", {"bf_alice": 0.7, "bf_emma": 0.3}),
]

SPEEDS = [("quick command", 1.25), ("greeting", 1.20), ("normal", 1.15),
          ("explaining", 1.08), ("warning", 1.00), ("eclipse", 0.95)]


def label_for(words):
    names = {"bf_emma": "Emma", "bf_isabella": "Isabella", "bf_alice": "Alice", "bf_lily": "Lily"}
    if len(words) == 1:
        return names[next(iter(words))]
    return ", ".join("%s %d" % (names[k], round(v * 100)) for k, v in words.items())


def mix(voices, weights):
    total = sum(weights.values())
    out = None
    for name, w in weights.items():
        vec = np.asarray(voices[name], dtype=np.float32) * (w / total)
        out = vec if out is None else out + vec
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="/tmp/voice-audition.wav")
    ap.add_argument("--text", default=DEFAULT_TEXT)
    ap.add_argument("--dir", default=os.environ.get("ROBIN_KOKORO_DIR", DEFAULT_DIR))
    ap.add_argument("--speed", type=float, default=1.15)
    ap.add_argument("--single", help="one voice name, sentence only, no labels")
    ap.add_argument("--speeds", action="store_true", help="the speed ladder instead of the voices")
    args = ap.parse_args()

    from kokoro_onnx import Kokoro

    k = Kokoro(os.path.join(args.dir, "kokoro-v1.0.onnx"), os.path.join(args.dir, "voices-v1.0.bin"))
    sr = 24000
    gap = lambda s: np.zeros(int(sr * s), dtype=np.float32)

    if args.single:
        samples, sr = k.create(args.text, voice=args.single, speed=args.speed, lang="en-gb")
        write(args.out, samples, sr)
        print("%s  %s  %.1fs" % (args.single, args.out, len(samples) / sr))
        return 0

    pieces = [gap(0.4)]
    if args.speeds:
        for name, speed in SPEEDS:
            say = k.create("Speed %s." % name, voice="bf_emma", speed=speed, lang="en-gb")[0]
            body = k.create(args.text, voice="bf_emma", speed=speed, lang="en-gb")[0]
            pieces += [say, gap(0.5), body, gap(1.2)]
            print("speed %-14s %.2f  %.1fs" % (name, speed, len(body) / sr))
    else:
        for num, weights in TAKES:
            voice = mix(k.voices, weights)
            say = k.create("Take %s. %s." % (num, label_for(weights)), voice=voice, speed=args.speed, lang="en-gb")[0]
            body = k.create(args.text, voice=voice, speed=args.speed, lang="en-gb")[0]
            pieces += [say, gap(0.6), body, gap(1.2)]
            print("take %-6s %-46s %.1fs" % (num, label_for(weights), len(body) / sr))
    write(args.out, np.concatenate(pieces), sr)
    print("wrote %s  %.1fs total" % (args.out, sum(len(p) for p in pieces) / sr))
    return 0


def write(path, samples, sr):
    pcm = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
    pcm = (pcm * 32767.0).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes(pcm.tobytes())


if __name__ == "__main__":
    sys.exit(main())
