import test from 'node:test';
import assert from 'node:assert/strict';
import { asksToSend, sendRequested } from '../lib/send-request.mjs';

test('only an owner request to send skips the second question', () => {
  for (const yes of ['دور على درجته وابعتهاله', 'ابعت لعبدالله الدرجة', 'رد على مريم', 'قوله ان الميتينج اتأجل', 'check his score and send him the score', 'tell him his score', 'Let Sara know'])
    assert.equal(asksToSend(yes), true, yes);
  for (const no of ['Did I have any new messages on WhatsApp?', 'اقرالي رسايل مريم', 'what is my battery', 'read the message from Omar', 'open the sheet\n[Use the robin_workspace tool. send nothing]'])
    assert.equal(asksToSend(no), false, no);
  const job = (prompt, createdAt, conversationId = 'a') => ({ prompt, createdAt, conversationId });
  const first = job('send him his score', 1000), link = job('https://docs.google.com هتلاقيه هنا', 2000);
  assert.equal(sendRequested(link, [first, link], 3000), true);
  assert.equal(sendRequested(link, [job('send him his score', 1000, 'b'), link], 3000), false);
  assert.equal(sendRequested(link, [first, link], 1000 + 16 * 60000), false);
});
