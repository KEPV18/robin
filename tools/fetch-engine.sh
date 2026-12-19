#!/usr/bin/env bash
# Build Robin's engine from its public source, for a computer that has no copy of it yet.
# Usage: tools/fetch-engine.sh <runtime folder> <entry.py>
# The engine is the open-source agent runtime at github.com/NousResearch/hermes-agent (MIT),
# pinned to the exact release Robin is tested with.
set -euo pipefail
dest="$1"
entry="$2"
repo="${ROBIN_ENGINE_REPO:-https://github.com/NousResearch/hermes-agent.git}"
tag="${ROBIN_ENGINE_TAG:-v1.0.4}"
pinned=3158e0779add50282a6fa69e16e4eb2a26a9a623
[[ -x "$dest/run" ]] && exit 0
uv="${ROBIN_UV:-$(command -v uv || true)}"
[[ -x "$uv" ]] || { echo 'fetch-engine: uv is needed.' >&2; exit 1; }

# Built in place, because a Python environment remembers its own path. Anything half-built is removed.
rm -rf "$dest"
mkdir -p "$dest"
trap 'rm -rf "$dest"' ERR
echo "Downloading the engine ($tag)."
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$tag" "$repo" "$dest/engine"
if [[ -z "${ROBIN_ENGINE_TAG:-}" && "$(git -C "$dest/engine" rev-parse HEAD)" != "$pinned" ]]; then
  echo "fetch-engine: $tag is not the release Robin was tested with." >&2
  exit 1
fi
rm -rf "$dest/engine/.git"
echo 'Installing its Python and packages. This takes a few minutes.'
export UV_PYTHON_INSTALL_DIR="$dest/tools"
"$uv" python install --quiet --no-bin 3.14
"$uv" venv --quiet --relocatable --python 3.14 "$dest/venv"
# Exactly the versions in the engine's own lockfile.
# The engine runs from its source folder (entry.py puts it on the path), as the copied runtime does.
UV_PROJECT_ENVIRONMENT="$dest/venv" "$uv" sync --quiet --frozen --extra all --no-dev \
  --python 3.14 --project "$dest/engine"
find "$dest/venv/lib" -maxdepth 3 -name '__editable__*' -delete
printf '{"repo": "engine", "store": "tools", "venv": "venv", "source": "%s", "tag": "%s"}\n' "$repo" "$tag" > "$dest/manifest.json"
cp "$entry" "$dest/entry.py"
cat > "$dest/run" <<'RUN'
#!/bin/sh
set -eu
root="$(cd "$(dirname "$0")" && pwd)"
exec "$root/venv/bin/python3" -I -u "$root/entry.py" "$@"
RUN
chmod 700 "$dest/run"
trap - ERR
echo 'The engine is ready.'
