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
    UV_PROJECT_ENVIRONMENT: path.join(local, 'venv'), UV_NO_PROGRESS: '1' };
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
  for (const name of ['opencode', 'codex']) {
    if (!fs.existsSync(path.join(modelBin(data, name), name + '.exe'))) {
      await optional('Downloading ' + name + '…', () =>
        run(enginePython(data), [...isolated, path.join(root, 'windows/models.py'), name, local], opts));
    }
  }
  const voiceReady = path.join(data, 'voice-313/ready-win-1');
  if (!fs.existsSync(voiceReady) || !fs.existsSync(voicePython(data))) {
    await optional('Installing local speech recognition and audio…', async () => {
      await run(uv, ['venv', '--allow-existing', '--managed-python', '--python', '3.13', path.dirname(voiceReady)], opts);
      await run(uv, ['pip', 'install', '--python', voicePython(data), 'faster-whisper==1.2.1', 'numpy<3',
        'espeakng-loader==0.2.4', 'sounddevice==0.5.6'], opts);
      fs.writeFileSync(voiceReady, '');
    });
  }
}

async function launch(data, profile, start) {
  const { BrowserWindow, app, dialog } = require('electron');
  let progress;
  const stage = async text => {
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
    dialog.showErrorBox('Robin Agent', 'Robin could not start. Check your connection and restart Robin.\n\n' + error.message.slice(0, 350) + '\n\n' + log);
    app.quit();
  }
}

module.exports = { configure, launch, plugins };
