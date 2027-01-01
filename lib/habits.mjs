// What Robin learns on its own: requests the owner keeps making, and the links, addresses and
// tools those requests keep using. Nothing is guessed: a habit is something that happened
// at least three times. It is plain JSON next to memory.json, and the owner can forget any line.
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './memory.mjs';

const FILE = () => path.join(process.env.ROBIN_DATA || DATA_DIR, 'learned.json');
export const SEEN = 3;
const SAME = 0.6;
const STOP = new Set(('the and for you your please can could would with from that this then into what when how about '
  + 'robin hey now just all some me my mine our him her them its are was were will have has had not '
  + 'دلوقتي لو سمحت ممكن عايز عاوز عشان علشان على علي في من الى الي اللي ده دي دا كده كدا يا روبن انا انت ايه بتاع بتاعي '
  + 'وبعدين بعد قبل كل مع هو هي هما لي ليا').split(' '));

let cache = null;
let writes = Promise.resolve();

async function load() {
  if (cache) return cache;
  try { cache = JSON.parse(await fsp.readFile(FILE(), 'utf8')); } catch { cache = {}; }
  if (!Array.isArray(cache.requests)) cache.requests = [];
  if (!cache.things || typeof cache.things !== 'object') cache.things = {};
  if (!Array.isArray(cache.forgotten)) cache.forgotten = [];
  return cache;
}

function save(state) {
  const text = JSON.stringify(state, null, 1);
  writes = writes.catch(() => {}).then(async () => {
    await fsp.mkdir(path.dirname(FILE()), { recursive: true });
    await fsp.writeFile(`${FILE()}.tmp`, text, { encoding: 'utf8', mode: 0o600 });
    await fsp.rename(`${FILE()}.tmp`, FILE());
  });
  return writes;
}

const normal = (text) => String(text || '').toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');

export function words(text) {
  const plain = normal(text).replace(/https?:\/\/\S+|\S+@\S+/g, ' ');
  return [...new Set(plain.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)))].sort();
}

// Links and addresses, without the noise after them, so the same sheet counts as one thing.
export function things(text) {
  const found = [];
  for (const m of String(text || '').matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    const url = m[0].replace(/[.,;!?،]+$/, '');
    const doc = /^https:\/\/docs\.google\.com\/(spreadsheets|document|presentation)\/d\/([\w-]{20,})/.exec(url);
    found.push(doc ? { kind: { spreadsheets: 'sheet', document: 'doc', presentation: 'slides' }[doc[1]], value: doc[0] }
      : { kind: 'link', value: url.replace(/[?#].*$/, '') });
  }
  for (const m of String(text || '').matchAll(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g)) found.push({ kind: 'email', value: m[0].toLowerCase() });
  return found;
}

function overlap(a, b) {
  if (!a.length || !b.length) return 0;
  const set = new Set(a);
  const shared = b.filter((w) => set.has(w)).length;
  return shared / (a.length + b.length - shared);
}

const key = (value) => crypto.createHash('sha1').update(value).digest('hex').slice(0, 10);

// Called once for every finished job. Failed and stopped jobs teach nothing.
export async function learn({ prompt, status, tools = [], at = new Date().toISOString() }) {
  if (status !== 'done') return;
  const state = await load();
  const list = words(prompt);
  if (list.length >= 2) {
    let best = null;
    let score = 0;
    for (const r of state.requests) {
      const s = overlap(r.words, list);
      if (s > score) { score = s; best = r; }
    }
    if (best && score >= SAME) {
      best.count += 1;
      best.text = String(prompt).trim().slice(0, 160);
      best.at = at;
      best.tools = [...new Set([...tools, ...best.tools])].slice(0, 6);
    } else {
      state.requests.unshift({ id: key(list.join(' ') + at), words: list, text: String(prompt).trim().slice(0, 160), count: 1, at, tools: [...new Set(tools)].slice(0, 6) });
    }
  }
  for (const t of things(prompt)) {
    const id = key(t.value);
    const item = state.things[id] || (state.things[id] = { id, ...t, count: 0 });
    item.count += 1;
    item.at = at;
  }
  // Keep it small: the habits first, then the newest one-off requests; the most used things.
  state.requests.sort((a, b) => (b.count >= SEEN) - (a.count >= SEEN) || b.at.localeCompare(a.at));
  state.requests = state.requests.slice(0, 200);
  const kept = Object.values(state.things).sort((a, b) => b.count - a.count || b.at.localeCompare(a.at)).slice(0, 100);
  state.things = Object.fromEntries(kept.map((t) => [t.id, t]));
  await save(state);
}

export async function habits() {
  const state = await load();
  const gone = new Set(state.forgotten);
  const requests = state.requests.filter((r) => r.count >= SEEN && !gone.has(r.id))
    .map((r) => ({ id: r.id, kind: 'request', text: r.text, count: r.count, at: r.at, tools: r.tools, words: r.words }));
  const used = Object.values(state.things).filter((t) => t.count >= SEEN && !gone.has(t.id))
    .map((t) => ({ id: t.id, kind: t.kind, text: t.value, count: t.count, at: t.at }));
  return [...requests, ...used].sort((a, b) => b.count - a.count);
}

// The habits that matter for this request first, then the strongest ones, for the model's context.
export async function relevantHabits(prompt, limit = 4) {
  const all = await habits();
  const list = words(prompt);
  const near = all.map((h) => ({ h, s: overlap(h.words || words(h.text), list) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || b.h.count - a.h.count).map((x) => x.h);
  return [...new Set([...near, ...all])].slice(0, limit);
}

// The habit that this very request repeats, while the owner's way of doing it is not known yet. Asked at most twice, a day apart.
export async function untaught(prompt, now = Date.now()) {
  const state = await load(), list = words(prompt), gone = new Set(state.forgotten);
  const best = state.requests.filter((r) => r.count >= SEEN && !gone.has(r.id)).map((r) => ({ r, s: overlap(r.words, list) }))
    .sort((a, b) => b.s - a.s)[0];
  const t = best?.r.taught || {};
  return best && best.s >= SAME && !t.done && (t.asked || 0) < 2 && now - (t.at || 0) > 72000000 ? { ...best.r, tools: best.r.tools || [] } : null;
}
export async function taught(id, { done = false, now = Date.now() } = {}) {
  const state = await load(), one = state.requests.find((r) => r.id === id);
  if (!one) return;
  one.taught = { asked: (one.taught?.asked || 0) + (done ? 0 : 1), at: now, ...(done || one.taught?.done ? { done: true } : {}) };
  await save(state);
}

export function formatHabits(list) {
  return list.map((h) => h.kind === 'request'
    ? `- He has asked this ${h.count} times, last ${h.at.slice(0, 10)}: "${h.text}"${h.tools?.length ? ` (done with ${h.tools.join(', ')})` : ''}`
    : `- He keeps using this ${h.kind} (${h.count} times): ${h.text}`).join('\n');
}

export async function forget(id) {
  const state = await load();
  if (!state.forgotten.includes(id)) state.forgotten.push(id);
  state.forgotten = state.forgotten.slice(-500);
  await save(state);
}

export function reset() { cache = null; }
