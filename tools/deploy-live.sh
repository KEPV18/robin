#!/usr/bin/env bash
# Copy the code that the engine loads from this folder into the live profile, and say what differed.
#   tools/deploy-live.sh            show what differs, change nothing
#   tools/deploy-live.sh --apply    copy it (the replaced files are kept in $ROBIN_DATA/deploy-backups)
#   tools/deploy-live.sh --apply --restart   then restart Robin, but only while no request is running
# The server and the interface are read from this folder directly; only a restart is needed for them.
set -euo pipefail
app="$(cd "$(dirname "$0")/.." && pwd)"
data="${ROBIN_DATA:-$HOME/.local/share/robin}"
profile="${ROBIN_AGENT_HOME:-$data/agent}"
apply=0 restart=0
for arg in "$@"; do
  case "$arg" in
    --apply) apply=1 ;;
    --restart) restart=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done
engine="$(dirname "$(cat "$profile/runtime.path")")"

# source (in this folder) -> destination (live)
pairs=(
  "tools/runtime-entry.py|$engine/entry.py"
  "desktop/robin_workspace/__init__.py|$profile/plugins/robin_workspace/__init__.py"
  "desktop/robin_workspace/look_box.py|$profile/plugins/robin_workspace/look_box.py"
  "desktop/robin_workspace/power.py|$profile/plugins/robin_workspace/power.py"
  "desktop/robin_workspace/plugin.yaml|$profile/plugins/robin_workspace/plugin.yaml"
)
for provider in claude-cli codex-cli opencode-cli instinct; do
  for file in "$app/desktop/providers/$provider"/*.py "$app/desktop/providers/$provider/plugin.yaml"; do
    [[ -e "$file" ]] && pairs+=("desktop/providers/$provider/$(basename "$file")|$profile/plugins/model-providers/$provider/$(basename "$file")")
  done
done

changed=()
for pair in "${pairs[@]}"; do
  src="$app/${pair%%|*}" dst="${pair#*|}"
  # base.py is a link in this folder and a real copy live: the engine copies each provider folder alone.
  if ! cmp -s "$(readlink -f "$src")" "$dst"; then changed+=("$pair"); echo "differs: ${pair%%|*}"; fi
done
if (( ${#changed[@]} == 0 )); then echo 'The engine files already match.'; fi
(( apply || restart )) || exit 0

if (( apply && ${#changed[@]} )); then
  backup="$data/deploy-backups/$(date +%Y%m%d-%H%M%S)"
  for pair in "${changed[@]}"; do
    src="$app/${pair%%|*}" dst="${pair#*|}"
    mkdir -p "$backup/$(dirname "${pair%%|*}")" "$(dirname "$dst")"
    [[ -e "$dst" ]] && cp -p "$dst" "$backup/${pair%%|*}"
    cp -L "$src" "$dst.deploy" && mv "$dst.deploy" "$dst"
  done
  echo "Copied ${#changed[@]} file(s). Previous versions: $backup"
fi
(( restart )) || { echo 'Restart Robin for the engine to load it.'; exit 0; }

busy="$(curl -fsS --max-time 3 http://127.0.0.1:"${ROBIN_PORT:-17170}"/api/jobs 2>/dev/null |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).jobs.filter(j=>["queued","running","waiting"].includes(j.status)).length)}catch{console.log(0)}})')"
if [[ "$busy" != 0 ]]; then echo "Not restarting: $busy request(s) still running. Run again with --restart when Robin is free." >&2; exit 1; fi
names="$data/whatsapp-names.json"
if [[ -f "$names" ]] && node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).last?.over===false?0:1)' "$names"; then
  echo 'Not restarting: names are still being saved in WhatsApp.' >&2; exit 1
fi
systemctl --user restart app-robin@autostart.service
for _ in $(seq 1 60); do
  curl -fsS --max-time 1 http://127.0.0.1:"${ROBIN_PORT:-17170}"/api/agent 2>/dev/null | grep -q '"up":true' && { echo 'Robin restarted and its engine answers.'; exit 0; }
  sleep 1
done
echo 'Robin restarted, but its engine has not answered yet. Check the Robin log.' >&2; exit 1
