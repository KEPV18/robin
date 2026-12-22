import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ROBIN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-topics-'));
const T = await import('../lib/topics.mjs');
const reply = (text, seen = []) => async (url, options) => { seen.push(JSON.parse(options.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) }; };

await T.started('a', { asked: 'Compare laptop prices under 900 dollars', title: 'Laptop price comparison' });
await T.ended('a', { status: 'done', answer: 'Three fit. Do you want gaming ones too?' });
await T.started('b', { asked: 'Fix the CSV export in the payroll page' });
await T.ended('b', { status: 'done', answer: 'Fixed.' });
await T.started('c', { asked: 'Plan the training week' });

test('subjects survive a restart, and a job that is no longer running is not shown as running', async () => {
  T.reset();
  const list = await T.topics(new Set());
  assert.deepEqual(list.map((x) => x.id).sort(), ['a', 'b', 'c']);
  assert.equal(list.find((x) => x.id === 'c').state, 'stopped');
  assert.equal((await T.topics(new Set(['c']))).find((x) => x.id === 'c').state, 'running');
  assert.equal(list.find((x) => x.id === 'a').question, true);
});
test('the model picks the subject by number and sees the state of each', async () => {
  const seen = [], list = T.candidates('yes', await T.topics(new Set(['c'])));
  const n = list.findIndex((x) => x.id === 'a') + 1;
  const { parts, how } = await T.route('yes, include them in the list', { key: 'k', live: new Set(['c']), talk: 'a', fetchImpl: reply(String(n), seen) });
  assert.equal(how, 'model');
  assert.deepEqual(parts, [{ kind: 'topic', id: 'a', title: 'Laptop price comparison', text: 'yes, include them in the list' }]);
  assert.match(seen[0].messages[1].content, /Laptop price comparison \[LAST TALKED ABOUT\] \(waits for an answer\)/);
  assert.match(seen[0].messages[1].content, /working now/);
});
test('new jobs get a title, small talk stays in the chat, and one message can hold two jobs', async () => {
  const list = await T.topics();
  assert.deepEqual(T.readReply('NEW dentist nearby', list, 'Find a dentist'), [{ kind: 'new', title: 'dentist nearby', text: 'Find a dentist' }]);
  assert.equal(T.readReply('CHAT', list, 'hi')[0].kind, 'chat');
  const both = T.readReply('1 | make it four days\nNEW dentist nearby | find me a dentist', list, 'make it four days and find me a dentist');
  assert.deepEqual(both.map((x) => x.kind), ['topic', 'new']);
});
test('a split that changes or drops the words is refused, and a strange reply counts as none', async () => {
  const list = await T.topics(), said = 'send Omar the payroll file and book a table for Friday evening';
  for (const bad of ['1 | delete the payroll file\nNEW table | book a table', '1 | send Omar\nNEW table | book a table']) {
    const parts = T.readReply(bad, list, said);
    assert.equal(parts.length, 1); assert.equal(parts[0].text, said);
  }
  for (const bad of ['', '99', 'Sure! I will do it', 'NEWS today']) assert.equal(T.readReply(bad, list, 'x'), null, bad);
});
test('without the model: the open question gets a short answer, shared words find their subject, the rest is left to the page', async () => {
  const fail = async () => { throw new Error('down'); };
  assert.equal((await T.route('yes please', { key: 'k', talk: 'a', fetchImpl: fail })).parts[0].id, 'a');
  assert.equal((await T.route('Add a discount column to the payroll export please, at the end', { talk: 'a' })).parts[0].id, 'b');
  assert.equal((await T.route('Summarise my mail', { key: 'k', talk: 'a', fetchImpl: fail })).parts, null, 'a short new job is not taken for an answer');
  assert.equal((await T.route('Find me a dentist near the office tomorrow morning', { talk: 'a' })).parts, null);
});
