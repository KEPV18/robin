// Plain questions Robin answers on this computer without asking the model, and the work that must still reach it.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/assistant.js';

const a = globalThis.robinAssistant;
const metrics = { diskPct: 62, memPct: 63, cpuPct: 7, cpuTemp: 61, battery: 79, gpu: { temp: 42.5 } };
const limits = { models: [
  { id: 'claude-cli', label: 'Claude', state: 'ready', left: 22, resetsAt: 1797969600 },
  { id: 'codex-cli', label: 'Codex', state: 'finished', resetsAt: 1798011222 },
  { id: 'opencode-cli', label: 'OpenCode', state: 'ready', about: true },
] };

test('questions about the computer are answered from its own readings', () => {
  for (const [question, kind] of [['what isy storge ?', 'disk'], ['what is my storage', 'disk'], ['how much ram', 'memory'],
    ['battery?', 'battery'], ['is the laptop hot', 'heat'], ['system status', 'all'], ['المساحة فاضل فيها كام', 'disk'], ['الجهاز سخن؟', 'heat']])
    assert.equal(a.statusIntent(question), kind, question);
  assert.equal(a.statusReply('disk', metrics, false), 'Disk is 62% full.');
  assert.equal(a.statusReply('all', metrics, false), 'Disk is 62% full, memory is 63% used, the processor is at 7% at 61°C, and battery is at 79%.');
  assert.match(a.statusReply('battery', { ...metrics, battery: null }, false), /no reading/);
  assert.match(a.statusReply('disk', null, true), /مش قادر/);
});

test('work about the computer still goes to the model', () => {
  for (const question of ['clean my storage', 'why is my disk full', 'delete files on disk', 'check the battery and send an email to omar'])
    assert.equal(a.statusIntent(question), null, question);
});

test('limits are read from what Robin already knows, even misheard', () => {
  assert.equal(a.limitsIntent('لينت حلود هيرجع امتي ؟'), 'claude-cli');
  assert.equal(a.limitsIntent('when is codex back'), 'codex-cli');
  assert.equal(a.limitsIntent('my limits'), 'all');
  for (const order of ['use codex', 'switch to opencode', 'write a codex plugin for opencode']) assert.equal(a.limitsIntent(order), null, order);
  assert.match(a.limitsReply('codex-cli', limits, false), /^Codex is used up until /);
  assert.match(a.limitsReply('claude-cli', limits, false), /^Claude has 22% left/);
  assert.equal(a.limitsReply('opencode-cli', limits, false), 'OpenCode is ready.');
});

test('opening a known site needs no model, a longer job does', () => {
  for (const order of ['open whatsapp', 'open whatsapp open whatsapp open whatsapp', 'Open WhatsApp, please', 'افتح الواتساب'])
    assert.equal(a.siteIntent(order)?.url, 'https://web.whatsapp.com/', order);
  assert.equal(a.siteIntent('افتحلي يوتيوب')?.name, 'YouTube');
  assert.equal(a.siteIntent('go to github')?.name, 'GitHub');
  for (const order of ['open the file report.pdf', 'open whatsapp and reply to omar', 'open youtube music']) assert.equal(a.siteIntent(order), null, order);
});

test('small talk heard in real use is answered at once', () => {
  assert.match(a.instant('what is the time right now?'), /\d/);
  assert.equal(a.instant('thank you very much for that, robin.'), "You're welcome.");
});
