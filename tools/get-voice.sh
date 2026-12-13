#!/bin/sh
# One-time download of the Kokoro voice files. Free, no key, ~355 MB.
# Usage: sh tools/get-voice.sh
set -e
DIR="${ROBIN_KOKORO_DIR:-$HOME/.local/share/robin/models/kokoro}"
BASE="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
mkdir -p "$DIR"
for f in kokoro-v1.0.onnx voices-v1.0.bin; do
  if [ -s "$DIR/$f" ]; then
    echo "already there: $DIR/$f"
  else
    echo "downloading $f"
    curl -fL --progress-bar -o "$DIR/$f" "$BASE/$f"
  fi
done
python3 -c "import kokoro_onnx" 2>/dev/null || python3 -m pip install --user kokoro-onnx
echo "voice ready in $DIR"
