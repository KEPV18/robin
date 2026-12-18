import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx=vm.createContext({});
vm.runInContext(fs.readFileSync(new URL('../public/assistant.js',import.meta.url),'utf8'),ctx);
const a=ctx.robinAssistant;
const plain=x=>x&&JSON.parse(JSON.stringify(x));

test('jobs go to a helper, talk and quick questions stay with Robin',()=>{
  for(const t of ['So, Robin, I would just ask you to uninstall Discord','Could you reply to Sara on WhatsApp?','امسح ديسكورد','Tell Omar I am late'])assert.ok(a.isWork(t),t);
  for(const t of ['What is 17 times 3?','Tell me about the moon','How are you','Open YouTube','Robin, what do you think of this plan'])assert.ok(!a.isWork(t),t);
});
test('short words about the last job find their helper, a new job does not',()=>{
  for(const t of ['Yes please do that','Send it, it looks fine','Empty the trash too'])assert.ok(a.followsUp(t)||a.refersBack(t),t);
  assert.ok(!a.refersBack('Reply to Sara on WhatsApp and tell her we meet tomorrow'));
});
test('the manager answers for the team',()=>{
  const names=['Nova','Atlas'];
  assert.deepEqual(plain(a.teamIntent('How is Nova doing?',names)),{kind:'status',name:'Nova'});
  assert.deepEqual(plain(a.teamIntent('Stop Atlas',names)),{kind:'stop',name:'Atlas'});
  assert.equal(a.teamIntent('Any news?',names).kind,'status');
  assert.equal(a.teamIntent('Check the weather',names),null);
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
