import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { repeats } = createRequire(import.meta.url)('../desktop/electron/repeat.cjs');
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m);
const ONE = { id: 'sheet', chat: 'Team 群', text: 'Hello.\n\nThe list: https://example.com/x', everyDays: 2, at: '11:00', until: '18:00', last: '2026-12-23' };
function made(answer, more = {}, item = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'robin-repeat-')), 'r.json'), out = [], said = [];
  fs.writeFileSync(file, JSON.stringify([{ ...ONE, ...item }]));
  const r = repeats({ file, busy: async () => false, tell: (...a) => said.push(a), ...more,
    send: async (chat, text) => { out.push([chat, text]); return typeof answer === 'function' ? answer(file) : answer; } });
  return { r, out, said, now: () => JSON.parse(fs.readFileSync(file, 'utf8'))[0], file };
}

test('it goes out every second day, once, with the exact words', async () => {
  const { r, out, now } = made({ sent: true });
  for (const t of [at(23, 12), at(24, 12), at(25, 10, 59)]) await r.tick(t);
  assert.equal(out.length, 0);
  await r.tick(at(25, 11)); await r.tick(at(25, 11, 1)); await r.tick(at(26, 12));
  assert.deepEqual(out, [[ONE.chat, ONE.text]]); assert.equal(now().last, '2026-12-25'); assert.equal(now().sending, undefined);
  await r.tick(at(27, 11, 5)); assert.equal(out.length, 2); assert.equal(r.list()[0].next, '2026-12-29');
});

test('a day with the computer off is made up for on the next one, inside the hours, and the month may end', async () => {
  const { r, out } = made({ sent: true });
  await r.tick(at(26, 18)); await r.tick(at(26, 23)); assert.equal(out.length, 0);
  await r.tick(at(27, 11, 30)); assert.equal(out.length, 1); assert.equal(r.list()[0].next, '2026-12-29');
  const end = made({ sent: true }, {}, { last: '2026-12-31' }); assert.equal(end.r.list()[0].next, '2027-01-02');
});

test('a clear failure is tried again later and told once a day', async () => {
  let ok = false; const { r, out, said, now } = made(() => ok ? { sent: true } : { error: 'WeChat needs a sign-in.' });
  await r.tick(at(25, 11)); await r.tick(at(25, 11, 5)); assert.equal(out.length, 1);
  await r.tick(at(25, 11, 16)); assert.equal(out.length, 2); assert.equal(said.length, 1); assert.match(said[0][1], /sign-in/); assert.equal(now().last, '2026-12-23');
  ok = true; await r.tick(at(25, 11, 40)); assert.equal(out.length, 3); assert.equal(now().last, '2026-12-25');
});

test('when nobody knows whether it went out, it is not sent again', async () => {
  for (const answer of [{ unknown: true, error: 'not seen' }, null, () => { throw Error('gone'); }]) {
    const { r, out, said, now } = made(answer);
    await r.tick(at(25, 11)); await r.tick(at(25, 15)); assert.equal(out.length, 1); assert.equal(now().last, '2026-12-25'); assert.match(said[0][1], /check that chat/i);
  }
  const { r, out, said, now } = made({ sent: true }, {}, { sending: '2026-12-25' });
  await r.tick(at(25, 12)); await r.tick(at(26, 12)); assert.equal(out.length, 0); assert.equal(said.length, 1); assert.equal(now().last, '2026-12-25');
});

test('the mark is written before the message leaves', async () => {
  let mark; const { r } = made(file => { mark = JSON.parse(fs.readFileSync(file, 'utf8'))[0].sending; return { sent: true }; });
  await r.tick(at(25, 11)); assert.equal(mark, '2026-12-25');
});

test('it waits while a call is on, and two looks at one time send once', async () => {
  let call = true; const { r, out } = made({ sent: true }, { busy: async () => call });
  await r.tick(at(25, 11)); assert.equal(out.length, 0); call = false; await r.tick(at(25, 11, 6)); assert.equal(out.length, 1);
  const two = made({ sent: true }); await Promise.all([two.r.tick(at(25, 11)), two.r.tick(at(25, 11))]); assert.equal(two.out.length, 1);
});

test('the owner can stop it and start it again; a broken entry does nothing', async () => {
  const { r, out, file } = made({ sent: true });
  assert.equal(r.turn('sheet', false).on, false); await r.tick(at(25, 12)); assert.equal(out.length, 0); assert.equal(r.list()[0].next, null);
  assert.equal(r.turn('sheet', true).next, '2026-12-25'); await r.tick(at(25, 12)); assert.equal(out.length, 1);
  assert.ok(r.turn('other', true).error);
  fs.writeFileSync(file, JSON.stringify([{ id: 'x', chat: '', text: 'a' }, null])); await r.tick(at(29, 12)); assert.equal(out.length, 1); assert.deepEqual(r.list(), []);
  fs.writeFileSync(file, '{'); await r.tick(at(29, 12)); assert.equal(out.length, 1);
});
