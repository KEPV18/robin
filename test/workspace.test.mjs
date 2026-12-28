import {test} from 'node:test';
import { privateDirectory, assertPrivate } from './private-fixture.mjs';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import workspace from '../desktop/electron/workspace.cjs';
const {BRIEF,destination,bounds,navigation,Permissions,describe,statusBoard,permissionKey}=workspace;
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
test('a stuck mail tracker may only lead to its own site',()=>{
  const link=to=>'https://ct.example.com/?rdd='+encodeURIComponent(to);
  assert.equal(destination(link('https://jobs.example.com/a?b=1')),'https://jobs.example.com/a?b=1');
  for(const to of ['https://evil.test/','http://jobs.example.com/','https://u:p@jobs.example.com/','nope'])assert.equal(destination(link(to)),null);
});
test('a site takes the right side and leaves Robin visible on the left',()=>{
  for(const [w,h] of [[880,600],[1440,900],[1920,1080]]){
    const panel=bounds(w,h);
    assert.ok(panel.x>=w*.46 && panel.x+panel.width<w && panel.y>=94 && panel.y+panel.height<h);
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
  const multiple=queue.ask({images:['left','right','third'],labels:['eDP-1 · left','HDMI-A-1 · right','Third']},client);
  queue.finish(shown.id,true,[2,0,2,9]);
  assert.deepEqual(await multiple,{choices:[2,0]});
  const none=queue.ask({images:['left','right'],labels:['left','right']},client);
  queue.finish(shown.id,true,[]);
  assert.equal(await none,false);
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

import os from 'node:os';
import path from 'node:path';
test('desktop rules are scoped, reversible and private across restarts', async t=>{
  const dir=privateDirectory('robin-access-');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {AccessRules,permissionKey}=workspace;
  const rules=new AccessRules(dir);
  const client=new EventEmitter();
  let shown;
  const requests=new Permissions(info=>shown=info,rules);
  const req={action:'google',target:'calendar',method:'events.list',params:'{"q":"private example"}'};
  const key=permissionKey(req);
  const ask=()=>requests.ask(describe(req),client,key);
  const once=ask();
  assert.equal(shown.remember,key);
  requests.finish(shown.id,true);
  assert.equal(await once,true);
  assert.equal(rules.allows(key),false);
  const deny=ask();
  requests.finish(shown.id,false,0,true);
  assert.equal(await deny,false);
  assert.equal(rules.allows(key),false);
  const always=ask();
  requests.finish(shown.id,true,0,true);
  assert.equal(await always,true);
  assert.equal(await ask(),true);
  assert.equal(shown,null);
  const restored=new AccessRules(dir);
  assert.equal(restored.allows(permissionKey({...req,params:'{}'})),true);
  for(const method of ['events.delete','events.insert','events.update'])
    assert.equal(restored.allows(permissionKey({...req,method})),false);
  assert.equal(restored.allows(permissionKey({...req,target:'gmail'})),false);
  assertPrivate(restored.path);
  assert.doesNotMatch(fs.readFileSync(restored.path,'utf8'),/private example/);
  restored.save('ask',restored.rules);
  assert.equal(restored.allows(key),false);
  restored.save('all',restored.rules);
  assert.equal(new AccessRules(dir).allows('Device · system status'),true);
  const all=new Permissions(info=>shown=info,restored);
  const preview=all.ask({images:['screen']},client,'Screen · prepare local preview');
  assert.equal(shown.remember,null);
  all.finish(shown.id,false);
  assert.equal(await preview,false);
  // With the window closed, an allowed read still runs; a question is refused at once and marked for the caller.
  all.canShow=()=>false;
  const hidden={...client,once(){},removeListener(){}};
  assert.equal(await all.ask({title:'Read your Gmail?',detail:'inbox'},hidden,'Google · gmail · mail.read'),true);
  assert.equal(hidden.unseen,undefined);
  assert.equal(await all.ask({images:['screen']},hidden,'Screen · prepare local preview'),false);
  assert.equal(hidden.unseen,true);
  // One that is not about the screen waits instead, and the owner is told. Silence is marked apart from a no.
  const told=[];all.call=i=>told.push(i.title);
  const later=Object.assign(new EventEmitter(),{destroyed:false}),waits=all.ask({title:'Move it?'},later);
  assert.deepEqual(told,['Move it?']);
  all.finish(shown.id,false);assert.equal(await waits,false);assert.equal(later.unanswered,undefined,'a no is a no');
  assert.equal(await all.ask({title:'Click it?'},later,null,BRIEF),false);assert.equal(later.unseen,true,'a screen action never waits unseen');
  delete all.call;delete all.canShow;
  const silent=Object.assign(new EventEmitter(),{destroyed:false});
  assert.equal(await all.ask({title:'Move it?'},silent,null,5),false);assert.equal(silent.unanswered,true,'silence is marked');
  restored.save('saved',restored.rules);
  assert.equal(restored.allows(key),true);
  restored.revoke(key);
  assert.equal(restored.allows(key),false);
  restored.remember(key);
  restored.disconnect(['drive','calendar']);
  assert.equal(new AccessRules(dir).allows(key),false);
  const site=permissionKey({action:'open',target:'https://example.com/a?private=1'});
  assert.equal(site,'Browser · open · https://example.com');
  assert.notEqual(permissionKey({action:'read'},'https://example.org'),permissionKey({action:'read'},'https://example.com'));
  assert.notEqual(permissionKey({action:'github',target:'/user/repos',method:'GET'}),permissionKey({action:'github',target:'/user/repos',method:'POST'}));
  fs.writeFileSync(restored.path,'invalid');
  assert.equal(new AccessRules(dir).mode,'ask');
});

test('Google Sheets viewer uses the exact secure origin, document ID and worksheet',()=>{
  const {sheetLink}=workspace;
  const key='sample-file-id';
  assert.deepEqual(sheetLink('https://docs.google.com/spreadsheets/d/'+key+'/edit?usp=sharing#gid=23'),{key,gid:'23'});
  assert.deepEqual(sheetLink('https://docs.google.com/spreadsheets/u/1/d/'+key+'/edit?gid=0'),{key,gid:'0'});
  for(const prefix of ['http://docs.google.com','https://docs.google.com.fake.test','https://user@docs.google.com'])
    assert.equal(sheetLink(prefix+'/spreadsheets/d/'+key+'/edit'),null);
});

test('a Gmail link opens the message itself on the connected account',()=>{
  const {gmailLink}=workspace;
  const id='1a27d320821a49f7';
  assert.equal(gmailLink('https://mail.google.com/mail/u/0/#inbox/'+id,'me@example.com'),'https://mail.google.com/mail/?authuser=me%40example.com#all/'+id);
  assert.equal(gmailLink('https://mail.google.com/mail/u/1/#inbox/'+id),'https://mail.google.com/mail/u/1/#all/'+id);
  assert.equal(gmailLink('https://mail.google.com'),'https://mail.google.com/mail/');
  for(const other of ['https://mail.google.com.evil.test/','http://mail.google.com/','https://workspace.google.com/gmail/','nope'])assert.equal(gmailLink(other),null);
});
test('status panels accept only plain, limited text',()=>{
  const board=statusBoard(JSON.stringify({title:'Tasks',groups:[
    {label:'Accepted',tone:'done',items:['a1',{name:'b2',note:'x'.repeat(200)},{note:'nameless'},null]},
    {label:'Odd',tone:'url(x)',items:Array(90).fill('n')},{items:['no label']}]}));
  assert.equal(board.groups.length,2);
  assert.deepEqual(board.groups[0].items.map(i=>i.name),['a1','b2']);
  assert.equal(board.groups[0].items[1].note.length,80);
  assert.equal(board.groups[1].tone,'neutral');
  assert.equal(board.groups[1].items.length,60);
  for(const bad of ['{','[]','{"groups":[]}',undefined])assert.equal(statusBoard(bad),null);
});
test('the same sheet or page is recognised however its link is written, so it is never opened twice',()=>{
  const {sheetLink,sameSheet,samePage}=workspace;
  const key='EXAMPLE0000000000000000000';
  const plain=sheetLink('https://docs.google.com/spreadsheets/d/'+key+'/edit');
  for(const other of [
    'https://docs.google.com/spreadsheets/d/'+key+'/edit?gid=343032525#gid=343032525',
    'https://docs.google.com/spreadsheets/u/1/d/'+key+'/edit?usp=sharing',
    'https://docs.google.com/spreadsheets/d/'+key+'/edit#gid=0'])
    assert.equal(sameSheet(sheetLink(other),plain),true,other);
  assert.equal(sameSheet(sheetLink('https://docs.google.com/spreadsheets/d/EXAMPLE0000000000000000001/edit'),plain),false);
  assert.equal(sameSheet(null,plain),false);
  assert.equal(samePage('https://www.example.com/news/','https://example.com/news'),true);
  assert.equal(samePage('https://example.com/news#top','https://example.com/news'),true);
  assert.equal(samePage('https://example.com/','https://example.com'),true);
  assert.equal(samePage('https://example.com/news?page=2','https://example.com/news'),false);
  assert.equal(samePage('https://example.com/a','https://example.com/b'),false);
  assert.equal(samePage('https://example.com/a','http://example.com/a'),false);
  assert.equal(samePage('not a url','https://example.com'),false);
});

test('multi-monitor screenshots keep their labels and screen control is never remembered',()=>{
  const info=describe({action:'control',method:'click',params:'{"x":120,"y":80}'},0,'');
  assert.match(info.title,/Control/);
  assert.match(info.detail,/click.*120/);
  assert.doesNotMatch(info.detail,/Tab /);
  assert.equal(permissionKey({action:'control',method:'click',target:''}),null);
  const screen=describe({action:'screen'},0,'');
  assert.match(screen.explanation,/Choose a screen/);
});
