// The real page in a real browser: every script loads without an error, the board is built,
// and a request typed into it reaches the server. Uses Brave's own DevTools protocol, so no
// test library is needed. Skipped where Brave is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BROWSER = process.env.ROBIN_TEST_BROWSER || '/opt/brave-bin/brave';
const root = path.resolve(import.meta.dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what);
    await wait(200);
  }
}

function devtools(url) {
  const socket = new WebSocket(url), waiting = new Map(), events = [];
  let next = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id && waiting.has(message.id)) { waiting.get(message.id)(message); waiting.delete(message.id); } else events.push(message);
  };
  const ready = new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const call = async (method, params = {}) => {
    await ready;
    const id = ++next;
    const answer = new Promise((resolve) => waiting.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params }));
    const message = await answer;
    if (message.error) throw new Error(method + ': ' + message.error.message);
    return message.result;
  };
  return { call, events, close: () => socket.close() };
}

test('the page loads in a browser without errors and sends a request', { skip: !fs.existsSync(BROWSER) && 'Brave is not installed', timeout: 90000 }, async (t) => {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'robin-ui-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: root, stdio: 'ignore',
    env: { ...process.env, ROBIN_PORT: String(port), ROBIN_DATA: home, ROBIN_AGENT_HOME: path.join(home, 'agent'), ROBIN_AUTO_VOICE: '0' },
  });
  const profile = path.join(home, 'browser');
  const browser = spawn(BROWSER, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  t.after(async () => { browser.kill(); server.kill(); await wait(300); await fsp.rm(home, { recursive: true, force: true }); });

  const base = `http://127.0.0.1:${port}/`;
  await until(async () => (await fetch(base + 'api/health')).ok, 15000, 'the server');
  const debugPort = await until(async () => (await fsp.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0], 20000, 'the browser');
  const page = await until(async () => (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find((x) => x.type === 'page'), 10000, 'a tab');
  const tab = devtools(page.webSocketDebuggerUrl);
  t.after(() => tab.close());
  await tab.call('Runtime.enable');
  await tab.call('Page.enable');
  await tab.call('Page.navigate', { url: base });
  const value = async (expression) => (await tab.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  await until(() => value('document.readyState === "complete" && !!window.robinBridge'), 20000, 'the page scripts');
  await wait(3000);

  const failures = tab.events.filter((e) => e.method === 'Runtime.exceptionThrown' ||
    (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text ||
      e.params.args?.map((a) => a.value ?? a.description).join(' '));
  assert.deepEqual(failures, [], 'scripts threw errors on load');
  assert.deepEqual(await value('["robinBridge","robinCompanion","robinTeam","robinSky","robinEffects"].filter(n => !window[n])'), []);
  // canvas.js runs only inside the desktop app, so it is absent here on purpose.
  assert.equal(await value('typeof window.robinBridge.run'), 'function');

  await value('window.robinBridge.run("UI test: say hello")');
  const job = await until(async () => (await (await fetch(base + 'api/jobs')).json()).jobs.find((j) => j.title.startsWith('UI test')), 10000, 'the request on the server');
  assert.ok(['queued', 'running', 'failed'].includes(job.status), job.status);
  await value('window.robinBridge.stop()');
});
