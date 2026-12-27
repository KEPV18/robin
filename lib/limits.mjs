// How much of each model's plan is left, and when it comes back.
// Claude reports it with every answer, Codex tells on request, OpenCode only says when it is used up.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const FRESH = 5 * 60000;

export function codexLimits(command = process.env.ROBIN_CODEX_COMMAND || 'codex', wait = 20000) {
  return new Promise((resolve) => {
    const child = spawn(command, ['app-server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const finish = (value) => { clearTimeout(timer); child.kill(); resolve(value); };
    const timer = setTimeout(finish, wait, null);
    const write = (message) => child.stdin.write(JSON.stringify(message) + '\n');
    child.on('error', () => finish(null));
    child.on('close', () => finish(null));
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id === 1) { write({ method: 'initialized' }); write({ id: 2, method: 'account/rateLimits/read' }); }
      if (message.id !== 2) return;
      const limits = message.result?.rateLimits;
      const windows = [limits?.primary, limits?.secondary].filter((w) => w && Number.isFinite(w.usedPercent))
        .map((w) => ({ minutes: w.windowDurationMins, used: w.usedPercent, resetsAt: w.resetsAt }));
      finish(windows.length ? { windows, blocked: message.result.ordinaryUsageAllowed === false } : null);
    });
    write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'robin', version: '1.0.0' } } });
  });
}

// One line per model: what is left in the tightest window, or when it returns.
export function summarize(id, label, data, now = Date.now()) {
  if (!data) return { id, label, state: 'unknown', windows: [] };
  const windows = (data.windows || []).map((w) => {
    const over = Number.isFinite(w.resetsAt) && w.resetsAt * 1000 <= now;
    return { minutes: w.minutes, left: over ? 100 : Math.max(0, Math.min(100, Math.round(100 - w.used))), resetsAt: over ? null : w.resetsAt ?? null };
  });
  const spent = windows.filter((w) => w.left <= 0);
  const stillBlocked = data.blocked && (data.resetsAt ? data.resetsAt * 1000 > now : windows.length ? windows.some((w) => w.resetsAt) : now - (data.at || 0) < 3600000);
  if (spent.length || stillBlocked) {
    const back = spent.length ? Math.max(...spent.map((w) => w.resetsAt || 0)) : data.resetsAt || 0;
    return { id, label, state: 'finished', resetsAt: back || null, windows };
  }
  if (!windows.length) return { id, label, state: 'ready', windows };
  const tight = windows.reduce((a, b) => (b.left < a.left ? b : a));
  return { id, label, state: tight.left <= 20 ? 'low' : 'ready', left: tight.left, resetsAt: tight.resetsAt, windows };
}

// OpenCode gives no number. What went through it since the last limit, against what usually fitted, is a fair guess.
export function guessed(line, use, now = Date.now()) {
  const full = [...(use?.full || [])].sort((a, b) => a - b), usual = full[full.length >> 1];
  if (line.state === 'finished' || !usual) return line;
  const spent = now - (use.since || 0) > 86400000 ? 0 : use.tokens || 0, left = Math.max(1, Math.round(100 - spent / usual * 100));
  return { ...line, left, about: true, state: left <= 20 ? 'low' : 'ready' };
}

export function limitsReader(home, { codex = codexLimits } = {}) {
  const folder = path.join(home, 'limits');
  const read = (name) => fsp.readFile(path.join(folder, name + '.json'), 'utf8').then(JSON.parse).catch(() => null);
  let known = null, at = 0, pending = null;
  return async () => {
    if (Date.now() - at > FRESH) {
      pending ||= codex().then((value) => { if (value) known = value; at = Date.now(); }).finally(() => { pending = null; });
      if (!known && !at) await pending;
    }
    const [claude, codexFile, opencode, active, use, nvidia] = await Promise.all(['claude-cli', 'codex-cli', 'opencode-cli', 'active', 'opencode-use', 'nvidia-use'].map(read));
    // A switch recorded before the owner last chose a model is stale: it would name the wrong one as answering.
    const chosenAt = await fsp.stat(path.join(home, 'config.yaml')).then((s) => s.mtimeMs).catch(() => 0);
    // A refusal newer than the last reading wins.
    const codexNow = codexFile?.blocked && codexFile.at > at ? { ...known, ...codexFile, windows: known?.windows || [] } : known;
    return {
      active: active && Date.now() - active.at < 30 * 60000 && active.at > chosenAt ? active : null,
      models: [summarize('claude-cli', 'Claude', claude), summarize('codex-cli', 'Codex', codexNow), guessed(summarize('opencode-cli', 'OpenCode', opencode || { windows: [] }), use), learnedNvidia(nvidia)],
    };
  };
}

// NVIDIA tells nothing about its limits: no headers, no endpoint. Robin learns them by watching.
// Every 15 seconds it notes the calls and tokens that went to NVIDIA (the engine counts them in state.db);
// when NVIDIA refuses, it writes down how much had gone through in the minute, hour and day before.
const DAY = 86400000, MINUTE = 60000;
export function nvidiaRefusal(line) {
  const text = String(line || '');
  if (!/provider=nvidia\b|integrate\.api\.nvidia\.com/i.test(text)) return false;
  if (/\b429\b|rate.?limit|too many requests|quota/i.test(text)) return true;
  // NVIDIA also refuses a degraded model with HTTP 400, even for a plain chat without tools.
  return /\b400\b/.test(text) && /degraded function cannot be invoked|function id ['"][^'"]+['"]?:?\s*degraded/i.test(text);
}
// Calls and tokens in the last `ms`, from running totals sampled over time.
export function usedIn(samples, ms, now = Date.now()) {
  // The totals as they stood at `now`, against the totals `ms` before.
  const upTo = samples.filter((s) => s.at <= now), last = upTo[upTo.length - 1];
  if (!last) return { calls: 0, tokens: 0 };
  let base = upTo[0];
  for (const s of upTo) { if (s.at <= now - ms) base = s; else break; }
  return { calls: Math.max(0, last.calls - base.calls), tokens: Math.max(0, last.tokens - base.tokens) };
}
// The busiest stretch of `ms` seen so far: the most that went through without a refusal.
export function busiest(samples, ms) {
  return samples.map((s) => usedIn(samples, ms, s.at)).reduce((a, b) => (b.calls > a.calls ? b : a), { calls: 0, tokens: 0 });
}
const short = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n);
export function learnedNvidia(use, now = Date.now()) {
  const samples = use?.samples || [], refusals = use?.refusals || [];
  const last = refusals[refusals.length - 1];
  const notes = [];
  if (!samples.length) notes.push('No calls recorded yet.');
  else {
    const today = usedIn(samples, DAY, now), most = busiest(samples, MINUTE), hour = busiest(samples, 3600000);
    notes.push(`Last 24 hours: ${today.calls} calls, ${short(today.tokens)} tokens`);
    notes.push(`Busiest minute: ${most.calls} calls · busiest hour: ${hour.calls} calls`);
  }
  notes.push(refusals.length
    ? `Refused ${refusals.length}× · last at ${last.minute.calls}/min, ${last.hour.calls}/hour, ${last.day.calls}/day`
    : 'No limit hit yet');
  const degraded = refusals.some((item) => /degraded function cannot be invoked/i.test(item.message || ''));
  if (refusals.length && degraded) notes.push('NVIDIA reported the model degraded — switching models.');
  const blocked = last && now - last.at < 5 * MINUTE;
  return { id: 'nvidia', label: 'NVIDIA', state: blocked ? 'finished' : 'ready', windows: [], notes, ...(blocked ? { resetsAt: null } : {}) };
}
export function nvidiaTotals(home) {
  return async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(home, 'state.db'), { readOnly: true });
    try {
      const row = db.prepare("select coalesce(sum(api_call_count),0) calls, coalesce(sum(input_tokens+output_tokens),0) tokens from session_model_usage where billing_provider='nvidia'").get();
      return { calls: Number(row.calls), tokens: Number(row.tokens) };
    } finally { db.close(); }
  };
}
export function nvidiaWatch(home, { totals = nvidiaTotals(home), now = Date.now } = {}) {
  const file = path.join(home, 'limits', 'nvidia-use.json');
  let queue = Promise.resolve();
  const load = () => fsp.readFile(file, 'utf8').then(JSON.parse).catch(() => ({ samples: [], refusals: [] }));
  const save = async (use) => { await fsp.mkdir(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; await fsp.writeFile(tmp, JSON.stringify(use)); await fsp.rename(tmp, file); };
  const take = async (use) => {
    const t = await totals(), at = now(), last = use.samples[use.samples.length - 1];
    if (!last || last.calls !== t.calls || at - last.at > 10 * MINUTE) use.samples.push({ at, ...t });
    use.samples = use.samples.filter((s) => at - s.at < 2 * DAY);
    return at;
  };
  const run = (job) => (queue = queue.then(job).catch(() => {}));
  return {
    sample: () => run(async () => { const use = await load(); await take(use); await save(use); }),
    refused: (line) => run(async () => {
      const use = await load(), at = await take(use), last = use.refusals[use.refusals.length - 1];
      // One refusal is retried several times; count it once.
      if (last && at - last.at < MINUTE) return;
      use.refusals.push({ at, minute: usedIn(use.samples, MINUTE, at), hour: usedIn(use.samples, 3600000, at), day: usedIn(use.samples, DAY, at),
        message: String(line).replace(/\s+/g, ' ').slice(0, 200) });
      use.refusals = use.refusals.slice(-50);
      await save(use);
    }),
  };
}
