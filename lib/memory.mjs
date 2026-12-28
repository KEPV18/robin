// Local memory: plain JSON on disk, no database, no embeddings.
// Two kinds: facts the user tells her, and a compact log of past jobs.
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const DATA_DIR = process.env.ROBIN_DATA || path.join(os.homedir(), '.local/share/robin');
const LEGACY_DIR = path.join(os.homedir(), '.local/share/friday');
const MEM_FILE = path.join(DATA_DIR, 'memory.json');

let loading = null;
let migrated = false;

// One-time move from the old name. Nothing is deleted: the old folder is only
// read from, and it stays exactly where it was.
async function migrateLegacy() {
  if (migrated || process.env.ROBIN_DATA) return;
  migrated = true;
  try {
    await fsp.access(DATA_DIR);
    return;                      // new folder already there, nothing to do
  } catch {}
  try {
    await fsp.access(LEGACY_DIR);
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.cp(LEGACY_DIR, DATA_DIR, { recursive: true });
    console.log(`[robin] moved memory from ${LEGACY_DIR} to ${DATA_DIR}`);
  } catch {}
}

function load() {
  if (!loading) loading = readInitial().catch(error => { loading = null; throw error; });
  return loading;
}

async function readInitial() {
  let cache;
  await migrateLegacy();
  try {
    cache = JSON.parse(await fsp.readFile(MEM_FILE, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    cache = { facts: [], jobs: [] };
  }
  if (!Array.isArray(cache.facts)) cache.facts = [];
  cache.facts = cache.facts.filter(f => f && typeof f.text === 'string')
    .map(f => ({ ...f, tags: Array.isArray(f.tags) ? f.tags : [] }));
  if (!Array.isArray(cache.jobs)) cache.jobs = [];
  return cache;
}

// Requests can end at the same moment, so writes follow each other and never leave half a file.
let writes = Promise.resolve();
function save(mem) {
  const data = JSON.stringify(mem, null, 2);
  const write = writes.catch(() => {}).then(async () => {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(`${MEM_FILE}.tmp`, data, { encoding: 'utf8', mode: 0o600 });
    await fsp.rename(`${MEM_FILE}.tmp`, MEM_FILE);
  });
  writes = write;
  return write;
}

export async function remember(text, tags = []) {
  const mem = await load();
  const fact = {
    id: crypto.randomUUID().slice(0, 8),
    text: String(text).trim().slice(0, 2000),
    tags: tags.slice(0, 16).map((t) => String(t).slice(0, 60).toLowerCase()),
    at: new Date().toISOString(),
  };
  if (!fact.text) throw new Error('Empty memory.');
  mem.facts.unshift(fact);
  mem.facts = mem.facts.slice(0, 500);
  await save(mem);
  return fact;
}

function score(hay, words) {
  let n = 0;
  for (const w of words) if (hay.includes(w)) n++;
  return n;
}

export async function recall(query, limit = 6) {
  const mem = await load();
  const words = String(query || '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2);
  if (!words.length && String(query || '').trim()) return { facts: [], jobs: [] };
  if (!words.length) return { facts: mem.facts.slice(0, limit), jobs: mem.jobs.slice(0, limit) };

  const facts = mem.facts
    .map((f) => ({ f, s: score(`${f.text} ${f.tags.join(' ')}`.toLowerCase(), words) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.f);

  const jobs = mem.jobs
    .map((j) => ({ j, s: score(`${j.title} ${j.summary}`.toLowerCase(), words) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.j);

  return { facts, jobs };
}

export async function memorySnapshot() {
  const mem = await load();
  return {
    facts: mem.facts.map((f) => ({ id: f.id, text: f.text, at: f.at })),
    jobs: mem.jobs.slice(0, 20).map((j) => ({ title: j.title, status: j.status, at: j.at, answer: j.answer || j.summary })),
  };
}

export async function recentJobs(limit = 6) {
  const mem = await load();
  return mem.jobs.slice(0, limit);
}

export async function recordJob({ title, status, steps = [], answer = '' }) {
  const mem = await load();
  mem.jobs.unshift({
    id: crypto.randomUUID().slice(0, 8),
    title: String(title).slice(0, 120),
    status,
    steps: steps.map((s) => s.name).slice(0, 12),
    proof: steps.map((s) => `${s.name}${s.status === 'done' ? '✓' : s.status === 'failed' ? '✗' : '…'}`).slice(0, 12),
    summary: String(answer || '').replace(/\s+/g, ' ').slice(0, 220),
    at: new Date().toISOString(),
  });
  mem.jobs = mem.jobs.slice(0, 300);
  await save(mem);
}

export function formatFacts(facts) {
  return facts.map((f) => `- ${f.text}${f.tags.length ? ` (${f.tags.join(', ')})` : ''}`).join('\n');
}

export function formatJobs(jobs) {
  return jobs
    .map((j) => `- ${j.at.slice(0, 16).replace('T', ' ')} — ${j.title} → ${j.status}`
      + `${j.proof?.length ? ` [verified: ${j.proof.join(', ')}]` : ''}`
      + `${j.summary ? `: ${j.summary.slice(0, 120)}` : ''}`)
    .join('\n');
}
