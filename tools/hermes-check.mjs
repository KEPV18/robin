#!/usr/bin/env node
// One command to find out what this machine actually does with Hermes.
//
//   node tools/hermes-check.mjs
//
// It starts the Hermes gateway if it is not already running, asks for a
// three-step task, approves the first step the way the interface does, and
// prints how long each part took. Nothing is invented: if a model is too small
// or a provider is missing, this prints the exact error it got.
import { spawn } from 'node:child_process';
import { loadSettings, getSecret } from '../lib/settings.mjs';
import { hermesStatus, startRun, streamRun, approve } from '../lib/hermes.mjs';

const log = (line) => process.stdout.write(line + '\n');
const ms = (t) => `${(t / 1000).toFixed(1)}s`;

const TASK = 'Do these three steps in order: 1) list the files in the current directory, 2) run the command uptime, 3) give me a two-line summary of what you found.';

async function waitForApi(seconds = 90) {
  const started = Date.now();
  while (Date.now() - started < seconds * 1000) {
    const st = await hermesStatus();
    if (st.up) return { ok: true, waited: Date.now() - started };
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { ok: false, waited: Date.now() - started };
}

async function main() {
  const settings = await loadSettings();
  log(`brain: ${settings.brain} · provider: ${settings.provider} · model: ${settings.model}`);
  log(`hermes: ${settings.hermes_url}`);

  let st = await hermesStatus();
  let child = null;
  if (!st.up) {
    log('gateway not answering, starting it: hermes gateway');
    child = spawn('hermes', ['gateway'], { stdio: ['ignore', 'pipe', 'pipe'], detached: false });
    child.stdout.on('data', () => {});
    child.stderr.on('data', () => {});
    const w = await waitForApi();
    if (!w.ok) {
      log(`FAILED: the gateway did not answer within ${ms(w.waited)}. Start it yourself with: hermes gateway`);
      child.kill();
      process.exit(1);
    }
    log(`gateway up after ${ms(w.waited)}`);
    st = await hermesStatus();
  } else {
    log('gateway already running');
  }
  if (!(await getSecret('hermes_key'))) {
    log('note: no Hermes API key saved yet. Set API_SERVER_KEY in ~/.hermes/.env or save one in the app settings.');
  }

  const t0 = Date.now();
  let run;
  try {
    run = await startRun(TASK, { model: settings.model });
  } catch (err) {
    log(`FAILED to start the run: ${err.message}`);
    if (child) child.kill();
    process.exit(1);
  }
  log(`run accepted in ${ms(Date.now() - t0)} · id ${run.id}`);

  const started = Date.now();
  let approved = 0;
  let tools = 0;
  let tokens = 0;
  try {
    for await (const ev of streamRun(run.id)) {
      const at = ms(Date.now() - started);
      if (ev.type === 'token') { tokens += ev.text.length; continue; }
      if (ev.type === 'tool_start') { tools += 1; log(`  [${at}] tool: ${ev.name}`); }
      if (ev.type === 'tool_result') log(`  [${at}] tool done: ${ev.name}`);
      if (ev.type === 'approval') {
        log(`  [${at}] approval requested: ${ev.name}`);
        const tApprove = Date.now();
        await approve(run.id, { requestId: ev.requestId, generation: ev.generation, approved: true });
        approved += 1;
        log(`  [${at}] approved in ${ms(Date.now() - tApprove)}`);
      }
      if (ev.type === 'done') { log(`  [${at}] run completed`); break; }
      if (ev.type === 'error') { log(`  [${at}] run failed: ${ev.message}`); break; }
    }
  } catch (err) {
    log(`FAILED while reading the run: ${err.message}`);
    if (child) child.kill();
    process.exit(1);
  }

  const total = Date.now() - t0;
  log('');
  log(`total ${ms(total)} · tools ${tools} · approvals ${approved} · answer ${tokens} chars`);
  log(total < 60000 ? 'This machine handles the three-step task comfortably.' : 'This works, but it is slow on this machine.');
  if (child) { log('stopping the gateway this script started'); child.kill(); }
}

main().catch((err) => { log(`FAILED: ${err.message}`); process.exit(1); });
