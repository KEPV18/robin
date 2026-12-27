"""PortAudio streams for Windows, matching the PCM pipes used by voice.py."""
import json
import sys

import sounddevice as sd


def sources():
    # MME exposes a default mapper and physical device endpoints at the requested sample rates.
    return [{"name": str(index), "label": device["name"]}
            for index, device in enumerate(sd.query_devices())
            if device["max_input_channels"] and sd.query_hostapis(device["hostapi"])["name"] == "MME"]


def record(source):
    device = int(source) if any(item["name"] == source for item in sources()) else None
    with sd.RawInputStream(samplerate=16000, channels=1, dtype="int16", device=device) as mic:
        while True:
            data, _ = mic.read(2560)
            sys.stdout.buffer.write(data)


def play():
    with sd.RawOutputStream(samplerate=24000, channels=1, dtype="int16") as speaker:
        while chunk := sys.stdin.buffer.read(4800):
            speaker.write(chunk)


if __name__ == "__main__":
    if sys.argv[1] == "list":
        print(json.dumps(sources()))
    elif sys.argv[1] == "record":
        record(sys.argv[2])
    elif sys.argv[1] == "play":
        play()
