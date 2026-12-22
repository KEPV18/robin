// The owner talks in one place; several jobs run, ask and go on next to each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const tick = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
async function page({ topics = [], running = [] } = {}) {
  const jobs = [], said = [], streams = {}, routes = [], stopped = [], store = new Map(), nodes = new Map();
  let answer = () => null, receive, plan;
  const element = () => ({ style: {}, dataset: {}, classList: { toggle() {} }, append() {}, replaceChildren() {}, addEventListener() {}, setAttribute() {}, after() {}, querySelector() { return element(); } });
  const ctx = vm.createContext({
    document: { readyState: 'complete', getElementById: (id) => nodes.get(id) || nodes.set(id, element()).get(id), querySelector: () => null, createElement: element },
    crypto, CustomEvent, AbortSignal, dispatchEvent() {}, setInterval() {}, clearTimeout() {}, setTimeout() {}, addEventListener() {},
    localStorage: { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v), removeItem() {} },
    robinOpenPanel() {}, robinSetTranscript() {}, robinSetMode() {},
    robinDesktop: { subscribe(state, command) { receive = command; }, async audio(x) { if (x.say) said.push(x.say); return { state: 'ready' }; }, plan(fn) { plan = fn; },
      async manageChat(action, id) { return { active: id, title: '' }; }, async account() { return {}; }, async history() { return []; } },
    EventSource: class { constructor(url) { this.on = {}; streams[url.split('/')[3]] = this; } addEventListener(k, fn) { (this.on[k] ||= []).push(fn); } close() {} },
    async fetch(url, options) {
      const body = options?.body ? JSON.parse(options.body) : null, ok = (x) => ({ ok: true, json: async () => x });
      if (url === '/api/route') { routes.push(body); return ok({ parts: answer(body) }); }
      if (url === '/api/topics') return ok({ topics });
      if (url === '/api/jobs' && body) { jobs.push(body); return ok({ job: { id: 'j' + jobs.length } }); }
      if (url === '/api/jobs') return ok({ jobs: running });
      if (url.endsWith('/stop')) stopped.push(url.split('/')[3]);
      return ok({ ok: true, up: true, provider: 'x', providers: [] });
    },
  });
  ctx.window = ctx;
  for (const name of ['coach', 'assistant', 'bridge']) vm.runInContext(fs.readFileSync(new URL('../public/' + name + '.js', import.meta.url), 'utf8'), ctx);
  await tick();
  return { jobs, said, routes, stopped, streams, plan: (...x) => plan(...x),
    async say(text, parts) { answer = () => parts && parts.map((p) => ({ text, ...p })); receive({ text }); await tick(); },
    async emit(id, name, data = {}) { for (const fn of streams[id].on[name] || []) fn({ data: JSON.stringify(data) }); await tick(); },
    async finish(id, text) { await this.emit(id, 'answer', { text }); await this.emit(id, 'done'); await this.emit(id, 'job_end'); } };
}

test('two jobs at once, each reply reaches its own conversation, a third becomes a third', async () => {
  const p = await page();
  await p.say('Compare laptop prices', [{ kind: 'new', title: 'laptop prices' }]);
  await p.say('Plan the training week', [{ kind: 'new', title: 'training week' }]);
  const [laptops, training] = p.jobs.map((j) => j.sessionId);
  assert.notEqual(laptops, training);
  assert.deepEqual(p.jobs.map((j) => j.title), ['laptop prices', 'training week']);
  await p.finish('j1', 'Three fit. Gaming ones too?');
  assert.match(p.said.at(-1), /^About laptop prices\. Three fit/);
  await p.say('Yes, those too', [{ kind: 'topic', id: laptops, title: 'laptop prices' }]);
  assert.equal(p.jobs.at(-1).sessionId, laptops);
  assert.equal(p.routes.at(-1).talk, laptops, 'the router knows which subject was spoken about last');
  // The second is still working: the words wait for it and then go on in the same conversation.
  const before = p.jobs.length;
  await p.say('Make it four days', [{ kind: 'topic', id: training, title: 'training week' }]);
  assert.equal(p.jobs.length, before);
  await p.finish('j2', 'The week is planned.');
  assert.equal(p.jobs.at(-1).sessionId, training);
  assert.match(p.jobs.at(-1).prompt, /Make it four days/);
  await p.say('Find a dentist', [{ kind: 'new', title: 'dentist nearby' }]);
  assert.equal(new Set(p.jobs.map((j) => j.sessionId)).size, 3);
  assert.ok(!p.said.some((x) => /Nova|Atlas|helper/i.test(x)), 'Robin speaks as himself');
});

test('one message with two jobs reaches both, and only the right one is stopped', async () => {
  const p = await page();
  await p.say('Check the disk and find a dentist', [{ kind: 'new', title: 'disk check', text: 'Check the disk' }, { kind: 'new', title: 'dentist', text: 'find a dentist' }]);
  assert.equal(p.jobs.length, 2);
  assert.match(p.jobs[0].prompt, /^Check the disk\n/); assert.match(p.jobs[1].prompt, /^find a dentist\n/);
  await p.say('Stop the dentist one', [{ kind: 'topic', id: p.jobs[1].sessionId, title: 'dentist' }]);
  assert.deepEqual(p.stopped, ['j2']);
  await p.say('What are you working on?');
  assert.match(p.said.at(-1), /disk check/);
});

test('steps left open are done without being asked, twice at most, never after a question', async () => {
  const p = await page();
  await p.say('Clean up the notes', [{ kind: 'new', title: 'notes' }]);
  const steps = [{ id: 1, name: 'Read', status: 'completed' }, { id: 2, name: 'Sort them', status: 'pending' }];
  for (const [job, more] of [['j1', 2], ['j2', 3], ['j3', 3]]) {
    p.plan({ items: steps, session: 'robin-' + p.jobs[0].sessionId });
    await p.finish(job, 'Part of it is done.');
    assert.equal(p.jobs.length, more);
  }
  assert.match(p.jobs[1].prompt, /still open: Sort them/);
  assert.equal(p.said.filter((x) => /Part of it/.test(x)).length, 1, 'only the last report is spoken');
  await p.say('Again', [{ kind: 'new', title: 'other' }]);
  p.plan({ items: steps, session: 'robin-' + p.jobs.at(-1).sessionId });
  await p.finish('j4', 'Which folder?');
  assert.equal(p.jobs.length, 4);
});

test('after a restart running jobs go on, and an old subject takes new words in its old conversation', async () => {
  const p = await page({ topics: [{ id: 'old-b1', title: 'payroll export', asked: 'Fix it', state: 'running', at: Date.now() }], running: [{ id: 'j9', status: 'running', conversation: 'robin-old-b1' }] });
  assert.ok(p.streams.j9);
  await p.finish('j9', 'The export works.');
  assert.match(p.said.at(-1), /I finished payroll export\. The export works/);
  await p.say('Add a column to the invoices', [{ kind: 'topic', id: 'older-b2', title: 'invoices' }]);
  assert.equal(p.jobs.at(-1).sessionId, 'older-b2');
});

test('without the sorting nothing is lost: fixed words decide', async () => {
  const p = await page();
  await p.say('Research the best standing desks', null);
  assert.equal(p.jobs.length, 1); assert.equal(p.jobs[0].worker, 'helper');
  await p.say('What is the capital of Peru?', null);
  assert.equal(p.jobs[1].worker, undefined);
});
