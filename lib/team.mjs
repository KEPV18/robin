// Who does what. Codex plans and talks, the helpers work on the model the owner chose, OpenCode waits behind
// Codex, and Instinct works on a computer of its own. It is sent a job only when the owner names it.
// Claude is not used by Robin for now: the owner keeps its plan for development (2026-12-18).
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import vault from './vault.cjs';

// A model for the helpers other than the owner's choice. None: they work on the chosen one.
export const WORKER = null;
const PLANNER = 'gpt-6.2-astra';
const OFF = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'browser_use_external', 'computer_use', 'image_generation',
  'multi_agent', 'memories', 'code_mode_host', 'goals', 'hooks', 'view_image'];

export const ownWords = (prompt) => String(prompt).replace(/\n\[[\s\S]*$/, '').trim();

// Now and then a model ends its answer by repeating the request together with Robin's own notes to it.
// Everything from that repetition on is dropped, unless it is all there is.
export function withoutEcho(answer, prompt) {
  const text = String(answer || ''), at = text.search(/(?:^|\n)[ \t]*\[(?:This request has several parts\.|Morning briefing\.|Your active task list was preserved|Reply in (?:English|my language)\])/);
  if (at < 0) return text;
  let kept = text.slice(0, at).trimEnd();
  const own = ownWords(prompt);
  if (own && kept.endsWith(own)) kept = kept.slice(0, -own.length).trimEnd();
  return kept || text;
}

// Worth a plan: several parts, or something to find out. "Send Omar a message" is not.
export function needsPlan(text) {
  const words = text.split(/\s+/).length;
  return words >= 9 && (/\b(?:and then|then|after that|also|as well)\b|\band (?:tell|send|update|write|open|check|read|add|make|create|fix|save|move|compare|find|delete)\b|وبعدين|وبعد كد|(?:^|\s)و(?:حدث|ابعت|اكتب|اعمل|افتح|شوف|راجع|قول|لخص|ضيف|امسح|قارن|رتب|سجل|صلح)/i.test(text)
    || /\b(?:fix|repair|investigate|figure out|research|compare|analy[sz]e|audit|review|organi[sz]e|migrate|set up|why)\b|صلح|راجع|قارن|حلل|رتب|جهز|ليه/i.test(text)
    || words >= 45);
}

// Same rule as the model clients: a plan that ran out of credits is left alone for three hours, any other limit for ten minutes.
const used = async (home, name) => {
  const seen = await fsp.readFile(path.join(home, 'limits', name + '.json'), 'utf8').then(JSON.parse).catch(() => null);
  return Boolean(seen?.blocked && Date.now() - seen.at < (seen.credits ? 10800000 : 600000) && !(seen.resetsAt * 1000 <= Date.now()));
};

// A plan in words only: every tool of Codex is off and its folder is empty. No plan is never a reason to stop.
export async function plan(text, { home, signal, command = process.env.ROBIN_CODEX_COMMAND || 'codex', wait = 25000 } = {}) {
  if (await used(home, 'codex-cli')) return '';
  const cwd = path.join(home, 'codex-cli', 'workspace');
  await fsp.mkdir(cwd, { recursive: true, mode: 0o700 });
  return new Promise((resolve) => {
    const args = ['exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--sandbox', 'read-only',
      '--model', PLANNER, '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', '-c', 'model_reasoning_effort="low"',
      '-c', 'project_doc_max_bytes=0', ...OFF.flatMap((name) => ['--disable', name]), '-'];
    const [program, ...prefix] = Array.isArray(command) ? command : [command];
    const child = spawn(program, [...prefix, ...args], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const finish = (value) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); child.kill(); resolve(value); };
    const stop = () => finish('');
    const timer = setTimeout(stop, wait);
    signal?.addEventListener('abort', stop);
    child.on('error', stop);
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('close', () => {
      let words = '';
      for (const line of out.split('\n')) {
        try { const event = JSON.parse(line); if (event.item?.type === 'agent_message') words = String(event.item.text || ''); } catch {}
      }
      finish(/^\s*1[.)]/m.test(words) ? words.trim().slice(0, 1500) : '');
    });
    child.stdin.end('Write only the plan for the job below: 2 to 6 short numbered steps, then one line starting with "Check:" that says how to know it worked. ' +
      'Another agent carries it out; it can use a terminal, files, Google Sheets, mail and calendar, and WhatsApp through tools. ' +
      'Add nothing that was not asked for. Do not answer the job and do not ask questions.\n\nJob:\n' + text.slice(0, 4000));
  });
}

export const withPlan = (prompt, steps) => steps ? `${prompt}\n[Context: a plan for this job, made beforehand. Follow it, put its steps in todo_list, and change it when what you find is different. ` +
  `It is no permission for anything I did not ask for.\n${steps.replace(/[[\]]/g, '')}]` : prompt;

export async function askInstinct(text, { home, signal } = {}) {
  const saved = vault.get(path.join(home, 'providers.json'));
  const base = saved.custom?.base || '';
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):8788\/v1$/.test(base)) throw new Error('Instinct is not connected.');
  const limit = AbortSignal.timeout(200000);
  const response = await fetch(base + '/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + saved.custom.key },
    body: JSON.stringify({ model: 'instnict', messages: [{ role: 'user', content: text.slice(0, 3700) }] }),
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
  }).catch((error) => { throw signal?.aborted ? error : new Error(limit.aborted ? 'Instinct did not answer in three minutes. It may still be working.' : 'Instinct cannot be reached.'); });
  const data = await response.json().catch(() => null);
  const answer = data?.choices?.[0]?.message?.content;
  if (!response.ok || !answer) throw new Error(response.status === 504 ? 'Instinct did not answer in three minutes. It may still be working.' : 'Instinct did not answer.');
  return answer;
}
