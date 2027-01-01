#!/usr/bin/env bash
# Robin on a home server or VPS, with no screen; the laptop and the phone only look in.
#   robin-agent server           run it here, without a screen (this is what the service does)
#   robin-agent server install   keep it running day and night, also after a restart of the computer
#   robin-agent pair [--new]     the link for the laptop, and the picture for the phone. --new shuts out everything paired before
#   robin-agent watch [LINK]     on the laptop: the window to a Robin that runs elsewhere
set -euo pipefail
app="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
export ROBIN_DATA="${ROBIN_DATA:-$HOME/.local/share/robin}"
export ROBIN_AGENT_HOME="${ROBIN_AGENT_HOME:-$ROBIN_DATA/agent}"
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.local/npm/bin:$PATH"
electron="$(command -v electron43 || true)"
[[ -z "$electron" && -x "$app/desktop/electron/node_modules/.bin/electron" ]] && electron="$app/desktop/electron/node_modules/.bin/electron"
need_window() { [[ -n "$electron" ]] || { echo 'Electron 43 is missing. Run install.sh first.' >&2; exit 1; }; }

case "${1:-}" in
server)
  need_window
  if [[ "${2:-}" == install ]]; then
    # A server has fewer libraries than a desktop. Say which are missing before anything is switched on.
    binary="$app/desktop/electron/node_modules/electron/dist/electron"
    if [[ -x "$binary" ]] && missing="$(ldd "$binary" | awk '/not found/ {print $1}')" && [[ -n "$missing" ]]; then
      echo "These libraries are missing: ${missing//$'\n'/ }" >&2
      echo 'Ubuntu/Debian: sudo apt install libnss3 libgtk-3-0t64 libgbm1 libasound2t64   (without "t64" before Ubuntu 24.04)' >&2
      exit 1
    fi
    unit="$HOME/.config/systemd/user/robin-server.service"
    mkdir -p "$(dirname "$unit")"
    cat >"$unit" <<UNIT
[Unit]
Description=Robin without a screen
After=network-online.target

[Service]
ExecStart=/usr/bin/env bash "$app/tools/server.sh" server
Environment="ROBIN_DATA=$ROBIN_DATA" "ROBIN_AGENT_HOME=$ROBIN_AGENT_HOME" "PATH=$PATH"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    systemctl --user enable --now robin-server.service
    if [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != yes ]]; then
      echo 'One more step, or Robin stops when you sign out:  sudo loginctl enable-linger '"$USER"
    fi
    for _ in $(seq 1 30); do sleep 1; [[ -S "$ROBIN_AGENT_HOME/desktop.sock" ]] && break; done
    if ! systemctl --user is-active --quiet robin-server.service || [[ ! -S "$ROBIN_AGENT_HOME/desktop.sock" ]]; then
      echo 'Robin did not start. The last lines of his log:' >&2
      journalctl --user -u robin-server.service -n 15 --no-pager -o cat >&2 || true
      echo "If they speak of a sandbox (Ubuntu 24.04 or later):  sudo chown root '${binary%/*}/chrome-sandbox' && sudo chmod 4755 '${binary%/*}/chrome-sandbox'" >&2
      exit 1
    fi
    echo 'Robin runs. Next:  robin-agent pair'
    exit
  fi
  port="${ROBIN_PORT:-17170}"
  if curl --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then
    echo "Robin runs here already (port $port)." >&2; exit 1
  fi
  umask 077; mkdir -p "$ROBIN_DATA"
  export ROBIN_PORT="$port" ROBIN_AUTO_VOICE=0 ROBIN_NO_VOICE="${ROBIN_NO_VOICE:-1}"
  cd "$app"
  node server.mjs & core=$!
  trap 'kill "$core" ${window:+"$window"} 2>/dev/null || true; wait' EXIT
  trap 'exit 0' TERM INT
  for _ in $(seq 1 60); do curl --noproxy '*' -fsS --max-time 1 "http://127.0.0.1:$port/api/health" >/dev/null 2>&1 && break; kill -0 "$core"; sleep 0.25; done
  # No screen and no graphics card are needed. The window stays closed until somebody looks in, which costs next to nothing.
  env -u DISPLAY -u WAYLAND_DISPLAY "$electron" --ozone-platform=headless --ozone-override-screen-size=1600,900 --disable-gpu "$app/desktop/electron" --robin-background & window=$!
  # When one of the two ends, the other ends too, and the service starts both again.
  wait -n "$core" "$window" || true
  exit 1
  ;;
pair)
  command -v openssl >/dev/null || { echo 'openssl is missing.' >&2; exit 1; }
  link="$(node -e '
    const {Pairing}=require(process.argv[1]+"/desktop/electron/phone/remote.cjs");
    const p=new Pairing(process.env.ROBIN_DATA);
    console.log(p.link(process.argv[2]==="--new"?p.create():p.read()||p.create()));' "$app" "${2:-}")"
  echo 'This link opens Robin. Give it to nobody.'
  echo; echo "On the laptop:  robin-agent watch '$link'"; echo
  if command -v qrencode >/dev/null; then echo 'On the phone, scan this with the Robin app:'; qrencode -t ANSIUTF8 -m 1 <<<"$link"; fi
  ;;
watch)
  need_window
  if [[ -n "${2:-}" ]]; then
    node -e 'process.exit(require(process.argv[1]+"/desktop/viewer/link.cjs").parse(process.argv[2])?0:1)' "$app" "$2" || { echo 'That is not a pairing link of Robin.' >&2; exit 1; }
    (umask 077; printf '%s\n' "$2" >"${ROBIN_WATCH_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/robin-watch}")
  fi
  exec "$electron" --class=robin-viewer "$app/desktop/viewer"
  ;;
*) sed -n '2,6p' "$0" >&2; exit 2 ;;
esac
