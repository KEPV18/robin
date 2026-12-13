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
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { TOOL_SCHEMAS, executeTool } from './lib/tools.mjs';
import { requiresApproval, blockedReason, describeRisk } from './lib/safety.mjs';
import { streamChat, listModels, ollamaStatus } from './lib/ollama.mjs';
import { sttStatus, transcribe, ttsStatus, speak, ensureVoice, ackAudio, VOICES } from './lib/voice.mjs';
import { recall, recentJobs, recordJob, formatFacts, formatJobs, memorySnapshot } from './lib/memory.mjs';
import { skillsIndex, ensureSkills, listSkills, SKILLS_DIR } from './lib/skills.mjs';
import { loadSettings, saveSettings, publicSettings } from './lib/settings.mjs';
import { hermesStatus, startRun, streamRun, approve as hermesApprove, stopRun } from './lib/hermes.mjs';
import { listModelsWithContext, contextVerdict } from './lib/models.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');

const CFG = {
  port: Number(process.env.ROBIN_PORT || 7070),
  host: process.env.ROBIN_HOST || '127.0.0.1',
  model: process.env.ROBIN_MODEL || 'qwen3.5:4b',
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

function createJob({ prompt, model, lang }) {
  const id = crypto.randomUUID().slice(0, 8);
  const job = {
    id,
    title: String(prompt).replace(/\s+/g, ' ').slice(0, 70),
    prompt,
    model: model || CFG.model,
    lang: lang === 'ar' ? 'ar' : 'en',
    status: 'queued',            // queued | running | waiting | done | failed | stopped
    createdAt: Date.now(),
    steps: [],                   // {id, name, status, detail}
    events: [],                  // {event, data}
    answer: '',
    subscribers: new Set(),
    brain: 'native',             // 'native' = our loop, 'hermes' = Hermes Agent
    hermesRunId: null,
    pendingApproval: null,       // {requestId, generation} while Hermes waits
    session: getSession(`job-${id}`),
  };
  job.session.controller = new AbortController();
  jobs.set(id, job);
  while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
  return job;
}

function emitTo(job, event, data) {
  if (event === 'token') job.answer += data.text;
  if (event === 'tool_start') {
    job.steps.push({ id: data.id, name: data.name, status: 'running', detail: JSON.stringify(data.args || {}) });
  }
  if (event === 'tool_result') {
    const step = job.steps.find((x) => x.id === data.id);
    if (step) {
      step.status = /مرفوض|فشل/.test(data.result) ? 'failed' : 'done';
      step.detail = String(data.result).slice(0, 300);
    }
  }
  if (event === 'approval_required') job.status = 'waiting';
  if (event === 'approval_resolved') job.status = 'running';
  if (event === 'error') job.status = 'failed';
  if (event === 'done') job.status = data.aborted ? 'stopped' : 'done';

  job.events.push({ event, data, at: Date.now() });
  for (const fn of job.subscribers) fn({ event, data });
}

function publicJob(job, full = false) {
  const base = {
    id: job.id,
    title: job.title,
    status: job.status,
    createdAt: job.createdAt,
    steps: job.steps.map((st) => ({ id: st.id, name: st.name, status: st.status })),
    answer: job.answer.slice(-400),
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
    await runAgent(job.session, emit, { model: job.model, messages, context: ctx.text, replyLang });
  } catch (err) {
    emit('error', { message: String(err?.message || err) });
  }
  if (job.status === 'running' || job.status === 'waiting') job.status = 'done';
  try {
    await recordJob({ title: job.title, status: job.status, steps: job.steps, answer: job.answer });
  } catch {}
  emitTo(job, 'job_end', { status: job.status });
}

// The Hermes brain: hand the prompt to Hermes, then translate its stream into
// the events this interface already speaks. Hermes owns tools, approvals,
// memory and skills here; we only carry them across.
async function runHermesJob(job) {
  const emit = (event, data) => emitTo(job, event, data);
  try {
    const settings = await loadSettings();
    job.brain = 'hermes';
    job.status = 'running';
    emit('context', { facts: 0, jobs: 0, skills: 0, factList: [], brain: 'hermes', model: settings.model });
    const { id } = await startRun(job.prompt, { model: job.model });
    job.hermesRunId = id;
    for await (const ev of streamRun(id, job.session.controller.signal)) {
      if (job.session.aborted) break;
      if (ev.type === 'token') emit('token', { text: ev.text });
      else if (ev.type === 'tool_start') { job.status = 'running'; emit('tool_start', { id: ev.id, name: ev.name, args: ev.args }); }
      else if (ev.type === 'tool_result') emit('tool_result', { id: ev.id, name: ev.name, result: ev.result });
      else if (ev.type === 'approval') {
        job.status = 'waiting';
        job.pendingApproval = { requestId: ev.requestId, generation: ev.generation };
        emit('approval_required', {
          id: ev.requestId,
          name: ev.name,
          args: ev.args,
          risk: ev.risk || 'Hermes is waiting for your decision on this step.',
        });
      } else if (ev.type === 'subagent_start') {
        emit('subagent_start', { id: ev.id, name: ev.name });
      } else if (ev.type === 'subagent_done') {
        emit('subagent_done', { id: ev.id });
      } else if (ev.type === 'done') {
        job.status = 'done';
        if (ev.answer && !job.answer) emit('token', { text: String(ev.answer) });
        emit('done', { aborted: false });
      } else if (ev.type === 'error') {
        job.status = 'failed';
        emit('error', { message: ev.message });
      }
    }
    if (job.session.aborted) job.status = 'stopped';
  } catch (err) {
    if (job.session.aborted) job.status = 'stopped';
    else { job.status = 'failed'; emit('error', { message: String(err?.message || err) }); }
  }
  if (job.status === 'running' || job.status === 'waiting') job.status = 'done';
  try { await recordJob({ title: job.title, status: job.status, steps: job.steps, answer: job.answer }); } catch {}
  emitTo(job, 'job_end', { status: job.status });
}

// One instruction at a time, in the order he gave them. Each job is finished
// and recorded before the next one starts, so a queue cannot interleave.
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

async function pumpQueue() {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      if (job.status === 'stopped') continue;
      const settings = await loadSettings();
      try {
        if (settings.brain === 'hermes') await runHermesJob(job);
        else await runJob(job);
      } catch (err) {
        job.status = 'failed';
        emitTo(job, 'error', { message: String(err?.message || err) });
        emitTo(job, 'job_end', { status: job.status });
      }
      // the next item only starts once this one is recorded
      try { await recordJob({ title: job.title, status: job.status, steps: job.steps, answer: job.answer }); } catch {}
    }
  } finally {
    pumping = false;
  }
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

async function runAgent(session, send, { model, messages, context = '', replyLang = 'English' }) {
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
      for await (const ev of streamChat({
        model,
        messages: conv,
        tools: TOOL_SCHEMAS,
        signal: session.controller.signal,
        mock: CFG.mock,
      })) {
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (url.pathname === '/api/health') {
      const st = await ollamaStatus();
      return json(res, 200, {
        ok: true,
        mock: CFG.mock,
        model: CFG.model,
        ollama: st,
        root: CFG.workRoot,
        host: os.hostname(),
      });
    }

    if (url.pathname === '/api/settings') {
      if (req.method === 'POST') {
        const body = await readBody(req);
        await saveSettings(body);
        return json(res, 200, await publicSettings());
      }
      return json(res, 200, await publicSettings());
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

    if (url.pathname === '/api/hermes') {
      return json(res, 200, await hermesStatus());
    }

    if (url.pathname === '/api/memory') {
      const settings = await loadSettings();
      if (settings.brain === 'hermes') {
        const home = process.env.HERMES_HOME || path.join(os.homedir(), '.hermes');
        const dir = path.join(home, 'memories');
        const facts = [];
        try {
          const files = (await fsp.readdir(dir)).filter((f) => !f.startsWith('.')).slice(0, 40);
          for (const f of files) {
            const body = await fsp.readFile(path.join(dir, f), 'utf8').catch(() => '');
            const first = body.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ');
            if (first) facts.push({ id: f, text: first.slice(0, 180), at: null });
          }
        } catch {}
        return json(res, 200, { source: 'hermes', facts, jobs: [] });
      }
      const snap = await memorySnapshot();
      return json(res, 200, { ...snap, source: 'native' });
    }

    if (url.pathname === '/api/skills' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const useWhen = String(body.use_when || '').trim();
      const steps = String(body.steps || '').trim();
      if (!name || !steps) return json(res, 400, { error: 'A skill needs a name and its steps.' });
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'skill';
      const settings = await loadSettings();
      const home = process.env.HERMES_HOME || path.join(os.homedir(), '.hermes');
      const dir = settings.brain === 'hermes' ? path.join(home, 'skills', 'custom') : SKILLS_DIR;
      const file = path.join(dir, `${slug}.md`);
      const text = `# ${name}\n\n**Use when:** ${useWhen || name}\n\n${steps}\n`;
      try {
        await fsp.mkdir(dir, { recursive: true });
        await fsp.writeFile(file, text, 'utf8');
        return json(res, 200, { ok: true, name: slug, path: file, brain: settings.brain });
      } catch (err) {
        return json(res, 500, { error: String(err?.message || err) });
      }
    }

    if (url.pathname === '/api/skills') {
      const settings = await loadSettings();
      if (settings.brain === 'hermes') {
        const home = process.env.HERMES_HOME || path.join(os.homedir(), '.hermes');
        const root = path.join(home, 'skills');
        const out = [];
        try {
          for (const group of (await fsp.readdir(root)).filter((f) => !f.startsWith('.'))) {
            const sub = path.join(root, group);
            const st = await fsp.stat(sub).catch(() => null);
            if (!st) continue;
            if (st.isDirectory()) {
              for (const skill of (await fsp.readdir(sub)).slice(0, 20)) {
                out.push({ name: `${group}/${skill}`, description: '' });
              }
            } else if (group.endsWith('.md')) {
              out.push({ name: group.replace(/\.md$/, ''), description: '' });
            }
          }
        } catch {}
        return json(res, 200, { source: 'hermes', skills: out.slice(0, 60) });
      }
      const list = await listSkills();
      return json(res, 200, { source: 'native', skills: list });
    }

    if (url.pathname === '/api/models') {
      if (CFG.mock) return json(res, 200, { models: [{ id: 'demo:offline', context: null, passes: null, why: 'demo model' }], default: CFG.model });
      const listed = await listModelsWithContext();
      const settings = await loadSettings();
      listed.models = listed.models.map((m) => ({ ...m, why: contextVerdict(m.context, listed.min_context) }));
      return json(res, 200, { ...listed, default: settings.model });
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

    if (url.pathname === '/api/approve' && req.method === 'POST') {
      const body = await readBody(req);
      const s = getSession(body.sessionId);
      const fn = s.pending.get(body.id);
      if (fn) fn(Boolean(body.approved));
      return json(res, 200, { ok: true, resolved: Boolean(fn) });
    }

    if (url.pathname === '/api/stop' && req.method === 'POST') {
      const body = await readBody(req);
      const s = getSession(body.sessionId);
      s.aborted = true;
      try { s.controller?.abort(); } catch {}
      for (const [id, fn] of s.pending) { fn(false); s.pending.delete(id); }
      return json(res, 200, { ok: true });
    }

    if (url.pathname === '/api/voice') {
      const tts = await ttsStatus();
      return json(res, 200, { stt: await sttStatus(), tts: { ...tts, voices: VOICES } });
    }

    if (url.pathname === '/api/tts' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const wav = await speak(body.text, body.kind || 'normal');
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
        return res.end(wav);
      } catch (err) {
        return json(res, 503, { error: String(err?.message || err) });
      }
    }

    if (url.pathname === '/api/ack') {
      try {
        const wav = await ackAudio(url.searchParams.get('i') || 0);
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'public, max-age=86400' });
        return res.end(wav);
      } catch (err) {
        return json(res, 503, { error: String(err?.message || err) });
      }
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
      const settings = await loadSettings();
      const job = createJob({ prompt, model: body.model || settings.model, lang: body.lang });
      job.status = 'queued';
      queue.push(job);
      pumpQueue().catch(() => {});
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
        for (const e of job.events) res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
        const fn = (e) => {
          if (res.writableEnded) return;
          res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
          if (e.event === 'job_end') {
            job.subscribers.delete(fn);
            res.end();
          }
        };
        job.subscribers.add(fn);
        if (['done', 'failed', 'stopped'].includes(job.status)) { res.end(); }
        else req.on('close', () => job.subscribers.delete(fn));
        return;
      }

      if (action === 'approve' && req.method === 'POST') {
        const body = await readBody(req);
        if (job.brain === 'hermes') {
          const pending = job.pendingApproval || {};
          try {
            await hermesApprove(job.hermesRunId, {
              requestId: body.id || pending.requestId,
              generation: pending.generation,
              approved: Boolean(body.approved),
            });
            job.pendingApproval = null;
            job.status = 'running';
            emitTo(job, 'approval_resolved', { id: body.id, approved: Boolean(body.approved) });
            return json(res, 200, { ok: true, resolved: true });
          } catch (err) {
            return json(res, 502, { error: String(err?.message || err) });
          }
        }
        const fn = job.session.pending.get(body.id);
        if (fn) fn(Boolean(body.approved));
        return json(res, 200, { ok: true, resolved: Boolean(fn) });
      }

      if (action === 'stop' && req.method === 'POST') {
        if (job.brain === 'hermes' && job.hermesRunId) { await stopRun(job.hermesRunId).catch(() => {}); }
        job.session.aborted = true;
        try { job.session.controller?.abort(); } catch {}
        for (const [id, fn] of job.session.pending) { fn(false); job.session.pending.delete(id); }
        job.status = 'stopped';
        emitTo(job, 'done', { aborted: true });
        return json(res, 200, { ok: true });
      }
    }

    if (url.pathname === '/api/chat' && req.method === 'POST') {
      // kept for simple clients: one prompt, one stream, no job record
      const body = await readBody(req);
      const session = getSession(body.sessionId || 'default');
      if (session.controller) { try { session.controller.abort(); } catch {} }
      session.controller = new AbortController();
      session.aborted = false;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      await runAgent(session, (e, d) => send(res, e, d), {
        model: body.model || CFG.model,
        messages: Array.isArray(body.messages) ? body.messages : [],
      });
      res.end();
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
    if (!res.headersSent) return json(res, 500, { error: String(err?.message || err) });
    try { send(res, 'error', { message: String(err?.message || err) }); res.end(); } catch {}
  }
});

// A first run should not die on a model name that was never pulled. If the
// configured model is missing, use one that is actually installed and say so
// in the console; if Ollama has nothing at all, say what to pull.
async function ensureModel() {
  if (CFG.mock) return;
  try {
    const listed = await listModelsWithContext();
    if (listed.error) {
      console.log(`[robin] ollama is not answering (${listed.error}); start it with: ollama serve`);
      return;
    }
    const ids = (listed.models || []).map((m) => m.id);
    if (!ids.length) {
      console.log('[robin] ollama has no models yet: ollama pull llama3.2:3b');
      return;
    }
    const settings = await loadSettings();
    if (ids.includes(settings.model)) return;
    const pick = ids.find((id) => /llama3\.2:3b/.test(id)) || ids[0];
    await saveSettings({ model: pick });
    console.log(`[robin] ${settings.model} is not installed; using ${pick} (change it in the Models window)`);
  } catch (err) {
    console.log(`[robin] could not ask ollama for its models (${err?.message || err})`);
  }
}

server.listen(CFG.port, CFG.host, () => {
  // Her voice is part of the install, not a setting to find: first run fetches
  // it into the data folder in the background. If it cannot, piper takes over.
  ensureVoice();
  ensureModel();
  const line = `ROBIN  →  http://${CFG.host}:${CFG.port}`;
  console.log('\n  ' + line);
  console.log(`  model: ${CFG.model}${CFG.mock ? '  (وضع التجربة بدون Ollama)' : ''}`);
  console.log(`  root:  ${CFG.workRoot}\n`);
});
