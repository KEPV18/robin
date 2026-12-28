// User-bound Windows DPAPI. Keep keys off command lines, logs and temporary files.
// Linux profiles retain their existing private files. Never downgrade an encrypted profile.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const windows = process.platform === 'win32';
const marker = 'ROBIN-DPAPI-1:';
const helper = path.resolve(__dirname, '../runtime/robin-access.exe');
const decoded = new Map();

function protectBytes(input, decrypt) {
  if (!windows) throw Error('Open this profile in its original Windows account.');
  const native = fs.existsSync(helper);
  const command = native ? helper : path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  // A checkout running plain Node need not have built the Rust binary yet.
  const args = native ? [decrypt ? '--unprotect' : '--protect'] : [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    '$value=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
    '$result=[Security.Cryptography.ProtectedData]::' + (decrypt ? 'Unprotect' : 'Protect') +
    '($value,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
    '[Console]::Write([Convert]::ToBase64String($result))',
  ];
  const result = spawnSync(command, args, {
    input: native ? input : input.toString('base64'), windowsHide: true,
    maxBuffer: 4 * 1024 * 1024, timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (result.status !== 0 || !result.stdout?.length)
    throw Error('Windows could not protect or open Robin’s credentials. Check the original Windows account.');
  return native ? result.stdout : Buffer.from(result.stdout.toString('ascii'), 'base64');
}

function pack(value, purpose) {
  if (!windows) return value;
  const input = Buffer.from(JSON.stringify([purpose, value]));
  try { return marker + protectBytes(input, false).toString('base64') + '\n'; }
  finally { input.fill(0); }
}
function unpack(raw, purpose) {
  if (!raw.startsWith(marker)) return raw;
  if (decoded.get(purpose)?.raw === raw) return decoded.get(purpose).value;
  const bytes = protectBytes(Buffer.from(raw.slice(marker.length), 'base64'), true);
  try {
    const [label, value] = JSON.parse(bytes.toString());
    if (label !== purpose || typeof value !== 'string') throw Error('Incorrect credential file.');
    decoded.set(purpose, { raw, value });
    return value;
  } finally { bytes.fill(0); }
}

function write(file, value) {
  const purpose = path.basename(file);
  const encoded = pack(value, purpose);
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, encoded, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
  decoded.delete(purpose);
}

// Read and migrate synchronously so one writer cannot replace a newer entry with an old one.
function read(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  const value = unpack(raw, path.basename(file));
  if (windows && !raw.startsWith(marker)) {
    if (file.endsWith('.json')) JSON.parse(value);
    write(file, value);
  }
  return value;
}
function get(file) {
  const value = read(file);
  return value === null ? {} : JSON.parse(value);
}
module.exports = { pack, unpack, read, get, write, marker };
