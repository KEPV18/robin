#!/usr/bin/env bash
# Put Robin's memory into a folder of an Obsidian vault and share that folder with other programs.
#   tools/setup-brain.sh "/path/to/vault/Brain" [names.json]
# names.json (optional) gives the folders other names: {"me": "...", "projects": "...", "decisions": "...", "lessons": "...", "robin": "..."}
# Run it again after an update of Robin. Robin has to be restarted afterwards.
set -euo pipefail
app="$(cd "$(dirname "$0")/.." && pwd)"
data="${ROBIN_DATA:-$HOME/.local/share/robin}"
home="${ROBIN_AGENT_HOME:-$data/agent}"
folder="${1:?Which folder? For example: tools/setup-brain.sh \"\$HOME/Documents/Obsidian Vault/Brain\"}"
[[ "$folder" == /* ]] || { echo 'Give the whole path of the folder.' >&2; exit 2; }
config="${XDG_CONFIG_HOME:-$HOME/.config}/shared-brain.json"
mkdir -p "$folder" "$(dirname "$config")"
own="$(node -e '
const fs=require("fs"),[,folder,names,config]=process.argv;
const n=names?JSON.parse(fs.readFileSync(names,"utf8")):{};const {robin="Robin",...kinds}=n;
fs.writeFileSync(config,JSON.stringify({folder,kinds,robin},null,2)+"\n",{mode:0o600});
console.log(robin)' "$folder" "${2:-}" "$config")"

# The engine writes its memory by replacing files inside this one folder, so the folder itself is the link.
memories="$home/memories"
if [[ ! -L "$memories" ]]; then
  mkdir -p "$folder/$own" "$memories"
  for f in "$memories"/* "$memories"/.[!.]*; do
    [[ -e "$f" ]] || continue
    [[ ! -e "$folder/$own/$(basename "$f")" ]] || { echo "Both places have $(basename "$f"). Nothing was moved." >&2; exit 1; }
  done
  cp -a "$memories/." "$folder/$own/"
  mv "$memories" "$home/memories.before-brain-$(date +%Y%m%d-%H%M%S)"
  ln -s "$folder/$own" "$memories"
fi

mkdir -p "$data/addons"; chmod 700 "$data/addons"
mkdir -p "$data/addons/brain"; chmod 700 "$data/addons/brain"
cp "$app"/desktop/addons/brain/{addon.json,brain.txt,index.cjs} "$data/addons/brain/"
printf '%s\n' "$app" > "$data/addons/brain/app.path"
if [[ ! -e "$HOME/.local/bin/brain" || -L "$HOME/.local/bin/brain" ]]; then
  mkdir -p "$HOME/.local/bin"; ln -sfn "$app/tools/brain.mjs" "$HOME/.local/bin/brain"
fi
echo "The brain is $folder. Another program joins with the MCP server: node $app/tools/brain.mjs mcp --by NAME"
