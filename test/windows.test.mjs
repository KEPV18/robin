import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { initProfile } from '../tools/init-profile.mjs';
import { windowsMetrics } from '../lib/metrics.mjs';
import windows from '../desktop/electron/windows.cjs';
import vault from '../lib/vault.cjs';

test('updating a Windows installation preserves keys, model choice, approvals and personality', t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'Robin profile '));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const soul = path.resolve(import.meta.dirname, '../SOUL.md');
  const read = name => fs.readFileSync(path.join(profile, name), 'utf8');
  initProfile(profile, 'first/entry.py', soul);
  const key = read('gateway.key');
  assert.match(vault.unpack(key, 'gateway.key'), /^[0-9a-f]{64}\n$/);
  if (process.platform === 'win32') assert.ok(key.startsWith(vault.marker));
  const config = JSON.parse(read('config.yaml'));
  assert.equal(config.approvals.mode, 'manual');
  config.model.provider = 'ollama';
  fs.writeFileSync(path.join(profile, 'config.yaml'), JSON.stringify(config));
  fs.writeFileSync(path.join(profile, 'SOUL.md'), 'روبن');
  initProfile(profile, 'next/entry.py', soul);
  assert.equal(read('SOUL.md'), 'روبن');
  assert.equal(read('gateway.key'), key);
  assert.deepEqual(JSON.parse(read('config.yaml')), config);
  assert.equal(read('runtime.path').trim(), 'next/entry.py');
});

test('screen captures match display IDs even if enumeration order changes', async () => {
  const screen = {
    getAllDisplays: () => [1, 2].map(id => ({
      id, bounds: { x: (id-2)*1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5,
    })),
    dipToScreenPoint: ({x,y}) => ({x: x*1.5,y}),
  };
  const desktopCapturer = {getSources: async () => ['2','unknown','1'].map(display_id => ({
    display_id, thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from(display_id) },
  }))};
  const shots = await windows.captures({screen, desktopCapturer});
  assert.deepEqual(shots.map(s => s.name), ['Display-2','Display-1']);
  assert.equal(shots[1].origin.x, -1920);
  assert.equal(shots[0].image, 'data:image/jpeg;base64,Mg==');
});

test('Windows metrics work without Linux utilities and leave missing sensors blank', async () => {
  const m = await windowsMetrics();
  for (const key of ['cpuPct', 'memPct', 'diskPct']) {
    assert.ok(Number.isFinite(m[key]) && m[key] >= 0 && m[key] <= 100, key);
  }
  assert.equal(m.cpuTemp, null);
});
