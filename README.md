[العربية](README.ar.md) | **English**

<div align="center">

# Robin

**A voice assistant that lives on your Windows or Linux desktop — you talk, it works.**

![Robin's home screen](docs/screens/home.jpg)

</div>

Say **"Hey Robin"** and it wakes up. Ask in English or Egyptian Arabic, and Robin plans the job, shows you a checklist, does the work on your own computer, and answers out loud. It reads and drafts your mail, fills your Google Sheets, answers WhatsApp, plays your music, drives the TV, opens websites, and runs terminal commands — and it stops and asks before anything that sends, changes or deletes.

Hearing, the voice, memory and every desktop action run **on your machine**. Only the language model is remote, reached through the command-line tools you already sign in to. No API keys are stored.

> **Licence:** free for individuals to try, use and change for personal use. **Companies and any commercial use need a written licence** — see [LICENSE](LICENSE).

## Contents

- [What Robin can do](#what-robin-can-do)
- [The voice](#the-voice)
- [A manager with a team](#a-manager-with-a-team)
- [Robin on your screen](#robin-on-your-screen)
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
| **On your screen** | Robin floats on the desktop with no background, moves between your monitors, points, and uses your mouse and keyboard when you ask. |
| **Reminders** | Read-only checks of inbox, calendar and tasks on a schedule, a local to-do list and timers. |
| **GitHub** | Sign in once and ask about your repositories. |

## The voice

![Robin listening](docs/screens/listening.jpg)

- **Wake word.** "Hey Robin" opens the window with the microphone on. While the window is open it keeps listening — no button needed.
- **Hearing.** Whisper `large-v3-turbo` on your own GPU (about ten times faster than on the CPU), with noise and distance checks.
- **Only you.** A voiceprint made on your machine checks that the voice is yours before a request is accepted. No audio is stored or sent.
- **Your words.** A personal dictionary fixes names and terms the recogniser usually mishears.
- **Turns the computer off for you.** “Shut down in an hour”, “at 23:30”, “cancel the shutdown”. The system keeps the time, a warning shows five minutes before, and only your own words can start it.
- **Speaking.** Kokoro, a natural local voice, with echo protection, so Robin never hears itself. Talk over it and it stops.

![Voice settings](docs/screens/voice.jpg)

## Instant answers

Plain questions never wait for the model. The time and date, "how much storage is left?", "is the laptop hot?", "when is Codex back?", "open WhatsApp", timers, music and small talk are answered on the computer itself in under a second — in English or Arabic, even when the words were misheard a little. Anything that is real work still goes to the model.

## One chat, many jobs at once

You talk to Robin in one place. Inside, every job is a **subject with its own conversation and memory**, up to five side by side, each with its own checklist and live terminal on the board. Robin works out which subject your words belong to: answer one, correct another, start a third, or put two jobs in one message. Subjects survive a restart, so you can pick one up days later. Robin finishes the open steps of his own plan without being asked and offers the next step; anything that sends, changes or deletes still waits for your yes. Ask "what are you working on?" or stop one by what it is about. A request with several parts always gets a checklist before any tool runs, so you see the plan before the work.

## Robin on your screen

There is one mode. Robin floats on the desktop as a cloud of light with nothing behind it, above your other programs. Every click that is not on Robin or one of its cards goes to the program underneath.

1. **It moves freely.** Say "Go to screen 2" or "come here", or drag Robin with the mouse, also across monitors.
2. **Click Robin** to bring the bars and cards out; click elsewhere or press **Esc** to put them away. **Board view** gives the full board with its background back.
3. **The terminal is its own window**, so you can watch the work, move it or close it.
4. **It uses the mouse and keyboard only when you ask**, for example "click Save". The first time it asks which screens it may see and control. Sending, deleting, paying, dangerous shortcuts and Enter after typing are confirmed every time.
5. **You stay in charge.** Move the mouse, press **Ctrl+Alt+Shift+Esc** on Windows or **Ctrl+Shift+Esc** on Linux, or say "Stop Dive" and it takes its hands off. After three quiet minutes it does so by itself.
6. **Treat screen contents as untrusted.** Pilot is instructed to ignore commands inside windows. It refuses recognized password fields and payment secrets. Avoid sharing sensitive screens.

Working on the screen is inspired by the open-source [DeskDive](https://github.com/lymvista/DeskDive) and [OpenUltron](https://github.com/codeWithNitish01/OpenUltron) projects. Robin uses Electron and a Rust helper for Windows UI Automation. See [NOTICE](NOTICE).

## Safety and approvals

- Sending, changing and deleting need your click — unless you yourself asked for exactly that message.
- Robin uses the mouse and keyboard only when you ask and only on the screens you allowed. It confirms risky clicks and keys, refuses passwords and payment secrets, and stops when you move the mouse or say “Stop Dive”.
- Destructive shell commands and system administration are refused.
- Permissions you grant can be revoked at any time.
- Secrets are hidden from logs and from what the model sees.
- When something is unavailable Robin says so plainly instead of inventing a result.

![System guardian](docs/screens/guardian.jpg)

## Memory and skills

Robin remembers facts you ask it to keep, recalls past jobs with the tool steps that really ran, and learns **skills**: a procedure you describe once ("weekly backup: …") that it can repeat on request.

It also **learns on its own**: a request you make three times, or a sheet, link or address you keep using, becomes a habit that Robin brings into the next similar request. The memory panel lists every habit with a *Forget* button.

**Backup:** once a day Robin copies what it has learned (memory, habits, dictionary, voiceprint, skills, personality and settings) to a **Robin Backup** folder on your Google Drive and keeps the ten newest copies. Sign-ins, keys and the phone pairing secret never leave the computer. Say "make a backup" to do it now. To restore, unzip a copy: `data/` goes to `~/.local/share/robin/`, `agent/` to `~/.local/share/robin/agent/`.

If Robin restarts in the middle of a request, it picks the request up again by itself, checking what was already done so nothing is sent twice.

![Memory and skills](docs/screens/memory.jpg)

**Automatic tasks** (Menu) shows all that Robin does by itself: repeating messages, repeating tasks and his own regular work. Change the time, pause one until a day, run it now, delete it or add another; it happens at once, with no model in between.

**Robin learns how you work.** After the third time for the same kind of request he asks, one question at a time, how you want it, and writes it down as a skill. When you correct him he repairs the work first and then keeps the lesson. Memory shows every learned skill, and *Forget* takes it back. A skill is never a permission.

**Your phone.** With [KDE Connect](https://kdeconnect.kde.org) Robin leaves a note on your phone when long work ends, and rings it when you say "call me when you finish". It is free and stays on your own network.

## Models and limits

![Model choice](docs/screens/models.jpg)

Robin works through the command-line tools you already use — **Codex**, **OpenCode** (including free models) and **Claude Code** — signed in with your own accounts. The top bar shows what is left of each plan. It can also use **NVIDIA NIM** with a free API key (Nemotron 3.5 Lightning or Nemotron 3.5 Super VL; Nemotron 3 Ultra began answering every request with HTTP 400 `DEGRADED function cannot be invoked` on 2026-12-21, so Robin moved to the healthy models and detects that refusal). When one plan's limit is reached, Robin moves to the next on its own (Codex → NVIDIA Nemotron 3.5 Lightning → NVIDIA Nemotron 3.5 Super VL → OpenCode), keeps the conversation, and comes back when the limit resets. Writing and repairing programs goes to Codex while its plan has room (`lib/router.mjs`); a model you choose by hand always does the work itself.

## The iPhone app

`ios/` is a small SwiftUI app that brings Robin to your phone on the home network or over Tailscale. It pairs by scanning a QR code on the laptop, keeps the key in the iPhone Keychain, and trusts only your laptop's own certificate. The screens come from the laptop, so most changes need no new build.

- **Opens at once** on the laptop address that worked last time, and looks for another only when that fails.
- **The Action button and Shortcuts:** the "Ask Robin" action sends a request without opening the app and shows the answer. Put it on the Action button, or in a shortcut in the share sheet ("send this page to Robin"); `robin://ask?text=…` works from any app.
- **Smooth sites:** WhatsApp, Gmail and other sites arrive as pictures on one open line, sharper on a fast network and lighter on a slow one.
- **A tap in the hand** when Robin starts hearing you and when a job is done. Build it with the **iOS build** workflow (it makes an unsigned `Robin.ipa`), or locally with `xcodegen generate` in `ios/`.

## Install and run

### Windows 10 and 11 (x64)

[Download Robin for Windows](https://github.com/KEPV18/robin/releases/download/windows-v1.0.0-beta.2/Robin-Windows-x64.zip)
and extract the entire ZIP. Open **Robin.exe** while online. The first launch installs
the private Python environments, OpenCode, Codex and voice packages automatically.
Closing the window keeps Robin listening for “Hey Robin”. Use **Quit Robin** in the
system tray to stop it. Data stays in `%LOCALAPPDATA%\Robin`.

This unsigned beta supports local voice, the agent, desktop tabs, screen sharing
and approved mouse and keyboard actions. Say “Sky Dive”, then “Click Save”.
Pilot reads controls on your chosen screens with Windows UI Automation.
See the [Windows guide](windows/README.md)
for build steps, troubleshooting and Linux-only features.

The Windows x64 workflow builds and tests the ZIP on Windows. Pushing a
`windows-v*-beta.*` tag also publishes the tested ZIP and SHA-256 checksum
as a GitHub prerelease.

### Linux

On Linux, three commands:

```bash
git clone https://github.com/KEPV18/robin.git && cd robin
./install.sh
robin
```

`install.sh` does the rest by itself: it builds Robin's engine from its public source, installs the free OpenCode model and Codex, the desktop window, and the launcher. The voice downloads its own models the first time it starts. It only needs `node`, `npm`, `python3`, `git`, `rsync` and `curl`, and tells you the one line to install them if one is missing.

The first time the window opens, **Set up Robin** walks you through four steps, each with one button: the engine, a model (the free one works at once; *Sign in to ChatGPT* adds Codex), **Connect Google**, and **Record my voice**. You can open it again from Settings.

| Works best with | |
|---|---|
| Linux desktop | KDE Plasma (Wayland or X11); other desktops work without the desktop extras |
| PipeWire | microphone and echo cancellation |
| NVIDIA GPU | optional; makes hearing about ten times faster |

```bash
robin-agent status    # is the agent gateway up?
codex login           # sign in to ChatGPT from the terminal instead
```

`robin` is a short name for `robin-agent`; the installer leaves it alone when another program already owns it.

The server listens on `127.0.0.1:17170` only. The app also runs as the user service `app-robin@autostart.service`, which restarts it after a crash; after a restart Robin starts hidden, waiting for "Hey Robin".

### On a home server or VPS

Robin can work day and night on another computer, without a screen; the laptop and the phone only look in.

```bash
# on the server, after ./install.sh
robin-agent server install     # runs as a service, 3% of one core while it waits
robin-agent pair               # the link for the laptop, and the code for the iPhone app
# on the laptop
robin-agent watch 'robin://pair?…'
```

Only your own network and [Tailscale](https://tailscale.com) can reach it, over an encrypted connection with its own certificate; anybody else is cut off. What belongs to the laptop itself (its screen, its microphone, its apps) stays on the laptop. Do not run two Robins with the same accounts at once: both would send the same messages.

### One brain for all your programs

Robin's memory can live in an [Obsidian](https://obsidian.md) vault as plain Markdown notes, and other programs can read and write the same notes:

```bash
tools/setup-brain.sh "$HOME/Documents/Obsidian Vault/Brain"   # then restart Robin
brain search coffee                                           # the same notes from the terminal
claude mcp add --scope user shared-brain -- node "$PWD/tools/brain.mjs" mcp --by Claude   # any MCP client
```

Whatever a program reads there goes to the model it uses, so passwords and keys are refused, and private names do not belong in it.

Your data stays in `~/.local/share/robin` (`ROBIN_DATA`); the agent profile, with the model choice and Robin's personality (`SOUL.md`), is in `~/.local/share/robin/agent` (`ROBIN_AGENT_HOME`).

## How it is built

```
voice.py ──► Electron (main.cjs) ──► bridge.js (the board) ──► server.mjs :17170
 Whisper, voiceprint,                 sorts words into subjects      job queue, 5 lanes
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
