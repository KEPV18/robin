// Skills: plain markdown procedures in a local folder. She lists them, then loads
// the one that matches instead of improvising.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './memory.mjs';

export const SKILLS_DIR = process.env.ROBIN_SKILLS || path.join(DATA_DIR, 'skills');

const SEED = {
  'system-checkup.md': `# System checkup

**Use when:** he asks how the machine is doing, whether something is eating RAM or disk, or before a heavy task.

1. Call \`system_state\` first. Never guess numbers.
2. If RAM is above 80%, call \`run_command\` with \`ps -eo pid,comm,%mem --sort=-%mem | head -8\` and name the top offenders.
3. If the disk is above 85%, call \`run_command\` with \`du -h --max-depth=1 ~ 2>/dev/null | sort -hr | head -10\`.
4. Report in three lines: what is healthy, what is close to a limit, and the one action worth taking.
5. Do not clean anything up unless he asks.
`,
  'folder-tidy.md': `# Folder tidy

**Use when:** he points at a folder that is a mess and wants it organised.

1. \`list_dir\` on the folder. Count files by extension yourself.
2. Propose a short plan: which extensions go into which subfolder. Show it and stop.
3. Only after he agrees, \`run_command\` the moves with \`mkdir -p\` and \`mv\`. Every move is a shell command, so it will ask for his approval — that is expected, not a bug.
4. Never delete anything. If a file has no obvious home, leave it where it is and say so.
`,
  'note-to-report.md': `# Note to report

**Use when:** he wants a written summary of what was noted lately.

1. \`read_file\` on \`~/robin-notes.md\` (it is where \`remember\`-style notes go through the note action).
2. Group the notes by day, keep his wording, do not invent anything.
3. Write the result with \`write_file\` to \`~/robin-report.md\` — that write asks for approval.
4. Reply with the path and the three most important lines.
`,
};

let seeded = false;

export async function ensureSkills() {
  if (seeded) return;
  await fsp.mkdir(SKILLS_DIR, { recursive: true });
  const existing = await fsp.readdir(SKILLS_DIR).catch(() => []);
  if (!existing.length) {
    for (const [name, body] of Object.entries(SEED)) {
      await fsp.writeFile(path.join(SKILLS_DIR, name), body, 'utf8');
    }
  }
  seeded = true;
}

function describe(name, body) {
  const first = body.split('\n').find((l) => l.trim().startsWith('**Use when:**'));
  return (first ? first.replace(/\*\*/g, '').replace('Use when:', '').trim() : '').slice(0, 140);
}

export async function listSkills() {
  await ensureSkills();
  const files = (await fsp.readdir(SKILLS_DIR).catch(() => [])).filter((f) => f.endsWith('.md'));
  const out = [];
  for (const f of files) {
    const body = await fsp.readFile(path.join(SKILLS_DIR, f), 'utf8').catch(() => '');
    out.push({ name: f.replace(/\.md$/, ''), description: describe(f, body) });
  }
  return out;
}

export async function loadSkill(name) {
  await ensureSkills();
  const clean = String(name || '').replace(/[^\w.-]/g, '');
  const file = path.join(SKILLS_DIR, clean.endsWith('.md') ? clean : `${clean}.md`);
  if (!file.startsWith(SKILLS_DIR)) throw new Error('Bad skill name.');
  try {
    return await fsp.readFile(file, 'utf8');
  } catch {
    const all = await listSkills();
    throw new Error(`No skill "${name}". Available: ${all.map((s) => s.name).join(', ')}`);
  }
}

export async function skillsIndex() {
  const all = await listSkills();
  return all.map((s) => `- ${s.name}: ${s.description}`).join('\n');
}
