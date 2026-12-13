#!/usr/bin/env python3
"""Wake word listener for ROBIN, offline and free.

Two engines:

  kws          sherpa-onnx keyword spotting. The phrase is a line of text, not
               a trained model, so any phrase works with no account and no
               training: "hey robin" is written in a file and detected.
  openwakeword openWakeWord's pretrained models (hey_jarvis, alexa, ...).

Nothing is recorded and nothing is uploaded: audio frames are scored and thrown
away.

  python3 tools/wakeword.py                       # listen on the microphone
  python3 tools/wakeword.py --phrase "hey robin"
  python3 tools/wakeword.py --wav test.wav        # score a file instead
"""
import argparse
import os
import sys
import tarfile
import urllib.request

KWS_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2"
KWS_NAME = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"
DEFAULT_DIR = os.path.expanduser("~/.local/share/robin/models/kws")


def ensure_py(*modules):
    """The two python pieces this needs, installed once into his own account."""
    import importlib
    import subprocess

    missing = []
    for mod in modules:
        try:
            importlib.import_module(mod)
        except ImportError:
            missing.append(mod)
    if not missing:
        return
    pkgs = {"sherpa_onnx": "sherpa-onnx", "sentencepiece": "sentencepiece", "sounddevice": "sounddevice", "openwakeword": "openwakeword"}
    names = [pkgs.get(m, m) for m in missing]
    print("MODEL installing %s once" % ", ".join(names), file=sys.stderr, flush=True)
    subprocess.run([sys.executable, "-m", "pip", "install", "--user", "--quiet", *names], check=False)


def ensure_kws(directory):
    root = os.path.join(directory, KWS_NAME)
    if os.path.isdir(root) and os.path.exists(os.path.join(root, "tokens.txt")):
        return root
    os.makedirs(directory, exist_ok=True)
    archive = os.path.join(directory, KWS_NAME + ".tar.bz2")
    print("MODEL downloading the keyword model once", file=sys.stderr, flush=True)
    urllib.request.urlretrieve(KWS_URL, archive)
    with tarfile.open(archive, "r:bz2") as tf:
        tf.extractall(directory)
    os.unlink(archive)
    return root


def kws_spotter(root, phrase, threshold):
    ensure_py("sherpa_onnx", "sentencepiece")
    import sherpa_onnx

    tokens = os.path.join(root, "tokens.txt")
    bpe = os.path.join(root, "bpe.model")
    import sentencepiece as spm

    sp = spm.SentencePieceProcessor(model_file=bpe)
    words = sp.encode(phrase.upper(), out_type=str)
    kw_file = os.path.join(root, "robin-keywords.txt")
    with open(kw_file, "w", encoding="utf-8") as f:
        f.write(" ".join(words) + "\n")
    return sherpa_onnx.KeywordSpotter(
        tokens=tokens,
        encoder=os.path.join(root, "encoder-epoch-12-avg-2-chunk-16-left-64.onnx"),
        decoder=os.path.join(root, "decoder-epoch-12-avg-2-chunk-16-left-64.onnx"),
        joiner=os.path.join(root, "joiner-epoch-12-avg-2-chunk-16-left-64.onnx"),
        keywords_file=kw_file,
        num_threads=1,
        keywords_score=1.5,
        keywords_threshold=threshold,
        provider="cpu",
    )


def kws_listen(root, phrase, threshold, wav):
    ensure_py("sherpa_onnx", "sentencepiece")
    import numpy as np

    spotter = kws_spotter(root, phrase, threshold)
    stream = spotter.create_stream()

    def feed(samples, sample_rate):
        hits = 0
        i = 0
        while i < len(samples):
            stream.accept_waveform(sample_rate, samples[i:i + 1600])
            i += 1600
            while spotter.is_ready(stream):
                spotter.decode_stream(stream)
                if spotter.get_result(stream):
                    spotter.reset_stream(stream)
                    print("WAKE %s" % phrase, flush=True)
                    hits += 1
        return hits

    if wav:
        import wave

        with wave.open(wav, "rb") as w:
            if w.getframerate() != 16000 or w.getnchannels() != 1:
                print("need 16 kHz mono, got %d Hz %d ch" % (w.getframerate(), w.getnchannels()), file=sys.stderr)
                return 2
            data = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype("float32") / 32768.0
        print("DONE %d" % feed(data, 16000), flush=True)
        return 0

    import sounddevice as sd

    print("READY", flush=True)
    with sd.RawInputStream(samplerate=16000, channels=1, dtype="int16", blocksize=1600) as mic:
        while True:
            frame, _ = mic.read(1600)
            feed(np.frombuffer(bytes(frame), dtype="<i2").astype("float32") / 32768.0, 16000)
    return 0


# --- openWakeWord: pretrained models only, kept as the second engine --------

def oww_model(name):
    import openwakeword.utils
    from openwakeword.model import Model

    try:
        return Model(wakeword_models=[name], inference_framework="onnx")
    except Exception:
        openwakeword.utils.download_models()
        return Model(wakeword_models=[name], inference_framework="onnx")


def oww_listen(name, threshold, wav):
    import numpy as np

    model = oww_model(name)
    frame_len = 1280

    def score(frames):
        hits = 0
        for frame in frames:
            audio = np.frombuffer(frame, dtype=np.int16) if isinstance(frame, (bytes, bytearray)) else frame
            if audio.size < frame_len:
                audio = np.pad(audio, (0, frame_len - audio.size))
            preds = model.predict(audio)
            best = max(preds.values()) if preds else 0.0
            if best >= threshold:
                hits += 1
                print("WAKE %s %.2f" % (name, best), flush=True)
        return hits

    if wav:
        import wave

        with wave.open(wav, "rb") as w:
            data = w.readframes(w.getnframes())
        print("DONE %d" % score([data[i:i + frame_len * 2] for i in range(0, len(data), frame_len * 2)]), flush=True)
        return 0

    import sounddevice as sd

    print("READY", flush=True)
    with sd.RawInputStream(samplerate=16000, channels=1, dtype="int16", blocksize=frame_len) as mic:
        while True:
            frame, _ = mic.read(frame_len)
            score([bytes(frame)])
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine", default=os.environ.get("ROBIN_WAKE_ENGINE", "kws"), choices=["kws", "openwakeword"])
    ap.add_argument("--phrase", default=os.environ.get("ROBIN_WAKE_PHRASE", "hey robin"))
    ap.add_argument("--model", default=os.environ.get("ROBIN_WAKE_MODEL", "hey_jarvis"))
    ap.add_argument("--threshold", type=float, default=float(os.environ.get("ROBIN_WAKE_THRESHOLD", "0.25")))
    ap.add_argument("--dir", default=os.environ.get("ROBIN_KWS_DIR", DEFAULT_DIR))
    ap.add_argument("--wav", help="score a wav file instead of the microphone")
    ap.add_argument("--list", action="store_true", help="list openWakeWord's pretrained models")
    args = ap.parse_args()

    if args.list:
        import openwakeword

        base = os.path.join(os.path.dirname(openwakeword.__file__), "resources", "models")
        for name in sorted(os.listdir(base)):
            if name.endswith(".onnx") and not name.startswith(("embedding", "melspectrogram", "silero")):
                print(name.replace("_v0.1.onnx", ""))
        return 0

    if args.engine == "kws":
        return kws_listen(ensure_kws(args.dir), args.phrase, args.threshold, args.wav)
    return oww_listen(args.model, args.threshold, args.wav)


if __name__ == "__main__":
    sys.exit(main())
