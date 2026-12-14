// The desktop settings belong to Robin. Model credentials live in the agent profile.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './memory.mjs';

const FILE = path.join(DATA_DIR, 'settings.json');
let cache;

export async function loadSettings() {
  if (cache) return cache;
  const stored = await fsp.readFile(FILE, 'utf8').then(JSON.parse).catch(() => ({}));
  cache = { voice: stored?.voice || process.env.ROBIN_KOKORO_VOICE || 'Emma' };
  return cache;
}

export async function saveSettings(patch) {
  const current = await loadSettings();
  if (typeof patch?.voice !== 'string' || !patch.voice.trim()) return current;
  const next = { voice: patch.voice.trim() };
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  cache = next;
  return next;
}
