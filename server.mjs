#!/usr/bin/env node
// ROBIN — local agent console.
// Zero dependencies. Node 20+ (uses global fetch). Everything runs on this machine.
import http from 'node:http';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { executeTool } from './lib/tools.mjs';
import { requiresApproval, blockedReason, describeRisk } from './lib/safety.mjs';
import { demoChat } from './lib/demo.mjs';
import { sttStatus, transcribe, ttsStatus, speak, ensureVoice, ackAudio, VOICES } from './lib/voice.mjs';
import { recall, recentJobs, recordJob, formatFacts, formatJobs, memorySnapshot } from './lib/memory.mjs';
import { skillsIndex, ensureSkills, listSkills, SKILLS_DIR } from './lib/skills.mjs';
import { loadSettings, saveSettings } from './lib/settings.mjs';
import { agentStatus, startRun, streamRun, approve as agentApprove, stopRun } from './lib/agent.mjs';
import {
  AGENT_HOME, agentText, gatewayFailure, providerSettings,
  restartGateway, saveProvider, startGateway, stopGateway,
} from './lib/agent-runtime.mjs';
import { loadJobs, saveJobs } from './lib/job-store.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');

const CFG = {
  port: Number(process.env.ROBIN_PORT || 17170),
  host: '127.0.0.1',
  mock: process.env.ROBIN_MOCK === '1',
  maxRounds: Number(process.env.ROBIN_MAX_ROUNDS || 8),
  approvalTimeoutMs: Number(process.env.ROBIN_APPROVAL_TIMEOUT_MS || 300000),
  workRoot: process.env.ROBIN_ROOT || os.homedir(),
};

const PERSONA_FILE = path.join(ROOT, 'SOUL.md');   // her tone lives here; persona.md is the older fallback
const FALLBACK_PERSONA = 'You are ROBIN: calm, competent, dry. Report outcomes, not process. One line before acting, then act. Never flatter, never use exclamation marks. Say plainly when you do not know or cannot do something, and never invent a result. Ask once, in one sentence, before anything risky. Do not repeat back what the user said. If a job will take a while, say so once and then stay quiet.';

let personaCache = { text: null, mtime: 0 };

async function loadPersona() {
  try {
    const st = await fsp.stat(PERSONA_FILE);
    if (!st.size) throw new Error('empty');
    if (personaCache.text && personaCache.mtime === st.mtimeMs) return personaCache.text;
    const text = await fsp.readFile(PERSONA_FILE, 'utf8');
    personaCache = { text: text.trim(), mtime: st.mtimeMs };
    return personaCache.text;
  } catch {
    return FALLBACK_PERSONA;
  }
}

const SYSTEM_PROMPT = `انت ROBIN، مساعد شخصي شغال محلي على جهاز المستخدم. كل حاجة بتتنفذ على الجهاز نفسه، مفيش سيرفر بره.

قواعد:
- ردودك قصيرة إلا لو طلب تفصيل.
- عندك ذاكرة محلية دائمة: قبل ما تسأله عن حاجة عن نفسه أو جهازه، استخدم recall. ولما يقولك حاجة ثابتة عنه، احفظها بـ remember.
- عندك مهارات محلية (إجراءات). لو الطلب بيشبه واحدة، نادي load_skill وامشي على خطواتها بدل الارتجال.
- عندك أدوات حقيقية: system_state، list_dir، read_file، write_file، search_files، open_app، open_url، run_command، screenshot. استخدمها بدل ما تخمّن.
- لو السؤال عن حالة الجهاز أو أي حاجة على الديسك، نادي الأداة الأول وبعدين ارد بالنتيجة.
- ممنوع تنفذ حاجة مدمّرة (حذف، فورمات، sudo، تغيير إعدادات النظام). لو المستخدم طلبها، اشرحله إنها محتاجة تنفيذ يدوي منه.
- أي كتابة ملف أو أمر شل مش في القائمة الآمنة بيتبعت للمستخدم للموافقة قبل التنفيذ. لو رفض، متحاولش تلتف عليها.
- مسارات الملفات المسموح بيها تحت مجلد المستخدم: ${CFG.workRoot}
- الملاحظات بتتكتب دايماً في الملف robin-notes.md في مجلد المستخدم، بالإضافة (append) مش بالاستبدال.
- متقولش إنك عملت حاجة من غير ما الأداة ترجع نجاح فعلاً.
- لو المستخدم بيقول حاجة مش واضحة، اسأل سؤال واحد قصير.`;

const sessions = new Map();
const jobs = new Map();          // id -> job record, newest last
const MAX_JOBS = 40;

function createJob({ prompt, lang, conversationId }) {
  const id = crypto.randomUUID().slice(0, 8);
  const job = {
    id,
    title: String(prompt).replace(/\s+/g, ' ').slice(0, 70),
    prompt,
    lang: lang === 'ar' ? 'ar' : 'en',
    status: 'queued',            // queued | running | waiting | done | failed | stopped
    createdAt: Date.now(),
    steps: [],                   // {id, name, status, detail}
    events: [],                  // {event, data}
    answer: '',
    subscribers: new Set(),
    conversationId,
    agentRunId: null,
    pendingApproval: null,
    session: getSession(`job-${id}`),
  };
  job.session.controller = new AbortController();
  jobs.set(id, job);
  return job;
}

function emitTo(job, event, data) {
  if (event === 'token') job.answer += data.text;
  if (event === 'answer') job.answer = data.text;
  if (event === 'tool_start') {
    job.steps.push({ id: data.id, name: data.name, status: 'running', detail: JSON.stringify(data.args || {}) });
  }
  if (event === 'tool_result') {
    const step = job.steps.find((x) => x.id === data.id);
    if (step) {
      step.status = data.error || /مرفوض|فشل/.test(data.result) ? 'failed' : 'done';
      step.detail = String(data.result).slice(0, 300);
    }
  }
  if (event === 'approval_required') job.status = 'waiting';
  if (event === 'approval_resolved') job.status = 'running';
  if (event === 'error') { job.status = 'failed'; job.error = data.message; }
  if (event === 'done') job.status = data.aborted ? 'stopped' : 'done';
  if (event === 'job_end') job.ended = true;

  const entry = { event, data, at: Date.now(), seq: job.events.length };
  job.events.push(entry);
  for (const fn of job.subscribers) fn(entry);
}

function publicJob(job, full = false) {
  const base = {
    id: job.id,
    title: job.title,
    status: job.status,
    createdAt: job.createdAt,
    steps: job.steps.map((st) => ({ id: st.id, name: st.name, status: st.status })),
    answer: agentText(job.answer).slice(-400),
  };
  if (full) base.events = job.events;
  return base;
}

async function buildContext(prompt) {
  const { facts, jobs } = await recall(prompt, 5);
  const recent = await recentJobs(3);
  const skills = await skillsIndex().catch(() => '');
  const parts = [];
  if (facts.length) parts.push(`Facts you already know about him:\n${formatFacts(facts)}`);
  if (jobs.length || recent.length) {
    const merged = [...jobs, ...recent.filter((r) => !jobs.some((j) => j.id === r.id))].slice(0, 4);
    parts.push(`Recent related jobs:\n${formatJobs(merged)}`);
  }
  if (skills) parts.push(`Local skills you can load with load_skill:\n${skills}`);
  return {
    text: parts.join('\n\n'),
    meta: {
      facts: facts.length,
      jobs: jobs.length + recent.length,
      skills: skills ? skills.split('\n').length : 0,
      factList: facts.map((f) => f.text.slice(0, 90)),
    },
  };
}

async function runJob(job) {
  job.status = 'running';
  const emit = (event, data) => emitTo(job, event, data);
  const messages = [{ role: 'user', content: job.prompt }];
  try {
    await ensureSkills();
    const ctx = await buildContext(job.prompt);
    job.context = ctx.meta;
    emit('context', ctx.meta);
    const arabic = /[\u0600-\u06FF]/.test(job.prompt);
    const replyLang = arabic ? 'Arabic' : job.lang === 'ar' ? 'Arabic' : 'English';
    await runDemo(job.session, emit, { messages, context: ctx.text, replyLang });
  } catch (err) {
    emit('error', { message: String(err?.message || err) });
  }
}

async function runRobinJob(job) {
  const signal = job.session.controller.signal;
  const selected = await providerSettings();
  const instructions = (await fsp.readFile(path.join(AGENT_HOME, 'SOUL.md'), 'utf8').catch(() => '')).trim()
    || await loadPersona();
  const deadline = Date.now() + 20000;
  let status;
  do {
    if (signal.aborted) return;
    status = await agentStatus();
    if (status.up || gatewayFailure()) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  if (signal.aborted) return;
  if (!status.up) throw new Error(gatewayFailure() || status.error || 'Robin Agent gateway is unavailable.');

  // Keep the admission request alive during cancellation so we can stop any run it created.
  const id = await startRun(job.input || job.prompt, {
    sessionId: job.conversationId, instructions, signal: AbortSignal.timeout(10000),
  });
  job.agentRunId = id;
  await persistJobs();
  if (signal.aborted) {
    await stopRun(id);
    return;
  }
  for await (const event of streamRun(id, signal)) {
    if (signal.aborted) break;
    if (event.type === 'approval') {
      job.pendingApproval = { requestId: event.requestId, generation: event.generation, canRemember:event.canRemember };
      emitTo(job, 'approval_required', { id: event.requestId, name: event.name, args: event.args, risk: event.risk, canRemember:event.canRemember });
    } else if (event.type === 'done') {
      if (!event.aborted && event.runtime) {
        const expected = ['ollama', 'openai-api', 'custom'].includes(selected.provider) ? 'custom' : selected.provider;
        const served = event.runtime.provider?.split(':')[0];
        if (served !== expected || event.runtime.model !== selected.model) {
          throw new Error('The gateway reported a provider or model different from the saved selection.');
        }
      }
      if (event.answer) emitTo(job, 'answer', { text: agentText(event.answer) });
      emitTo(job, 'done', { aborted: Boolean(event.aborted) });
    } else {
      const { type, ...data } = event;
      emitTo(job, type, data);
    }
  }
}

// Wake word: an offline listener process, started only when he turns it on.
// While it runs the microphone stays open; that is the whole cost of it.
// The phrase is text, not a borrowed model: sherpa-onnx keyword spotting
// detects "hey robin" with no account and no training. openWakeWord stays as
// the second engine for anyone who wants its pretrained models.
const wake = {
  child: null,
  enabled: false,
  subscribers: new Set(),
  engine: process.env.ROBIN_WAKE_ENGINE || 'kws',
  model: process.env.ROBIN_WAKE_MODEL || 'hey_jarvis',
  phrase: process.env.ROBIN_WAKE_PHRASE || 'hey robin',
};

function wakeSay(line) {
  for (const fn of wake.subscribers) { try { fn(line); } catch {} }
}

function startWake() {
  if (wake.child) return { ok: true };
  const script = path.join(ROOT, 'tools', 'wakeword.py');
  const args = [script, '--engine', wake.engine, '--phrase', wake.phrase, '--model', wake.model];
  if (process.env.ROBIN_WAKE_WAV) args.push('--wav', process.env.ROBIN_WAKE_WAV);
  const child = spawn(process.env.ROBIN_PYTHON || 'python3', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  wake.child = child;
  wake.enabled = true;
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      if (line.startsWith('WAKE')) wakeSay({ type: 'wake', score: line.split(' ')[1] || '' });
      else if (line === 'READY') wakeSay({ type: 'ready' });
    }
  });
  child.on('exit', () => { wake.child = null; wake.enabled = false; wakeSay({ type: 'stopped' }); });
  return { ok: true };
}

function stopWake() {
  if (!wake.child) { wake.enabled = false; return { ok: true }; }
  try { wake.child.kill(); } catch {}
  wake.child = null;
  wake.enabled = false;
  return { ok: true };
}

const queue = [];
let pumping = false;
let configuring = false;

function persistJobs(ending) {
  const newest = [...jobs.values()].slice(-MAX_JOBS);
  const retained = new Set(newest.map((job) => job.id));
  for (const [id, job] of jobs) {
    if (job.ended && !retained.has(id)) jobs.delete(id);
  }
  return saveJobs([...jobs.values()].map((job) => ({
    ...publicJob(job), answer: agentText(job.answer), error: job.error, conversationId: job.conversationId, ended: job.ended || job === ending,
  })));
}

async function finishJob(job) {
  job.pendingApproval = null;
  try { await recordJob({ title: job.title, status: job.status, steps: job.steps, answer: job.answer }); }
  finally {
    try { await persistJobs(job); }
    finally { emitTo(job, 'job_end', { status: job.status }); }
  }
}

async function pumpQueue() {
  if (pumping || configuring) return;
  pumping = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      if (job.status === 'stopped') continue;
      job.status = 'running';
      try {
        if (CFG.mock) await runJob(job);
        else await runRobinJob(job);
        if (job.session.aborted && job.status !== 'stopped') emitTo(job, 'done', { aborted: true });
        if (job.status === 'running' || job.status === 'waiting') throw new Error('The run ended without a completion event.');
      } catch (err) {
        if (job.session.aborted) emitTo(job, 'done', { aborted: true });
        else emitTo(job, 'error', { message: agentText(err.message),retryAt:err.retryAt });
      }
      await finishJob(job).catch((err) => console.error(`[Robin Agent] ${agentText(err.message)}`));
    }
  } finally {
    pumping = false;
  }
}

for (const stored of await loadJobs()) {
  const { id, title, answer, createdAt, status, steps, conversationId } = stored;
  const terminal = ['done', 'failed', 'stopped'].includes(status);
  const restored = {
    id, title, answer, createdAt, steps, conversationId, status: terminal ? status : 'failed',
    events: [], subscribers: new Set(), ended: true,
  };
  if (answer) restored.events.push({ event: 'answer', data: { text: answer } });
  if (status === 'done' || status === 'stopped') {
    restored.events.push({ event: 'done', data: { aborted: status === 'stopped' } });
  } else {
    const message = stored.error || (terminal ? 'Robin Agent did not complete the request.'
      : 'Robin Agent restarted before confirming completion.');
    restored.events.push({ event: 'error', data: { message } });
  }
  restored.events.push({ event: 'job_end', data: { status: restored.status } });
  jobs.set(id, restored);
}

function conversationKey(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value) ? `robin-${value}` : undefined;
}

function getSession(id) {
  let s = sessions.get(id);
  if (!s) {
    s = { id, controller: null, pending: new Map(), lastSeen: Date.now() };
    sessions.set(id, s);
  }
  s.lastSeen = Date.now();
  return s;
}

function send(res, event, data) {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

async function readBody(req, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function waitForApproval(session, id) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      session.pending.delete(id);
      resolve(false);
    }, CFG.approvalTimeoutMs);
    session.pending.set(id, (approved) => {
      clearTimeout(timer);
      session.pending.delete(id);
      resolve(approved);
    });
  });
}

function clip(text, n) {
  const s = String(text ?? '');
  return s.length > n ? s.slice(0, n) + `\n… (اتقص: ${s.length} حرف)` : s;
}

async function runDemo(session, send, { messages, context = '', replyLang = 'English' }) {
  const persona = await loadPersona();
  const langRule = `Reply language: ${replyLang}. That is the interface language unless the user's own message is clearly in the other language, in which case follow the user. Do not switch mid-reply.`;
  let system = `${persona}\n\n--- operating rules ---\n${SYSTEM_PROMPT}\n- ${langRule}`;
  if (context) system += `\n\n--- what you already know (local memory) ---\n${context}`;
  const conv = [{ role: 'system', content: system }, ...messages];
  session.aborted = false;

  for (let round = 0; round < CFG.maxRounds; round++) {
    if (session.aborted) {
      send('done', { aborted: true });
      return;
    }
    let text = '';
    const calls = [];
    try {
      for await (const ev of demoChat(conv)) {
        if (ev.type === 'token') {
          text += ev.text;
          send('token', { text: ev.text });
        } else if (ev.type === 'notice') {
          send('notice', { text: ev.text });
        } else if (ev.type === 'tool_calls') {
          calls.push(...ev.calls);
        }
      }
    } catch (err) {
      if (session.aborted) { send('done', { aborted: true }); return; }
      send('error', { message: String(err?.message || err) });
      return;
    }

    if (!calls.length) {
      send('done', { aborted: false });
      return;
    }

    conv.push({
      role: 'assistant',
      content: text,
      tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })),
    });

    for (const call of calls) {
      if (session.aborted) { send('done', { aborted: true }); return; }
      const id = call.id || crypto.randomUUID();
      send('tool_start', { id, name: call.name, args: call.arguments });

      let result;
      const blocked = blockedReason(call.name, call.arguments, CFG.workRoot);
      if (blocked) {
        result = `Blocked: ${blocked}`;
      } else if (requiresApproval(call.name, call.arguments)) {
        send('approval_required', {
          id,
          name: call.name,
          args: call.arguments,
          risk: describeRisk(call.name, call.arguments),
        });
        const ok = await waitForApproval(session, id);
        if (session.aborted) { send('done', { aborted: true }); return; }
        send('approval_resolved', { id, approved: ok });
        result = ok
          ? await executeTool(call.name, call.arguments, CFG.workRoot)
          : 'The user declined. Do not claim the action happened.';
      } else {
        result = await executeTool(call.name, call.arguments, CFG.workRoot);
      }

      send('tool_result', { id, name: call.name, result: clip(result, 3000) });
      conv.push({ role: 'tool', tool_name: call.name, content: clip(result, 8000) });
    }
  }

  send('done', { aborted: false, note: 'Hit the step limit for this run.' });
}

export async function handleRequest(req, res) {
  const host = req.headers.host || 'localhost';
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ||
      (req.headers.origin && req.headers.origin !== `http://${host}`)) {
    return json(res, 403, { error: 'Robin Agent accepts requests from its local interface.' });
  }
  const url = new URL(req.url, `http://${host}`);
  try {
    if (url.pathname === '/api/health') {
      const profile = await providerSettings();
      return json(res, 200, {
        app: 'robin-agent', ok: true, mock: CFG.mock, model: CFG.mock ? 'demo' : profile.model || 'ROBIN',
        root: CFG.workRoot, host: os.hostname(),
      });
    }

    if (url.pathname === '/api/settings') {
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (body.provider !== undefined) {
          if (CFG.mock) return json(res, 400, { error: 'Provider settings are unavailable in the demo.' });
          if (pumping || configuring) return json(res, 409, { error: 'Wait for active jobs before changing provider.' });
          configuring = true;
          try {
            await saveProvider(body);
            await restartGateway();
          } catch (err) {
            return json(res, 400, { error: agentText(err.message) });
          } finally {
            configuring = false;
            void pumpQueue();
          }
        }
        await saveSettings(body);
      }
      return json(res, 200, { ...await loadSettings(), ...await providerSettings(), demo: CFG.mock });
    }

    if (url.pathname === '/api/wake') {
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (body.enabled) startWake();
        else stopWake();
      }
      return json(res, 200, { enabled: Boolean(wake.child), phrase: wake.phrase, engine: wake.engine, model: wake.model });
    }

    if (url.pathname === '/api/wake/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const fn = (data) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`); };
      wake.subscribers.add(fn);
      req.on('close', () => wake.subscribers.delete(fn));
      return;
    }

    if (url.pathname === '/api/agent') {
      if (CFG.mock) return json(res, 200, { up: false, demo: true });
      const status = await agentStatus();
      return json(res, 200, { ...status, error: status.up ? undefined : gatewayFailure() || status.error });
    }

    if (url.pathname === '/api/memory') {
      const snapshot = await memorySnapshot();
      if (CFG.mock) return json(res, 200, snapshot);
      const dir = path.join(AGENT_HOME, 'memories');
      const facts = [];
      for (const file of ['MEMORY.md', 'USER.md']) {
        const text = await fsp.readFile(path.join(dir, file), 'utf8').catch(() => '');
        if (text.trim()) facts.push({ id: file, text: agentText(text.trim()), at: null });
      }
      return json(res, 200, { facts, jobs: snapshot.jobs });
    }

    if (url.pathname === '/api/skills' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const useWhen = String(body.use_when || '').trim();
      const steps = String(body.steps || '').trim();
      if (!name || !steps) return json(res, 400, { error: 'A skill needs a name and its steps.' });
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'skill';
      const dir = CFG.mock ? SKILLS_DIR : path.join(AGENT_HOME, 'skills', 'custom', slug);
      const file = path.join(dir, CFG.mock ? `${slug}.md` : 'SKILL.md');
      const summary = (useWhen || name).replace(/\s+/g, ' ');
      const header = CFG.mock ? '' : `---\nname: ${slug}\ndescription: ${JSON.stringify(summary)}\n---\n\n`;
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(file, `${header}# ${name}\n\n**Use when:** ${summary}\n\n${steps}\n`, 'utf8');
      return json(res, 200, { ok: true, name: slug });
    }

    if (url.pathname === '/api/skills') {
      if (CFG.mock) return json(res, 200, { skills: await listSkills() });
      const dirs = await fsp.readdir(path.join(AGENT_HOME, 'skills'), { recursive: true }).catch(() => []);
      const skills = dirs.filter((file) => path.basename(file) === 'SKILL.md')
        .map((file) => ({ name: path.dirname(file) })).slice(0, 60);
      return json(res, 200, { source: 'robin', skills });
    }

    if (url.pathname === '/api/models') {
      const { provider, model } = await providerSettings();
      return json(res, 200, { provider, default: model, models: model ? [{ id: model }] : [] });
    }

    if (url.pathname === '/api/metrics') {
      const total = os.totalmem();
      const used = total - os.freemem();
      let disk = null;
      try {
        const { stdout } = await execFileAsync('df', ['-P', '/']);
        const row = stdout.trim().split('\n').pop().split(/\s+/);
        disk = Number(String(row[4]).replace('%', '')) || null;
      } catch {}
      let gpu = null;
      try {
        const { stdout } = await execFileAsync('nvidia-smi', ['--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 1500 });
        const [util, usedMb, totalMb, temp] = stdout.trim().split(',').map((x) => Number(x.trim()));
        gpu = { util, usedMb, totalMb, temp };
      } catch {}
      // Integrated GPU. nvidia-smi knows nothing about it, so this reads the
      // kernel: AMD publishes gpu_busy_percent, Intel publishes frequencies and
      // utilisation is their ratio. Temperature comes from the card's own
      // hwmon when the driver exposes one. Each field is independent: a
      // missing source leaves its own dash, not the whole slot blank.
      let igpu = null;
      try {
        const cards = (await fsp.readdir('/sys/class/drm').catch(() => [])).filter((d) => /^card\d+$/.test(d));
        for (const card of cards) {
          const dev = `/sys/class/drm/${card}/device`;
          const vendor = (await fsp.readFile(`${dev}/vendor`, 'utf8').catch(() => '')).trim();
          if (!vendor || vendor === '0x10de') continue;      // the NVIDIA card is read above
          let util = null;
          const busy = (await fsp.readFile(`${dev}/gpu_busy_percent`, 'utf8').catch(() => '')).trim();
          if (busy && Number.isFinite(Number(busy))) util = Number(busy);
          if (util === null) {
            const act = (await fsp.readFile(`${dev}/gt_act_freq_mhz`, 'utf8').catch(() => '')
              || await fsp.readFile(`${dev}/tile0/gt0/freq0/act_freq`, 'utf8').catch(() => '')).trim();
            const max = (await fsp.readFile(`${dev}/gt_max_freq_mhz`, 'utf8').catch(() => '')
              || await fsp.readFile(`${dev}/tile0/gt0/freq0/max_freq`, 'utf8').catch(() => '')).trim();
            if (act && max && Number(max) > 0) util = Math.round((Number(act) / Number(max)) * 100);
          }
          let temp = null;
          const hwmons = (await fsp.readdir(`${dev}/hwmon`).catch(() => [])).filter((h) => h.startsWith('hwmon'));
          for (const h of hwmons) {
            const raw = (await fsp.readFile(`${dev}/hwmon/${h}/temp1_input`, 'utf8').catch(() => '')).trim();
            const v = Number(raw) / 1000;
            if (v > 1 && v < 150) { temp = Math.round(v); break; }
          }
          const driver = (await fsp.readFile(`${dev}/uevent`, 'utf8').catch(() => ''))
            .split('\n').find((l) => l.startsWith('DRIVER='));
          igpu = { util, temp, vendor, driver: driver ? driver.slice(7) : null };
          break;
        }
      } catch {}

      let cpuTemp = null;
      try {
        const zones = await fsp.readdir('/sys/class/thermal').catch(() => []);
        for (const z of zones.filter((n) => n.startsWith('thermal_zone'))) {
          const raw = await fsp.readFile(`/sys/class/thermal/${z}/temp`, 'utf8').catch(() => '');
          const v = Number(raw.trim()) / 1000;
          if (v > 1 && v < 150 && (cpuTemp === null || v > cpuTemp)) cpuTemp = Math.round(v);
        }
      } catch {}
      let battery = null;
      try {
        const dirs = (await fsp.readdir('/sys/class/power_supply').catch(() => [])).filter((d) => d.startsWith('BAT'));
        for (const d of dirs) {
          const cap = await fsp.readFile(`/sys/class/power_supply/${d}/capacity`, 'utf8').catch(() => '');
          if (cap.trim()) battery = Number(cap.trim());
        }
      } catch {}
      // Wi-Fi link quality, when this machine has a wireless interface.
      let wifi = null;
      try {
        const raw = await fsp.readFile('/proc/net/wireless', 'utf8');
        const line = raw.split('\n').find((l) => l.includes(':') && /\d/.test(l.split(':')[1] || ''));
        if (line) {
          const parts = line.split(':')[1].trim().split(/\s+/);
          const quality = Number(parts[1]);
          if (Number.isFinite(quality)) wifi = { pct: Math.max(0, Math.min(100, Math.round((quality / 70) * 100))) };
        }
      } catch {}
      return json(res, 200, {
        load: os.loadavg().map((n) => Math.round(n * 100) / 100),
        wifi,
        memPct: Math.round((used / total) * 100),
        diskPct: disk,
        gpu,
        igpu,
        cpuTemp,
        battery,
        thermalLimit: {
          gpu: Number(process.env.ROBIN_GPU_TEMP_MAX || 82),
          cpu: Number(process.env.ROBIN_CPU_TEMP_MAX || 85),
        },
        cores: os.cpus().length,
        uptime: Math.round(os.uptime()),
      });
    }

    if (url.pathname === '/api/state') {
      const { executeTool: exec } = await import('./lib/tools.mjs');
      const state = await exec('system_state', {}, CFG.workRoot);
      return json(res, 200, { state });
    }

    if (url.pathname === '/api/browse') {
      const target = url.searchParams.get('path') || '~';
      const { executeTool: exec } = await import('./lib/tools.mjs');
      // '~' means the folder ROBIN is allowed to work in, not the process HOME.
      // On a normal install they are the same; ROBIN_ROOT can point anywhere.
      const abs = target === '~' ? CFG.workRoot : path.resolve(CFG.workRoot, target.replace(/^~(?=$|\/)/, CFG.workRoot));
      const blocked = blockedReason('list_dir', { path: abs }, CFG.workRoot);
      if (blocked) return json(res, 403, { error: blocked });
      let entries = [];
      try {
        const dirents = await fsp.readdir(abs, { withFileTypes: true });
        entries = dirents
          .filter((d) => !d.name.startsWith('.'))
          .slice(0, 200)
          .map((d) => ({ name: d.name, dir: d.isDirectory() }));
        entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      } catch (err) {
        return json(res, 400, { error: 'مش قادر أقرا المجلد ده.' });
      }
      return json(res, 200, { path: abs, parent: abs === CFG.workRoot ? null : path.dirname(abs), entries });
    }

    if (req.method === 'POST' && ['/api/approve', '/api/stop'].includes(url.pathname)) {
      const body = await readBody(req);
      const key = conversationKey(body.sessionId);
      const job = key && [...jobs.values()].findLast((item) => item.conversationId === key && !item.ended);
      if (!job) return json(res, 404, { error: 'No active Robin Agent job for this conversation.' });
      const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
        headers: req.headers, method: 'POST', url: `/api/jobs/${job.id}/${url.pathname.split('/').at(-1)}`,
      });
      return handleRequest(request, res);
    }

    if (url.pathname === '/api/transcribe' && req.method === 'POST') {
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > 30 * 1024 * 1024) return json(res, 413, { error: 'Recording too long.' });
        chunks.push(c);
      }
      const audio = Buffer.concat(chunks);
      if (!audio.length) return json(res, 400, { error: 'No audio in the request.' });
      const type = req.headers['content-type'] || 'audio/webm';
      try {
        const out = await transcribe(audio, type);
        return json(res, 200, out);
      } catch (err) {
        return json(res, 503, { error: String(err?.message || err) });
      }
    }

    if (url.pathname === '/api/jobs' && req.method === 'GET') {
      const list = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map((j) => publicJob(j));
      return json(res, 200, { jobs: list });
    }

    if (url.pathname === '/api/jobs' && req.method === 'POST') {
      const body = await readBody(req);
      const prompt = String(body.prompt || '').trim();
      if (!prompt) return json(res, 400, { error: 'Empty request.' });
      const job = createJob({ prompt, lang: body.lang, conversationId: conversationKey(body.sessionId) });
      await persistJobs();
      queue.push(job);
      void pumpQueue();
      return json(res, 200, { job: publicJob(job) });
    }

    const jobMatch = url.pathname.match(/^\/api\/jobs\/([\w-]+)(\/(stream|approve|stop))?$/);
    if (jobMatch) {
      const job = jobs.get(jobMatch[1]);
      if (!job) return json(res, 404, { error: 'No such job.' });
      const action = jobMatch[3];

      if (!action && req.method === 'GET') return json(res, 200, { job: publicJob(job, true) });

      if (action === 'stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        const after = Number.parseInt(req.headers['last-event-id'], 10);
        const write = (entry, position) => {
          res.write(`id: ${position}\nevent: ${entry.event}\ndata: ${JSON.stringify({...entry.data,at:entry.at})}\n\n`);
        };
        job.events.forEach((entry, position) => {
          if (Number.isNaN(after) || position > after) write(entry, position);
        });
        const fn = (e) => {
          if (res.writableEnded) return;
          write(e, e.seq);
          if (e.event === 'job_end') {
            job.subscribers.delete(fn);
            res.end();
          }
        };
        if (job.ended) res.end();
        else {
          job.subscribers.add(fn);
          res.on('close', () => job.subscribers.delete(fn));
        }
        return;
      }

      if (action === 'approve' && req.method === 'POST') {
        const body = await readBody(req);
        if (CFG.mock) {
          const resolve = job.session.pending.get(body.id);
          if (resolve) resolve(body.approved === true);
          return json(res, 200, { ok: true, resolved: Boolean(resolve) });
        }
        const pending = job.pendingApproval;
        if (!pending || !pending.requestId || body.id !== pending.requestId || typeof body.approved !== 'boolean') {
          return json(res, 409, { error: 'This approval is no longer pending.' });
        }
        if(body.always===true && (!pending.canRemember || !body.approved)){
          return json(res,409,{error:'Permanent approval is unavailable for this operation.'});
        }
        job.pendingApproval = null;
        try {
          await agentApprove(job.agentRunId, { ...pending, approved: body.approved, always: body.always===true });
        } catch (err) {
          if (job.status === 'waiting' && !job.pendingApproval) job.pendingApproval = pending;
          return json(res, 502, { error: agentText(err.message) });
        }
        if (job.status === 'waiting' && !job.pendingApproval) {
          emitTo(job, 'approval_resolved', { id: pending.requestId, approved: body.approved });
        }
        return json(res, 200, { ok: true, resolved: true });
      }

      if (action === 'stop' && req.method === 'POST') {
        if (job.ended || ['done', 'failed', 'stopped'].includes(job.status)) return json(res, 200, { ok: true });
        if (job.agentRunId) {
          try { await stopRun(job.agentRunId); }
          catch (err) { return json(res, 502, { error: agentText(err.message) }); }
        }
        const queued = job.status === 'queued';
        job.session.aborted = true;
        job.session.controller.abort();
        for (const fn of job.session.pending.values()) fn(false);
        if (queued) {
          emitTo(job, 'done', { aborted: true });
          await finishJob(job);
        }
        return json(res, 200, { ok: true });
      }
    }

    if (url.pathname === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req);
      const messages = Array.isArray(body.messages) ? body.messages.filter((m) =>
        m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string') : [];
      const prompt = messages.at(-1)?.role === 'user' ? messages.at(-1).content.trim() : '';
      if (!prompt) return json(res, 400, { error: 'Send a user message.' });
      const job = createJob({ prompt, conversationId: conversationKey(body.sessionId) });
      job.input = messages.length > 1 ? messages : prompt;
      job.subscribers.add(({ event, data }) => {
        if (event === 'job_end') res.end();
        else send(res, event, data);
      });
      await persistJobs();
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      queue.push(job);
      void pumpQueue();
      return;
    }

    // static files
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!filePath.startsWith(PUBLIC_DIR)) return json(res, 403, { error: 'forbidden' });
    const data = await fsp.readFile(filePath).catch(() => null);
    if (!data) return json(res, 404, { error: 'not found' });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    return res.end(data);
  } catch (err) {
    if (!res.headersSent) return json(res, 500, { error: agentText(err?.message || err) });
    try { send(res, 'error', { message: agentText(err?.message || err) }); res.end(); } catch {}
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = http.createServer(handleRequest);
  server.on('error', (error) => {
    console.error(`[Robin Agent] Cannot start the local web server: ${agentText(error.message)}`);
    process.exitCode = 1;
  });
  server.listen(CFG.port, CFG.host, () => {
    console.log(`[Robin Agent] http://${CFG.host}:${CFG.port}${CFG.mock ? ' (explicit demo)' : ''}`);
    if (process.env.ROBIN_AUTO_VOICE !== '0') void ensureVoice().catch(() => {});
    if (!CFG.mock) void startGateway().catch((err) => console.error(`[Robin Agent] ${agentText(err.message)}`));
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      server.close();
      await stopGateway();
      process.exit(0);
    });
  }
}
