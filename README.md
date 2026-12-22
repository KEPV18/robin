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
- [Dive mode](#dive-mode)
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
| **Dive / Pilot** | Robin leaves its panel and steps onto the monitors you pick — watching, walking its companion around, pointing, annotating and using your mouse and keyboard only on those screens. Pilot adds one-command-per-line desktop operation with a visible AI cursor and top status pill. |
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

## One chat, many jobs at once

You talk to Robin in one place. Inside, every job is a **subject with its own conversation and memory**, up to five side by side, each with its own checklist and live terminal on the board. Robin works out which subject your words belong to: answer one, correct another, start a third, or put two jobs in one message. Subjects survive a restart, so you can pick one up days later. Robin finishes the open steps of his own plan without being asked and offers the next step; anything that sends, changes or deletes still waits for your yes. Ask "what are you working on?" or stop one by what it is about. A request with several parts always gets a checklist before any tool runs, so you see the plan before the work.

## Dive mode

**Dive** lets Robin leave its panel and work on your real screens. Start it yourself with the **Dive** button or by saying **"Start Dive"**; the model can never start it on its own.

1. **You pick the screens.** Robin captures each monitor and shows labeled thumbnails — tick only the displays it may see and control. Its main panel hides, its voice stays listening, and a small always-on-top Dive bar stays in reach.
2. **Robin is on those screens.** A transparent click-through companion walks across the selected monitors, shows speech bubbles and annotations, and sees them only when it observes. It cannot observe or act on screens you did not tick.
3. **Control stays scoped and confirmed.** Moving, clicking, dragging, scrolling, typing and keyboard shortcuts use the same coordinate layout and mouse/keyboard control as Robin's normal screen tool, restricted to the selected screens. Sending, deleting, paying, dangerous shortcuts, Enter after typing, and multi-line typing ask for confirmation on the Dive bar every time — never saved as "always allow."
4. **You stay in charge.** Pause stops Robin from seeing or acting until Resume. The bar always has **"I'm using the device now"** to stop Robin immediately, alongside **Stop Dive**, double **Esc** in the bar, and global **Ctrl+Shift+Esc**. Voice commands like "Stop Dive" also exit.
5. **Test mode is clearly marked.** Saying **"Test Dive"** starts Dive in test mode: every selected screen shows a prominent amber **TEST** banner and the bar shows a **TEST** badge, so you can leave the mouse and keyboard alone. The bar's cancel button becomes **"I'm using the device now — Cancel test"** and stops the test immediately.
6. **Pilot operates the desktop step by step.** In Dive, ask in your own words (voice only — the bar has no text box). Pilot streams one command per line — `open`, `click`, `point`, `type`, `press`, `scroll`, `wait`, `say`, `done` — and executes it at once, reading the screen again between rounds. A dart-like AI cursor flies to each target, with click ripples and a top-center **PILOT** pill showing the step count and elapsed time. It reuses already-open windows, takes a fast path for simple "open X" requests, and asks on the bar before risky clicks or keys. It never screenshots a window while a password field is visible, never types passwords, PINs, OTPs, CVV codes or card numbers, and stops if you take over, move the mouse more than 40 px, pause/stop Dive, double-press Esc on the bar, or press **Ctrl+Shift+Esc** globally. After five quiet minutes Pilot turns itself off.

The Dive mode is inspired by the open-source [DeskDive](https://github.com/lymvista/DeskDive) and [OpenUltron](https://github.com/codeWithNitish01/OpenUltron) projects; Robin's implementation is native Electron/JavaScript. See [NOTICE](NOTICE).

## Safety and approvals

- Sending, changing and deleting need your click — unless you yourself asked for exactly that message.
- Dive starts only when you ask, runs only on selected screens, pauses on demand, and exits through "I'm using the device now", Stop Dive, double Esc or Ctrl+Shift+Esc.
- Test Dive shows **TEST** on every selected screen and offers "I'm using the device now — Cancel test" on the Dive bar to stop at once.
- Pilot stays inside the selected Dive screens, confirms risky clicks/keys and possible send/submit actions, refuses passwords and payment secrets, and never captures a screen with a visible password field.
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

## Models and limits

![Model choice](docs/screens/models.jpg)

Robin works through the command-line tools you already use — **Codex**, **OpenCode** (including free models) and **Claude Code** — signed in with your own accounts. The top bar shows what is left of each plan. It can also use **NVIDIA NIM** with a free API key (Nemotron 3.5 Lightning or Nemotron 3.5 Super VL; Nemotron 3 Ultra began answering every request with HTTP 400 `DEGRADED function cannot be invoked` on 2026-12-21, so Robin moved to the healthy models and detects that refusal). When one plan's limit is reached, Robin moves to the next on its own (Codex → NVIDIA Nemotron 3.5 Lightning → NVIDIA Nemotron 3.5 Super VL → OpenCode), keeps the conversation, and comes back when the limit resets.

## The iPhone app

`ios/` is a small SwiftUI app that brings Robin to your phone on the home network or over Tailscale. It pairs by scanning a QR code on the laptop, keeps the key in the iPhone Keychain, and trusts only your laptop's own certificate. The screens come from the laptop, so most changes need no new build.

- **Opens at once** on the laptop address that worked last time, and looks for another only when that fails.
- **The Action button and Shortcuts:** the "Ask Robin" action sends a request without opening the app and shows the answer. Put it on the Action button, or in a shortcut in the share sheet ("send this page to Robin"); `robin://ask?text=…` works from any app.
- **Smooth sites:** WhatsApp, Gmail and other sites arrive as pictures on one open line, sharper on a fast network and lighter on a slow one.
- **A tap in the hand** when Robin starts hearing you and when a job is done. Build it with the **iOS build** workflow (it makes an unsigned `Robin.ipa`), or locally with `xcodegen generate` in `ios/`.

## Install and run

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
robin status          # is the agent gateway up?
codex login           # sign in to ChatGPT from the terminal instead
```

The server listens on `127.0.0.1:17170` only. The app also runs as the user service `app-robin@autostart.service`, which restarts it after a crash; after a restart Robin starts hidden, waiting for "Hey Robin".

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
