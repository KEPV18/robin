[العربية](README.ar.md) | **English**

# Robin — a voice assistant on your own Linux desktop

Robin is a desktop assistant you talk to. It listens on your microphone, understands English and Arabic, answers out loud, and does real work on your computer: mail, Google Sheets and Drive, WhatsApp and WeChat, websites, music, a TV on your network, and terminal commands — always behind on-screen approvals for anything that sends, changes or deletes.

Speech recognition, the voice, memory and all desktop actions run on your machine. Only the language model is remote, reached through the command-line tools you already sign in to (Claude Code, Codex, OpenCode). No API key is stored for them.

How the code fits together, file by file: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** (Arabic).

## What it does

- **Voice first.** "Hey Robin" opens the window with the microphone on; while it is open it keeps listening. Local Whisper (`large-v3-turbo`, on the GPU when plugged in) hears requests, a local voiceprint checks they are yours, and Kokoro speaks the answer.
- **A manager with helpers.** Short jobs Robin does itself. Bigger jobs go to named helpers that run side by side (up to five), each with its own checklist and live terminal on screen. Ask how a helper is doing, tell it more, or stop it by name.
- **Plans you can see.** A request with several parts gets a checklist before any tool runs.
- **Desktop tools.** Websites open on the right while Robin stays on the left. Gmail panel (drafts only — you send), Google Sheets/Drive commands, WhatsApp Web (reads chats, transcribes voice notes locally, announces new messages, knows which ones you already answered), WeChat, YouTube Music with synced lyrics, Android TV over ADB, GitHub.
- **Approvals.** Sending, changing and deleting need your click, unless you yourself asked for exactly that message. Permissions can be revoked any time.
- **Phone.** An optional iPhone companion over an encrypted connection on the home network.
- **Model fallback.** When one plan's usage limit is reached, Robin moves to the next (Codex → Claude → OpenCode) and shows what is left of each.

## Requirements

| | |
|---|---|
| Linux desktop | KDE Plasma (Wayland or X11) |
| Node.js | 20 or newer |
| Python | 3.13 with `uv` (the voice installs its own environment) |
| PipeWire | microphone and echo cancellation |
| A model CLI | at least one of `claude`, `codex`, `opencode`, signed in |
| NVIDIA GPU | optional; makes hearing about ten times faster |

## Install and run

```bash
./install.sh                     # private agent runtime, plugins, launcher
robin                            # open the app (starts the local server if needed)
robin status                     # is the agent gateway up?
```

The server listens on `127.0.0.1:17170` only. The app also runs as the user service `app-robin@autostart.service`, which restarts it after a crash; a restart starts Robin hidden, waiting for "Hey Robin".

Data lives in `~/.local/share/robin` (`ROBIN_DATA`); the agent profile, including the model choice and personality (`SOUL.md`), in `~/.local/share/robin/agent` (`ROBIN_AGENT_HOME`).

## iPhone app

`ios/` holds a small SwiftUI app that talks to Robin from an iPhone. It pairs by scanning the code the desktop app shows, keeps the key in the Keychain, and accepts only the laptop's own certificate. The screens themselves come from the laptop (`desktop/electron/phone/`), so most changes need no new build. Build it with the "iOS build" workflow (started by hand; it makes an unsigned `Robin.ipa`), or locally with `xcodegen generate` in `ios/`.

## Tests

```bash
ROBIN_DATA=$(mktemp -d) ROBIN_AGENT_HOME=$(mktemp -d) npm test   # 81 Node tests
npm run test:live                                                  # against the running app
```

Python checks for the voice and providers are in `test/*.py`.

## Licence

MIT. Some features follow ideas from [Cindy](https://github.com/makecindy/cindy) (Apache-2.0); see `NOTICE`.
