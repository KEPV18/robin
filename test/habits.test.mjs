// Robin learns a habit only after the same request comes back three times.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ROBIN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-habits-'));
const h = await import('../lib/habits.mjs');

test('a request asked three times becomes a habit, other wordings included', async () => {
  const sheet = 'https://docs.google.com/spreadsheets/d/EXAMPLE0000000000000000000/edit#gid=0';
  await h.learn({ prompt: `Update the weekly hours sheet ${sheet}`, status: 'done', tools: ['sheets'] });
  await h.learn({ prompt: 'update weekly hours sheet please', status: 'done', tools: ['sheets'] });
  assert.equal((await h.habits()).length, 0);
  await h.learn({ prompt: 'Robin, update the weekly hours sheet now', status: 'failed' });
  assert.equal((await h.habits()).length, 0, 'a failed job teaches nothing');
  await h.learn({ prompt: `update the weekly hours sheet ${sheet}?usp=x`, status: 'done', tools: ['sheets', 'gmail'] });
  const learned = await h.habits();
  const request = learned.find((x) => x.kind === 'request');
  assert.equal(request.count, 3);
  assert.deepEqual(request.tools.sort(), ['gmail', 'sheets']);
  assert.equal(learned.some((x) => x.kind === 'sheet'), false, 'the sheet was used twice only');
  await h.learn({ prompt: `put the totals in ${sheet}`, status: 'done' });
  const sheetHabit = (await h.habits()).find((x) => x.kind === 'sheet');
  assert.equal(sheetHabit.text, 'https://docs.google.com/spreadsheets/d/EXAMPLE0000000000000000000');
  const near = await h.relevantHabits('update the hours sheet', 2);
  assert.equal(near[0].kind, 'request');
  assert.match(h.formatHabits(near), /asked this 3 times/);
});

test('different requests stay apart and a forgotten habit stays forgotten', async () => {
  for (let i = 0; i < 3; i++) await h.learn({ prompt: 'play some quran recitation', status: 'done' });
  for (let i = 0; i < 2; i++) await h.learn({ prompt: 'send the invoice to the accountant', status: 'done' });
  const before = await h.habits();
  const quran = before.find((x) => /quran/.test(x.text));
  assert.ok(quran && !before.some((x) => /invoice/.test(x.text)));
  await h.forget(quran.id);
  await h.learn({ prompt: 'play some quran recitation', status: 'done' });
  assert.ok(!(await h.habits()).some((x) => x.id === quran.id));
  h.reset();
  assert.ok(!(await h.habits()).some((x) => x.id === quran.id), 'kept on disk');
});

test('Arabic wordings with different letter forms count as one request', async () => {
  for (const p of ['اعمل ملخص للإيميلات المهمة', 'اعمل ملخص للايميلات المهمه', 'يا روبن اعمل ملخص للايميلات المهمة دلوقتي'])
    await h.learn({ prompt: p, status: 'done' });
  assert.ok((await h.habits()).some((x) => x.kind === 'request' && x.count === 3 && /ملخص/.test(x.text)));
});
