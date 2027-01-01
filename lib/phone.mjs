// The owner's phone, over KDE Connect: free, on the home network, nothing of it goes through a service.
//   a note when long work ends (the panel "Automatic tasks" turns it off and holds the minutes)
//   ringing when the owner asked for it in the request: "call me when you finish", «رن عليا لما تخلص»
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';

const DONE_AR = '(?:لما|اما|أما|اول\\s+ما|أول\\s+ما|بعد\\s+ما)\\s+(?:ت|ي)?(?:خلص|خلّص|كمل|نتهي)';
const RING_AR = '(?:رن|رني|رنلي|اتصل|إتصل|كلمني|كلّمني)(?:\\s+(?:عليا|علي|عليه|بيا|بي|لي))?(?:\\s+(?:ع|على)\\s*(?:ال)?(?:موبايل|تليفون|فون))?';
const ASKED = [new RegExp(`(?:^|\\s|و)${RING_AR}\\s+${DONE_AR}`, 'u'), new RegExp(`${DONE_AR}[^.\\n]{0,40}?\\s(?:و)?${RING_AR}(?:\\s|$|[.،!])`, 'u'),
  /\b(?:call|ring|phone)\s+(?:me|my\s+phone)\b[^.\n]{0,20}?\b(?:when|once|after|as soon as)\b[^.\n]{0,40}\b(?:done|finish|finished|ready|complete|over|ends?)\b/i,
  /\b(?:when|once|after|as soon as)\b[^.\n]{0,40}\b(?:done|finish|finished|ready|complete|over|ends?)\b[^.\n]{0,20}?\b(?:call|ring|phone)\s+(?:me|my\s+phone)\b/i];
export const asksToRing = (text) => ASKED.some((r) => r.test(String(text || '')));

const cli = (...args) => new Promise((resolve) => execFile('kdeconnect-cli', args, { timeout: 15000 }, (error, out) => resolve(error ? null : String(out))));
export async function phone(run = cli) {
  const id = String(await run('-a', '--id-only') || '').split('\n').map((l) => l.trim()).find((l) => /^[\w-]{16,}$/.test(l));
  return id || null;
}
// What the phone shows is short and holds no answer: it can lie on a table with others around.
export async function tell(text, { ring = false, run = cli, wait = 4000 } = {}) {
  let id = await phone(run);
  // It sleeps between uses: look for it once more before giving up.
  if (!id) { await run('--refresh'); await new Promise((r) => setTimeout(r, wait)); id = await phone(run); }
  if (!id) return { error: 'The phone is not reachable. KDE Connect must be open on it, on the same network.' };
  const noted = await run('-d', id, '--ping-msg', String(text).replace(/\s+/g, ' ').slice(0, 180)) !== null;
  const rang = ring && await run('-d', id, '--ring') !== null;
  return noted || rang ? { done: true, noted, rang } : { error: 'The phone did not take it.' };
}

export async function afterJob(job, { data, now = new Date(), send = tell } = {}) {
  if (job.status === 'stopped') return null;
  const ring = asksToRing(job.words), day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const set = await fsp.readFile(path.join(data, 'schedule.json'), 'utf8').then((t) => JSON.parse(t).routines?.phone || {}).catch(() => ({}));
  const long = !set.off && !(set.rest > day) && now.getTime() - job.createdAt >= (set.minutes || 5) * 60000;
  if (!ring && !long) return null;
  return send(`Robin: ${job.status === 'done' ? 'finished' : 'could not finish'} · ${String(job.title || '').slice(0, 90)}`, { ring });
}
