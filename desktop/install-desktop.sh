#!/usr/bin/env bash
# Adds ROBIN to the application menu and installs the launcher.
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$HOME/.local/bin/robin"
ICON="$HOME/.local/share/icons/robin.svg"
DESKTOP="$HOME/.local/share/applications/robin.desktop"

mkdir -p "$HOME/.local/bin" "$HOME/.local/share/icons" "$HOME/.local/share/applications"

cat > "$BIN" <<LAUNCHER
#!/usr/bin/env bash
# ROBIN launcher: start the local server if it is not up, then open the app window.
APP_DIR="$APP_DIR"
PORT="\${ROBIN_PORT:-7070}"
URL="http://127.0.0.1:\$PORT/"

if ! curl -sf "\${URL}api/health" >/dev/null 2>&1; then
  ( cd "\$APP_DIR" && nohup node server.mjs >> "\$HOME/.local/share/robin.log" 2>&1 & )
  for _ in \$(seq 1 60); do
    curl -sf "\${URL}api/health" >/dev/null 2>&1 && break
    sleep 0.25
  done
fi

for b in brave-browser brave google-chrome-stable google-chrome chromium chromium-browser; do
  if command -v "\$b" >/dev/null 2>&1; then
    exec "\$b" --app="\$URL" --window-size=1440,900 --class=ROBIN
  fi
done
if command -v firefox >/dev/null 2>&1; then
  exec firefox --new-window "\$URL"
fi
exec xdg-open "\$URL"
LAUNCHER
chmod +x "$BIN"

cp "$APP_DIR/desktop/robin.svg" "$ICON"

cat > "$DESKTOP" <<ENTRY
[Desktop Entry]
Type=Application
Name=ROBIN
Name[ar]=فريداي
Comment=Local agent console
Comment[ar]=مساعد محلي على جهازك
Exec=$BIN
Icon=$ICON
Terminal=false
Categories=Utility;Development;
StartupWMClass=ROBIN
ENTRY

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$HOME/.local/share/applications" || true
echo "تم. هتلاقي ROBIN في قائمة التطبيقات."
