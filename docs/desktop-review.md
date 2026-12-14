# Desktop feature review

The comparison used a static inventory of the Jarvis 2.7.1 desktop package, including 113 route files and 35 widget components. A route indicates a possible integration. It does not establish that a service is configured, reachable or reliable. The separately installed Python package was excluded. The Robin implementation uses original interface code and audio. No third-party application code, credentials, samples or visual assets were imported.

| Area reviewed | Current Robin behavior | Remaining work |
| --- | --- | --- |
| Opening sequence, sound design, live tool activity | Original visual cues and synthesized interface sounds, task steps, permissions, completion | Test frame rate, audio balance and layout on physical displays |
| Speech diagnostics, speakers and settings | Input picker and meter, conversation mode, English coaching, speaker protection and optional voice interruption | No speaker identification, room calibration or phoneme scoring |
| Commands, widgets and timers | Ctrl+K search, local checklist and short timers, first text and completion latency | No widget builder or cloud board sync |
| Projects, files, terminal, code and memory | Existing engine tools, local sessions, per-profile memory and approval flow | No dedicated multi-project IDE or cross-device history |
| Reports, reminders and automations | Existing scheduler and local report delivery, morning briefing using recent history | No visual automation builder or guarantee of delivery during sleep |
| Mail, calendar, account access and social | Optional Gmail alerts and scoped account actions | No universal mail or social inbox. OAuth and each integration need live verification |
| Web, news, weather, maps, video, finance and music | Embedded browsing and agent tools subject to access and site restrictions | Dedicated feeds, route planning, media playback and dashboards are absent |
| System, security and computer use | Device metrics and permission-gated workspace actions | No unattended desktop control or camera feeds |
| Home automation, smart speakers, CAD, floor plans, printers and CNC | No device adapter enabled | Hardware-specific integrations need separate permissions, hardware and tests |
| Model management, skills, MCP, writing and images | Engine-native model selection, skills and delegated tasks | No separate extension marketplace, image studio or visual MCP editor |

## Verification

Run the commands in [Desktop guide](desktop-voice.md). The engine tests use a real local runtime and deterministic provider responses. The scheduler lifecycle test uses an isolated profile. Inbox previews, account responses, screen capture and microphone input are simulated. The audio test uses real local synthesis and recognition. It checks protected playback with delayed, clipped audio and optional interruption with overlapping speech. It cannot reproduce every sound card or room.

Priorities for hardware testing are acoustic echo cancellation during simultaneous speech, then reliable recovery of timers after suspend, then live account and browser tests with narrow permissions.
