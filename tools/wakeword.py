#!/usr/bin/env python3
"""Wake word listener for ROBIN, offline.

openWakeWord scores a 16 kHz stream against a small model. Nothing is recorded,
nothing is uploaded: frames are scored and thrown away.

  python3 tools/wakeword.py --list
  python3 tools/wakeword.py --model hey_jarvis                    # microphone
  python3 tools/wakeword.py --model hey_jarvis --wav test.wav     # self test
"""
import argparse
import os
import sys
import time

FRAME = 1280  # 80 ms at 16 kHz, what openWakeWord expects


def load(model_name):
    import openwakeword.utils
    from openwakeword.model import Model

    try:
        return Model(wakeword_models=[model_name], inference_framework="onnx")
    except Exception:
        openwakeword.utils.download_models()
        return Model(wakeword_models=[model_name], inference_framework="onnx")


def score_frames(model, frames, threshold):
    import numpy as np

    hits = 0
    for frame in frames:
        audio = np.frombuffer(frame, dtype=np.int16) if isinstance(frame, (bytes, bytearray)) else frame
        if audio.size < FRAME:
            audio = np.pad(audio, (0, FRAME - audio.size))
        preds = model.predict(audio)
        best = max(preds.values()) if preds else 0.0
        if best >= threshold:
            hits += 1
            print(f"WAKE {best:.2f}", flush=True)
    return hits


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=os.environ.get("ROBIN_WAKE_MODEL", "hey_jarvis"))
    ap.add_argument("--threshold", type=float, default=float(os.environ.get("ROBIN_WAKE_THRESHOLD", "0.5")))
    ap.add_argument("--wav", help="score a wav file instead of the microphone")
    ap.add_argument("--list", action="store_true", help="list the pretrained models available")
    args = ap.parse_args()

    if args.list:
        import openwakeword
        base = os.path.join(os.path.dirname(openwakeword.__file__), "resources", "models")
        for name in sorted(os.listdir(base)):
            if name.endswith(".onnx") and not name.startswith(("embedding", "melspectrogram", "silero")):
                print(name.replace("_v0.1.onnx", ""))
        return

    model = load(args.model)

    if args.wav:
        import wave
        with wave.open(args.wav, "rb") as w:
            if w.getframerate() != 16000 or w.getnchannels() != 1:
                print(f"need 16 kHz mono, got {w.getframerate()} Hz {w.getnchannels()} ch", file=sys.stderr)
                sys.exit(2)
            data = w.readframes(w.getnframes())
        hits = score_frames(model, [data[i:i + FRAME * 2] for i in range(0, len(data), FRAME * 2)], args.threshold)
        print(f"DONE {hits}", flush=True)
        return

    import sounddevice as sd
    print("READY", flush=True)
    with sd.RawInputStream(samplerate=16000, channels=1, dtype="int16", blocksize=FRAME) as stream:
        while True:
            frame, _ = stream.read(FRAME)
            score_frames(model, [bytes(frame)], args.threshold)


if __name__ == "__main__":
    main()
