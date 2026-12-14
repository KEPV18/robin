#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
export ROBIN_DATA="${ROBIN_DATA:-$HOME/.local/share/robin}"
exec "$ROBIN_DATA/voice-313/bin/python" -I -B test/desktop-voice.py
