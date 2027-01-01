#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA="${ROBIN_DATA:-$HOME/.local/share/robin}"
PROFILE="${ROBIN_AGENT_HOME:-$DATA/agent}"
# The launcher has a name of its own, so that another program called "robin" cannot take its place.
BIN="$HOME/.local/bin/robin-agent"
SHORT="$HOME/.local/bin/robin"
ICON="$HOME/.local/share/icons/robin.png"
DESKTOP="$HOME/.local/share/applications/robin.desktop"

mkdir -p "$HOME/.local/bin" "$HOME/.local/share/icons" "$HOME/.local/share/applications"
{
  printf '#!/usr/bin/env bash\nAPP_DIR=%q\nROBIN_DEFAULT_DATA=%q\nROBIN_DEFAULT_PROFILE=%q\n' "$APP_DIR" "$DATA" "$PROFILE"
  printf 'ROBIN_NODE=%q\n' "$(command -v node)"
  cat <<'LAUNCHER'
set -euo pipefail
# The model programs and uv may live in the user's own folders.
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.local/npm/bin:$APP_DIR/.uv:$PATH"
export ROBIN_DATA="${ROBIN_DATA:-$ROBIN_DEFAULT_DATA}"
export ROBIN_AGENT_HOME="${ROBIN_AGENT_HOME:-$ROBIN_DEFAULT_PROFILE}"
port="${ROBIN_PORT:-17170}"
electron="$(command -v electron43 || true)"
[[ -z "$electron" && -x "$APP_DIR/desktop/electron/node_modules/.bin/electron" ]] && electron="$APP_DIR/desktop/electron/node_modules/.bin/electron"
if [[ -n "$electron" ]]; then export ROBIN_AUTO_VOICE=0; fi
url="http://127.0.0.1:$port/"
background=()
case "${1:-open}" in
  --background) background=(--robin-background) ;;
  --version) echo 'Robin Agent 1.0.0'; exit 0 ;;
  server|pair|watch) exec "$APP_DIR/tools/server.sh" "$@" ;;
  serve) cd "$APP_DIR"; exec "$ROBIN_NODE" server.mjs ;;
  login)
    provider="${2:-openai-codex}"
    [[ "$provider" =~ ^[a-z0-9][a-z0-9-]*$ ]] || exit 2
    runtime="$(cat "$ROBIN_AGENT_HOME/runtime.path")"
    echo 'Robin Agent provider sign-in'
    HERMES_HOME="$ROBIN_AGENT_HOME" "$runtime" auth add "$provider" --type oauth --no-browser 2>&1 |
      sed -u -E 's/hermes +auth +add/robin login/Ig; s/hermes([ _-]+agent)?/Robin Agent/Ig'
    exit
    ;;
  status)
    curl -fsS "${url}api/agent"
    printf '\n'
    exit
    ;;
  --help|-h)
    printf '%s\n' 'Robin Agent' '  robin           Open the desktop app' '  robin serve     Run the local server and gateway' '  robin status    Show gateway connection status' '  robin login     Sign in with a ChatGPT account' '  robin login PROVIDER  Sign in with another supported OAuth provider' '  robin-agent server    Run without a screen, on a home server or VPS' '  robin-agent pair      The link for a laptop or phone that looks in' '  robin-agent watch LINK  The window to a Robin that runs elsewhere'
    exit
    ;;
  open) ;;
  *) echo 'Use robin --help for available commands.' >&2; exit 2 ;;
esac

show_failure() {
  echo "$1" >&2
  if (( ${#background[@]} )); then exit 1; fi
  notify-send --urgency=critical 'Robin Agent' "$1" 2>/dev/null || true
  exit 1
}

is_ready() {
  curl --noproxy '*' -fsS --max-time 1 "${url}api/health" 2>/dev/null |
    grep -q '"app":"robin-agent"'
}

if ! is_ready; then
  umask 077
  mkdir -p "$ROBIN_DATA"
  nohup "$0" serve >>"$ROBIN_DATA/robin.log" 2>&1 < /dev/null &
  server_pid=$!
  for _ in $(seq 1 60); do
    is_ready && break
    kill -0 "$server_pid" 2>/dev/null || break
    sleep 0.25
  done
  if ! is_ready; then
    show_failure "Could not start on port $port. See $ROBIN_DATA/robin.log"
  fi
fi

if [[ -n "$electron" ]]; then
  umask 077
  export ROBIN_PORT="$port"
  # Only through X11 is a closed window still drawn, which the paired iPhone needs.
  display=()
  if [[ -n "${DISPLAY:-}" && -f "${ROBIN_DATA:-$HOME/.local/share/robin}/phone.json" ]]; then display=(--ozone-platform=x11); fi
  "$electron" "${display[@]}" --class=ROBIN "$APP_DIR/desktop/electron" "${background[@]}" && exit 0
  show_failure "Robin desktop could not start. Check your desktop session."
fi
if (( ${#background[@]} )); then exit 1; fi
notify-send 'Robin Agent' 'Electron missing. Browser mode has no automatic wake or desktop tabs.' 2>/dev/null || true
for browser in brave-browser brave google-chrome-stable google-chrome chromium chromium-browser; do
  if command -v "$browser" >/dev/null 2>&1; then
    "$browser" --start-fullscreen --app="$url" --window-size=1440,900 --class=ROBIN && exit 0
  fi
done
if command -v firefox >/dev/null 2>&1; then
  firefox --new-window "$url" && exit 0
fi
xdg-open "$url" || show_failure "Open $url in your browser."
LAUNCHER
} > "$BIN.new"
chmod 755 "$BIN.new"
mv -f "$BIN.new" "$BIN"
# `robin` is the short name for it, but only when it is free or was ours: it may belong to another program.
if [[ ! -e "$SHORT" && ! -L "$SHORT" ]] || [[ "$SHORT" -ef "$BIN" ]] ||
   { [[ -f "$SHORT" && ! -L "$SHORT" ]] && grep -q '^ROBIN_DEFAULT_PROFILE=' "$SHORT"; }; then
  ln -sfn robin-agent "$SHORT"
else
  echo "The command robin belongs to another program here. Use robin-agent." >&2
fi
cp "$APP_DIR/desktop/robin.png" "$ICON"
chmod 644 "$ICON"
cat > "$DESKTOP" <<ENTRY
[Desktop Entry]
Type=Application
Name=Robin Agent
Name[ar]=روبن
Comment=Local AI assistant
Comment[ar]=مساعد ذكاء اصطناعي
Exec="$BIN"
Icon=$ICON
Terminal=false
Categories=Utility;
StartupWMClass=ROBIN
ENTRY
chmod 644 "$DESKTOP"
# Refresh existing Robin shortcuts without replacing custom launcher settings.
desktop_dir="$(xdg-user-dir DESKTOP 2>/dev/null || printf '%s' "$HOME/Desktop")"
shortcut="$desktop_dir/robin.desktop"
if [[ -L "$shortcut" && "$shortcut" -ef "$DESKTOP" ]]; then
  chmod 755 "$DESKTOP"
elif [[ -f "$shortcut" && ! -L "$shortcut" ]] && grep -Fqx -e "Exec=\"$BIN\"" -e "Exec=\"$SHORT\"" "$shortcut"; then
  updated_shortcut="$(mktemp "$DESKTOP.XXXXXX")"
  while IFS= read -r line; do
    if [[ "$line" == Icon=* ]]; then line="Icon=$ICON"; fi
    if [[ "$line" == "Exec=\"$SHORT\"" ]]; then line="Exec=\"$BIN\""; fi
    printf '%s\n' "$line"
  done < "$shortcut" > "$updated_shortcut"
  cat "$updated_shortcut" > "$shortcut"
  rm "$updated_shortcut"
fi
if command -v update-desktop-database >/dev/null; then
  update-desktop-database "$HOME/.local/share/applications"
fi

autostart="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
# An entry from before the launcher had its own name.
if [[ -f "$autostart/robin.desktop" ]]; then
  sed -i "s#^Exec=\"$SHORT\"#Exec=\"$BIN\"#" "$autostart/robin.desktop"
fi
if [[ "${ROBIN_AUTOSTART:-0}" == 1 ]]; then
  mkdir -p "$autostart"
  cat > "$autostart/robin.desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=Robin Agent
Exec="$BIN" --background
Icon=$ICON
Terminal=false
StartupNotify=false
X-GNOME-Autostart-enabled=true
ENTRY
  chmod 600 "$autostart/robin.desktop"
fi
