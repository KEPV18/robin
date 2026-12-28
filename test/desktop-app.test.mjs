// The real desktop app, started hidden with no screen and its own empty data: every script of the page loads
// inside Electron, the desktop bridge is there, and a plain question is answered on the computer itself.
// The running Robin is never touched: other ports, another data folder, no window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const windows = process.platform === 'win32' && process.env.ROBIN_WINDOWS_EXE;
const electron = windows || (() => { try { return execFileSync('sh', ['-c', 'command -v electron43'], { encoding: 'utf8' }).trim(); } catch { return ''; } })();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what);
    await wait(250);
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
  // A closed app must fail the test, never leave it waiting.
  socket.onclose = () => { for (const [, resolve] of waiting) resolve({ error: { message: 'the app closed' } }); waiting.clear(); };
  const call = async (method, params = {}) => {
    await ready;
    const id = ++next;
    const answer = Promise.race([new Promise((resolve) => waiting.set(id, resolve)),
      new Promise((resolve) => setTimeout(() => resolve({ error: { message: 'no answer in 20 s' } }), 20000).unref())]);
    socket.send(JSON.stringify({ id, method, params }));
    const message = await answer;
    if (message.error) throw new Error(method + ': ' + message.error.message);
    return message.result;
  };
  return { call, events, close: () => socket.close() };
}
// Everything started for this test carries its data folder in its environment, so all of it can be found and stopped.
function stopAll(home) {
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try { if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes('ROBIN_DATA=' + home + '\0')) process.kill(Number(pid), 'SIGKILL'); } catch {}
  }
}

test('the desktop app starts hidden, loads every script and answers locally', { skip: !electron && 'Electron 43 is not installed', timeout: windows ? 600000 : 120000 }, async (t) => {
  // A run that was killed never cleaned up: stop what it left and remove its folder.
  if (!windows) for (const name of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('robin-app-'))) {
    const old = path.join(os.tmpdir(), name);
    try { if (Date.now() - fs.statSync(old).mtimeMs > 3600000) { stopAll(old); await fsp.rm(old, { recursive: true, force: true }); } } catch {}
  }
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'robin-app-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { ...process.env, ROBIN_PORT: String(port), ROBIN_PHONE_PORT: String(port + 1), ROBIN_DATA: home,
    ROBIN_AGENT_HOME: path.join(home, 'agent'), ROBIN_AUTO_VOICE: '0', ROBIN_NO_VOICE: '1' };
  delete env.DISPLAY; delete env.WAYLAND_DISPLAY;
  await fsp.mkdir(path.join(home, 'agent'), { recursive: true });
  const args = ['--remote-debugging-port=' + (port + 2)];
  if (!windows) {
    spawn(process.execPath, ['server.mjs'], { cwd: root, stdio: 'ignore', env }).unref();
    t.after(async () => { stopAll(home); await wait(500); await fsp.rm(home, { recursive: true, force: true }); });
    await until(async () => (await fetch(`http://127.0.0.1:${port}/api/health`)).ok, 15000, 'the server');
    args.unshift('--ozone-platform=headless');
    args.push(path.join(root, 'desktop/electron'), '--background');
  } else {
    env.ROBIN_AGENT_PORT = String(port + 3);
    args.push('--disable-gpu', '--robin-background');
  }
  const app = spawn(electron, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env, detached: !windows });
  t.after(async () => {
    if (!windows) { try { process.kill(-app.pid, 'SIGKILL'); } catch {} return; }
    if (app.exitCode === null) {
      try { execFileSync('taskkill.exe', ['/F', '/T', '/PID', String(app.pid)]); } catch {}
    }
    if (!t.passed && fs.existsSync(path.join(home, 'setup.log')))
      console.log(fs.readFileSync(path.join(home, 'setup.log'), 'utf8').slice(-3000));
    await fsp.rm(home, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
  });
  let log = '';
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (part) => { log = (log + part).slice(-6000); });
  app.on('exit', (code, signal) => { log += `\n[the app ended: ${code ?? signal}]`; });
  app.unref();
  // Only a failure needs the app's own words; the pipe is closed so nothing keeps the test alive.
  t.after(() => { if (!t.passed) console.log('desktop app log tail:\n' + log.slice(-5000)); app.stderr.destroy(); app.stdout.destroy(); });

  if (windows) {
    await until(async () => (await fetch(`http://127.0.0.1:${port}/api/health`)).ok, 420000, 'first launch');
    const api = route => fetch(`http://127.0.0.1:${port}/api/${route}`).then(r => r.json());
    let agent;
    try {
      await until(async () => (agent = await api('agent')).up, 90000, 'the real agent gateway');
    } catch(error) {
      if (agent?.error) console.log('Gateway status', agent.error);
      throw error;
    }
    const setup = await api('setup');
    assert.ok(setup.windows && setup.engine && setup.opencode.installed && setup.codex.installed, JSON.stringify(setup));
    const python = path.join(home, 'runtime/venv/Scripts/python.exe');
    const check = `import json,sys
sys.path.insert(0,sys.argv[1])
import robin_workspace
assert "terms" in json.loads(robin_workspace.handle({"action":"dictionary","method":"list"}))`;
    execFileSync(python, ['-I', '-c', check, path.join(home, 'agent/plugins')],
      { env: { ...env, HERMES_HOME: env.ROBIN_AGENT_HOME }, timeout: 10000 });
    execFileSync(python, ['-I', path.join(root, 'test/windows-control.py')]);
    const runtime = path.join(path.dirname(windows), 'resources/app/runtime');
    const git = path.join(home, 'runtime/git-2.56.1.2');
    env.HERMES_GIT_BASH_PATH=path.join(git, 'usr/bin/bash.exe');
    env.PATH=[env.PATH,path.join(git,'cmd'),path.join(git,'usr/bin')].join(';');
    assert.ok(fs.existsSync(env.HERMES_GIT_BASH_PATH));
    execFileSync(python, ['-I', '-X', 'utf8', '-u', path.join(root, 'test/engine-integration.py'), runtime],
      { cwd: home, timeout: 300000, env, windowsHide:true, stdio: 'inherit' });
    const voice = path.join(home, 'voice-313/Scripts/python.exe');
    const desktop = path.join(path.dirname(windows), 'resources/app/desktop/electron');
    execFileSync(voice, ['-I', '-X', 'utf8', '-c', `import sys, os, ctypes
sys.path.insert(0,sys.argv[1])
import faster_whisper, sounddevice, espeakng_loader, onnxruntime, voice, qrcode, cryptography
import openpyxl, pptx, docx, pypdf, msal
assert voice.voice_dsp.native
from faster_whisper.vad import get_vad_model
assert get_vad_model()
synth = ctypes.CDLL(espeakng_loader.get_library_path())
speaker = voice.Speaker.__new__(voice.Speaker)
speaker.synth = synth
speaker.rate = synth.espeak_Initialize(2, 0, os.fsencode(espeakng_loader.get_data_path()), 0)
assert speaker.rate > 0
assert len(speaker._render_espeak_arabic("أهلا يا روبن")[1]) > 4000
assert voice.command('Hey Robin!',False) == ''`, desktop], {env});
    execFileSync(voice, ['-I','-X','utf8','-u',path.join(root,'test/windows-library.py')],
      {env:{...env,ROBIN_TEST_APP:path.dirname(runtime)},windowsHide:true,timeout:120000,stdio:'inherit'});
    execFileSync(voice, ['-I','-X','utf8','-u',path.join(root,'test/microsoft.py')],
      {env:{...env,ROBIN_TEST_APP:path.dirname(runtime)},windowsHide:true,timeout:30000,stdio:'inherit'});
    execFileSync(python, ['-I','-X','utf8','-u',path.join(root,'test/specialists.py')],
      {env:{...env,ROBIN_TEST_APP:path.dirname(runtime)},windowsHide:true,timeout:60000,stdio:'inherit'});
    execFileSync(python, ['-I','-X','utf8','-u',path.join(root,'test/schedule-inbox.py'),runtime],
      {env:{...env,ROBIN_TEST_APP:path.dirname(runtime)},windowsHide:true,timeout:60000,stdio:'inherit'});
    assert.ok(Array.isArray(JSON.parse(execFileSync(voice, ['-I', path.join(desktop, 'win_audio.py'), 'list']))));
  }
  const page = await until(async () => (await (await fetch(`http://127.0.0.1:${port + 2}/json/list`, { signal: AbortSignal.timeout(3000) })).json())
    .find((x) => x.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\/(\?.*)?$/.test(x.url)), 40000, 'the Robin page');
  const tab = devtools(page.webSocketDebuggerUrl);
  t.after(() => tab.close());
  await tab.call('Runtime.enable');
  const value = async (expression) => (await tab.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  await until(() => value('document.readyState === "complete" && !!window.robinBridge && !!window.robinCanvas'), 30000, 'the page scripts');
  await wait(3000);

  const failures = tab.events.filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text);
  assert.deepEqual(failures, [], 'scripts threw errors inside the app');
  assert.deepEqual(await value('["robinBridge","robinCompanion","robinTeam","robinSky","robinEffects","robinCanvas","robinDesktop","robinAssistant"].filter(n => !window[n])'), []);
  assert.equal(await value('typeof window.robinDesktop.open'), 'function');

  await value('window.robinBridge.run("what is my storage")');
  const said = await until(() => value('document.getElementById("transcript")?.textContent'), 10000, 'an answer');
  assert.match(said, /^Disk is \d+% full\.$/);
  const jobs = await (await fetch(`http://127.0.0.1:${port}/api/jobs`)).json();
  assert.equal(jobs.jobs.length, 0, 'a local answer must not start a model job');

  // A new install shows the four setup steps, and Finish remembers it.
  assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/setup`)).json()).done, false);
  await value('window.robinUi.openPanel("setup")');
  const steps = await until(async () => { const n = await value('document.querySelectorAll(".setup-step").length'); return n === 4 && n; }, 15000, 'the setup steps');
  assert.equal(steps, 4);
  assert.match(await value('document.querySelector(".setup-step").textContent'), /engine/i);
  await value('[...document.querySelectorAll("button")].find(b => /Finish setup/.test(b.textContent)).click()');
  await until(async () => (await (await fetch(`http://127.0.0.1:${port}/api/setup`)).json()).done, 8000, 'setup to be marked done');
  await value('window.robinUi.openPanel("projects")');
  const click = name => value('[...document.querySelectorAll(".wb button")].find(b => b.textContent===' + JSON.stringify(name) + ')?.click()');
  await until(()=>value('document.querySelector(".wb button")?.textContent==="New record"'),8000,'project tools');
  await click('New record');
  assert.equal(await value('document.querySelector(".wb input[type=checkbox]").checked'),false);
  await value('document.querySelector(".wb input[maxlength]").value="Northwind"');
  await click('Save');
  await until(()=>value('document.querySelector(".wb-card")?.textContent.startsWith("Northwind")'),8000,'project card');
  await value('document.querySelector(".wb-card").click()');
  await until(()=>value('document.querySelector(".wb h2")?.textContent==="Northwind"'),8000,'project details');
  await click('Forget this record');
  await click('Remove and unlink');
  await until(()=>value('document.querySelector(".wb-alert")?.textContent.includes("Forgotten")'),8000,'project removal');
  await click('Undo last change');
  await until(()=>value('document.querySelector(".wb-card")?.textContent.startsWith("Northwind")'),8000,'project undo');
  await value('window.robinUi.openPanel("agenda")');
  await until(()=>value('document.querySelector(".wb button")?.textContent==="Prepare my brief"'),8000,'local brief panel');
  assert.equal(await value('document.querySelector(".wb input[type=checkbox]").checked'),false);
  await click('Prepare my brief');
  await until(()=>value('document.querySelector(".wb").textContent.includes("messages to review")'),8000,'brief counts');
  if(windows){
    await value('window.robinUi.openPanel("review")');
    await until(()=>value('document.querySelector(".wb")?.textContent.includes("Start review")'),8000,'specialists');
    assert.equal(await value('document.querySelectorAll(".wb input[type=checkbox]").length'),4);
    await click('Start review');
    await until(()=>value('document.querySelector(".wb-alert")?.textContent.includes("objective")'),5000,'team validation');
    await value('window.robinUi.openPanel("workplace")');
    await until(()=>value('document.querySelector(".wb")?.textContent.includes("Get sign-in code")'),8000,'connections');
    assert.equal(await value('document.querySelectorAll(".wb input:checked").length'),0);
    assert.ok(await value('document.querySelector(".wb input[type=password]")?.autocomplete==="off"'));
    assert.deepEqual(await value('window.robinDesktop.connections("home","status").then(r=>r.allowed)'),[]);
    await value('window.robinUi.openPanel("library")');
    await until(()=>value('document.querySelector(".wb button")?.textContent==="Create a document"'),8000,'library');
    await click('Create a document');
    assert.equal(await value('document.querySelector(".wb select")?.value'),'docx');
    assert.deepEqual(await value('window.robinDesktop.library("status").then(r=>r.roots)'),[]);
  }
  assert.deepEqual(tab.events.filter((e) => e.method === 'Runtime.exceptionThrown').length, 0);
});
