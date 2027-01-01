// The note and the ringing on the owner's phone. KDE Connect is a stand-in here; no phone is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asksToRing, tell, afterJob } from '../lib/phone.mjs';

test('Robin rings only when the owner asked for it in so many words', () => {
  for (const t of ['راجع الشيت ورن عليا لما تخلص', 'لما تخلص رن عليا', 'اعمل النسخة واتصل بيا أول ما تخلص', 'خلص الملف وكلمني لما تخلص', 'Build it and call me when you are done', 'ring my phone once the backup is finished', 'When it is ready call me'])
    assert.ok(asksToRing(t), t);
  for (const t of ['اتصل بعمر لما تخلص', 'رن على أحمد', 'كلمني عن المشروع', 'call Omar when you are done', 'call me Boss', 'the phone rang when I finished', '', null]) assert.ok(!asksToRing(t), String(t));
});
const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
test('the phone gets a note, and rings only when asked; an unreachable one is said', async () => {
  const calls = [], run = async (...a) => { calls.push(a); return a[0] === '-a' ? ID + '\n' : ''; };
  assert.deepEqual(await tell('x\ny', { run }), { done: true, noted: true, rang: false }); assert.deepEqual(calls[1], ['-d', ID, '--ping-msg', 'x y']);
  assert.equal((await tell('x', { run, ring: true })).rang, true); assert.match((await tell('x', { run: async () => null, wait: 1 })).error, /not reachable/);
});
test('long work tells the phone, short or stopped work does not, and the panel can turn it off', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-phone-')), now = new Date(2026, 11, 10, 12), said = [], send = async (...a) => { said.push(a); return {}; };
  const go = (minutes, more = {}) => afterJob({ status: 'done', title: 'Report', words: 'do the report', createdAt: now.getTime() - minutes * 60000, ...more }, { data, now, send });
  await go(4); await go(30, { status: 'stopped' }); assert.equal(said.length, 0);
  await go(6); await go(6, { status: 'failed' }); assert.match(said[0][0], /finished · Report/); assert.match(said[1][0], /could not finish/); assert.equal(said[0][1].ring, false);
  await go(1, { words: 'do it and call me when you finish' }); assert.equal(said[2][1].ring, true);
  const set = (phone) => fs.writeFileSync(path.join(data, 'schedule.json'), JSON.stringify({ routines: { phone } }));
  set({ off: true }); await go(60); set({ rest: '2026-12-11' }); await go(60); set({ minutes: 90 }); await go(60); assert.equal(said.length, 3); await go(91); assert.equal(said.length, 4);
});
