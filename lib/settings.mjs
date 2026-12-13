// Settings the user owns: which brain answers, which provider serves it, which
// model, and the key. The key is written once, kept server-side, and never sent
// back to the page. Everything else is a plain JSON file next to the memory.
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DATA_DIR } from './memory.mjs';

const FILE = path.join(DATA_DIR, 'settings.json');
const SECRETS = path.join(DATA_DIR, 'secrets.json');

export const PROVIDERS = {
  ollama: { label: 'Local Ollama', base_url: 'http://127.0.0.1:11434/v1', needsKey: false },
  'ollama-cloud': { label: 'Ollama Cloud', base_url: 'https://ollama.com/v1', needsKey: true },
  anthropic: { label: 'Anthropic', base_url: 'https://api.anthropic.com/v1', needsKey: true },
  openai: { label: 'OpenAI-compatible', base_url: '', needsKey: true },
};

const DEFAULTS = {
  brain: 'native',                 // 'native' = our loop, 'hermes' = Hermes Agent
  provider: 'ollama',
  model: process.env.ROBIN_MODEL || 'llama3.2:3b',
  base_url: PROVIDERS.ollama.base_url,
  hermes_url: process.env.HERMES_API_URL || 'http://127.0.0.1:8642',
  min_context: Number(process.env.ROBIN_MIN_CONTEXT || 64000),
  voice: process.env.ROBIN_KOKORO_VOICE || 'bf_emma',   // her voice, kept across restarts
};

let cache = null;

export async function loadSettings() {
  if (cache) return cache;
  let stored = {};
  try { stored = JSON.parse(await fsp.readFile(FILE, 'utf8')); } catch {}
  cache = { ...DEFAULTS, ...stored };
  return cache;
}

export async function saveSettings(patch = {}) {
  const cur = await loadSettings();
  const next = { ...cur };
  for (const k of ['brain', 'provider', 'model', 'base_url', 'hermes_url', 'min_context', 'voice']) {
    if (patch[k] !== undefined && patch[k] !== null && String(patch[k]).trim() !== '') {
      next[k] = typeof patch[k] === 'number' ? patch[k] : String(patch[k]).trim();
    }
  }
  if (!PROVIDERS[next.provider]) next.provider = 'ollama';
  if (!next.base_url && PROVIDERS[next.provider].base_url) next.base_url = PROVIDERS[next.provider].base_url;
  cache = next;
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(FILE, JSON.stringify(next, null, 2), 'utf8');
  if (patch.api_key !== undefined && String(patch.api_key).trim()) await setSecret('provider_key', String(patch.api_key).trim());
  if (patch.hermes_key !== undefined && String(patch.hermes_key).trim()) await setSecret('hermes_key', String(patch.hermes_key).trim());
  return next;
}

async function readSecrets() {
  try { return JSON.parse(await fsp.readFile(SECRETS, 'utf8')); } catch { return {}; }
}

export async function setSecret(name, value) {
  const all = await readSecrets();
  all[name] = value;
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(SECRETS, JSON.stringify(all, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { await fsp.chmod(SECRETS, 0o600); } catch {}
}

export async function getSecret(name) {
  if (name === 'provider_key' && process.env.ROBIN_API_KEY) return process.env.ROBIN_API_KEY;
  if (name === 'hermes_key' && process.env.API_SERVER_KEY) return process.env.API_SERVER_KEY;
  const all = await readSecrets();
  return all[name] || '';
}

// What the page is allowed to see: never the key itself, only whether one exists.
export async function publicSettings() {
  const s = await loadSettings();
  const providerKey = await getSecret('provider_key');
  const hermesKey = await getSecret('hermes_key');
  return {
    brain: s.brain,
    provider: s.provider,
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, needsKey: p.needsKey, base_url: p.base_url })),
    model: s.model,
    base_url: s.base_url,
    hermes_url: s.hermes_url,
    min_context: s.min_context,
    has_key: Boolean(providerKey),
    key_hint: providerKey ? `${providerKey.slice(0, 3)}…${providerKey.slice(-2)}` : '',
    has_hermes_key: Boolean(hermesKey),
    data_dir: DATA_DIR,
    home: os.homedir(),
  };
}
