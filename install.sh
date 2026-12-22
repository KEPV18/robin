#!/usr/bin/env bash
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")" && pwd)"
app="${ROBIN_INSTALL_DIR:-$HOME/.local/opt/robin-agent}"
data="${ROBIN_DATA:-$HOME/.local/share/robin}"
profile="${ROBIN_AGENT_HOME:-$data/agent}"
source_engine="${ROBIN_ENGINE_BIN:-$HOME/.local/bin/hermes}"

missing=()
for tool in node npm python3 rsync git curl; do
  command -v "$tool" >/dev/null || missing+=("$tool")
done
if (( ${#missing[@]} )); then
  printf 'Robin needs these first: %s\n' "${missing[*]}" >&2
  echo '  Arch:          sudo pacman -S --needed nodejs npm python rsync git curl' >&2
  echo '  Ubuntu/Debian: sudo apt install nodejs npm python3 rsync git curl' >&2
  echo '  Fedora:        sudo dnf install nodejs npm python3 rsync git curl' >&2
  exit 1
fi
step() { printf '\n==> %s\n' "$1"; }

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
# uv builds the Python environments. A private copy is fetched when the system has none.
uv="$(command -v uv || true)"
if [[ -z "$uv" ]]; then
  uv="$app/.uv/uv"
  if [[ ! -x "$uv" ]]; then
    step 'Getting uv (Python package installer)'
    mkdir -p "$app/.uv"
    curl -fsSL "https://github.com/astral-sh/uv/releases/latest/download/uv-$(uname -m)-unknown-linux-gnu.tar.gz" |
      tar -xz -C "$app/.uv" --strip-components=1
  fi
fi
if [[ ! -x "$engine/run" ]]; then
  if [[ -x "$source_engine" ]]; then
    step 'Copying the engine already on this computer'
    python3 "$app/tools/install-runtime.py" "$source_engine" "$app/runtime" "$app/tools/runtime-entry.py" \
      >"$app/install-runtime.log" 2>&1 || {
      echo "Robin could not copy its engine. Details: $app/install-runtime.log" >&2
      exit 1
    }
  else
    step 'Building the engine from its public source (one time, a few minutes)'
    ROBIN_UV="$uv" "$app/tools/fetch-engine.sh" "$app/runtime" "$app/tools/runtime-entry.py" 2>&1 | tee "$app/install-runtime.log" || {
      echo "Robin could not build its engine. Details: $app/install-runtime.log" >&2
      exit 1
    }
  fi
fi

# The models: OpenCode's free model works without an account; Codex adds ChatGPT after a sign-in.
if [[ "${ROBIN_SKIP_MODELS:-0}" != 1 ]]; then
  export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.local/npm/bin:$PATH"
  wanted=()
  command -v opencode >/dev/null || wanted+=(opencode-ai)
  command -v codex >/dev/null || wanted+=(@openai/codex)
  if (( ${#wanted[@]} )); then
    step "Installing the model programs: ${wanted[*]}"
    npm install --global --prefix "$HOME/.local" --no-fund --no-audit "${wanted[@]}" ||
      echo 'The model programs did not install. Robin will still start; install them later and run install.sh again.' >&2
  fi
fi

# The window. A system Electron 43 is used when there is one.
if ! command -v electron43 >/dev/null && [[ ! -x "$app/desktop/electron/node_modules/.bin/electron" ]]; then
  step 'Installing the desktop window (Electron)'
  npm install --prefix "$app/desktop/electron" --no-save --no-fund --no-audit electron@43 ||
    echo 'Electron did not install. Robin will open in your browser instead.' >&2
fi

# Keep the small Robin entry point upgradeable independently of the copied engine.
cp "$app/tools/runtime-entry.py" "$engine/entry.py"
mkdir -p "$profile/plugins/robin_workspace"
cp -p "$app"/desktop/robin_workspace/{__init__.py,look_box.py,power.py,plugin.yaml} "$profile/plugins/robin_workspace/"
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
    // Codex first once signed in, then the free OpenCode model, which needs no account.
    model: { default: 'opencode/deepseek-v4.1-flash-free', provider: 'opencode-cli' },
    fallback_providers: [{ provider: 'opencode-cli', model: 'opencode/deepseek-v4.1-flash-free' }],
    gateway: { multiplex_profiles: false, platforms: { api_server: { enabled: true } } },
    agent: { max_turns: 60 },
    // Summarise at 60K, trim big old tool results from 30K (originals kept in cache/pruned/),
    // and compact a conversation resumed after 30 idle minutes: long chats stay fast.
    compression: { threshold_tokens: 60000, proactive_prune_tokens: 30000, idle_compact_after_seconds: 1800 },
    // Big, rarely used tools are found through tool_search instead of being sent on every call.
    tools: { tool_search: { defer: ['computer_use', 'session_search', 'image_generate', 'process_manage', 'cronjob_manage',
      'browser_vault', 'text_to_speech', 'drive_preview', 'gui_tour', 'desktop_preview', 'annotate_preview', 'manage_catalog',
      'show_tip', 'desktop_project', 'close_terminal', 'set_theme', 'read_terminal', 'read_window_below', 'focus_pane',
      'delegate_task', 'manage_connections', 'browser_exec', 'execute_code', 'web_extract'] } },
    // Skills that teach another way to do what Robin's own tools do (Google, GitHub, desktop),
    // or that only work on macOS: hidden so the model goes straight to the right tool.
    skills: { disabled: ['apple-notes', 'apple-reminders', 'findmy', 'imessage', 'google-workspace', 'himalaya',
      'email-inbox-triage', 'computer-use', 'github', 'inspecting-hermes-desktop-dom', 'hermes-agent-skill-authoring'] },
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
# An install that was already in use skips the first-run steps.
if [[ -s "$data/memory.json" && ! -e "$data/setup.json" ]]; then
  printf '{"done": true, "at": "%s"}\n' "$(date -u +%FT%TZ)" > "$data/setup.json"
fi
echo
echo 'Robin is installed. Open "Robin Agent" from your applications, or run: robin'
echo 'The first time, a short setup shows: model sign-in, Google, and your voice.'
