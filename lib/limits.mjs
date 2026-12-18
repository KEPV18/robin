// How much of each model's plan is left, and when it comes back.
// Claude reports it with every answer, Codex tells on request, OpenCode only says when it is used up.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const FRESH = 5 * 60000;

export function codexLimits(command = process.env.ROBIN_CODEX_COMMAND || 'codex', wait = 20000) {
  return new Promise((resolve) => {
    const child = spawn(command, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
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
    const [claude, codexFile, opencode, active, use] = await Promise.all(['claude-cli', 'codex-cli', 'opencode-cli', 'active', 'opencode-use'].map(read));
    // A refusal newer than the last reading wins.
    const codexNow = codexFile?.blocked && codexFile.at > at ? { ...known, ...codexFile, windows: known?.windows || [] } : known;
    return {
      active: active && Date.now() - active.at < 30 * 60000 ? active : null,
      models: [summarize('claude-cli', 'Claude', claude), summarize('codex-cli', 'Codex', codexNow), guessed(summarize('opencode-cli', 'OpenCode', opencode || { windows: [] }), use)],
    };
  };
}
