# Robin for Windows x64

حمّل **Robin-Windows-x64.zip** وفك الضغط بالكامل وافتح **Robin.exe**. أول تشغيل محتاج إنترنت عشان ينزّل المتطلبات تلقائيًا. النسخة تجريبية ومش موقّعة رقميًا، وممكن يظهر تحذير SmartScreen. عشان تخرج من البرنامج خالص، كليك يمين على أيقونته جنب الساعة واختار **Quit Robin**.

جرّب «سكاي دايف» وبعدها «اضغط على حفظ». اختار الشاشات اللي تسمح لروبن يستخدمها. عشان توقف التحكم اضغط **Ctrl+Alt+Shift+Esc**. الصوت العربي هنا بيستخدم eSpeak NG.

Download **Robin-Windows-x64.zip** from the release assets. This beta is unsigned,
so Windows SmartScreen may show a warning.

Extract the entire ZIP to a short path in your user folder. Open **Robin.exe**.
Keep the other files next to it. You do not need WSL, Git, Node.js or a system Python.

The first launch needs an internet connection and a few GB of free space. Robin uses
the bundled uv to set up Python, the agent and audio packages. It downloads OpenCode
and Codex from npm, then downloads the voice models. Allow microphone access for
desktop apps under **Settings → Privacy & security → Microphone**. You can type while
the voice models download. Closing the window leaves Robin listening for the wake phrase.
To exit completely, right-click the Robin icon in the notification area and choose **Quit Robin**.

Data, accounts and models live in `%LOCALAPPDATA%\Robin`. Keep this folder private.
For an update, quit and extract the new package to a fresh folder. For setup errors,
check `%LOCALAPPDATA%\Robin\setup.log` and restart online to retry missing downloads.
For native library errors, check the Microsoft Visual C++ x64 redistributable.

This build uses Windows audio, Electron screen capture with approval, and the default
browser for external links. The Hermes engine uses the model you choose in
settings. OpenCode and Codex are installed privately. Other providers can
require sign-in, an API key or a running local service.

## Sky Dive

Say “Sky Dive” and then “Click Save”, or ask for a screen action directly.
Choose the displays Robin can use when asked. Pause or stop using the controls,
say “Stop Dive” or press **Ctrl+Alt+Shift+Esc** to stop. Windows reserves
Ctrl+Shift+Esc for Task Manager.

Pilot uses a Rust helper to read control labels on the selected displays through
Windows UI Automation. Labels can be sent to your chosen model. Password fields
flagged by Windows are skipped. Avoid sharing sensitive screens. Programs that
do not expose accessible controls, minimized windows and elevated prompts may
need manual interaction. Pilot's automatic image grid is unavailable on Windows.
You can still explicitly request a screenshot.

Arabic speech uses eSpeak NG. The optional VoiceTut Egyptian voices, WeChat
desktop automation, scheduled shutdown, PipeWire echo cancellation, iPhone
pairing and some hardware sensors currently require Linux. GitHub and Android TV
integrations need gh and adb respectively on PATH.

## Build from a checkout

On Windows x64 install Python 3.12+, Git, stable Rust (MSVC) and Visual Studio
Build Tools with C++ and the Windows SDK. Run `python windows/build.py` from
the repository root. The output is
`dist/Robin-Windows-x64.zip`. The build verifies Electron and uv checksums and
the upstream engine revision. Robin's LICENSE and NOTICE are in resources/app,
the engine license, Rust dependencies’ licenses and uv notices are under resources/app/runtime, and
Electron and Chromium notices are next to Robin.exe.
