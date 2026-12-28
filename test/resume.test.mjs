// A request Robin was doing when it stopped is picked up once after a restart, with the steps that already ran.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('an interrupted request is picked up once, recent ones only', async (t) => {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'robin-resume-'));
  const now = Date.now();
  const job = (id, extra) => ({ id, title: 'Job ' + id, status: 'running', createdAt: now - 60000, conversation: 'robin-chat1', conversationId: 'robin-chat1',
    steps: [{ id: 's1', name: 'mail', status: 'done' }, { id: 's2', name: 'sheets', status: 'running' }], answer: '', ended: false,
    resume: { prompt: 'Do the thing ' + id, lang: 'en', worker: '', resumes: 0 }, ...extra });
  await fsp.writeFile(path.join(home, 'jobs.json'), JSON.stringify([
    job('fresh', { status:'queued', steps:[] }),
    job('sent'),
    job('active', { status:'running', steps:[], resume:{prompt:'Check the order',dispatched:true} }),
    job('approval', { status:'waiting', steps:[] }),
    job('twice', { resume: { prompt: 'Again', lang: 'en', worker: '', resumes: 1 } }),
    job('old', { createdAt: now - 3 * 3600000 }),
    { id: 'done1', title: 'Finished', status: 'done', createdAt: now, steps: [], answer: 'ok', ended: true },
    { id: 'fail1', title: 'Failed', status: 'failed', createdAt: now, steps: [], answer: '', ended: true, error: 'Every model refused.' },
  ]));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, ['server.mjs'], { cwd: root, stdio: 'ignore',
    env: { ...process.env, ROBIN_PORT: String(port), ROBIN_DATA: home, ROBIN_AGENT_HOME: path.join(home, 'agent'), ROBIN_AUTO_VOICE: '0' } });
  t.after(async () => { server.kill(); await wait(300); await fsp.rm(home, { recursive: true, force: true }); });
  let list;
  for (let i = 0; i < 60 && !list; i++) { await wait(250); list = await fetch(`http://127.0.0.1:${port}/api/jobs`).then((r) => r.json()).catch(() => null); }
  const jobs = list.jobs;
  const again = jobs.filter((j) => j.resumedFrom);
  assert.deepEqual(again.map((j) => [j.resumedFrom, j.title]), [['fresh', 'Job fresh']]);
  assert.ok(['queued', 'running', 'failed'].includes(again[0].status));
  for (const id of ['fresh', 'twice', 'old', 'sent', 'active', 'approval']) assert.equal(jobs.find((j) => j.id === id).status, 'failed', id);
  const full = await fetch(`http://127.0.0.1:${port}/api/jobs/${again[0].id}`).then((r) => r.json()).catch(() => null);
  const words = full?.job?.words ?? full?.words ?? '';
  if (words) assert.equal(words, 'Do the thing fresh', 'the note to the engine is not part of the words shown');
  // A failure keeps its reason across a restart, and the next save keeps it too.
  let saved;
  for (let i = 0; i < 40; i++) {
    saved = JSON.parse(await fsp.readFile(path.join(home, 'jobs.json'), 'utf8')).find((j) => j.id === 'fail1');
    if (saved && JSON.parse(await fsp.readFile(path.join(home, 'jobs.json'), 'utf8')).some((j) => j.resumedFrom)) break;
    await wait(250);
  }
  assert.equal(saved?.error, 'Every model refused.');
});
