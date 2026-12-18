import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { inbox, phrase, spoken } = createRequire(import.meta.url)('../desktop/electron/whatsapp-inbox.cjs');

test('new WhatsApp messages are told once, and only when they are still unread', () => {
  const step = inbox(), chat = (name, unread, muted = false) => ({ name, unread, muted });
  assert.deepEqual(step([chat('Old', 4)], 0), [], 'what was unread at the start is not news');
  assert.deepEqual(step([chat('Omar', 1), chat('Old', 4), chat('Loud group', 9, true)], 5000), []);
  assert.deepEqual(step([chat('Omar', 2), chat('Old', 4)], 9000), [], 'still writing');
  assert.deepEqual(step([chat('Omar', 2), chat('Old', 4)], 17000), [{ name: 'Omar', count: 2 }]);
  assert.deepEqual(step([chat('Omar', 2), chat('Old', 4)], 30000), [], 'once');
  step([chat('Sara', 1)], 31000);
  assert.deepEqual(step([chat('Sara', 0)], 36000), [], 'read somewhere else');
  assert.deepEqual(step([chat('Sara', 0)], 60000), []);
  step([chat('Omar', 3), chat('Old', 5)], 61000);
  assert.equal(step([chat('Omar', 3), chat('Old', 5)], 70000).length, 2);
});
test('the sentence is easy to say', () => {
  assert.equal(phrase([{ name: 'أحمد خالد', count: 1 }]), 'Ahmed Khaled sent you a WhatsApp message. Do you want to reply, or not?');
  assert.match(phrase([{ name: 'Omar Hamdy Hamed', count: 3 }]), /sent you 3 WhatsApp messages/);
  assert.match(phrase([{ name: 'A', count: 1 }, { name: 'B', count: 1 }]), /^A and B sent/);
  assert.equal(spoken('+20 10 00000820'), 'A number ending in 8 2 0');
  assert.equal(spoken('@textinstinct'), 'textinstinct');
});

const line = (from, text, time = '3:10 PM, 12/17/2026') => ({ from, time, text });
const at = (...messages) => ({ title: 'Omar', messages });
const list = (unread = 0, muted = false) => [{ name: 'Omar', unread, muted }, { name: 'Sara', unread: 0 }];

test('an answer in the open chat is told although WhatsApp marks it read at once', () => {
  const step = inbox(), old = [line('Omar', 'hi'), line('me', 'hello')];
  assert.deepEqual(step(list(), 0, at(...old)), [], 'what is there when the chat opens is not news');
  assert.deepEqual(step(list(), 2500, at(...old, line('Omar', 'ok'))), []);
  assert.deepEqual(step(list(), 7000, at(...old, line('Omar', 'ok'))), [{ name: 'Omar', count: 1 }]);
  assert.deepEqual(step(list(), 20000, at(...old, line('Omar', 'ok'))), [], 'once');
  step(list(), 22000, at(...old, line('Omar', 'ok'), line('Omar', 'ok')));
  assert.deepEqual(step(list(), 27000, at(...old, line('Omar', 'ok'), line('Omar', 'ok'))), [{ name: 'Omar', count: 1 }], 'the same word again');
});
test('an answer that comes while Robin sends is not lost, with the chat left open or closed', () => {
  for (const open of [true, false]) {
    const step = inbox(), before = [line('Omar', 'hi')], after = [...before, line('me', 'On my way'), line('Omar', 'great')];
    step(list(), 0);
    step.list(list(), null, 1000);
    step.sending('Omar', before, 'On my way', 5000);
    step(list(), 7000, at(...after));
    const told = step(list(), 12000, open ? at(...after) : null);
    assert.deepEqual(told, [{ name: 'Omar', count: 1, reply: true }]);
    assert.equal(phrase(told), 'Omar replied to you on WhatsApp. Do you want to answer, or not?');
  }
});
test('an answer after the chat was closed is told, also from a muted chat Robin wrote to', () => {
  const step = inbox();
  step(list(), 0);
  step.sending('Omar', [], 'On my way', 1000);
  step(list(0, true), 3000);
  step(list(1, true), 60000);
  assert.deepEqual(step(list(1, true), 69000), [{ name: 'Omar', count: 1, reply: true }]);
});
test('a first message to somebody: the answer counts, old lines that load late do not', () => {
  const step = inbox();
  step(list(), 0);
  step.sending('Omar', [], 'On my way', 1000);
  const page = at(line('Omar', 'older'), line('me', 'On my way'), line('Omar', 'who is this?'));
  step(list(), 3000, page);
  assert.deepEqual(step(list(), 8000, page), [{ name: 'Omar', count: 1, reply: true }]);
});
test('no false news: scrolling, day lines, deleted lines, the owner answering by hand, Robin reading', () => {
  const step = inbox(), tail = [line('Omar', 'a'), line('me', 'b'), line('Omar', 'c')];
  step(list(), 0, at(...tail));
  step(list(), 2500, at(line('Omar', 'very old'), ...tail));
  step(list(), 5000, at(line('Omar', 'very old'), line('Omar', 'older')));
  step(list(), 7500, at(...tail, { from: 'Omar', time: '', text: 'Today' }));
  step(list(), 10000, at(tail[0], tail[1], line('Omar', 'This message was deleted')));
  assert.deepEqual(step(list(), 60000, at(tail[0], tail[1])), []);
  step(list(), 61000, at(tail[0], tail[1], line('Omar', 'question?')));
  step(list(), 62000, at(tail[0], tail[1], line('Omar', 'question?'), line('me', 'answer')));
  assert.deepEqual(step(list(), 99000, at(tail[0], tail[1], line('Omar', 'question?'), line('me', 'answer'))), [], 'answered by hand');
  step.read('Omar', [line('me', 'answer'), line('Omar', 'read aloud')]);
  assert.deepEqual(step(list(), 130000, at(line('me', 'answer'), line('Omar', 'read aloud'))), [], 'Robin just read it');
});
test('a message Robin opens the chat over is still told; one read on the phone is not', () => {
  const step = inbox();
  step(list(), 0);
  step.list(list(1), null, 2000);
  step.sending('Omar', [line('Omar', 'wait!')], 'On my way', 4000);
  step(list(), 6000, at(line('Omar', 'wait!'), line('me', 'On my way')));
  assert.equal(step(list(), 12000, at(line('Omar', 'wait!'), line('me', 'On my way'))).length, 1);
  step(list(1), 20000);
  step(list(0), 23000);
  assert.deepEqual(step(list(0), 60000), []);
});
const row = (unread, mine = false) => [{ name: 'Omar', unread, mine }, { name: 'Sara', unread: 0 }];
test('answered on the phone after Robin told about it: it is over, once', () => {
  const step = inbox();
  step(row(0, true), 0);
  step(row(1), 1000);
  assert.equal(step(row(1), 10000).length, 1);
  assert.deepEqual(step.answered(), []);
  step(row(0), 12000);
  assert.deepEqual(step.answered(), [], 'read, but not answered');
  step(row(0, true), 14000);
  assert.deepEqual(step.answered(), ['Omar']);
  step(row(0, true), 16000);
  assert.deepEqual(step.answered(), []);
  step(row(1), 18000);
  assert.equal(step(row(1), 27000).length, 1, 'the next message is news again');
});
test('answered before Robin could tell: nothing is said', () => {
  const step = inbox();
  step(row(0), 0);
  step(row(2), 1000);
  step(row(0, true), 3000);
  assert.deepEqual(step(row(0, true), 60000), []);
});
test('Robin sending over an unread message does not hide that message', () => {
  const step = inbox();
  step(row(0), 0);
  step.list(row(1), null, 2000);
  step.sending('Omar', [line('Omar', 'wait!')], 'On my way', 4000);
  assert.equal(step(row(0, true), 12000).length, 1);
});
