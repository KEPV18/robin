// When Robin turns something into a skill: a request that keeps coming back, and a correction.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.ROBIN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-learning-'));
const h = await import('../lib/habits.mjs'), l = await import('../lib/learning.mjs');

test('the owner putting something right is heard, in both languages', () => {
  for (const t of ['لا مش كده', 'لأ، ابعتها لعمر', 'غلط', 'يا روبن انت غلط', 'دا غلط', 'قصدي الشيت التاني', 'انا قلتلك ابعتها بكرة', 'متعملش كدا تاني', 'المرة الجاية اسألني الاول',
    'No, the other one', 'Robin, that\'s wrong', 'That is not what I asked', 'I told you to use the second sheet', 'Next time ask me first', 'You did it wrong', "don't do that again"]) assert.ok(l.corrects(t), t);
});
test('ordinary requests are not taken for a correction', () => {
  for (const t of ['', 'صلح الغلط اللي في الشيت', 'شوف الايميلات', 'لو في غلط في الملف قولي', 'No problem, thanks', 'Fix the wrong totals in the sheet', 'Notify me at nine', 'لازم تبعت الرسالة', 'لاحظ الفرق بين الملفين', 'Nobody answered, call them', 'لا '.repeat(70)]) assert.ok(!l.corrects(t), t);
});

test('a request is asked about from its third time, at most twice, and never once it is a skill', async () => {
  const ask = 'Send the weekly hours report to the manager', day = 86400000, now = Date.now();
  const again = () => h.learn({ prompt: ask, status: 'done', tools: ['robin_workspace'] });
  await again(); await again(); assert.equal(await h.untaught(ask), null);
  await again(); const one = await h.untaught(ask, now); assert.ok(one && l.worthTeaching(one));
  await h.taught(one.id, { now }); assert.equal(await h.untaught(ask, now + 3600000), null); assert.ok(await h.untaught(ask, now + day));
  await h.taught(one.id, { now: now + day }); assert.equal(await h.untaught(ask, now + 9 * day), null);
  const other = 'Save new waiting people from sheet to contacts'; for (let i = 0; i < 3; i++) await h.learn({ prompt: other, status: 'done', tools: ['robin_workspace'] });
  const two = await h.untaught(other); await h.taught(two.id, { done: true }); await h.learn({ prompt: other, status: 'done', tools: [] });
  h.reset(); assert.equal(await h.untaught(other, now + 9 * day), null);
  assert.equal(await h.untaught('something else entirely about music tonight'), null);
});
test('questions, greetings and bare commands are not worth a skill', () => {
  const habit = (text, tools = ['robin_workspace']) => ({ text, tools, words: h.words(text) });
  for (const t of ['What is the time right now in Cairo?', 'Good morning Robin how are things', 'كام الساعة دلوقتي في القاهرة؟']) assert.ok(!l.worthTeaching(habit(t)), t);
  assert.ok(!l.worthTeaching(habit('Run shell command echo something long', ['terminal', 'todo_list']))); assert.ok(l.worthTeaching(habit('سجل كل الناس اللي في الشيت على الواتساب')));
});

test('learned skills can be read and taken back, and nothing outside their folder is touched', async () => {
  const home = process.env.ROBIN_DATA, dir = path.join(home, 'skills', 'learned', 'weekly-report'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: weekly-report\ndescription: "Use it for the weekly report"\n---\n\n# Steps\n1. Read');
  const [s] = await l.learned(home); assert.equal(s.name, 'weekly-report'); assert.equal(s.about, 'Use it for the weekly report'); assert.ok(s.text.startsWith('# Steps'));
  for (const bad of ['../learned', '', null, 'a/b', '.']) assert.equal(await l.unlearn(home, bad), false);
  assert.equal(await l.unlearn(home, 'weekly-report'), true); assert.deepEqual(await l.learned(home), []); assert.equal(fs.readdirSync(path.join(home, 'skills-removed')).length, 1);
});
