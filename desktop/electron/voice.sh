#!/usr/bin/env bash
set -eu
umask 077
cd "$(dirname "$0")"
envdir="$ROBIN_DATA/voice-313"
if [[ ! -f "$envdir/ready-v3" ]]; then
  echo '{"state":"packages"}'
  uv="$(command -v uv || echo ../../.uv/uv)"
  "$uv" venv --allow-existing --python 3.13 "$envdir"
  "$uv" pip install --python "$envdir/bin/python" 'faster-whisper==1.2.1' 'numpy<3'
  if [[ ! -f "$ROBIN_DATA/models/desktop/libespeak-ng.so" ]]; then
    "$uv" pip install --python "$envdir/bin/python" espeakng-loader
  fi
  touch "$envdir/ready-v3"
fi
exec "$envdir/bin/python" -I -u voice.py
