#!/usr/bin/env bash
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")" && pwd)"
app="${ROBIN_INSTALL_DIR:-$HOME/.local/opt/robin-agent}"
data="${ROBIN_DATA:-$HOME/.local/share/robin}"
profile="${ROBIN_AGENT_HOME:-$data/agent}"
source_engine="${ROBIN_ENGINE_BIN:-$HOME/.local/bin/hermes}"

for tool in node python3 rsync; do
  if ! command -v "$tool" >/dev/null; then
    printf 'Robin Agent needs %s to install.\n' "$tool" >&2
    exit 1
  fi
done
if [[ ! -d "$app/runtime" && ! -x "$source_engine" ]]; then
  echo 'Robin Agent could not find a compatible source runtime. Set ROBIN_ENGINE_BIN to its launcher.' >&2
  exit 1
fi

echo 'Installing Robin Agent for this user.'
mkdir -p "$app" "$profile"
exec 9>"$app/install.lock"
flock 9
if [[ "$root" != "$app" ]]; then
  rsync -a --exclude='/.git' --exclude='/.env' --exclude='node_modules' --exclude='/runtime' --exclude='/runtime-releases' "$root/" "$app/"
fi
# An updated engine lives in runtime-releases and is named by runtime.path. Keep using it.
engine="$app/runtime"
if [[ -s "$profile/runtime.path" ]]; then
  current="$(cat "$profile/runtime.path")"
  if [[ "$current" == "$app"/runtime-releases/*/run && -x "$current" ]]; then engine="$(dirname "$current")"; fi
fi
if [[ ! -x "$engine/run" ]]; then
  python3 "$app/tools/install-runtime.py" "$source_engine" "$app/runtime" "$app/tools/runtime-entry.py" \
    >"$app/install-runtime.log" 2>&1 || {
    echo "Robin Agent could not stage its runtime. Details: $app/install-runtime.log" >&2
    exit 1
  }
fi

# Keep the small Robin entry point upgradeable independently of the copied engine.
cp "$app/tools/runtime-entry.py" "$engine/entry.py"
mkdir -p "$profile/plugins/robin_workspace"
cp -p "$app"/desktop/robin_workspace/{__init__.py,plugin.yaml} "$profile/plugins/robin_workspace/"
mkdir -p "$profile/plugins/model-providers/claude-cli"
cp -p "$app"/desktop/providers/claude-cli/{__init__.py,client.py,plugin.yaml} "$profile/plugins/model-providers/claude-cli/"
mkdir -p "$profile/plugins/model-providers/codex-cli"
cp -p "$app"/desktop/providers/codex-cli/{__init__.py,client.py,base.py,plugin.yaml} "$profile/plugins/model-providers/codex-cli/"
mkdir -p "$profile/plugins/model-providers/opencode-cli"
cp -p "$app"/desktop/providers/opencode-cli/{__init__.py,client.py,plugin.yaml} "$profile/plugins/model-providers/opencode-cli/"
node --input-type=module - "$profile" "$engine/run" "$app/SOUL.md" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
const [profile, runtime, soul] = process.argv.slice(2);
for (const [name, value] of [
  ['gateway.key', randomBytes(32).toString('hex') + '\n'],
  ['SOUL.md', fs.readFileSync(soul)],
  ['config.yaml', JSON.stringify({
    model: { default: 'llama3.2:3b', provider: 'custom', base_url: 'http://127.0.0.1:11434/v1' },
    fallback_providers: [],
    gateway: { multiplex_profiles: false, platforms: { api_server: { enabled: true } } },
    agent: { max_turns: 60 },
    compression: { threshold_tokens: 90000 },
    delegation: { fallback_providers: [] },
    memory: { memory_enabled: true, user_profile_enabled: true },
    approvals: { mode: 'manual' },
  }, null, 2) + '\n'],
]) {
  try { fs.writeFileSync(path.join(profile, name), value, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
}
const configFile = path.join(profile,'config.yaml');
try {
  const config = JSON.parse(fs.readFileSync(configFile,'utf8'));
  config.plugins ??= {};
  config.plugins.enabled ??= [];
  if (!config.plugins.enabled.includes('robin_workspace')) {
    config.plugins.enabled.push('robin_workspace');
    fs.writeFileSync(configFile+'.new', JSON.stringify(config,null,2)+'\n',{mode:0o600});
    fs.renameSync(configFile+'.new',configFile);
  }
} catch {console.error('Check profile configuration. Enable robin_workspace manually in plugins.enabled.');}
fs.writeFileSync(path.join(profile, 'runtime.path'), runtime + '\n', { mode: 0o600 });
JS
if HERMES_HOME="$profile" "$engine/run" --robin-catalog >"$profile/catalog.tmp" 2>>"$app/install-runtime.log" &&
    node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$profile/catalog.tmp" 2>/dev/null; then
  mv "$profile/catalog.tmp" "$profile/catalog.json"
else
  rm -f "$profile/catalog.tmp"
  echo 'Robin Agent will use its built-in provider list.'
fi
ROBIN_DATA="$data" ROBIN_AGENT_HOME="$profile" "$app/desktop/install-desktop.sh"
echo 'Robin Agent is installed. Open it from Applications or run ~/.local/bin/robin.'
