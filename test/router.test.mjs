// Which requests go to the model that writes programs, and when they stay where they are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isCoding, route, CODER } from '../lib/router.mjs';
const usual = { provider: 'nvidia', model: 'a' };
test('writing and repairing programs is recognized, in both languages', () => {
  for (const t of ['Write a Python script that renames my photos', 'Fix the bug in cart.py', 'refactor this please', 'Build me a small website for the shop', 'Add unit tests to the repo', 'اكتب سكريبت يرتب الصور', 'صلح الكود اللي في الملف ده', 'اعملي موقع صغير للمحل', 'عدل الريبو بحيث يقبل العربي', 'برمجلي أداة'])
    assert.ok(isCoding(t), t);
});
test('everything else stays with the usual model', () => {
  for (const t of ['', 'What time is it?', 'Send Omar the code', 'ابعت الكود لعمر', 'Update the sheet with the script names', 'Open the website of the bank', 'افتح الموقع', 'Read my mail', 'ايه كود التفعيل؟', 'Create a reminder for nine', 'What does this function do?', 'راجع الشيت', 'Write a message about the website', 'كام موقع عندي مفتوح'])
    assert.ok(!isCoding(t), t);
});
test('it goes to Codex only from the usual model and only while its plan has room', () => {
  const t = 'Fix the bug in cart.py', s = { selected: usual, usual };
  assert.deepEqual(route(t, { ...s, left: 80 }), CODER); assert.deepEqual(route(t, s), CODER);
  for (const more of [{ left: 10 }, { left: 0 }, { blocked: true }, { selected: { provider: 'claude-cli', model: 'x' } }, { selected: { ...usual, model: 'chosen by hand' } }, { selected: null }]) assert.equal(route(t, { ...s, ...more }), null, JSON.stringify(more));
  assert.equal(route('Good morning', { ...s, left: 100 }), null);
});
