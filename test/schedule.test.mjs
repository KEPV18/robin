// The panel "Automatic tasks": changing, pausing, deleting and adding what Robin does by the clock. Nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const { repeats } = require('../desktop/electron/repeat.cjs');
const { schedule, wordsOf, planOf } = require('../desktop/electron/schedule.cjs');
const at = (d, h = 12, m = 0) => new Date(2026, 11, d, h, m);
const MSG = { chat: 'Team 群', text: 'Hello', everyDays: 2, at: '11:00', until: '18:00' };
function made({ jobs = [], answer = { done: true } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-schedule-')), out = [], asked = [], f = (n) => path.join(dir, n);
  fs.writeFileSync(f('jobs.json'), JSON.stringify({ jobs }));
  const messages = repeats({ file: f('messages.json'), busy: async () => false, send: async (...a) => { out.push(a); return { sent: true }; } });
  const plans = schedule({ file: f('schedule.json'), jobsFile: f('jobs.json'), messages, engine: async (r) => { asked.push(r); return answer; }, say() {} });
  return { messages, plans, out, asked, f, act: (r, now = at(10)) => plans.act(r, now) };
}

test('a message is added, goes out on its days, and follows a changed time', async () => {
  const { act, messages, out } = made();
  const { id, next } = await act({ kind: 'message', act: 'save', ...MSG, next: '2026-12-11' });
  assert.equal(next, '2026-12-11');
  await messages.tick(at(10, 12)); assert.equal(out.length, 0);
  await messages.tick(at(11, 11)); assert.deepEqual(out, [[MSG.chat, MSG.text]]);
  assert.equal((await act({ kind: 'message', act: 'save', id, everyDays: 3, at: '14:00', next: '2026-12-14' }, at(11, 12))).done, true);
  await messages.tick(at(13, 15)); await messages.tick(at(14, 13)); assert.equal(out.length, 1);
  await messages.tick(at(14, 14)); assert.equal(out.length, 2); assert.equal(messages.list()[0].next, '2026-12-17');
});

test('a paused message waits for its day and goes on by itself; off, on and delete work', async () => {
  const { act, messages, out } = made();
  const { id } = await act({ kind: 'message', act: 'save', ...MSG, next: '2026-12-11' });
  await act({ kind: 'message', act: 'pause', id, until: '2026-12-20' });
  for (const d of [11, 13, 19]) await messages.tick(at(d)); assert.equal(out.length, 0);
  await messages.tick(at(20)); assert.equal(out.length, 1); assert.equal(messages.list()[0].next, '2026-12-22');
  await act({ kind: 'message', act: 'off', id }); await messages.tick(at(23)); assert.equal(out.length, 1);
  await act({ kind: 'message', act: 'on', id }); await messages.tick(at(23)); assert.equal(out.length, 2);
  await act({ kind: 'message', act: 'pause', id, until: '2026-12-30' }, at(23)); await act({ kind: 'message', act: 'on', id }, at(24));
  await messages.tick(at(25)); assert.equal(out.length, 3);
  await act({ kind: 'message', act: 'remove', id }); await messages.tick(at(30)); assert.equal(out.length, 3); assert.deepEqual(messages.list(), []);
});

test('wrong or doubled messages are refused in words, and change nothing', async () => {
  const { act, messages } = made();
  for (const bad of [{ chat: '' }, { text: ' ' }, { everyDays: 0 }, { everyDays: 1.5 }, { at: '19:00' }, { at: '25:00' }, { next: '2026-12-01' }, { next: '2026-02-31' }])
    assert.ok((await act({ kind: 'message', act: 'save', ...MSG, ...bad })).error, JSON.stringify(bad));
  await act({ kind: 'message', act: 'save', ...MSG }); assert.match((await act({ kind: 'message', act: 'save', ...MSG })).error, /already/);
  assert.equal(messages.list().length, 1);
  for (const r of [null, {}, { kind: 'message', act: 'save', id: 'x' }, { kind: 'x', act: 'on' }, { kind: 'message', act: 'pause', id: 'x', until: '2026-12-09' }]) assert.ok((await act(r)).error);
});

test('a message that is going out cannot be changed or deleted', async () => {
  const { act, f } = made();
  fs.writeFileSync(f('messages.json'), JSON.stringify([{ id: 'a', ...MSG, last: '2026-12-08', sending: '2026-12-10', on: true }]));
  assert.match((await act({ kind: 'message', act: 'remove', id: 'a' })).error, /right now/);
  assert.match((await act({ kind: 'message', act: 'save', id: 'a', text: 'New' })).error, /right now/);
});

test('every choice of the form becomes the engine\'s words and comes back the same', () => {
  const plans = [[{ every: 'day', at: '09:05' }, '5 9 * * *'], [{ every: 'workdays', at: '18:00' }, '0 18 * * 0-4'], [{ every: 'week', on: 5, at: '10:30' }, '30 10 * * 5'], [{ every: 'month', n: 28, at: '00:00' }, '0 0 28 * *']];
  for (const [p, words] of plans) { assert.equal(wordsOf(p), words); assert.deepEqual(planOf({ kind: 'cron', expr: words }), p); }
  assert.equal(wordsOf({ every: 'days', n: 2 }), 'every 2d'); assert.deepEqual(planOf({ kind: 'interval', minutes: 2880 }), { every: 'days', n: 2 });
  assert.deepEqual(planOf({ kind: 'interval', minutes: 90 }), { every: 'minutes', n: 90 });
  for (const expr of ['*/5 * * * *', '0 9 1 1 *', '0 9 * * 1,3', '0 25 * * *']) assert.equal(planOf({ kind: 'cron', expr }), null);
  for (const p of [null, { every: 'day' }, { every: 'minutes', n: 1 }, { every: 'month', n: 31, at: '09:00' }, { every: 'week', on: 9, at: '09:00' }]) assert.throws(() => wordsOf(p));
});

test('a task: new words alone do not restart its waiting time, and a pause ends by itself', async () => {
  const job = { id: 'j1', name: 'News', prompt: 'Read', schedule: { kind: 'interval', minutes: 60 }, enabled: true };
  const { act, asked, plans, f } = made({ jobs: [job] });
  await act({ kind: 'job', act: 'save', id: 'j1', title: 'News', prompt: 'Read more', plan: { every: 'hours', n: 1 } });
  assert.deepEqual(asked.pop(), { action: 'update', job_id: 'j1', name: 'News', prompt: 'Read more' });
  await act({ kind: 'job', act: 'save', id: 'j1', title: 'News', prompt: 'Read', plan: { every: 'day', at: '08:00' } }); assert.equal(asked.pop().schedule, '0 8 * * *');
  await act({ kind: 'job', act: 'pause', id: 'j1', until: '2026-12-15' }); assert.equal(asked.pop().action, 'pause');
  fs.writeFileSync(f('jobs.json'), JSON.stringify({ jobs: [{ ...job, enabled: false }] }));
  assert.equal(plans.list(at(12)).jobs[0].rest, '2026-12-15');
  await plans.tick(at(14)); assert.equal(asked.length, 0);
  await plans.tick(at(15)); assert.equal(asked.pop().action, 'resume'); await plans.tick(at(16)); assert.equal(asked.length, 0);
  assert.ok((await act({ kind: 'job', act: 'save', title: 'x', prompt: 'y', plan: { every: 'once', date: '2026-12-09', at: '09:00' } })).error);
});

test('when the engine refuses, the pause is not written down and the reason is shown', async () => {
  const { act, plans } = made({ jobs: [{ id: 'j', name: 'n', schedule: {}, enabled: true }], answer: { error: 'no' } });
  assert.equal((await act({ kind: 'job', act: 'pause', id: 'j', until: '2026-12-15' })).error, 'no'); assert.equal(plans.list(at(12)).jobs[0].rest, undefined);
});

test('Robin\'s own work: its time, off, a pause, and run now', async () => {
  const { act, plans } = made(), ran = [], now = Date.now(), later = (m) => new Date(now + m * 60000), settle = () => new Promise((r) => setImmediate(r));
  plans.add({ id: 'look', title: 'Look', minutes: 30, first: 1 }, async (forced) => { ran.push(forced); });
  await plans.tick(later(0)); await settle(); assert.equal(ran.length, 0);
  await plans.tick(later(2)); await settle(); await plans.tick(later(20)); await settle(); assert.equal(ran.length, 1);
  await act({ kind: 'routine', id: 'look', act: 'save', minutes: 10 }, later(20)); await plans.tick(later(21)); await settle(); assert.equal(ran.length, 2);
  await act({ kind: 'routine', id: 'look', act: 'off' }, later(21)); await plans.tick(later(90)); await settle(); assert.equal(ran.length, 2);
  await act({ kind: 'routine', id: 'look', act: 'on' }, later(90)); await act({ kind: 'routine', id: 'look', act: 'run' }, later(90)); await settle(); assert.deepEqual(ran, [false, false, true]);
  assert.ok((await act({ kind: 'routine', id: 'look', act: 'remove' })).error); assert.ok((await act({ kind: 'routine', id: 'look', act: 'save', minutes: 1 })).error);
});

// The real engine, in an empty profile of its own.
const engine = (() => { try { return fs.readdirSync(path.join(root, 'runtime-releases')).sort().map((v) => path.join(root, 'runtime-releases', v)).filter((p) => fs.existsSync(path.join(p, 'venv/bin/python'))).pop(); } catch { return null; } })();
test('the real engine keeps, changes, pauses and removes a task', { skip: !engine && 'no engine here', timeout: 90000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-jobs-'));
  const ask = (r) => new Promise((resolve, reject) => {
    const p = spawn(path.join(engine, 'venv/bin/python'), ['-I', path.join(root, 'desktop/electron/jobs.py')], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => { try { resolve(JSON.parse(out)); } catch { reject(new Error(out)); } });
    p.stdin.end(JSON.stringify({ home, engine: path.join(engine, 'engine'), ...r }) + '\n');
  });
  const read = () => JSON.parse(fs.readFileSync(path.join(home, 'cron/jobs.json'), 'utf8')).jobs;
  const plans = schedule({ file: path.join(home, 's.json'), jobsFile: path.join(home, 'cron/jobs.json'), messages: { list: () => [] }, engine: ask });
  const { id } = await plans.act({ kind: 'job', act: 'save', title: 'Morning', prompt: 'Say good morning', plan: { every: 'workdays', at: '09:30' } });
  assert.ok(id); assert.deepEqual(plans.list().jobs[0].plan, { every: 'workdays', at: '09:30' });
  await plans.act({ kind: 'job', act: 'off', id }); assert.equal(plans.list().jobs[0].on, false);
  await plans.act({ kind: 'job', act: 'save', id, title: 'Evening', prompt: 'Say good evening', plan: { every: 'day', at: '20:00' } });
  let job = plans.list().jobs[0]; assert.equal(job.title, 'Evening'); assert.deepEqual(job.plan, { every: 'day', at: '20:00' }); assert.equal(job.on, false, 'a change must not turn it on');
  await plans.act({ kind: 'job', act: 'on', id }); job = plans.list().jobs[0]; assert.equal(job.on, true); assert.match(job.next, /T20:00/);
  assert.equal(read()[0].deliver, 'local'); await plans.act({ kind: 'job', act: 'remove', id }); assert.deepEqual(plans.list().jobs, []);
  assert.ok((await plans.act({ kind: 'job', act: 'on', id })).error); fs.rmSync(home, { recursive: true, force: true });
});
