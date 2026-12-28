// Native Windows launch. The extracted application can be read-only, all state is per user.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const root = path.resolve(__dirname, '../..');
const runtime = path.join(root, 'runtime');
const uv = path.join(runtime, 'uv.exe');
const { enginePython, voicePython, isolated } = require('../../lib/windows.cjs');
const gitRoot = data => path.join(data, 'runtime/git-2.56.1.2');
const modelBin = (data, name) => path.join(data, 'runtime', name, 'bin');

function configure(data, profile) {
  process.env.ROBIN_DATA = data;
  process.env.ROBIN_AGENT_HOME = profile;
  process.env.ROBIN_AUTO_VOICE = '0';
  process.env.PATH = [modelBin(data, 'opencode'), modelBin(data, 'codex'), runtime, process.env.PATH].join(';');
}

function plugins(profile) {
  const copy = (from, to) => fs.cpSync(path.join(root, 'desktop', from), path.join(profile, 'plugins', to), {
    recursive: true, filter: file => !file.endsWith('__pycache__'),
  });
  copy('robin_workspace', 'robin_workspace');
  for (const name of ['opencode-cli', 'codex-cli', 'claude-cli']) copy('providers/' + name, 'model-providers/' + name);
}

async function prepare(data, profile, stage) {
  const local = path.join(data, 'runtime');
  fs.mkdirSync(local, { recursive: true });
  const env = { ...process.env, UV_PYTHON_INSTALL_DIR: path.join(local, 'python'),
    UV_PROJECT_ENVIRONMENT: path.join(local, 'venv'), UV_NO_PROGRESS: '1',
    UV_HTTP_TIMEOUT: process.env.UV_HTTP_TIMEOUT || '600', UV_HTTP_RETRIES: '4', UV_CONCURRENT_DOWNLOADS: '6' };
  const opts = { env, windowsHide: true, cwd: local, maxBuffer: 4 * 1024 * 1024 };
  const engine = path.join(runtime, 'engine');
  const marker = path.join(local, 'engine-ready');
  const revision = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(engine, 'uv.lock'))).digest('hex');
  if (!fs.existsSync(enginePython(data)) || !fs.existsSync(marker) || fs.readFileSync(marker, 'utf8') !== revision) {
    await stage('Installing Python and the agent engine…');
    await run(uv, ['sync', '--managed-python', '--python', '3.14', '--project', engine,
      '--frozen', '--no-install-project', '--no-dev', '--extra', 'all'], opts);
    fs.writeFileSync(marker, revision);
  }
  const entry = path.join(runtime, 'entry.py');
  const { initProfile } = await import(pathToFileURL(path.join(root, 'tools/init-profile.mjs')));
  initProfile(profile, entry, path.join(root, 'SOUL.md'));
  plugins(profile);
  const catalog = path.join(profile, 'catalog.json');
  if (!fs.existsSync(catalog)) {
    await stage('Checking model providers…');
    const { stdout } = await run(enginePython(data), [...isolated, entry, '--robin-catalog'],
      { ...opts, env: { ...env, HERMES_HOME: profile } });
    const providers = JSON.parse(stdout);
    if (!providers.providers.some(item => item.id === 'opencode-cli')) throw Error('OpenCode provider did not load.');
    fs.writeFileSync(catalog, JSON.stringify(providers));
  }
  const optional = async (label, work) => {
    await stage(label);
    try { await work(); }
    catch (error) { fs.appendFileSync(path.join(data, 'setup.log'), label + '\n' + error.message + '\n'); }
  };
  const git = gitRoot(data);
  const bash = path.join(git, 'usr/bin/bash.exe');
  if (!fs.existsSync(bash) || !fs.existsSync(path.join(git,'cmd/git.exe'))) {
    await stage('Preparing local file tools…');
    await run(enginePython(data), [...isolated, path.join(root, 'windows/models.py'), 'git', local], opts);
  }
  await run(bash, ['--noprofile', '--norc', '-c', 'exit 0'], { ...opts, timeout:15000 });
  process.env.HERMES_GIT_BASH_PATH = bash;
  // Scope the portable tools to Robin. Keep Windows system utilities first.
  process.env.PATH = [process.env.PATH, path.join(git, 'cmd'), path.dirname(bash)].join(';');
  for (const name of ['opencode', 'codex']) {
    if (!fs.existsSync(path.join(modelBin(data, name), name + '.exe'))) {
      await optional('Downloading ' + name + '…', () =>
        run(enginePython(data), [...isolated, path.join(root, 'windows/models.py'), name, local], opts));
    }
  }
  const voiceReady = path.join(data, 'voice-313/ready-win-3');
  const checkVoice = (...args) => run(voicePython(data),
    [...isolated, path.join(root, 'windows/check_voice.py'), ...args], { ...opts, timeout: 40000 });
  if (fs.existsSync(voiceReady)) {
    try { await checkVoice(); }
    catch { fs.rmSync(voiceReady, { force: true }); }
  }
  if (!fs.existsSync(voiceReady) || !fs.existsSync(voicePython(data))) {
    await optional('Installing local speech recognition and audio…', async () => {
      await run(uv, ['venv', '--allow-existing', '--managed-python', '--python', '3.13', path.dirname(voiceReady)], opts);
      await run(uv, ['pip', 'install', '--python', voicePython(data), 'faster-whisper==1.2.1', 'numpy==2.5.5',
        'onnxruntime==1.22.1', 'msvc-runtime==14.51.36231', 'ctranslate2==4.9.5', 'tokenizers==0.23.3',
        'espeakng-loader==0.2.4', 'sounddevice==0.5.6', 'cryptography==51.0.1', 'qrcode==8.3.1'], opts);
      await checkVoice('--bootstrap');
      await checkVoice();
      fs.writeFileSync(voiceReady, '');
    });
  }
  const docsReady = path.join(data, 'voice-313/documents-win-2');
  if (fs.existsSync(voiceReady) && !fs.existsSync(docsReady)) {
    await optional('Installing private document and spreadsheet tools…', async () => {
      await run(uv, ['pip', 'install', '--python', voicePython(data),
        'python-docx==1.2.0', 'python-pptx==1.0.2', 'openpyxl==3.1.5', 'defusedxml==0.7.1',
        'lxml==6.2.1', 'pypdf==7.4.2', 'Pillow==13.0.0', 'msal==1.40.0'], opts);
      await run(voicePython(data), [...isolated, '-c', 'import docx,pptx,openpyxl,defusedxml,pypdf,PIL,msal'], opts);
      fs.writeFileSync(docsReady, '');
    });
  }
}

function trayMenu(reveal) {
  const { Tray, Menu, nativeImage, app } = require('electron');
  const icon = nativeImage.createFromPath(path.join(root, 'desktop/robin.png')).resize({ width: 32 });
  const tray = new Tray(icon);
  tray.setToolTip('Robin Agent');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Robin', click: () => reveal() },
    { label: 'Quit Robin', click: () => app.quit() },
  ]));
  tray.on('click', () => reveal());
  app.once('before-quit', () => tray.destroy());
}

async function launch(data, profile, start) {
  const { BrowserWindow, app, dialog } = require('electron');
  let progress;
  const background = process.argv.includes('--robin-background');
  const stage = async text => {
    if (background) return;
    if (!progress) {
      progress = new BrowserWindow({ width: 510, height: 355, resizable: false, autoHideMenuBar: true,
        icon: path.join(root, 'desktop/robin.png'), backgroundColor: '#10141d',
        webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
      await progress.loadFile(path.join(root, 'windows/setup.html'));
    }
    await progress.webContents.executeJavaScript('document.getElementById("stage").textContent=' + JSON.stringify(text));
  };
  try {
    await prepare(data, profile, stage);
    if (progress) await stage('Starting Robin…');
    const { startServer } = await import(pathToFileURL(path.join(root, 'server.mjs')));
    const server = await startServer();
    const { stopGateway } = await import(pathToFileURL(path.join(root, 'lib/agent-runtime.mjs')));
    app.once('before-quit', () => { server.close(); void stopGateway(); });
    await start();
    progress?.destroy();
  } catch (error) {
    const log = path.join(data, 'setup.log');
    fs.appendFileSync(log, String(error.stack || error) + '\n');
    if (!background) dialog.showErrorBox('Robin Agent', 'Robin could not start. Check your connection and restart Robin.\n\n' + error.message.slice(0, 350) + '\n\n' + log);
    app.quit();
  }
}

// Launch an exact installed shortcut by display name. Never send a model string
// to a shell or treat it as a path, command line, protocol or executable.
async function openApp(name, shell) {
  for (const base of [process.env.APPDATA, process.env.ProgramData]) {
    if (!base) continue;
    const dir = path.join(base, 'Microsoft/Windows/Start Menu/Programs');
    let files;
    try { files = await fs.promises.readdir(dir, {recursive: true}); } catch { continue; }
    const shortcut = files.find(file => path.basename(file).toLowerCase() === name.toLowerCase() + '.lnk');
    if (shortcut) {
      const error = await shell.openPath(path.join(dir, shortcut));
      return error ? "Windows couldn't open that shortcut." : 'Opened ' + name + '.';
    }
  }
  return 'No installed shortcut named “' + name + '” was found.';
}

function displays(screen) {
  return screen.getAllDisplays().map(d => ({
    name: 'Display-' + d.id, ...d.bounds, scale: d.scaleFactor, origin: screen.dipToScreenPoint(d.bounds),
    label: (d.label || 'Display ' + d.id) + ' · ' + d.bounds.width + '×' + d.bounds.height,
  }));
}

async function captures({ desktopCapturer, screen }) {
  const monitors = displays(screen);
  const sources = await desktopCapturer.getSources({
    types: ['screen'], thumbnailSize: { width: 1600, height: 1000 }, fetchWindowIcons: false,
  });
  const shots = [];
  for (const source of sources) {
    const display = monitors.find(d => d.name === 'Display-' + source.display_id);
    if (!display || source.thumbnail.isEmpty()) continue;
    shots.push({ ...display, logicalWidth: display.width, logicalHeight: display.height,
      image: 'data:image/jpeg;base64,' + source.thumbnail.toJPEG(82).toString('base64') });
  }
  return shots;
}

module.exports = { configure, launch, plugins, captures, displays, trayMenu, openApp };
