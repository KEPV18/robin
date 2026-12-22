import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx=vm.createContext({});
vm.runInContext(fs.readFileSync(new URL('../public/assistant.js',import.meta.url),'utf8'),ctx);
const a=ctx.robinAssistant;
const plain=x=>x&&JSON.parse(JSON.stringify(x));

test('jobs become subjects of their own, talk and quick questions stay with Robin',()=>{
  for(const t of ['So, Robin, I would just ask you to uninstall Discord','Could you reply to Sara on WhatsApp?','امسح ديسكورد','Tell Omar I am late'])assert.ok(a.isWork(t),t);
  for(const t of ['What is 17 times 3?','Tell me about the moon','How are you','Open YouTube','Robin, what do you think of this plan'])assert.ok(!a.isWork(t),t);
});
test('short words about the last job find their helper, a new job does not',()=>{
  for(const t of ['Yes please do that','Send it, it looks fine','Empty the trash too'])assert.ok(a.followsUp(t)||a.refersBack(t),t);
  assert.ok(!a.refersBack('Reply to Sara on WhatsApp and tell her we meet tomorrow'));
});
test('questions about everything going on are answered at once, a question about one subject is not',()=>{
  for(const t of ['Any news?','What are you working on?','بتعمل ايه دلوقتي؟'])assert.equal(a.teamIntent(t)?.kind,'status',t);
  for(const t of ['Stop everything','وقف كل حاجة'])assert.equal(a.teamIntent(t)?.kind,'stop',t);
  for(const t of ['Check the weather','Stop the dentist search','How is the training plan going?'])assert.equal(a.teamIntent(t),null,t);
});
test('short music orders count only while a song plays',()=>{
  assert.equal(a.musicIntent('Stop',true).method,'pause');
  assert.equal(a.musicIntent('Stop',false),null);
  assert.equal(a.musicIntent('Change the song',true).method,'next');
  assert.equal(a.musicIntent('Turn the volume down',true).step,-20);
  assert.equal(a.musicIntent('Play something new',false).method,'surprise');
  assert.equal(a.musicIntent('Change the file name',true),null);
  // Said by the owner on 17 December; each one waited a minute for a model.
  for(const [said,method] of [['End the music, Robin','stop'],['Hey, Robin. Robin, hi. Change the music right now.','next'],
    ['Just change the track, change the music, please.','next'],['Play the next, Robin.','next'],['So, can you play some music now on YouTube Music?','liked']])
    assert.equal(a.musicIntent(said,false)?.method,method,said);
  for(const said of ['Stop the music and send Omar a message','Stop the music. Send Omar a message.','End the meeting','Play the next episode'])
    assert.equal(a.musicIntent(said,true),null,said);
});

test('a repeated request and Robin\'s own notes never reach the owner', async () => {
  const { withoutEcho } = await import('../lib/team.mjs');
  const asked = 'What is new?\n[Reply in English]';
  assert.equal(withoutEcho('All quiet, Boss.\n\nWhat is new?\n\n[This request has several parts. Plan first. x]', asked), 'All quiet, Boss.');
  assert.equal(withoutEcho('All quiet.\n[Reply in English]', asked), 'All quiet.');
  assert.equal(withoutEcho('A list:\n[1] one\n[2] two', asked), 'A list:\n[1] one\n[2] two');
  assert.equal(withoutEcho('', asked), '');
});
