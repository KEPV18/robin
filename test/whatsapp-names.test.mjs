import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { namesJob } = createRequire(import.meta.url)('../desktop/electron/whatsapp-names.cjs');
const people = [1, 2, 3, 4, 5, 6].map((n) => ({ name: 'P' + n, phone: '20100000000' + n }));

test('names are saved one by one, wait when refused, and continue after a restart', async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'robin-names-')), 'n.json');
  const tried = [], waits = [], ends = [];
  let refuse = 1;
  const make = (saveOne) => namesJob({ file, saveOne, finished: (r) => ends.push(r), wait: async (ms) => { waits.push(ms); } });
  const job = make(async ({ name }) => {
    tried.push(name);
    if (name === 'P2' && refuse-- > 0) return { status: 'throttled' };
    if (name === 'P3') return { status: 'renamed', detail: 'was X' };
    if (name === 'P4') { job.stop(); return { status: 'failed', detail: 'slow' }; }
    return { status: 'saved' };
  });
  assert.equal(job.start(people).left, 6);
  assert.ok(job.start(people).error);
  await job.idle();
  assert.deepEqual(tried, ['P1', 'P2', 'P2', 'P3', 'P4']);
  assert.ok(waits.some((ms) => ms >= 300000), 'a refusal waits longer');
  assert.ok(waits.every((ms) => ms >= 24000) && new Set(waits).size === waits.length, 'every gap is different');
  assert.deepEqual([ends[0].saved, ends[0].left, ends[0].renamed], [2, 2, ['P3 (was X)']]);
  assert.match(ends[0].stopped, /owner/);
  const later = make(async () => ({}));
  assert.equal(later.report().total, 6, 'the record is there after a restart');
  assert.deepEqual([later.find('p3').people[0].before, later.find('01000000003').matches], ['X', 1]);
  assert.match(later.find('P6').people[0].result, /not reached/);
  assert.equal(later.find('nobody').matches, 0);
  assert.ok(later.board().groups.some((g) => g.label === 'Renamed' && g.items[0].note === 'was X'));
  const again = [], next = make(async ({ name }) => { again.push(name); return { status: 'saved' }; });
  assert.equal(next.resume(), null, 'the owner stopped it');
  next.start(people);
  await next.idle();
  assert.deepEqual(again, ['P4', 'P5', 'P6']);
  assert.equal(make(async () => ({})).resume(), null, 'nothing is left');
});

test('a changed page stops the job instead of clicking through everyone', async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'robin-names-')), 'n.json');
  let calls = 0;
  const job = namesJob({ file, saveOne: async () => { calls++; throw Error('no button'); }, finished() {}, wait: async () => {} });
  job.start(people);
  await job.idle();
  assert.equal(calls, 4);
  assert.match(job.report().stopped, /Four people/);
  const fixed = namesJob({ file, saveOne: async () => ({ status: 'saved' }), finished() {}, wait: async () => {} });
  assert.equal(fixed.resume().total, 6);
  await fixed.idle();
  assert.equal(fixed.report().saved, 6);
});
