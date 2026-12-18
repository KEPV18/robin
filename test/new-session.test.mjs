import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

test('New session and switching work while busy, and a stale send is stopped', async () => {
  const store = new Map(), controls = [], callbacks = {}, events = {}, jobs = [];
  const panels = [], transcripts = [], stops = [], streams = [], audio = [], edits = [];
  const nodes = new Map();
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const element = () => {
    const e = {
      style: {}, dataset: {}, children: [],
      classList: { toggle() {} },
      append(...items) { this.children.push(...items); controls.push(...items); },
      replaceChildren(...items) { this.children = items; controls.push(...items); },
      addEventListener(key, fn) { this[key] = fn; },
      setAttribute() {}, after() {}, focus() {}, contains() { return false; },
      querySelector(selector) {
        if (selector === 'ol') return this.ol ??= element();
        if (selector === '.model-name') return this.modelName ??= element();
        return {};
      },
    };
    return e;
  };
  const document = {
    readyState: 'complete', createElement: element,
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    querySelector() { return null; },
  };
  let active = 'chat-one', receive, changeState;
  let slowResponse = null;
  const ctx = vm.createContext({
    document, crypto, CustomEvent, dispatchEvent() {}, setInterval() {}, clearTimeout() {}, setTimeout() { return 1; },
    localStorage: { getItem: (key) => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) },
    addEventListener: (key, fn) => { callbacks[key] = fn; },
    robinOpenPanel: (key) => panels.push(key),
    robinSetTranscript: (text) => transcripts.push(text),
    robinSetHeard() {},
    robinDesktop: {
      async manageChat(action, id, value) {
        edits.push([action, id, value]);
        if (['select', 'new'].includes(action)) active = id;
        return {
          active,
          title: action === 'new' ? '' : action === 'select' ? 'Past session' : 'My project',
          last: action === 'restore' ? 'Saved caption' : '',
        };
      },
      async history(id) {
        return id ? [{ role: 'user', at: 1, text: 'Earlier prompt' }]
          : [{ id: 'chat-one', at: 1, title: 'My project' }];
      },
      subscribe(state, command) { changeState = state; receive = command; },
      async audio(command) { audio.push(command); return { state: 'ready' }; },
      async open() { return { tab: 1 }; },
    },
    EventSource: class {
      constructor(url) { this.url = url; this.readyState = 1; streams.push(url); }
      addEventListener(key, fn) {
        const previous = events[key];
        events[key] = (event) => { previous?.(event); fn(event); };
      }
      close() { this.readyState = 2; }
    },
    async fetch(url, options) {
      if (url === '/api/jobs' && options?.method === 'POST') {
        const body = JSON.parse(options.body);
        jobs.push(body);
        if (body.prompt.startsWith('Slow start')) return await slowResponse;
        return { ok: true, json: async () => ({ job: { id: 'job-' + jobs.length } }) };
      }
      if (typeof url === 'string' && /\/api\/jobs\/.+\/stop$/.test(url) && options?.method === 'POST') {
        stops.push(url);
        return { ok: true, json: async () => ({ ok: true }) };
      }
      if (url === '/api/settings') return { ok: true, json: async () => ({ provider: 'opencode-cli', model: 'opencode/deepseek-v4.1-flash-free', providers: [] }) };
      if (url === '/api/agent') return { ok: true, json: async () => ({ up: true }) };
      if (url === '/api/limits') return { ok: true, json: async () => ({ active: null, models: [] }) };
      return { ok: true, json: async () => ({ ok: true, up: true }) };
    },
  });
  ctx.window = ctx;
  for (const name of ['coach', 'assistant', 'bridge']) {
    vm.runInContext(fs.readFileSync(new URL('../public/' + name + '.js', import.meta.url), 'utf8'), ctx);
  }
  await tick();
  assert.equal(store.get('robin.conversation'), 'chat-one');
  assert.equal(nodes.get('currentChatName').textContent, 'My project');

  // A running task used to block the + New session button.
  await ctx.robinBridge.run('Resume');
  assert.ok(jobs.length >= 1 && streams.includes('/api/jobs/job-1/stream'));
  await nodes.get('newChatButton').onclick();
  assert.ok(stops.includes('/api/jobs/job-1/stop'));
  assert.deepEqual(edits.at(-1).slice(0, 1), ['new']);
  const firstNew = store.get('robin.conversation');
  assert.notEqual(firstNew, 'chat-one');
  assert.equal(nodes.get('currentChatName').textContent, 'New chat');
  assert.match(transcripts.at(-1), /New chat started/);
  assert.equal(panels.at(-1), 'sessions');
  callbacks['robin:panel']({ detail: { key: 'sessions' } });
  await tick();
  assert.ok(controls.some((item) => item.textContent === 'New chat · not saved yet'));
  assert.match(nodes.get('panelNotice').textContent, /New chat started/);

  // Starting a request then switching before the POST returns must not attach it to the new chat.
  let resolveSlow;
  slowResponse = new Promise((resolve) => {
    resolveSlow = () => resolve({ ok: true, json: async () => ({ job: { id: 'late-job' } }) });
  });
  const slow = ctx.robinBridge.run('Slow start');
  while (!jobs.some((job) => job.prompt.startsWith('Slow start'))) await tick();
  await nodes.get('newChatButton').onclick();
  const secondNew = store.get('robin.conversation');
  assert.notEqual(secondNew, firstNew);
  resolveSlow();
  await slow;
  await tick();
  await tick();
  assert.ok(stops.includes('/api/jobs/late-job/stop'));
  assert.ok(!streams.includes('/api/jobs/late-job/stream'));
});
