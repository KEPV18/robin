import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import workspace from '../desktop/electron/workspace.cjs';
const {bounds,navigation,Permissions,describe}=workspace;
test('spoken controls are local and never interpret consent as a navigation action',()=>{
  for(const [text,expected] of [
    ['Go back to Robin.','home'],['Show browser','browser'],['Switch to the next tab','next'],
    ['Previous tab','previous'],['Close this tab','close'],['Scroll down','down'],['ارجعي لروبن','home'],
    ['روحي للمتصفح','browser'],['ارجعي للتبويب السابق','previous'],['انزلي تحت','down']]){
    assert.equal(navigation(text)?.action,expected,text);
  }
  assert.deepEqual(navigation('Switch to tab two.'),{action:'select',id:2});
  assert.deepEqual(navigation('التاب رقم ٣'),{action:'select',id:3});
  assert.deepEqual(navigation('Switch to Google'),{action:'site',site:'google'});
  for(const text of ['Yes, allow once','Explain how to close a tab','Open Google','Do not close this tab']) assert.equal(navigation(text),null);
});
test('web view leaves the core and toolbar visible',()=>{
  for(const [w,h] of [[880,600],[1440,900],[1920,1080]]){
    const panel=bounds(w,h);
    assert.ok(panel.x>w*.45 && panel.y>=92 && panel.x+panel.width<w && panel.height+panel.y<h);
  }
});
test('in-app approval binds each choice, rejects replay, disconnect and invalid screenshots',async()=>{
  let shown;
  const queue=new Permissions(info=>shown=info);
  const client=new EventEmitter();
  const info=describe({action:'read'},2,'https://www.google.com');
  assert.match(info.detail,/Tab 2 · https:\/\/www.google.com/);
  assert.match(info.title,/Read/);
  const first=queue.ask(info,client);
  const id=shown.id;
  const second=queue.ask({images:['left','right']},client);
  assert.equal(queue.finish('stale',true),false);
  assert.equal(queue.finish(id,true),true);
  assert.equal(await first,true);
  assert.equal(queue.finish(id,true),false);
  queue.finish(shown.id,true,1);
  assert.deepEqual(await second,{choice:1});
  const invalid=queue.ask({images:['single']},client);
  queue.finish(shown.id,true,2);
  assert.equal(await invalid,false);
  const disconnected=queue.ask(info,client);
  client.emit('close');
  assert.equal(await disconnected,false);
  assert.equal(shown,null);
  const cancelled=queue.ask(info,client);
  queue.clear();
  assert.equal(await cancelled,false);
});

import fs from 'node:fs';
import vm from 'node:vm';
test('caption remains across idle time and is replaced on new content',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const code=html.slice(html.indexOf('function setTranscript(t)'),html.indexOf('function stopMic()'));
  const box={textContent:'',scrollTop:0,clientHeight:30,scrollHeight:30};
  const ctx=vm.createContext({$:()=>box});
  vm.runInContext(code,ctx);
  ctx.setTranscript('Long sentence. '.repeat(150));
  assert.equal(box.textContent.length,2250);
  assert.doesNotMatch(code,/setTimeout/);
  ctx.setTranscript('Another answer');
  assert.equal(box.textContent,'Another answer');
});
