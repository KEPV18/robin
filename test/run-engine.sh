#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
runtime="${ROBIN_RUNTIME_DIR:-${ROBIN_INSTALL_DIR:-$HOME/.local/opt/robin-agent}/runtime}"
if [[ ! -x "$runtime/venv/bin/python" ]]; then
  echo 'Install Robin Agent first or set ROBIN_RUNTIME_DIR to its private runtime.' >&2
  exit 1
fi
timeout 45s "$runtime/venv/bin/python" -I -B test/schedule-inbox.py "$runtime"
ROBIN_ENGINE="$runtime/engine" timeout 60s "$runtime/venv/bin/python" -I -B test/fast-codex.py
ROBIN_ENGINE="$runtime/engine" timeout 60s "$runtime/venv/bin/python" -I -B test/opencode.py
exec timeout -k 5s 90s "$runtime/venv/bin/python" -I -u test/engine-integration.py "$runtime"
