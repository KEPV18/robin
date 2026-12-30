import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../desktop/install-desktop.sh', import.meta.url));

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-launcher-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.local/bin'), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: dir };
  return {
    dir,
    at: (p) => path.join(dir, p),
    read: (p) => fs.readFileSync(path.join(dir, p), 'utf8'),
    install: () => { const r = spawnSync('bash', [script], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r; },
    run: (cmd) => spawnSync(path.join(dir, '.local/bin', cmd), ['--version'], { env, encoding: 'utf8' }).stdout.trim(),
  };
}

test('a new install answers to robin-agent and to robin', (t) => {
  const h = home(t);
  h.install();
  h.install();
  assert.equal(h.run('robin-agent'), 'Robin Agent 1.0.0');
  assert.equal(h.run('robin'), 'Robin Agent 1.0.0');
  assert.match(h.read('.local/share/applications/robin.desktop'), /^Exec=".*\/robin-agent"$/m);
});

test('a command robin that is a link to another program stays, and so does the file behind it', (t) => {
  const h = home(t);
  fs.writeFileSync(h.at('other.mjs'), 'other program\n');
  fs.symlinkSync(h.at('other.mjs'), h.at('.local/bin/robin'));
  assert.match(h.install().stderr, /belongs to another program/);
  assert.equal(h.read('other.mjs'), 'other program\n');
  assert.equal(fs.readlinkSync(h.at('.local/bin/robin')), h.at('other.mjs'));
  assert.equal(h.run('robin-agent'), 'Robin Agent 1.0.0');
});

test('an older install moves to the new name, its start at login too', (t) => {
  const h = home(t);
  const old = h.at('.local/bin/robin');
  fs.writeFileSync(old, '#!/usr/bin/env bash\nROBIN_DEFAULT_PROFILE=/x\n', { mode: 0o755 });
  fs.mkdirSync(h.at('.config/autostart'), { recursive: true });
  fs.writeFileSync(h.at('.config/autostart/robin.desktop'), `[Desktop Entry]\nExec="${old}" --background\n`);
  h.install();
  assert.equal(fs.readlinkSync(old), 'robin-agent');
  assert.match(h.read('.config/autostart/robin.desktop'), /\/robin-agent" --background$/m);
});
