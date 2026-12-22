import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { guessed, limitsReader, summarize } from '../lib/limits.mjs';
import { fallbackChain, withPatience } from '../lib/agent-runtime.mjs';
import fsSync from 'node:fs';
import { nvidiaRefusal, usedIn, busiest, learnedNvidia, nvidiaWatch } from '../lib/limits.mjs';

const require = createRequire(import.meta.url);

test('a limit shows the tightest window, its return time, and refills by itself', () => {
  const now = 1_800_000_000_000, s = now / 1000;
  const data = { windows: [{ minutes: 300, used: 23, resetsAt: s + 600 }, { minutes: 10080, used: 85, resetsAt: s + 9000 }] };
  assert.equal(summarize('c', 'C', data, now).left, 15);
  assert.equal(summarize('c', 'C', data, now).state, 'low');
  const spent = { windows: [{ minutes: 300, used: 100, resetsAt: s + 600 }, { minutes: 10080, used: 30, resetsAt: s + 9000 }], blocked: true, resetsAt: s + 600, at: now };
  assert.deepEqual([summarize('c', 'C', spent, now).state, summarize('c', 'C', spent, now).resetsAt], ['finished', s + 600]);
  assert.equal(summarize('c', 'C', spent, now + 700_000).state, 'ready');
  assert.equal(summarize('o', 'O', { blocked: true, at: now }, now + 1000).state, 'finished');
  assert.equal(summarize('o', 'O', { blocked: true, at: now }, now + 3_700_000).state, 'ready');
  assert.equal(summarize('c', 'C', null, now).state, 'unknown');
});

test('limits come from the saved reports and Codex itself', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'robin-limits-'));
  await fs.mkdir(path.join(home, 'limits'));
  await fs.writeFile(path.join(home, 'limits/claude-cli.json'), JSON.stringify({ windows: [{ minutes: 300, used: 40, resetsAt: Date.now() / 1000 + 60 }] }));
  await fs.writeFile(path.join(home, 'limits/active.json'), JSON.stringify({ provider: 'codex-cli', model: 'x', at: Date.now() }));
  const { models, active } = await limitsReader(home, { codex: async () => ({ windows: [{ minutes: 300, used: 1, resetsAt: null }] }) })();
  assert.deepEqual(models.map((m) => [m.label, m.state, m.left]), [['Claude', 'ready', 60], ['Codex', 'ready', 99], ['OpenCode', 'ready', undefined], ['NVIDIA', 'ready', undefined]]);
  assert.equal(active.provider, 'codex-cli');
  await fs.rm(home, { recursive: true });
});

test('Codex falls back to OpenCode, Claude stays out of the chain; Instinct and paid keys stay alone', () => {
  // The chosen model is never its own spare; the rest keep their order.
  // Owner's order (2026-12-21): healthy NVIDIA Lightning then Super VL, then Codex, then OpenCode.
  assert.deepEqual(fallbackChain('nvidia').map((i) => i.provider), ['codex-cli', 'opencode-cli']);
  assert.deepEqual(fallbackChain('nvidia', 'nvidia/nemotron-3.5-lightning-30b-a3b').map((i) => i.provider), ['nvidia', 'codex-cli', 'opencode-cli']);
  assert.deepEqual(fallbackChain('codex-cli').map((i) => i.provider), ['nvidia', 'nvidia', 'opencode-cli']);
  assert.deepEqual(fallbackChain('opencode-cli').map((i) => i.provider), ['nvidia', 'nvidia', 'codex-cli']);
  assert.deepEqual(fallbackChain('claude-cli').map((i) => i.provider), ['nvidia', 'nvidia', 'codex-cli', 'opencode-cli']);
  // Owner's order (2026-12-21): Super VL is primary, Lightning the first spare.
  assert.deepEqual(fallbackChain('claude-cli').map((i) => i.model),
    ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'gpt-6.2-astra', 'opencode/deepseek-v4.1-flash-free']);
  // The chosen NVIDIA model is skipped by model, leaving the other healthy NVIDIA model as its spare.
  assert.deepEqual(fallbackChain('nvidia', 'nvidia/nemotron-3.5-lightning-30b-a3b').map((i) => i.model),
    ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'gpt-6.2-astra', 'opencode/deepseek-v4.1-flash-free']);
  assert.deepEqual(fallbackChain('nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b').map((i) => i.model),
    ['nvidia/nemotron-3.5-lightning-30b-a3b', 'gpt-6.2-astra', 'opencode/deepseek-v4.1-flash-free']);
  assert.deepEqual(fallbackChain('opencode-cli', 'opencode/deepseek-v4.1-flash-free').map((i) => i.provider),
    ['nvidia', 'nvidia', 'codex-cli']);
  assert.deepEqual(fallbackChain('instinct'), []);
  assert.deepEqual(fallbackChain('openrouter'), []);
});

test('the owner is warned once per level and told when a model is back', () => {
  const said = [], watch = require('../desktop/electron/limits.cjs').limitWatch((text) => said.push(text));
  const codex = (state, left) => watch({ models: [{ id: 'codex-cli', label: 'Codex', state, left, resetsAt: Date.now() / 1000 + 3600 }] });
  codex('ready', 60); codex('low', 18); codex('low', 17); codex('low', 4); codex('finished'); codex('finished'); codex('ready', 100);
  assert.equal(said.length, 4);
  assert.match(said[0], /18 percent left/);
  assert.match(said[2], /finished.*comes back at.*continue with OpenCode/);
  assert.match(said[3], /available again/);
  // Claude's plan is the owner's own; Robin does not use it and does not talk about it.
  watch({ models: [{ id: 'claude-cli', label: 'Claude', state: 'ready', left: 60 }] });
  watch({ models: [{ id: 'claude-cli', label: 'Claude', state: 'finished' }] });
  assert.equal(said.length, 4);
});

test('the dictionary keeps names, refuses common words, and can forget', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'robin-words-'));
  const words = require('../desktop/electron/dictionary.cjs').dictionary(path.join(dir, 'd.json'));
  assert.deepEqual(words.add('IPM', ['IBM', 'the', 'ipm']), { saved: 'IPM', heard: ['IBM'] });
  assert.ok(words.add('open').error);
  assert.deepEqual(words.add('ipm', ['I be em']).heard, ['IBM', 'I be em']);
  assert.equal(words.list().length, 1);
  assert.ok(words.remove('IPM').removed);
  assert.equal(words.list().length, 0);
  await fs.rm(dir, { recursive: true });
});

test('the TV accepts only known commands and only the Sharp TV', async () => {
  const { television } = require('../desktop/electron/tv.cjs');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'robin-tv-')), ran = [];
  const device = (models) => async (args) => {
    ran.push(args.join(' '));
    const host = args.find((a) => /:5555/.test(a));
    if (args[0] === 'connect') return { ok: true, text: models[host] ? 'connected to ' + host : 'failed to connect' };
    if (/ro\.product/.test(args.at(-1))) return { ok: true, text: models[host] };
    if (/--get/.test(args.at(-1))) return { ok: true, text: 'volume is 10 in range [0..50]' };
    return { ok: true, text: '' };
  };
  const tv = television({ data, run: device({ '192.168.1.7:5555': 'SHARP Android TV' }), neighbours: async () => [] });
  assert.ok((await tv({ method: 'key', target: 'home; reboot' })).error);
  assert.ok((await tv({ method: 'app', target: 'com.evil' })).error);
  assert.equal(ran.length, 0);
  assert.deepEqual(await tv({ method: 'key', target: 'home, volume up' }), { done: true });
  assert.ok(ran.some((a) => a.endsWith('KEYCODE_VOLUME_UP')));
  await tv({ method: 'volume', target: '40' });
  assert.ok(ran.at(-1).endsWith('--set 20'));
  await tv({ method: 'youtube', target: "news'; reboot; '" });
  assert.doesNotMatch(ran.at(-1), /'; reboot/);
  assert.match((await television({ data, run: device({ '192.168.1.7:5555': 'SM-G998' }), neighbours: async () => [] })({ method: 'key', target: 'home' })).error, /does not answer/);
  const moved = television({ data, run: device({ '192.168.1.22:5555': 'SHARP' }), neighbours: async () => ['192.168.1.22'] });
  assert.deepEqual(await moved({ method: 'key', target: 'ok' }), { done: true });
  assert.match(await fs.readFile(path.join(data, 'tv.json'), 'utf8'), /1\.22/);
  await fs.rm(data, { recursive: true });
});

test('OpenCode: a guess from what usually fitted, never over a real refusal', () => {
  const now = Date.now(), use = { full: [100, 900, 1000], tokens: 450, since: now }, ready = { id: 'opencode-cli', state: 'ready', windows: [] };
  assert.equal(guessed(ready, use, now).left, 50);
  assert.equal(guessed(ready, { ...use, tokens: 5000 }, now).left, 1);
  assert.equal(guessed(ready, { ...use, since: now - 2 * 86400000 }, now).left, 100);
  assert.equal(guessed({ ...ready, state: 'finished' }, use, now).left, undefined);
  assert.deepEqual(guessed(ready, null, now), ready);
});

test('NVIDIA limits are learned from what went through before it refused', async () => {
  assert.equal(nvidiaRefusal('API call failed after 3 retries. HTTP 429: Too Many Requests | provider=nvidia model=nvidia/x'), true);
  assert.equal(nvidiaRefusal('HTTP 429 usage limit reached | provider=opencode-cli'), false);
  assert.equal(nvidiaRefusal('provider=nvidia answered in 2s'), false);
  assert.equal(nvidiaRefusal('HTTP 400: {"status":400,"title":"Bad Request","detail":"Function id \'abc\': DEGRADED function cannot be invoked"} | provider=nvidia'), true);
  assert.equal(nvidiaRefusal('HTTP 400: invalid request | provider=nvidia model=nvidia/x'), false);
  assert.equal(nvidiaRefusal('Error code: 400 - DEGRADED function cannot be invoked | provider=opencode-cli'), false);
  const samples = [{ at: 0, calls: 0, tokens: 0 }, { at: 60000, calls: 4, tokens: 400 }, { at: 120000, calls: 13, tokens: 1300 }, { at: 3700000, calls: 14, tokens: 1400 }];
  assert.deepEqual(usedIn(samples, 60000, 120000), { calls: 9, tokens: 900 });
  assert.equal(busiest(samples, 60000).calls, 9);
  assert.equal(learnedNvidia(null).notes.at(-1), 'No limit hit yet');
  const home = fsSync.mkdtempSync(path.join(os.tmpdir(), 'robin-nvidia-'));
  let now = 1000, calls = 0;
  const watch = nvidiaWatch(home, { totals: async () => ({ calls, tokens: calls * 100 }), now: () => now });
  await watch.sample();
  now += 45000; calls = 40; await watch.sample();
  now += 60000; calls = 52;
  await watch.refused('HTTP 429 | provider=nvidia');
  await watch.refused('HTTP 429 | provider=nvidia');   // the same refusal, retried: counted once
  const use = JSON.parse(fsSync.readFileSync(path.join(home, 'limits', 'nvidia-use.json'), 'utf8'));
  assert.equal(use.refusals.length, 1);
  assert.deepEqual(use.refusals[0].minute, { calls: 12, tokens: 1200 });
  assert.equal(use.refusals[0].day.calls, 52);
  const line = learnedNvidia(use, now);
  assert.equal(line.state, 'finished');
  assert.match(line.notes.at(-1), /Refused 1× · last at 12\/min, 52\/hour, 52\/day/);
  assert.equal(learnedNvidia(use, now + 6 * 60000).state, 'ready');
  const degraded = learnedNvidia({ ...use, refusals: [{ ...use.refusals[0], message: 'HTTP 400 DEGRADED function cannot be invoked | provider=nvidia' }] }, now);
  assert.match(degraded.notes.at(-1), /NVIDIA reported the model degraded — switching models\./);
  fsSync.rmSync(home, { recursive: true, force: true });
});

test('a silent NVIDIA model is given up quickly, and a limit set by hand stays', () => {
  const by = 'nvidia/nemotron-3.5-super-vl-120b-a12b', set = withPatience({ model: { default: 'x' }, providers: { 'claude-cli': { models: [1] }, nvidia: { models: { [by]: { stale_timeout_seconds: 90 } } } } });
  assert.equal(set.providers.nvidia.models[by].stale_timeout_seconds, 90);
  assert.equal(set.providers.nvidia.models['nvidia/nemotron-3.5-lightning-30b-a3b'].stale_timeout_seconds, 25);
  assert.deepEqual(set.providers['claude-cli'], { models: [1] });
  assert.equal(withPatience({}).providers.nvidia.models[by].stale_timeout_seconds, 45);
  assert.deepEqual(withPatience(set), set);
});
