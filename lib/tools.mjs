// The hands. Every tool runs locally with the user's own permissions.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { remember, recall, recentJobs, formatFacts, formatJobs } from './memory.mjs';
import { listSkills, loadSkill } from './skills.mjs';

const run = promisify(execFile);
const sh = (cmd, timeout = 15000) => run('/bin/sh', ['-c', cmd], { timeout, maxBuffer: 4 * 1024 * 1024 });

function expand(p) {
  const s = String(p || '.').trim() || '.';
  if (s === '~') return os.homedir();
  if (s.startsWith('~/')) return path.join(os.homedir(), s.slice(2));
  return s;
}

const abs = (p, root) => path.resolve(root, expand(p));

async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

function human(bytes) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = Number(bytes) || 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)}${u[i]}`;
}

/* ----------------------------- tools ----------------------------- */

async function system_state() {
  const out = [];
  out.push(`host: ${os.hostname()}  |  user: ${os.userInfo().username}  |  ${os.platform()} ${os.release()}`);
  out.push(`uptime: ${(os.uptime() / 3600).toFixed(1)} h`);

  const load = os.loadavg().map((n) => n.toFixed(2)).join(' / ');
  out.push(`load (1/5/15): ${load}  |  cores: ${os.cpus().length}`);

  const total = os.totalmem(), freeMem = os.freemem();
  out.push(`ram: ${human(total - freeMem)} used of ${human(total)}`);

  try {
    const { stdout } = await sh("df -h --output=source,size,used,avail,pcent,target / 2>/dev/null | tail -1");
    if (stdout.trim()) out.push(`disk /: ${stdout.trim().replace(/\s+/g, '  ')}`);
  } catch {}

  try {
    const { stdout } = await run('nvidia-smi', [
      '--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu',
      '--format=csv,noheader,nounits',
    ], { timeout: 4000 });
    const line = stdout.trim();
    if (line) {
      const [name, used, tot, util, temp] = line.split(',').map((s) => s.trim());
      out.push(`gpu: ${name}  |  vram ${used}/${tot} MB  |  util ${util}%  |  ${temp}°C`);
    }
  } catch {}

  try {
    const dirs = (await fsp.readdir('/sys/class/power_supply').catch(() => []))
      .filter((d) => d.startsWith('BAT'));
    for (const d of dirs) {
      const cap = await fsp.readFile(`/sys/class/power_supply/${d}/capacity`, 'utf8').catch(() => '');
      const st = await fsp.readFile(`/sys/class/power_supply/${d}/status`, 'utf8').catch(() => '');
      if (cap.trim()) out.push(`battery: ${cap.trim()}%  (${st.trim() || '—'})`);
    }
  } catch {}

  try {
    const { stdout } = await sh("ps -eo comm,%cpu,%mem --sort=-%cpu --no-headers | head -5");
    const rows = stdout.trim().split('\n').filter(Boolean)
      .map((l) => l.trim().split(/\s+/).slice(0, 3).join(' '));
    if (rows.length) out.push(`أعلى ٥ عمليات: ${rows.join('  |  ')}`);
  } catch {}

  try {
    const { stdout } = await run('ollama', ['list'], { timeout: 4000 });
    const models = stdout.trim().split('\n').slice(1).map((l) => l.split(/\s+/)[0]).filter(Boolean);
    out.push(models.length ? `ollama models: ${models.join(', ')}` : 'ollama: running, no models');
  } catch {
    out.push('ollama: not reachable');
  }

  return out.join('\n');
}

async function list_dir({ path: p = '~', limit = 60 }, root) {
  const target = abs(p, root);
  const entries = await fsp.readdir(target, { withFileTypes: true });
  const rows = [];
  for (const e of entries.slice(0, limit)) {
    let size = '';
    try {
      if (e.isFile()) size = human((await fsp.stat(path.join(target, e.name))).size);
    } catch {}
    rows.push(`${e.isDirectory() ? 'DIR ' : 'FILE'}  ${e.name}${size ? '  ' + size : ''}`);
  }
  return `${target}  (${entries.length} entries${entries.length > limit ? `, showing ${limit}` : ''})\n` + rows.join('\n');
}

async function read_file({ path: p, max_bytes = 20000 }, root) {
  const target = abs(p, root);
  const st = await fsp.stat(target);
  if (!st.isFile()) throw new Error('Not a file.');
  const fh = await fsp.open(target, 'r');
  const buf = Buffer.alloc(Math.min(st.size, max_bytes));
  await fh.read(buf, 0, buf.length, 0);
  await fh.close();
  const text = buf.toString('utf8');
  return `${target} (${human(st.size)}${st.size > max_bytes ? `, first ${human(max_bytes)}` : ''})\n---\n${text}`;
}

async function write_file({ path: p, content = '', append = false }, root) {
  const target = abs(p, root);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const had = await exists(target);
  if (append && had) await fsp.appendFile(target, content, 'utf8');
  else await fsp.writeFile(target, content, 'utf8');
  return `Wrote ${target} (${content.length} chars${had ? ', file existed' : ', new file'})`;
}

async function search_files({ query, path: p = '~', limit = 40 }, root) {
  const target = abs(p, root);
  const q = String(query || '').replace(/"/g, '');
  let stdout = '';
  try {
    const r = await run('rg', ['-n', '--no-heading', '-S', '--max-count', '5', q, target], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
    stdout = r.stdout;
  } catch (e) {
    stdout = e.stdout || '';
    if (!stdout) {
      const r = await run('grep', ['-rn', '--binary-files=without-match', q, target], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }).catch((err) => ({ stdout: err.stdout || '' }));
      stdout = r.stdout;
    }
  }
  const lines = String(stdout).split('\n').filter(Boolean).slice(0, limit);
  return lines.length ? lines.join('\n') : `No matches for "${query}" in ${target}`;
}

const APPS = {
  firefox: ['firefox'],
  brave: ['brave-browser', 'brave'],
  chrome: ['google-chrome', 'chromium'],
  code: ['code'],
  vscode: ['code'],
  terminal: ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'alacritty'],
  files: ['nautilus', 'dolphin', 'thunar'],
  calculator: ['gnome-calculator', 'kcalc'],
  settings: ['gnome-control-center', 'systemsettings5'],
  spotify: ['spotify'],
  discord: ['discord'],
  telegram: ['telegram-desktop', 'telegram'],
  slack: ['slack'],
};

function launch(cmd, args = []) {
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.unref();
}

async function open_app({ name }, root) {
  const key = String(name || '').toLowerCase().trim();
  const candidates = APPS[key] || [key];
  for (const c of candidates) {
    try {
      await run('which', [c], { timeout: 3000 });
      launch(c, []);
      return `Opened ${c}.`;
    } catch {}
  }
  // fall back to the desktop entry, then fail loudly rather than pretend
  try {
    await run('gtk-launch', [key], { timeout: 4000 });
    return `Opened ${key} from its desktop entry.`;
  } catch {}
  throw new Error(`No app called "${name}". Available: ${Object.keys(APPS).join(', ')}`);
}

async function open_url({ url }) {
  await run('which', ['xdg-open'], { timeout: 3000 });
  launch('xdg-open', [url]);
  return `Opened in the browser: ${url}`;
}

async function run_command({ command, timeout_ms = 20000 }, root) {
  try {
    const { stdout, stderr } = await run('/bin/sh', ['-c', String(command)], {
      timeout: Math.min(Number(timeout_ms) || 20000, 60000),
      cwd: root,
      maxBuffer: 4 * 1024 * 1024,
    });
    const out = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
    return out ? out.slice(0, 12000) : '(command finished with no output)';
  } catch (err) {
    const out = [err.stdout, err.stderr].filter(Boolean).join('\n').trim();
    return `Failed (exit ${err.code ?? '?'}).\n${(out || String(err.message)).slice(0, 4000)}`;
  }
}

async function screenshot({ path: p } = {}, root) {
  const dir = path.join(os.homedir(), 'Pictures');
  await fsp.mkdir(dir, { recursive: true });
  const target = p ? abs(p, root) : path.join(dir, `robin-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);

  const tools = [
    ['gnome-screenshot', ['-f', target]],
    ['spectacle', ['-b', '-n', '-o', target]],
    ['grim', [target]],
    ['scrot', [target]],
    ['xfce4-screenshooter', ['-f', '-s', target]],
    ['import', ['-window', 'root', target]],
  ];

  for (const [bin, args] of tools) {
    try {
      await run('which', [bin], { timeout: 2000 });
      await run(bin, args, { timeout: 15000 });
      if (await exists(target)) return `Screenshot saved to ${target}`;
    } catch {}
  }
  return 'No screenshot tool found (gnome-screenshot / spectacle / grim / scrot).';
}

async function remember_tool({ text, tags }) {
  const fact = await remember(text, Array.isArray(tags) ? tags : []);
  return `Remembered (${fact.id}): ${fact.text}`;
}

async function recall_tool({ query, limit = 6 }) {
  const { facts, jobs } = await recall(query, Math.min(Number(limit) || 6, 20));
  const parts = [];
  if (facts.length) parts.push('Facts:\n' + formatFacts(facts));
  if (jobs.length) parts.push('Past jobs:\n' + formatJobs(jobs));
  return parts.length ? parts.join('\n\n') : `Nothing in memory matches "${query}".`;
}

async function recent_jobs_tool({ limit = 6 }) {
  const jobs = await recentJobs(Math.min(Number(limit) || 6, 20));
  return jobs.length ? formatJobs(jobs) : 'No jobs recorded yet.';
}

async function list_skills_tool() {
  const all = await listSkills();
  return all.length
    ? all.map((s) => `- ${s.name}: ${s.description}`).join('\n')
    : 'No skills installed.';
}

async function load_skill_tool({ name }) {
  const body = await loadSkill(name);
  return `Skill "${name}":\n\n${body}`;
}

/* --------------------------- schemas ---------------------------- */

export const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'system_state',
      description: 'حالة الجهاز دلوقتي: المعالج، الرام، الديسك، الكارت، البطارية، أعلى العمليات، موديلات Ollama.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'يعرض محتويات مجلد على الجهاز.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'مسار المجلد، الافتراضي ~' },
          limit: { type: 'integer', description: 'أقصى عدد عناصر' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'يقرا محتوى ملف نصي من الديسك.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'مسار الملف' },
          max_bytes: { type: 'integer', description: 'أقصى بايت يتقرا' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'يكتب أو يضيف على ملف. محتاج موافقة المستخدم قبل التنفيذ.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
          append: { type: 'boolean', description: 'يضيف في آخر الملف بدل ما يستبدله' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'يدوّر على نص جوه ملفات مجلد.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          path: { type: 'string', description: 'المجلد، الافتراضي ~' },
          limit: { type: 'integer' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_app',
      description: 'يفتح تطبيق مثبت على الجهاز (firefox, brave, code, terminal, files, calculator, settings...).',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_url',
      description: 'يفتح رابط في المتصفح الافتراضي.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'ينفّذ أمر شل. الأوامر الخطيرة مرفوضة، وغير الآمنة محتاجة موافقة المستخدم.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          timeout_ms: { type: 'integer' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description: 'احفظ حقيقة عن المستخدم أو جهازه في الذاكرة الدائمة. Use it whenever he tells you something durable: his setup, preferences, recurring projects.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The fact, in one short sentence.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'A few keywords.' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recall',
      description: 'ابحث في الذاكرة عن حقائق ومهام قديمة. Search memory before asking him something he may already have told you.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'integer' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recent_jobs',
      description: 'آخر المهام اللي اتعملت، عشان تجاوب على "عملنا إيه امبارح".',
      parameters: { type: 'object', properties: { limit: { type: 'integer' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_skills',
      description: 'يعرض المهارات المحلية المتاحة (إجراءات مكتوبة). List local skills.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'load_skill',
      description: 'يحمّل مهارة محلية بالاسم عشان تمشي على خطواتها بدل ما تخترع من دماغك.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'screenshot',
      description: 'يصوّر الشاشة ويحفظ الصورة على الديسك.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'مسار الحفظ، اختياري' } },
      },
    },
  },
];

const IMPL = {
  remember: remember_tool,
  recall: recall_tool,
  recent_jobs: recent_jobs_tool,
  list_skills: list_skills_tool,
  load_skill: load_skill_tool,
  system_state,
  list_dir,
  read_file,
  write_file,
  search_files,
  open_app,
  open_url,
  run_command,
  screenshot,
};

export async function executeTool(name, args = {}, root = os.homedir()) {
  const fn = IMPL[name];
  if (!fn) return `No tool called "${name}".`;
  try {
    return String(await fn(args || {}, root));
  } catch (err) {
    return `Tool ${name} failed: ${err?.message || err}`;
  }
}
