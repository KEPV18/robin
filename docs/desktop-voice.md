# Robin desktop on Linux

Open Robin Agent from the desktop. F11 toggles full screen. The microphone badge opens Voice Settings. The separate gateway badge opens model settings. Gateway online indicates a local API response. A successful answer confirms the selected provider worked for that turn.

## Voice

The Electron 43 launcher starts a private Python 3.13 environment with faster-whisper, Silero VAD, eSpeak NG and Kokoro. PipeWire supplies recording and playback. The multilingual base model and speech assets are cached locally. A fresh installation needs uv, Python 3.13, PipeWire, Electron 43 and internet for missing assets. Browser mode has separate manual controls.

Wait for **HEY ROBIN · READY**. Say “Hey Robin”, wait for “I'm listening”, then speak. A single English sentence starting with the wake phrase also works. Use two turns for Arabic and select Arabic recognition first. Continuous conversation is enabled by default. After a successful voice reply finishes, speak again within 30 seconds without another wake phrase. Say “Stop listening”, “Goodbye” or “خلاص كده” to return to wake mode. During this interval other nearby speech can also be sent as a command. Disable Continuous conversation in Voice Settings for single turns. Typed requests do not activate follow-up listening. The maximum segment is about 25 seconds. Speaker protection is on by default. While Robin speaks, the microphone stream is drained without speech recognition. Wait for the listening indicator after a short echo guard, or press Ctrl+Space in the focused Robin window to interrupt manually. Enable **Voice interruption** in Voice Settings for simultaneous speech with headphones. In that mode Robin compares incoming audio with playback, requires sustained speech and adjusts thresholds using room noise and the wake phrase. Loud background voices and reflections can still trigger it. Interrupting the voice does not undo a running task. Captions remain visible until replaced, cleared or switched to a different conversation. Long replies scroll. The badge offers a persistent microphone off switch, retry, manual listening, a speaker test and a typed command box.

Recognition runs locally on speech segments, including speech before activation. The worker keeps PCM in memory and sends recognized commands to the app after activation, during follow-up listening or when interrupted. Background voices can cause false matches. The selected provider receives model requests and approved tool results. Model conversations and job history persist. The microphone stops when the desktop window closes.

English Coach is opt-in and persists in the desktop profile. It requests English replies, corrections, brief explanations and simpler alternatives. Low-confidence words can prompt pronunciation practice. This is a transcription confidence hint. Phoneme scoring and reliable detection of mispronunciations remain unimplemented. Simple local tab shortcuts skip the model.

Spoken acknowledgements are enabled by default. After the server accepts a task the desktop speaks a brief local phrase while processing continues. Only confirmed completion can trigger the spoken answer and follow-up listening. Turn off Spoken acknowledgements to hear only answers.

## Desktop actions

“Open Google”, “Open YouTube” and direct Google search commands are local shortcuts. “Open Google and search for product news” sends the query to Google in a visible Robin tab. These shortcuts open pages without reading their contents. If verification is required, complete it in the tab or choose Open in default browser to send only the Google query to your browser. Complex follow-ups still use the model and desktop tool approvals. Ctrl+1 returns to Robin and Ctrl+W closes an active website. External sites use a separate persistent browser partition. Site permissions and downloads are blocked. Native Linux applications still open separately. The agent plugin can request page text, navigation or a click on a named button or link. The confirmation appears in the Robin pane and defaults to denial. Voice commands include “next tab”, “previous tab”, “switch to tab two”, “scroll down”, “back to Robin”, “show browser” and “close tab”. “Open Google Chrome” opens Google in the embedded Chromium view. Your separate Chrome profile is not imported.

Use **Sessions** to read saved user and assistant messages from the local engine database. Select an older thread to resume it or use **New session** for a separate conversation with shared profile memory. Local interface shortcuts, raw audio, tool outputs and hidden reasoning are excluded from this view. The engine may retain tool results in its own database.

Screen sharing requires approval to prepare a local preview, then confirmation of the selected screenshot. Desktop portals may display their own picker. A compatible native vision model is required. The image may persist in model history. Laptop status requests show a separate confirmation for CPU, operating system, memory, battery and available disk space. Robin announces terminal and browser use when the desktop receives the corresponding tool events.

This installation uses the XDG autostart entry at `~/.config/autostart/robin.desktop`. Login starts `robin --background` with a hidden window. Say “Hey Robin” or use the launcher to reveal it. Voice Settings also offers **Hide until Hey Robin**. Closing the app quits the listener. A persistent microphone-off preference prevents wake detection even after login. To configure another installation the same way, run `ROBIN_AUTOSTART=1 ./install.sh`.

Click **GOOGLE → Connect Gmail** or say “Connect my Gmail”. For a generic email request Robin asks whether you mean Gmail. For other services, check individual services and click **Connect with Google**. Gmail alerts remain a separate opt-in in Updates.

A legacy client registered with a fixed port cannot use the dynamic desktop callback. When a matching local grant exists, Robin shows **Use existing sign-in** inside the desktop app. Review the listed services before confirming. Robin refreshes the existing authorization for those scopes, verifies Gmail with a profile request that excludes messages, and saves a private grant locally. Google may reject an expired or revoked authorization. The local list of available services describes saved permissions only. It cannot guarantee live access. Disconnecting does not revoke the original grant.

For a fresh sign-in use a Google Desktop OAuth client with loopback support. Select services, open **Advanced setup** and choose the client file. Complete consent in your system browser within two minutes. Never paste codes, callback URLs, passwords or client files in chat.

Select all requests all listed service scopes in one grant. Some scopes may require Workspace or administrator approval. For failures, retry with only the services you use. A combined grant disconnects as a group. Connect individually for separate removal. Disconnect removes local credentials. Review grants at [Google account connections](https://myaccount.google.com/connections). The approved scopes limit what the agent can do and every desktop account action still requires approval. The status panel shows locally stored grants. A stored grant may have expired or been revoked. No client files or tokens are bundled.

Google requires an installed-app OAuth client JSON, enabled APIs and consent for the chosen service. Available adapters include Gmail, Calendar, Drive, Docs, Sheets, Slides, Contacts, Tasks, Forms, YouTube, Meet, Chat, Classroom and Keep. API availability depends on account type, scopes and administrator policies. GitHub uses gh in Konsole with separate configuration. Local disconnect removes Robin's saved connection. Revoke remote grants separately. No accounts are connected by installation. Each account tool call requires confirmation. Existing general engine tools retain their own approval policies. They are not sandboxed by the desktop dialog.

## Checks

- `npm test` exercises streaming, provider changes and a simulated desktop bridge including coaching, session switching, local browser controls, permission decisions and captions.
- `npm run test:engine` exercises the packaged engine with simulated model responses.
- `npm run test:voice` tests local synthesis, speech detection, wake matching, a follow-up and rejection of unrelated speech with generated audio. It also tests echo rejection and interruption with a simulated microphone.
- `npm run test:live` requires the running local server and uses the selected provider for real requests.

Actual microphone sensitivity, speakers, Electron display, remote provider access, OAuth and live tab control require an unrestricted desktop session. The sandbox used for development denied local sockets. No live account operation was tested.

## Daily use

**MIC ON** stops the desktop microphone process immediately when clicked. **MIC OFF** starts it again. Muting persists across restarts and disables wake and follow-up listening. It leaves current and queued speech playing. With **Voice replies** enabled, typed requests and task results still speak while muted. Use **Test speaker** to check output independently. Voice Settings cycles between Nearby speech, Loud nearby speech and Quiet voice. These settings compare input levels with recent room noise. They do not identify a speaker or measure physical distance. Use mute for private conversations.

Interface sounds are original local Web Audio tones with a separate on/off control. The orb responds to opening, listening, tool calls, approval, errors and confirmed completion. Reduced-motion settings are respected. Hidden startup skips the opening effect.

**Updates** lists schedules and locally stored reports. Request a reminder or report by speaking or typing. The existing scheduler runs under the local gateway and needs a working provider for model jobs. Leave the laptop awake and the gateway and desktop running for timely delivery. The desktop checks for outputs every 15 seconds, suppresses silent responses and displays the recent reports. System notifications give a generic alert. Click through to see the result. A schedule may run late or fail when offline.

Gmail alerts require a separate read-only OAuth connection from Updates. Enable the Gmail API and approve read-only access. The app checks up to 25 new inbox messages per poll every two minutes, beginning at connection. It keeps up to 40 recent senders, subjects and snippets under the private profile. It does not send these previews to the model or mark mail read. Disconnect to clear the local preview cache and stop polling. This integration does not cover other mail providers. No account is included with the source code.

Say “Good morning” or “صباح الخير” for a model-generated briefing from the previous local calendar day's recent job records and scheduled results, plus upcoming tasks. These excerpts go to the selected provider. The job log is limited to 40 recent jobs. The briefing can miss older work or activity outside Robin. Missing links and task references open an inline field. External task status requires the relevant source and permission. The checklist follows actual tool events and displays unconfirmed steps separately.

**Ctrl+K** opens Quick actions. Search for panels, add a local to-do or enter “timer 5 minutes”. Voice commands such as “Set a timer for 3 minutes” and “مؤقت ٥ دقايق” also work. Timers support whole units up to 24 hours. They use local desktop storage and desktop notifications while Robin runs. Expired timers are checked again on launch. Use Updates for scheduled agent tasks. Latency measures the last submitted agent request until first text and confirmed completion.

## Installation scope

Run `./install.sh` on Linux with a compatible existing agent runtime, Node.js 20+, rsync, bash, flock and Python. The installer stages a private runtime under the user account. The source repository excludes installed engines, model weights, accounts and personal memory. Sign in locally and configure a provider before starting real work. Desktop tests use generated audio, simulated providers or synthetic account responses unless explicitly marked live.

Use `ROBIN_AUTOSTART=1 ./install.sh` to enable hidden startup at desktop login. Quit and reopen the desktop app after an update.
