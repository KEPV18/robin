// The shared brain: a folder of plain Markdown notes, usually inside an Obsidian vault. Robin and any other program read
// and add to the same notes. It is off until ~/.config/shared-brain.json names the folder: {"folder": "/path"}.
// Nothing here deletes a note, and a note is changed only by replacing words that are really in it; the old text is kept.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CONFIG = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'shared-brain.json');
const KINDS = { me: 'Me', projects: 'Projects', decisions: 'Decisions', lessons: 'Lessons' };
const LONGEST = 6000;
// What looks like a secret never goes in: every program that reads the brain may send it to its own model.
const SECRET = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abpr]|nvapi|sbp|vcp|AIza|ya29)[-_.]?[A-Za-z0-9_-]{16,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}/,
  /(password|passwd|passcode|secret|api[ _-]?key|token|باسورد|كلمة (?:السر|المرور)|الرقم السري)\s*(is|=|:|هو|هي)\s*\S{4,}/i,
];

export async function brain() {
  try {
    const c = JSON.parse(await fs.readFile(CONFIG(), 'utf8'));
    if (typeof c.folder !== 'string' || !path.isAbsolute(c.folder)) return null;
    return { folder: await fs.realpath(c.folder), kinds: { ...KINDS, ...c.kinds }, robin: c.robin || 'Robin', old: c.old || path.join(os.homedir(), '.local/share/shared-brain/old') };
  } catch { return null; }
}

// Arabic is written in several ways for one word; both sides are brought to one form.
export function words(text) {
  return String(text || '').toLowerCase().normalize('NFKC').replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .split(/[^\p{L}\p{N}]+/u).map((w) => w.replace(/^(وال|بال|فال|كال|لل|ال)(?=.{3})/, '')).filter((w) => w.length > 2);
}

async function files(dir, base = dir, depth = 0) {
  if (depth > 6) return [];
  const found = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) found.push(...await files(full, base, depth + 1));
    else if (e.isFile() && e.name.endsWith('.md')) found.push(path.relative(base, full));
  }
  return found;
}

const cache = new Map();
async function parts(b, name) {
  const full = path.join(b.folder, name);
  const { mtimeMs, size } = await fs.stat(full);
  const known = cache.get(full);
  if (known?.at === mtimeMs && known.size === size) return known.parts;
  const text = (await fs.readFile(full, 'utf8')).slice(0, 200_000).replace(/^---\n[\s\S]*?\n---\n/, '');
  const list = [];
  let head = '';
  for (const piece of text.split(/\n(?=#{1,6} )|\n\s*\n|\n§\n/)) {
    const h = /^#{1,6} +(.+)/.exec(piece.trim());
    if (h) head = h[1];
    const body = piece.trim().replace(/^#{1,6} +.+\n?/, '').trim();
    if (body) list.push({ head, text: body, words: new Set(words(`${body} ${head}`)) });
  }
  const title = new Set(words(name.replace(/\.md$/, '')));
  cache.set(full, { at: mtimeMs, size, parts: list.map((p) => ({ ...p, name, title })) });
  return cache.get(full).parts;
}

// The parts of notes that share the rarest words with the question.
export async function search(query, { limit = 5, skip = [] } = {}) {
  const b = await brain();
  if (!b) return [];
  const asked = [...new Set(words(query))];
  if (!asked.length) return [];
  const names = (await files(b.folder)).filter((n) => !skip.includes(n.split(path.sep)[0]));
  const all = (await Promise.all(names.map((n) => parts(b, n).catch(() => [])))).flat();
  const weight = new Map(asked.map((w) => [w, Math.log(1 + all.length / (1 + all.filter((p) => p.words.has(w) || p.title.has(w)).length))]));
  return all
    .map((p) => ({ p, s: asked.reduce((n, w) => n + (p.words.has(w) ? weight.get(w) : 0) + (p.title.has(w) ? weight.get(w) : 0), 0) }))
    .filter((x) => x.s > 0).sort((a, z) => z.s - a.s).slice(0, limit)
    .map(({ p }) => ({ note: p.name.replace(/\.md$/, ''), head: p.head, text: p.text.slice(0, 700) }));
}

export const formatBrain = (list) => list.map((x) => `- [${x.note}${x.head ? ` / ${x.head}` : ''}] ${x.text.replace(/\s+/g, ' ')}`).join('\n');

export async function notes() {
  const b = await brain();
  return b ? (await files(b.folder)).map((n) => n.replace(/\.md$/, '')).sort() : [];
}

async function place(b, note) {
  const name = String(note || '').normalize('NFC').replace(/\.md$/, '');
  const list = await files(b.folder);
  const hit = list.find((n) => n === `${name}.md`) || list.find((n) => path.basename(n) === `${path.basename(name)}.md`);
  if (!hit) throw new Error(`There is no note "${name}" in the brain.`);
  return hit;
}

export async function read(note) {
  const b = await need();
  const name = await place(b, note);
  return { note: name.replace(/\.md$/, ''), text: (await fs.readFile(path.join(b.folder, name), 'utf8')).slice(0, 40_000) };
}

async function need() {
  const b = await brain();
  if (!b) throw new Error('The shared brain is not set up on this computer.');
  return b;
}

function clean(text) {
  const t = String(text || '').trim();
  if (!t) throw new Error('There is nothing to keep.');
  if (t.length > LONGEST) throw new Error(`Too long for one note (${LONGEST} letters at most). Keep the point, not the whole text.`);
  if (SECRET.some((s) => s.test(t))) throw new Error('This looks like a password or a key. Those never go into the brain.');
  return t;
}

// A new note, or a dated part at the end of the one with that title.
export async function save({ title, text, kind = 'lessons', by = 'unknown' }) {
  const b = await need();
  const body = clean(text);
  const name = clean(title).normalize('NFC').replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+/, '').trim().slice(0, 90);
  if (!name) throw new Error('A note needs a title.');
  if (!Object.hasOwn(b.kinds, kind)) throw new Error(`Unknown kind. Use one of: ${Object.keys(b.kinds).join(', ')}.`);
  const who = String(by).replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) || 'unknown';
  const day = new Date().toLocaleDateString('en-CA');
  const same = (await files(b.folder)).find((n) => path.basename(n) === `${name}.md` && n.split(path.sep)[0] === b.kinds[kind]);
  if (same) {
    const full = path.join(b.folder, same);
    if ((await fs.readFile(full, 'utf8')).includes(body)) return { note: same.replace(/\.md$/, ''), known: true };
    await fs.appendFile(full, `\n\n## ${day} · ${who}\n${body}\n`);
    return { note: same.replace(/\.md$/, ''), added: true };
  }
  const dir = path.join(b.folder, b.kinds[kind]);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${name}.md`), `---\nby: ${who}\ndate: ${day}\n---\n${body}\n`, { flag: 'wx' });
  return { note: `${b.kinds[kind]}/${name}`, created: true };
}

// A fact changed: these words out, those in. The note as it was is kept outside the vault.
export async function fix({ note, before, after }) {
  const b = await need();
  const name = await place(b, note);
  const full = path.join(b.folder, name);
  const text = await fs.readFile(full, 'utf8');
  const old = String(before || '');
  if (!old.trim() || text.split(old).length !== 2) throw new Error('The words to replace must be in the note exactly once.');
  const next = String(after || '').trim() ? clean(after) : '';
  await fs.mkdir(b.old, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(b.old, `${new Date().toISOString().replace(/[:.]/g, '-')} ${path.basename(name)}`), text, { mode: 0o600 });
  await fs.writeFile(`${full}.tmp`, text.replace(old, () => next));
  await fs.rename(`${full}.tmp`, full);
  return { note: name.replace(/\.md$/, ''), changed: true };
}
