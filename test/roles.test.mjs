import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { needsPlan, ownWords, plan, withPlan, askInstinct } from '../lib/team.mjs';

const page = { console }; page.globalThis = page; vm.createContext(page);
vm.runInContext(await fsp.readFile(new URL('../public/assistant.js', import.meta.url), 'utf8'), page);

test('only larger jobs get a plan', () => {
  for (const job of ['Check the returned tasks in the sheet and then tell Rania how many are left', 'Fix the problem with the movies folder on my home server, it does not open'])
    assert.equal(needsPlan(job), true, job);
  for (const job of ['Send Omar a message that I am free now', 'Read my last email', 'Delete the old report']) assert.equal(needsPlan(job), false, job);
  assert.equal(ownWords('Do it\n[Reply in English]\n[Context: secret]'), 'Do it');
});
test('a plan is words only, and a missing one never stops the job', async (t) => {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'robin-roles-')); t.after(() => fsp.rm(home, { recursive: true }));
  const fake = async (text) => {
    const file = path.join(home, 'codex');
    await fsp.writeFile(file, "#!/bin/sh\ncat >/dev/null\ncat <<'END'\n" + JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }) + '\nEND\n', { mode: 0o700 });
    return file;
  };
  assert.equal(await plan('job', { home, command: await fake('1. Look.\n2. Write.\nCheck: it is there.') }), '1. Look.\n2. Write.\nCheck: it is there.');
  assert.equal(await plan('job', { home, command: await fake('Sorry') }), '');
  assert.equal(await plan('job', { home, command: path.join(home, 'missing') }), '');
  await fsp.mkdir(path.join(home, 'limits')); await fsp.writeFile(path.join(home, 'limits/codex-cli.json'), JSON.stringify({ blocked: true, at: Date.now() }));
  assert.equal(await plan('job', { home, command: await fake('1. Look.') }), '');
  assert.equal(withPlan('job', ''), 'job');
  assert.match(withPlan('job', '1. Look.'), /no permission for anything/);
  await assert.rejects(askInstinct('job', { home }), /not connected/);
});
test('Instinct gets a job only by name', () => {
  const order = page.robinAssistant.instinctOrder;
  assert.equal(order('Robin, ask Instinct to collect the prices of three laptops'), 'collect the prices of three laptops');
  assert.equal(order('خلي انستكت يجمع أسعار اللابتوبات'), 'يجمع أسعار اللابتوبات');
  for (const text of ['Is Instinct connected?', 'Send Omar a message', 'Tell Nova to stop']) assert.equal(order(text), null);
});
test('helpers work on the model the owner chose, and a plan out of credits waits three hours', async (t) => {
  const { WORKER } = await import('../lib/team.mjs');
  assert.equal(WORKER, null);
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'robin-credits-')); t.after(() => fsp.rm(home, { recursive: true }));
  await fsp.mkdir(path.join(home, 'limits'));
  const codex = path.join(home, 'codex');
  await fsp.writeFile(codex, "#!/bin/sh\ncat >/dev/null\necho '" + JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '1. Look.' } }) + "'\n", { mode: 0o700 });
  const blocked = (minutes, credits) => fsp.writeFile(path.join(home, 'limits/codex-cli.json'), JSON.stringify({ blocked: true, credits, at: Date.now() - minutes * 60000 }));
  await blocked(30, true);
  assert.equal(await plan('job', { home, command: codex }), '');
  await blocked(30, false);
  assert.equal(await plan('job', { home, command: codex }), '1. Look.');
});
