// Optional native window. Only needed if you want a real app window instead of
// the browser's app mode: `cd desktop/electron && npm install && npm start`.
const { app, BrowserWindow, shell } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const http = require('node:http');

const APP_DIR = path.resolve(__dirname, '..', '..');
const PORT = process.env.ROBIN_PORT || 7070;
let server = null;

function ping() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health', timeout: 800 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function ensureServer() {
  if (await ping()) return;
  server = spawn('node', ['server.mjs'], {
    cwd: APP_DIR,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i++) {
    if (await ping()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function createWindow() {
  await ensureServer();
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#0a0605',
    autoHideMenuBar: true,
    title: 'ROBIN',
    icon: path.join(__dirname, '..', 'robin.svg'),
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.loadURL(`http://127.0.0.1:${PORT}/`);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('quit', () => { if (server) server.kill(); });
