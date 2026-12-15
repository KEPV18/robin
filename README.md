[العربية](README.ar.md) | **English**

# ROBIN - a local assistant on your own machine

## Linux desktop update

- **Orb colours:** green rings move inward while listening, blue dots circle while thinking, pink rings move outward while speaking, and amber breathes when Robin needs your approval.
- **Mail panel:** Gmail opens beside Robin, important lines are highlighted, and a reply stays a draft until you send it yourself.
- **Arabic speech:** put a faster-whisper `large-v3-turbo` model in `$ROBIN_DATA/models/desktop/turbo`. Without it Robin falls back to a smaller model that often mistakes Arabic for English.
- **Claude Code provider:** `claude-cli` uses the Claude Code CLI and its own sign-in.
- **Instinct (experimental):** `desktop/providers/instinct` relays general text questions to the Instinct Telegram bot. Instinct declined to request actions on the computer, so it is never offered tools. The installer does not set it up.

Use `./install.sh` for the current desktop app. Read the [installation and voice guide](docs/desktop-voice.md) and [feature and test status](docs/desktop-review.md) first. The desktop uses a private agent runtime and requires a compatible source runtime for initial installation. Use `npm run demo` only for a simulation. The older browser setup below describes the original version and some steps no longer apply.

ROBIN is a personal assistant running on your own machine: a dark interface, an orb that moves with your voice, and it does real work - reads your files, opens applications, takes screenshots, reports the machine's status, and runs commands. The model and the voice are all local. No outside server, no subscription, no API key.

The interface is Ahmed's own design file (`Singularity V3`) as it is: the same look, fonts, colors and motion. What we did is connect that file to the local agent through one file called `public/bridge.js` - no change at all in how the interface looks, and every number on it is real, from the machine.

The interface is entirely English: no language switch and no Arabic mode, exactly like his file. (ROBIN's own speech with you speaks your language: if you talk to it in Arabic it answers in Arabic, and that is not part of the interface.)

![ROBIN main screen](docs/idle.jpg)

## Contents

- [What you need before running it](#what-you-need-before-running-it)
- [Running it](#running-it)
- [Desktop app](#desktop-app)
- [Parallel work and tasks](#parallel-work-and-tasks)
- [Voice](#voice)
- [Safety](#safety)
- [Settings](#settings)
- [If something goes wrong](#if-something-goes-wrong)
- [What is not there yet](#what-is-not-there-yet)

## What you need before running it

| Requirement | Details |
|---|---|
| Linux | any distribution with a desktop |
| Node.js | 20 or newer - `node --version` |
| Ollama | running on `127.0.0.1:11434` |
| Model | `llama3.2:3b` - the one that passes the 64k requirement. `qwen3.5:4b` works in our loop but Hermes rejects it |
| Python 3 | for voice and the wake word - it installs what it needs by itself in your account |
| ffmpeg | for converting the recording - present in most distributions |
| Whisper (optional) | `whisper-cli` from whisper.cpp or `openai-whisper` - without it voice typing will not work |

There is no `npm install` for the app itself. The interface and the server run with no external libraries.

## Running it

First time, in this order:

```bash
# 1. Pull the model that passes the 64k requirement
ollama pull llama3.2:3b

# 2. Run Ollama with the required length
OLLAMA_CONTEXT_LENGTH=64000 ollama serve

# 3. Make sure your machine can actually handle it - a measurement, not a claim
node tools/hermes-check.mjs
```

`hermes-check` starts Hermes if it is not running, asks for a three-step task, approves the first step the way the interface does, and prints the real time. If something is not right it prints the error itself, as it came back.

```bash
# 4. Run it
cd robin
node server.mjs
```

Then open `http://127.0.0.1:7070`.

**The first run does two things on its own:** it downloads the Kokoro voice (355 MB) into the data folder, and installs its library in your account without sudo. You do not need to do anything or go looking for a model file. And if the network drops, it falls back to piper and then to the browser voice.

With another model: `ROBIN_MODEL=qwen3.5:4b node server.mjs`
With no model at all (trying out the interface): `ROBIN_MOCK=1 node server.mjs`

## Desktop app

To open it from the applications menu like any program, and without browser chrome:

```bash
./desktop/install-desktop.sh
```

The script puts:

- a launcher in `~/.local/bin/robin` that starts the server if it is not running, then opens the app window.
- an icon at `~/.local/share/icons/robin.svg`.
- a `robin.desktop` file in the applications menu under the name **ROBIN**.

After that look for ROBIN in the menu, or click it from the desktop.

If you want a real Electron window instead of the browser's `--app` mode:

```bash
cd desktop/electron && npm install && npm start
```

(This is the only part that needs the internet once, at install time. The page on localhost always works as a substitute.)

This window opens even if the gateway is down: it says `R.O.B.I.N. is not answering yet` and keeps trying, instead of a white page. And if the server is running it connects to it straight away.

## Parallel work and tasks

Every message turns into a **task** on the server, and tasks run at the same time, not one behind another.

- The status line under the orb tells you what it is doing now: `SCANNING · READ_FILE` for example, and under it the text being written moment by moment.
- Every tool step changes the color of the orb and its rings, and is recorded in **Session history** (the `H` key).
- **Task monitor** (from the ORBITAL-BETA moon or from the menu) holds the tasks in the session and their state, and a stop button.
- If a task needs your approval, the hologram panel opens by itself on **Authorization** with the real command that will run and the reason for it, and two buttons: Approve / Deny. No dangerous step runs before you press.

![A tool step in the log, and the orb scanning](docs/scanning.jpg)


## Memory

Memory is entirely local, one JSON file on disk: `~/.local/share/robin/memory.json`.

Two kinds:

1. **Facts** about you and your machine - written when you tell it something permanent, or when you ask it to remember something. The `remember` tool.
2. **A task log** - every task that finishes is recorded in one line: its name, its state, the steps it used, and a summary of the reply. The `recent_jobs` tool.

Before every task, ROBIN searches memory for something related to the request (`recall`) and puts the result into the context, so it does not ask you again about something you already said. And when you ask it "what did we do yesterday" it goes back to the log.

Want to erase everything? Delete the file. Want to see it? `cat ~/.local/share/robin/memory.json`.

![Memory and skills in one panel](docs/panel-memory.jpg)

## Skills

A folder of procedures written in Markdown: `~/.local/share/robin/skills/`. Each file is steps for something repeated, and ROBIN reads their index and calls `load_skill` when a request resembles one, instead of making it up from its own head.

Three ready-made skills are planted with it:

| Skill | What it does |
|---|---|
| `system-checkup` | checking the machine: status, top processes, disk, and a three-line report |
| `folder-tidy` | tidying a messy folder: a plan first, and approval before any move |
| `note-to-report` | turning notes into a report file |

Want to add a skill? Make a `.md` file in the folder, with its first line `**Use when:** ...` and a short description. That's it - no code.

Or without opening any files: the **Memory** panel → `ADD A SKILL`, type the name, the "use it when" and the steps, and press **Save skill**. The file is written into Hermes's store (`skills/custom`) if the brain is Hermes, or into its skills folder if the built-in brain.

In the log, every use of memory or loading of a skill appears as a card like any tool, and a **CONTEXT** card above tells you what was read from memory before the task.



## The brain, the provider and the model

The interface is one, and what executes changes from the **Models** panel. There are two brains:

- **Hermes Agent** - the official package from Nous Research (v1.0.3), which we run as it is, not a fork. It is the one that executes: its tools, its memory, its skills, and its approvals. We talk to it over the local API (127.0.0.1:8642) and translate its events into interface events, so it never sees their interface at all.
- **Our own loop** - runs with nothing else at all, and it is the default, so the app does not die if Hermes is not set up properly.

**The provider** you choose from the same panel: local Ollama, Ollama Cloud, Anthropic, or any OpenAI-compatible service with a `base_url`. The key is typed once, saved on the server with 600 permissions, and never comes back to the page again - the page only knows that a key exists, and three characters of it.

**The requirement that stops people:** Hermes rejects any model whose declared length is under **64,000 tokens**, and stops before it starts. The panel reads the declared length from the provider and tells you the verdict in one line:

| Model | Declared length | Verdict |
|---|---|---|
| `llama3.2:3b` | 131,072 | passes - and this is the local default |
| `qwen3:1.7b` | 40,960 | rejected: under 64k |
| `qwen3:4b` | 40,960 | rejected: under 64k |
| `qwen2.5:0.5b` | 32,768 | rejected: under 64k |
| `smollm2:135m` | 8,192 | rejected: under 64k |

Meaning the whole Qwen3 family does not pass this limit, whatever the RAM. What passes locally is `llama3.2:3b`.

Installing Hermes (once):

```bash
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
hermes gateway                                   # the local API on 8642
OLLAMA_CONTEXT_LENGTH=64000 ollama serve         # the required length
```

**If the gateway is not running:** the status line under the orb says `LOCAL BRIDGE OFFLINE`, and the panel tells you to run `hermes gateway`. The interface itself does not open Ollama and does not read sensors: everything passes through the local server, and what connects it to the interface is two events (`robin:panel` and `robin:request`) and one function (`window.RobinUI.receive`).

## Parallel tasks and the queue

- **An ordered queue:** if you send more than one command, they run one after another in order, and each task is recorded before the next. The panel shows you its state: in the queue, running, waiting for your approval, done.
- **Sub-agents:** when Hermes runs sub-agents, each one appears as a small moon on the orbit with its name, and disappears as soon as it finishes. The two main moons (the machine and memory) stay in their places.

![Sub-agents on the orbit](docs/subagents.jpg)

## Its personality and voice

- **The personality** is in one file: `SOUL.md`. Edit it and that's it - it calls you "Boss", fast and brief, warm with a light British touch, and never robotic.
- **The voice** is local and free: **Kokoro** first, then `piper` behind it as a fallback, or any command you set in `ROBIN_TTS_CMD`. If none of them is there, it falls back to the browser voice. And the orb breathes with the speech (`speaking`).

```bash
# once: download the voice (355 MB, free, no key)
sh tools/get-voice.sh
```

Four British voices: `bf_emma` (the default), `bf_isabella`, `bf_alice`, `bf_lily`. You can hear them before you choose in `docs/voice-bf_*.wav`, and all of them in one track in `docs/voice-audition.wav` along with the mixes.

**Changing the voice:** the **Models** panel → `VOICE`. Eight choices by name, like the audition track: Emma, Isabella, Alice, Lily, and "Emma 70 + Isabella 30", "Emma 60 + Alice 40", "Emma 50 + Isabella 30 + Lily 20", "Alice 70 + Emma 30". The mix is a weighted blend of the voice vectors inside Kokoro, so it is generated like any other voice. What you choose is saved in `settings.json` and applies immediately with no restart, and it plays a sample of its voice so you can hear before you decide.

## The look

A near-black background (`#030108`), purple (`#c084fc`), mauve (`#e879f9`), and fine dot grain over everything.

- Top center: the microphone, one status label (Ready, Listening, Thinking, Speaking, Waiting for your approval) and a **⋯** menu with chats, notifications, accounts, models, Eclipse and Canvas. Under it a small warning strip that appears if the machine runs hot.
- Bottom: what Robin heard you say, then the answer in larger text.
- All the text is in the orb: `ROBIN` in the heart, and `NEURAL CORE` under it.
- Below: one status line (`R.O.B.I.N. // STANDBY - TAP CORE FOR AGENT MENU`) and the text it is saying, and under that a line `SINGULARITY V3 · LIVE TELEMETRY · the model`.
- No dashboard, no side menus, no typing bar at the bottom. The whole screen is an orb.

![The screen at idle](docs/idle.jpg)

The menu around the core: eight choices, each with an icon, a name and a short description.

![The menu around the core](docs/menu.jpg)

And the hologram panels come up beside the core when you need them, and close by themselves.

![The voice panel](docs/panel-voice.jpg)

**Eclipse** mode (the `E` key): the same look with quieter light and slower motion, for working at night.

![Eclipse mode](docs/eclipse.jpg)

The numbers around the orb (`CPU` / `RAM` / `GPU 1` / `GPU 2` / `STORAGE` / `BAT` / `WI-FI`) are real, from `/api/metrics`: the discrete card from `nvidia-smi`, and the integrated card from the kernel. Any sensor that is not on the machine shows `—` instead of an invented number, and each slot on its own.

## The orb: a hologram, not decoration

The orb and the layers around it run on one canvas, with layers that have real depth:

- **Cloud:** three nebula clouds behind the orb, moving slower than the orb (real depth).
- **Stars:** 205 stars in layers of different depth, and a refraction lens around the orb that shifts the stars next to its edge.
- **Orbit:** a tilted orbit that passes behind the orb and in front of it (two halves), carrying two moons: `ORBITAL-ALPHA` (the machine) and `ORBITAL-BETA` (memory and tasks). Click any moon to open its panel.
- **The calibration ring:** 120 tick marks, two small arcs above and below for the battery and the Wi-Fi, and five telemetry nodes with their names and numbers.
- **The glass:** a lens with its measurements and gradients, a segmented middle ring that turns, an inner ring with thinking arcs, and a bright inner core that breathes.
- **Parallax:** move the mouse and the layers move by different amounts, and the lighting rotates with the mouse direction.
- **The core is still:** at idle the core itself does not move a single pixel - the measurement: zero difference in the core's square between two frames 2.5 and 5 seconds apart. The only motion outside the core is the orbit and the two moons.

![The core still: two frames and the difference between them](docs/core-diff.jpg)

Performance: one canvas, no `shadowBlur` in the loop (we replaced it with gradients), and the static frame (the grid and the ticks) is drawn once onto a hidden canvas and blitted every frame, and the device pixel ratio is fixed at 1.5.

## The orb and its states

The orb is not static decoration: every state has a different look, and it follows the task in front of you.

| State | Color and shape |
|---|---|
| `idle` | quiet purple, slow breathing |
| `listening` | green, rings drawn inward while you speak |
| `thinking` | blue, dots circling the orb |
| `executing` | blue, a progress arc moving with the task's steps |
| `scanning` | blue, a beam sweeping across the orb |
| `permission` | amber, four long arcs breathing slowly - waiting for your decision |
| `speaking` | pink, rings travelling outward with the speech |
| `success` | light violet, a clean ring |
| `error` | red, a pulsing ring |
| `alert` | orange, appears with high temperature |

## Voice

The whole voice path is local, and does not depend on the browser's `SpeechRecognition` (that API is cloud-based and differs from browser to browser):

1. Press the mic → the page records your voice with `MediaRecorder`.
2. The recording is sent to the local server, and converted to 16kHz mono with `ffmpeg`.
3. The server runs it through the local Whisper and returns the text.
4. The text is sent as an ordinary request.

It stops by itself when you go quiet, or press the mic again.



**If Whisper is not installed:** the voice panel tells you so, and there is a typing box **inside the panel** (or press `/` at any time) - the screen itself never shows a typing bar.

Installing Whisper (whisper.cpp, the lighter one):

```bash
git clone https://github.com/ggerganov/whisper.cpp && cd whisper.cpp
cmake -B build && cmake --build build -j
mkdir -p ~/.local/share/robin/models
curl -L -o ~/.local/share/robin/models/ggml-base.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
sudo cp build/bin/whisper-cli /usr/local/bin/
```

Or with Python:

```bash
pip install -U openai-whisper
```

ROBIN finds `whisper-cli` or `whisper` by itself. You can name a specific model with `ROBIN_WHISPER_MODEL`.

**Answering with voice:** Kokoro is entirely local, on the CPU with no graphics card: the speech is sent to `tools/tts_kokoro.py` and comes back as a wav from `/api/tts`. The default voice is `bf_emma` at speed `1.15` (Kokoro's original speed is `1.0`, so this is 15% faster). We measured it: 0.67 s to load the model, then 1.58 s of computation for 2.45 s of speech - faster than the speech itself on one core.

The order: Kokoro, and if it is not installed `piper` with `--length-scale 0.92` (faster than the default 1.0), and if that is not there either it falls back to the browser voice. `ROBIN_TTS_KOKORO=0` forces piper.

```bash
pip install piper-tts          # the fallback
export ROBIN_TTS_MODEL=~/.local/share/robin/voices/en_US-amy-medium.onnx
```


## The wake word

Off by default. You turn it on from the **Models** panel → `WAKE WORD`. The badge at the top always says its state: `WAKE: "HEY JARVIS" // LISTENING` when it is on, and `// OFF` when it is off.

**The real cost:** while it is on, the mic is open all the time. The audio is not recorded and not sent anywhere - the model is local and only wakes the recording when it hears the word - but the mic is open, and that is something worth knowing before you turn it on. That is why it is off, and nothing turns it on but you.

It runs with `tools/wakeword.py` on the same machine, and its main engine is **sherpa-onnx** keyword spotting: the word itself is a line of text, not a trained model. Meaning "hey robin" with the name you want, with no account, no key and no training.

```bash
pip install sherpa-onnx sentencepiece sounddevice
```

The first time it runs, it downloads the word model (17 MB) by itself into the data folder, and installs the missing libraries in your account without sudo. No manual step.

You can change the word to anything: `ROBIN_WAKE_PHRASE="hey robin"`, or without writing anything, it is the default.

**openWakeWord** is also there as a second engine (`ROBIN_WAKE_ENGINE=openwakeword`) if you want its ready-made models like `hey_jarvis`, but its engine does not know a name other than the one it was trained on.

## Its personality

Its personality is not spread through the code: it is all in one file at the root of the project, `persona.md`.

Edit the file and save - the change takes effect on the first request after that, without restarting anything.

Inside it are exactly the things that make a difference:

- It reports the result, not the steps: "Done, the file is on the desktop" instead of "I will try to write the file".
- One line before it executes, then it executes. It does not narrate every step.
- Dry and warm, not flattering. No "I'd be happy to", and no exclamation marks.
- It says plainly when it does not know or cannot, and does not invent a result.
- Before anything dangerous: one sentence with what it will do and what it costs, then it waits.
- It does not repeat what you said.
- If the task will take a while, it says so once and stays quiet until it finishes or gets stuck.

And its voice is the same personality: short sentences, a slightly calmer pace than normal (speech rate 0.95), with no fake enthusiasm.

If you delete the file, it falls back to a default text inside the code - meaning it will not stop working.

## Safety

Two layers:

1. **Refused outright, with no approval that opens it:** `rm -rf`, `sudo`, `mkfs`, `dd` onto a disk, reboot, changing a password, `curl | sh`, and any path that holds keys or passwords (`.ssh`, `.gnupg`, `.aws`, `.netrc`).
2. **Needs your approval:** any file write, any command not on the safe list, and any command containing `|`, `>` or `;`. A card appears with the command in detail and two buttons: **Run** and **Cancel**.

The allowed folder by default is the user's folder, and you can change it with `ROBIN_ROOT`. A **Stop** button cuts the task in front of you, and the rest continues.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `ROBIN_PORT` | `7070` | the interface port |
| `ROBIN_MODEL` | `llama3.2:3b` | the model |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | the Ollama address |
| `ROBIN_ROOT` | the user's folder | the furthest reach for files |
| `ROBIN_MOCK` | `0` | trial mode with no model |
| `ROBIN_WHISPER_MODEL` | automatic | the Whisper model |
| `ROBIN_WHISPER_CMD` | — | a custom conversion command, `{input}` is replaced by the file path |
| `ROBIN_MAX_ROUNDS` | `8` | the most steps in a task |
| `ROBIN_APPROVAL_TIMEOUT_MS` | `300000` | how long it waits for your approval |
| `ROBIN_KOKORO_VOICE` | `bf_emma` | the Kokoro voice |
| `ROBIN_KOKORO_SPEED` | `1.15` | speech speed - `1.0` is the model's original speed |
| `ROBIN_KOKORO_DIR` | `~/.local/share/robin/models/kokoro` | where the model files are |
| `ROBIN_TTS_KOKORO` | `1` | `0` forces piper |
| `ROBIN_TTS_MODEL` | — | the fallback piper model |
| `ROBIN_TTS_CMD` | — | a custom voice command, `{text}` and `{out}` |
| `ROBIN_WAKE_ENGINE` | `kws` | the wake word engine (`kws` or `openwakeword`) |
| `ROBIN_WAKE_MODEL` | `hey_jarvis` | the openWakeWord model if you use the second engine |
| `ROBIN_WAKE_PHRASE` | `hey robin` | the word itself, and what is written in the badge |

## If something goes wrong

**"ollama · not running":** `ollama serve` in one terminal, and `ollama pull llama3.2:3b` in another. If the model in the settings is not installed, ROBIN switches to one that is installed and says so in the terminal.

**Replies are slow:** try `qwen3.5:2b`, or lower `ROBIN_MAX_ROUNDS`.

**"voice · not installed":** there is no Whisper. See the [Voice](#voice) section.

**"cannot read the recording":** install `ffmpeg`.

**The mic is not working:** you have to open the page from `127.0.0.1` or `localhost` and grant the mic permission.

**"no screenshot tool found":** install `gnome-screenshot`, `spectacle`, `grim` or `scrot`.

## What is not there yet

- **Proactive notifications.** That it talks to you on its own without being asked. Listening and the wake word work, but what decides when to speak is not built yet.

## Project structure

```
robin/
├── server.mjs              the server + parallel tasks + the agent loop
├── lib/
│   ├── ollama.mjs          the connection to Ollama + trial mode
│   ├── tools.mjs           the real tools on the machine
│   ├── safety.mjs          what is refused and what needs approval
│   ├── voice.mjs           local voice transcription with Whisper
│   ├── memory.mjs          memory: facts + task log
│   ├── skills.mjs          local skills + the three ready-made ones
│   ├── settings.mjs        settings + the key (server only)
│   ├── hermes.mjs          the Hermes client + translating its events
│   └── models.mjs          the models + the declared context length
├── public/
│   ├── index.html          Ahmed's interface (Singularity V3) - one file: CSS + canvas + the logic
│   └── bridge.js           the only bridge between the interface and the local agent
├── tools/
│   ├── hermes-check.mjs    one command: starts Hermes and measures a three-step task
│   ├── tts_kokoro.py       speech with the Kokoro voice (wav from text)
│   ├── get-voice.sh        download the voice files once
│   └── wakeword.py         the wake word (openWakeWord)
├── persona.md              its personality - edit here
├── desktop/
│   ├── install-desktop.sh  an icon + a launcher in the applications menu
│   ├── robin.svg          the icon
│   └── electron/           an optional Electron window + offline.html when the server is not running
├── design/
│   └── reference-singularity-v3.html   Ahmed's original version, to go back to when comparing
├── docs/                   pictures of the app running
└── .env.example

```

ROBIN's own data (memory and skills) lives in ~/.local/share/robin/, not inside the project,
so you can git pull without touching your memory.

**If you have an old folder named `~/.local/share/friday`:** the first run moves its contents
automatically into the new folder, and the old folder stays where it is - nothing gets deleted.

## License

MIT - the code is yours.
