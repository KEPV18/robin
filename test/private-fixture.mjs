import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import permissions from '../lib/private-files.cjs';

const windows = process.platform === 'win32';
export function privateDirectory(prefix) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (windows) {
    const user = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {encoding:'utf8'}).match(/S-1-[\d-]+/)[0];
    execFileSync('icacls.exe', [folder, '/inheritance:r', '/grant:r', '*' + user + ':(OI)(CI)F'], { windowsHide:true });
  }
  return folder;
}
export function assertPrivate(file) {
  if (!windows) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(permissions.privateFiles([file]), 'only the owner may access the fixture');
}
export function makeWritable(folder) {
  if (windows) execFileSync('icacls.exe', [folder, '/grant', '*S-1-1-0:(OI)(CI)M'], { windowsHide:true });
  else fs.chmodSync(folder, 0o777);
}
