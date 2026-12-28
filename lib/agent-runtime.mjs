import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import os from "node:os";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './memory.mjs';
import win from './windows.cjs';
import vault from './vault.cjs';

const windows = process.platform === 'win32';

export const AGENT_HOME = process.env.ROBIN_AGENT_HOME || path.join(DATA_DIR, 'agent');
export const AGENT_URL = `http://127.0.0.1:${process.env.ROBIN_AGENT_PORT || 8643}`;

export async function agentKey() {
  return (vault.read(path.join(AGENT_HOME, 'gateway.key')) || '').trim();
}

let privateValues = [];

export function agentStreamText() {
  let tail = '';
  return (text, final = false) => {
    const value = agentText(tail + text);
    const secrets = [...privateValues, 'hermes'];
    let cut = value.length;
    if (!final) {
      for (const secret of secrets) {
        for (let size = Math.min(secret.length - 1, value.length); size > 0; size--) {
          const suffix = value.slice(-size);
          if (secret.startsWith(suffix) || (secret === 'hermes' && secret.startsWith(suffix.toLowerCase()))) {
            cut = Math.min(cut, value.length - size);
            break;
          }
        }
      }
    }
    tail = value.slice(cut);
    return value.slice(0, cut);
  };
}

export function agentText(text) {
  let safe = String(text);
  for (const value of privateValues) safe = safe.replaceAll(value, '[redacted]');
  // Preserve link destinations, including host names, after credential redaction.
  return safe.split(/(https?:\/\/[^\s<>]+)/gi).map((part,i)=>i%2?part:part.replace(/\bhermes\s+auth\s+add\b/gi, 'robin login')
    .replace(/\bhermes\s+(setup|model)\b/gi, 'Robin Agent’s Models panel')
    .replace(/\bhermes(?:[\s_-]+agent)?\b/gi, 'Robin Agent')).join('');
}

const CONFIG = path.join(AGENT_HOME, 'config.yaml');
const SECRETS = path.join(AGENT_HOME, 'providers.json');

export const PROVIDERS = {
  ollama: { label: 'Ollama · local', base: 'http://127.0.0.1:11434/v1' },
  'ollama-cloud': { label: 'Ollama Cloud', key: 'OLLAMA_API_KEY' },
  'openai-codex': { label: 'ChatGPT / Codex · account login', login: true },
  'openai-api': { label: 'OpenAI · API key', base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  // `models` is what the panel offers to pick from. Providers without it take a typed model ID.
  'claude-cli': { label: 'Claude Code · your Claude login', models: [
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5 · fastest, lightest on your limit' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5 · balanced' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5 · strongest, uses your limit fastest' },
  ] },
  'codex-cli': { label: 'Codex · your ChatGPT login', models: [{ id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' }] },
  'opencode-cli': { label: 'OpenCode · free model', models: [
    'deepseek-v4.1-flash', 'flint-v1.1', 'hy4-flash', 'iceman', 'mimo-v2.6-flash', 'muse-ember-1.1',
    'nemotron-3.5-lightning', 'nemotron-3.5-super-vl', 'subq-savant-1.4', 'tidepool-alpha',
  ].map((name) => ({ id: `opencode/${name}-free`, label: name })) },
  nvidia: { label: 'NVIDIA NIM · free API key', key: 'NVIDIA_API_KEY', models: [
    { id: 'nvidia/nemotron-3.5-lightning-30b-a3b', label: 'Nemotron 3.5 Lightning · fast spare' },
    { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b', label: 'Nemotron 3.5 Super VL · primary, strong tools' },
  ] },
  'instinct': { label: 'Instinct · your Telegram account', models: [{ id: 'instinct', label: 'Instinct' }] },
  anthropic: { label: 'Claude · Anthropic', key: 'ANTHROPIC_API_KEY' },
  openrouter: { label: 'OpenRouter', key: 'OPENROUTER_API_KEY' },
  gemini: { label: 'Google Gemini', key: 'GEMINI_API_KEY' },
  deepseek: { label: 'DeepSeek', key: 'DEEPSEEK_API_KEY' },
  groq: { label: 'Groq', key: 'GROQ_API_KEY' },
  mistral: { label: 'Mistral', key: 'MISTRAL_API_KEY' },
  xai: { label: 'xAI', key: 'XAI_API_KEY' },
  nous: { label: 'Nous Portal', login: true, key: 'NOUS_API_KEY' },
  custom: { label: 'Custom OpenAI-compatible API', key: 'ROBIN_CUSTOM_API_KEY' },
};

// When one plan is used up the engine moves to the next, and returns once the first one refills.
// Claude is left out on the owner's decision (2026-12-18): its plan is kept for their own development work.
// NVIDIA's free Nemotron leads (owner's decision, 2026-12-21: healthy, and a tool request took 1-6 s
// there against 100 s on OpenCode). Super VL is primary (chat, streaming and tool calling tested
// healthy at ~1.4-1.7 s); Lightning is the first spare; Codex follows while its credits are
// exhausted so it does not delay fallback. OpenCode, the free one, is the last card.
// On 2026-12-21 NVIDIA's Ultra model began answering every request (even a plain chat with no
// tools) with HTTP 400 "DEGRADED function cannot be invoked"; Lightning and Super VL were
// tested healthy, so both stay in the chain and one can cover for the other.
const CHAIN = [
  { provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
  { provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
  { provider: 'codex-cli', model: 'gpt-6.2-astra' },
  { provider: 'opencode-cli', model: 'opencode/deepseek-v4.1-flash-free' },
];
// The whole list: a helper may start on another one, and the engine skips the one that just failed.
// Claude chosen by hand still falls back to the chain. Instinct is chosen as Robin's only mind,
// and paid API keys are never spent or replaced unasked. A model chosen by hand is skipped by
// model, so another model on the same provider can still serve as its fallback.
export function fallbackChain(provider, model = '') {
  return provider === 'claude-cli' || CHAIN.some((item) => item.provider === provider)
    ? CHAIN.filter((item) => item.provider !== provider || (model && item.model !== model))
        .map((item) => ({ ...item })) : [];
}

// How long a silent model may keep the owner waiting before the next one is asked. The engine's own
// limit is three minutes or more, tried three times. The slowest real NVIDIA answer in 268 took 43 seconds.
const PATIENCE = { 'nvidia/nemotron-3.5-super-vl-120b-a12b': 45, 'nvidia/nemotron-3.5-lightning-30b-a3b': 25 };
export function withPatience(config) {
  const models = { ...config.providers?.nvidia?.models };
  for (const [model, seconds] of Object.entries(PATIENCE)) models[model] = { stale_timeout_seconds: seconds, ...models[model] };
  return { ...config, providers: { ...config.providers, nvidia: { ...config.providers?.nvidia, models } } };
}

async function readObject(file) {
  return fsp.readFile(file, 'utf8').then(JSON.parse).catch((error) => {
    if (error.code === 'ENOENT') return {};
    // The engine, or the owner by hand, may have saved the settings as plain YAML.
    if (file === CONFIG && error instanceof SyntaxError) return readYaml(file).catch(() => { throw error; });
    throw error;
  });
}

async function readYaml(file) {
  const runtime = path.dirname((await fsp.readFile(path.join(AGENT_HOME, 'runtime.path'), 'utf8')).trim());
  const code = 'import json,sys\nfrom ruamel.yaml import YAML\nprint(json.dumps(YAML(typ="safe").load(open(sys.argv[1],encoding="utf-8")) or {}))';
  const python = windows ? win.enginePython(DATA_DIR) : path.join(runtime, 'venv/bin/python');
  const { stdout } = await promisify(execFile)(python, ['-I', '-X', 'utf8', '-c', code, file], { windowsHide: true, timeout: 10000 });
  return JSON.parse(stdout);
}

export async function providerSettings() {
  const config = await readObject(CONFIG);
  const model = config.model || {};
  const provider = model.provider === 'custom:robin-endpoint' ? 'custom'
    : model.provider === 'custom' && model.base_url === PROVIDERS.ollama.base ? 'ollama'
    : model.provider === 'custom' && model.base_url === PROVIDERS['openai-api'].base ? 'openai-api'
    : model.provider || 'ollama';
  const stored = vault.get(SECRETS);
  const instinctGateway = /^https?:\/\/(?:127\.0\.0\.1|localhost):8788(?:\/|$)/.test(model.base_url || '');
  const providers = Object.entries(PROVIDERS).map(([id, def]) => ({
    id,
    label: id === 'custom' && instinctGateway ? 'Instinct · Telegram gateway' : def.label,
    acceptsKey: Boolean(def.key), login: Boolean(def.login),
    ...(def.models && { models: def.models }),
  }));
  const extra = (await readObject(path.join(AGENT_HOME, 'catalog.json'))).providers || [];
  for (const item of extra) {
    if (!Object.hasOwn(PROVIDERS, item.id)) {
      providers.push({ id: item.id, label: item.label, acceptsKey: Boolean(item.key), login: Boolean(item.login) });
    }
  }
  if (!providers.some((item) => item.id === provider)) providers.push({ id: provider, label: provider });
  return {
    provider, providers, model: model.default || '',
    base_url: provider === 'custom' ? model.base_url || '' : '',
    has_key: Boolean(stored[provider]?.key),
  };
}

export const providerKey = async (id) => vault.get(SECRETS)[id]?.key || '';

async function atomicWrite(file, value, raw = false) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await fsp.writeFile(temporary, raw ? value : JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await fsp.rename(temporary, file);
  } finally {
    await fsp.rm(temporary, { force: true });
  }
}

export async function saveProvider(patch) {
  const { provider } = patch;
  const catalog = (await readObject(path.join(AGENT_HOME, 'catalog.json'))).providers || [];
  const def = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : catalog.find((item) => item.id === provider);
  if (!def) throw new Error('Choose a supported provider.');
  const model = typeof patch.model === 'string' ? patch.model.trim() : '';
  if (!model || model.length > 200) throw new Error('Enter a model ID.');
  let base = def.base;
  if (provider === 'custom') {
    let endpoint;
    try { endpoint = new URL(patch.base_url); } catch { throw new Error('Enter a valid API base URL.'); }
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw new Error('Use an HTTP or HTTPS base URL without credentials, a query string, or a fragment.');
    }
    base = endpoint.href.replace(/\/$/, '');
  }
  const config = await readObject(CONFIG);
  const secrets = vault.get(SECRETS);
  const key = typeof patch.api_key === 'string' ? patch.api_key.trim() : '';
  if (key && (!def.key || !/^[A-Z][A-Z0-9_]*(?:_KEY|_TOKEN|_SECRET)$/.test(def.key) || /[\r\n\0]|\$\{/.test(key) || key.length > 8192)) throw new Error('Invalid API key.');
  if (key) {
    secrets[provider] = { variable: def.key, key, base };
    await fsp.mkdir(AGENT_HOME, { recursive: true, mode: 0o700 });
    vault.write(SECRETS, JSON.stringify(secrets, null, 2) + '\n');
  }
  const id = provider === 'custom' ? 'custom:robin-endpoint'
    : ['ollama', 'openai-api'].includes(provider) ? 'custom' : provider;
  config.model = { default: model, provider: id, ...(base && { base_url: base }) };
  config.fallback_providers = fallbackChain(provider, model);
  config.delegation = { ...config.delegation, fallback_providers: fallbackChain(provider, model) };
  if (provider === 'custom') {
    config.custom_providers = [{
      name: 'robin-endpoint', base_url: base, key_env: 'ROBIN_CUSTOM_API_KEY', models: [model],
    }];
  } else {
    delete config.custom_providers;
  }
  await atomicWrite(CONFIG, config);
  // Chosen by hand: an earlier "used up" no longer counts, the next request asks it directly.
  await fsp.rm(path.join(AGENT_HOME, 'limits', provider + '.json'), { force: true });
}

// Windows passes secrets directly to the gateway. Remove copies written by old builds,
// keeping unrelated entries in a manually edited profile.
export async function cleanGatewayEnvironment(home, providers) {
  const file = path.join(home, '.env');
  const content = await fsp.readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const keys = new Set(['API_SERVER_KEY', ...Object.values(PROVIDERS).map(x => x.key),
    ...Object.values(providers).map(x => x?.variable)].filter(Boolean));
  const clean = content.split('\n').filter(line => !keys.has(line.split('=', 1)[0].trim())).join('\n');
  if (clean !== content) await atomicWrite(file, clean, true);
}

let gateway;
let lastExit = '';
export async function startGateway() {
  if (gateway) return;
  const key = await agentKey();
  const binary = (await fsp.readFile(path.join(AGENT_HOME, 'runtime.path'), 'utf8').catch(() => '')).trim();
  if (!key || !binary) return;
  try {
    await fsp.access(binary, fsConstants.X_OK);
  } catch {
    lastExit = 'The Robin Agent runtime is missing. Run the installer to restore it.';
    return;
  }
  if (gateway) return;
  let config = await readObject(CONFIG);
  if (JSON.stringify(withPatience(config)) !== JSON.stringify(config)) {
    config = withPatience(config);
    await atomicWrite(CONFIG, config);
  }
  const { provider, base_url: base } = await providerSettings();
  const savedProviders = vault.get(SECRETS);
  const saved = savedProviders[provider];
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    (windows && /^(USERPROFILE|USERNAME|SystemRoot|WINDIR|LOCALAPPDATA|APPDATA|ProgramData|ProgramFiles|TEMP|TMP|ComSpec|PATHEXT|PATH|HERMES_GIT_BASH_PATH|ROBIN_PORT)$/i.test(name)) ||
    /^(HOME|USER|LOGNAME|SHELL|PATH|LANG|LANGUAGE|LC_\w+|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|TERM|TZ|SSH_AUTH_SOCK|SSL_CERT_FILE|SSL_CERT_DIR)$/.test(name)));
  const gatewayEnvironment = {
    API_SERVER_KEY: key,
    API_SERVER_HOST: '127.0.0.1',
    API_SERVER_PORT: new URL(AGENT_URL).port,
    API_SERVER_MODEL_NAME: 'robin-agent',
    // One silence is enough: the next model takes over instead of asking the silent one again.
    HERMES_STREAM_STALE_GIVEUP: '1',
    HERMES_CONCURRENT_TOOL_TIMEOUT_S: '900',   // an approval may wait 10 minutes
  };
  const valid = row => row && /^[A-Z][A-Z0-9_]*(?:_KEY|_TOKEN|_SECRET)$/.test(row.variable) &&
    !Object.hasOwn(gatewayEnvironment, row.variable) && typeof row.key === 'string' && !!row.key;
  if (valid(saved) && (provider !== 'custom' || saved.base === base)) gatewayEnvironment[saved.variable] = saved.key;
  // The models later in the chain need their own keys too, or the engine cannot fall back to them.
  for (const item of CHAIN) {
    const other = savedProviders[item.provider];
    if (valid(other)) gatewayEnvironment[other.variable] = other.key;
  }
  if (provider === 'ollama') gatewayEnvironment.OLLAMA_BASE_URL = config.model?.base_url || PROVIDERS.ollama.base;
  const envFile = Object.entries(gatewayEnvironment).map(([name, value]) =>
    `${name}=${JSON.stringify(value)}\n`).join('');
  if (windows) await cleanGatewayEnvironment(AGENT_HOME, savedProviders);
  else await atomicWrite(path.join(AGENT_HOME, '.env'), envFile, true);
  const env = { ...inherited, ...gatewayEnvironment, HERMES_HOME: AGENT_HOME };
  privateValues = [key, ...Object.values(savedProviders).map((item) => item.key)]
    .filter((value) => typeof value === 'string' && value.length >= 4);
  if (gateway) return;
  const command = windows ? win.enginePython(DATA_DIR) : binary;
  const args = windows ? [...win.isolated, binary, 'gateway', 'run'] : ['gateway', 'run'];
  const child = spawn(command, args, { windowsHide: true, cwd: process.env.ROBIN_ROOT || os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  gateway = child;
  lastExit = '';
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => {
      console.log(`[Robin Agent] ${agentText(line)}`);
      for (const listen of engineListeners) { try { listen(line); } catch {} }
    });
  }
  child.once('error', (err) => { lastExit = agentText(err.message); });
  child.once('close', (code) => {
    if (gateway === child) gateway = undefined;
    if (code && !lastExit) lastExit = `Robin Agent gateway exited with status ${code}. Check the Robin log.`;
  });
}

const engineListeners = new Set();
// Lets Robin watch what the engine prints, such as a model refusing a request.
export function onEngineLine(listen) { engineListeners.add(listen); return () => engineListeners.delete(listen); }

export function gatewayFailure() {
  return lastExit;
}

export async function stopGateway() {
  const child = gateway;
  if (!child) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 35000);
    // The engine drains active API runs for up to 30s on SIGTERM; give it room before force-killing.
    child.once('close', () => { clearTimeout(timer); resolve(); });
    if (windows) return win.stopTree(child);
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

async function waitForGateway(deadlineMs = 15000) {
  if (!gateway) return;
  const key = await agentKey();
  const deadline = Date.now() + deadlineMs;
  while (gateway && Date.now() < deadline) {
    try {
      const response = await fetch(`${AGENT_URL}/v1/models`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

export async function restartGateway() {
  await stopGateway();
  await startGateway();
  // Wait until the freshly restarted gateway answers before letting the job queue resume.
  await waitForGateway();
}
