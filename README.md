[العربية](README.ar.md) | **English**

<div align="center">

# Robin

**A voice assistant that lives on your Linux desktop — you talk, it works.**

![Robin's home screen](docs/screens/home.jpg)

</div>

Say **"Hey Robin"** and it wakes up. Ask in English or Egyptian Arabic, and Robin plans the job, shows you a checklist, does the work on your own computer, and answers out loud. It reads and drafts your mail, fills your Google Sheets, answers WhatsApp, plays your music, drives the TV, opens websites, and runs terminal commands — and it stops and asks before anything that sends, changes or deletes.

Hearing, the voice, memory and every desktop action run **on your machine**. Only the language model is remote, reached through the command-line tools you already sign in to. No API keys are stored.

> **Licence:** free for individuals to try, use and change for personal use. **Companies and any commercial use need a written licence** — see [LICENSE](LICENSE).

## Contents

- [What Robin can do](#what-robin-can-do)
- [The voice](#the-voice)
- [A manager with a team](#a-manager-with-a-team)
- [Safety and approvals](#safety-and-approvals)
- [Memory and skills](#memory-and-skills)
- [Models and limits](#models-and-limits)
- [The iPhone app](#the-iphone-app)
- [Install and run](#install-and-run)
- [How it is built](#how-it-is-built)
- [Tests](#tests)
- [Licence](#licence)

## What Robin can do

![Capabilities panel](docs/screens/capabilities.jpg)

| Area | What it does |
|---|---|
| **Mail** | Reads your inbox, judges the last 20 messages in one step, highlights what matters, and writes replies as drafts. You press Send. |
| **Google** | Gmail, Calendar, Drive, Docs, Sheets, Slides, Contacts, Tasks, Forms, YouTube, Meet, Chat and Classroom. Sheet edits change only the cells it found by header and row, and are read back before Robin reports them. |
| **WhatsApp & WeChat** | Reads chats, transcribes voice notes locally, announces new messages, knows which ones you already answered, and replies when you ask. |
| **Web** | Websites open on the right side of the screen while Robin stays on the left, so you see what it sees. |
| **Music** | YouTube Music with synced lyrics, controlled by voice. |
| **TV** | Android TV on your home network over ADB: open apps, play, pause, volume. |
| **Computer** | Files in your home folder, screenshots, apps, system status (CPU, memory, GPU, disk, temperatures), and shell commands in a live terminal you can watch. |
| **Reminders** | Read-only checks of inbox, calendar and tasks on a schedule, a local to-do list and timers. |
| **GitHub** | Sign in once and ask about your repositories. |

## The voice

![Robin listening](docs/screens/listening.jpg)

- **Wake word.** "Hey Robin" opens the window with the microphone on. While the window is open it keeps listening — no button needed.
- **Hearing.** Whisper `large-v3-turbo` on your own GPU (about ten times faster than on the CPU), with noise and distance checks.
- **Only you.** A voiceprint made on your machine checks that the voice is yours before a request is accepted. No audio is stored or sent.
- **Your words.** A personal dictionary fixes names and terms the recogniser usually mishears.
- **Speaking.** Kokoro, a natural local voice, with echo protection, so Robin never hears itself. Talk over it and it stops.

![Voice settings](docs/screens/voice.jpg)

## Instant answers

Plain questions never wait for the model. The time and date, "how much storage is left?", "is the laptop hot?", "when is Codex back?", "open WhatsApp", timers, music and small talk are answered on the computer itself in under a second — in English or Arabic, even when the words were misheard a little. Anything that is real work still goes to the model.

## A manager with a team

Short jobs Robin does itself. Bigger jobs go to **named helpers** that work side by side — up to five at once — each with its own checklist and live terminal on the board. Ask "how is Nova doing?", tell a helper more while it works, or stop it by name. A request with several parts always gets a checklist before any tool runs, so you see the plan before the work.

## Safety and approvals

- Sending, changing and deleting need your click — unless you yourself asked for exactly that message.
- Destructive shell commands and system administration are refused.
- Permissions you grant can be revoked at any time.
- Secrets are hidden from logs and from what the model sees.
- When something is unavailable Robin says so plainly instead of inventing a result.

![System guardian](docs/screens/guardian.jpg)

## Memory and skills

Robin remembers facts you ask it to keep, recalls past jobs with the tool steps that really ran, and learns **skills**: a procedure you describe once ("weekly backup: …") that it can repeat on request.

![Memory and skills](docs/screens/memory.jpg)

## Models and limits

![Model choice](docs/screens/models.jpg)

Robin works through the command-line tools you already use — **Codex**, **OpenCode** (including free models) and **Claude Code** — signed in with your own accounts. The top bar shows what is left of each plan. When one plan's limit is reached, Robin moves to the next on its own (Codex → OpenCode), keeps the conversation, and comes back when the limit resets.

## The iPhone app

`ios/` is a small SwiftUI app that brings Robin to your phone on the home network or over Tailscale. It pairs by scanning a QR code on the laptop, keeps the key in the iPhone Keychain, and trusts only your laptop's own certificate. The screens come from the laptop, so most changes need no new build.

- **Opens at once** on the laptop address that worked last time, and looks for another only when that fails.
- **Siri and the Action button:** "Ask Robin" sends a request without opening the app, and Siri reads the answer back. The same action works in the Shortcuts app, so it can sit in the share sheet ("send this page to Robin"), and `robin://ask?text=…` works from any app.
- **Smooth sites:** WhatsApp, Gmail and other sites arrive as pictures on one open line, sharper on a fast network and lighter on a slow one.
- **A tap in the hand** when Robin starts hearing you and when a job is done. Build it with the **iOS build** workflow (it makes an unsigned `Robin.ipa`), or locally with `xcodegen generate` in `ios/`.

## Install and run

| Requirement | |
|---|---|
| Linux desktop | KDE Plasma (Wayland or X11) |
| Node.js | 20 or newer |
| Python | 3.13 with `uv` — the voice installs its own environment |
| PipeWire | microphone and echo cancellation |
| A model CLI | at least one of `codex`, `opencode`, `claude`, signed in |
| NVIDIA GPU | optional; makes hearing about ten times faster |

```bash
./install.sh          # agent runtime, plugins and the launcher
robin                 # open the app (starts the local server when needed)
robin status          # is the agent gateway up?
```

The server listens on `127.0.0.1:17170` only. The app also runs as the user service `app-robin@autostart.service`, which restarts it after a crash; after a restart Robin starts hidden, waiting for "Hey Robin".

Your data stays in `~/.local/share/robin` (`ROBIN_DATA`); the agent profile, with the model choice and Robin's personality (`SOUL.md`), is in `~/.local/share/robin/agent` (`ROBIN_AGENT_HOME`).

## How it is built

```
voice.py ──► Electron (main.cjs) ──► bridge.js (the board) ──► server.mjs :17170
 Whisper, voiceprint,                 decides: Robin or a helper     job queue, 5 lanes
 dictionary, Kokoro                                                    │
                                                                       ▼
                     desktop tools ◄── desktop.sock ◄── robin_workspace ◄── agent engine :8643
                     mail, Sheets, WhatsApp, music, TV, terminal              model CLIs
```

The full map, file by file, is in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** (Arabic). `tools/deploy-live.sh` copies changed plugins into a running install with backups and refuses to restart while a job is running.

## Tests

```bash
ROBIN_DATA=$(mktemp -d) ROBIN_AGENT_HOME=$(mktemp -d) npm test   # Node tests, including the real page in a browser
npm run test:live                                                  # against the running app
```

Python checks for the voice and providers are in `test/*.py`. Every push runs the tests on GitHub, and a pre-push check (`tools/install-hooks.sh`) blocks phone numbers, email addresses and tokens from leaving the machine.

## How it started

The first version had a purple "neural core" interface; the pictures are in [docs/first-design](docs/first-design).

<p>
<img src="docs/first-design/idle.jpg" width="49%" alt="The first design">
<img src="docs/first-design/subagents.jpg" width="49%" alt="Helpers on the orbit in the first design">
</p>

## Licence

**Robin Personal Use License** — see [LICENSE](LICENSE).

- ✅ Individuals may use, run, study, change and share Robin for personal, non-commercial use, free of charge.
- ❌ Companies, organisations and any commercial use need a written licence from the author. Use without one breaches the licence and may lead to legal action.
- Files derived from other projects keep their own licences, listed in [NOTICE](NOTICE).

For a company licence, contact [@KEPV18](https://github.com/KEPV18).
