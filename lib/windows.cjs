const path = require('node:path');
const { execFileSync } = require('node:child_process');

const isolated = ['-I', '-X', 'utf8', '-u'];
const python = (data, folder) => path.join(data, folder, 'Scripts/python.exe');
const voicePython = data => python(data, 'voice-313');
const enginePython = data => python(data, 'runtime/venv');
function stopTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  // A Windows venv launches a second python.exe. Stop both, including the audio stream.
  try {
    execFileSync(path.join(process.env.SystemRoot, 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
      { windowsHide: true, timeout: 5000, stdio: 'ignore' });
  } catch { child.kill(); }
}

module.exports = { enginePython, voicePython, isolated, stopTree };
