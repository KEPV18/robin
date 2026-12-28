import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import api from '../desktop/electron/agenda.cjs';
const {Agenda,brief,quiet,day}=api;
const start=new Date(2027,1,10,9,30);

function fixture(t){
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'robin-brief-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const messages=[],notes=[],calls=[];
  let now=start.getTime(),locked=false;
  const args={data,clock:()=>now,locked:()=>locked,notify:(...args)=>messages.push(args),
    journal:{record:(...args)=>notes.push(args)},metrics:async()=>({memPct:42,diskPct:91}),
    activity:()=>({feeds:{calendar:true},items:[]}),account:async req=>{calls.push(req);return {items:[]};},morning:()=>({})};
  const agenda=new Agenda(args);
  return {args,data,agenda,messages,notes,calls,advance:minutes=>{now+=minutes*60000;},lock:value=>{locked=value;}};
}

test('brief ranks real previews, offers unsent drafts and drops messages after revocation',()=>{
  const old=start.getTime()-2*86400000;
  const messages=[{id:'one',type:'mail',at:old,title:'Please confirm today',sender:'Laila'},
    {id:'two',type:'gmail',at:old,title:'Please confirm',sender:'no-reply@example.org'},
    {id:'three',type:'mail',at:old,read:true,title:'Action required'}];
  const data={activity:{items:messages,feeds:{gmail:true}},calendar:[{title:'Review',body:'2 PM'}],today:start};
  const report=brief(data);
  assert.equal(report.priority.length,1);
  assert.equal(report.events.length,1);
  assert.ok(report.priority[0].old && report.priority[0].draft);
  assert.doesNotMatch(report.line,/Laila|confirm|Review/);
  data.activity.feeds.gmail=false;
  assert.equal(brief(data).priority.length,0);
});
test('local checks are opt-in, quiet across midnight, paused on lock and deduplicated after restart',async t=>{
  const {agenda,messages,calls,advance,lock,args}=fixture(t);
  const prefs=agenda.add({type:'device',threshold:90,interval:15});
  assert.equal((await agenda.tick()).skipped,true);
  assert.equal(calls.length,0);
  assert.ok(quiet(new Date(2027,0,1,23,15),prefs)&&quiet(new Date(2027,0,2,5,1),prefs));
  assert.throws(()=>agenda.configure({time:'27:00'}));
  agenda.configure({enabled:true,daily:true});
  lock(true);await agenda.tick();assert.equal(messages.length,0);
  lock(false);await agenda.tick();
  assert.equal(calls.length,1);
  assert.equal(calls[0].action,'notificationFeed');
  assert.equal(calls[0].today,true);
  assert.equal(messages.length,2);
  advance(16);
  const again=new Agenda(args);
  await again.tick();
  assert.equal(messages.length,2);
  assert.equal(calls.length,1);
  advance(1440);
  await again.tick();
  assert.equal(messages.length,3);
  assert.equal(calls.length,2);
});
test('only due, blocked and incomplete project tasks are flagged and the owner can revoke a watch in flight',async t=>{
  const {agenda,messages}=fixture(t);
  const [project]=agenda.book.change({revision:0,action:'save',card:{kind:'project',name:'Private work'}}).cards;
  agenda.book.change({revision:1,action:'save',card:{kind:'task',name:'Review',links:[project.id],due:day(start),state:'blocked'}});
  agenda.add({type:'project',project:project.id});
  agenda.configure({enabled:true});
  await agenda.tick();
  assert.equal(messages.length,1);
  assert.doesNotMatch(JSON.stringify(messages),/Private work|Review/);
  assert.match(agenda.view().watches[0].body,/1 blocked/);
  assert.equal((await agenda.summary()).tasks.length,1);
  let finish;
  agenda.metrics=()=>new Promise(resolve=>{finish=resolve;});
  const w=agenda.add({type:'device',threshold:70}).watches[0];
  const pending=agenda.tick();
  assert.equal((await agenda.tick()).skipped,true);
  agenda.modify(w.id,true);
  finish({memPct:91,diskPct:89});
  await pending;
  assert.equal(messages.length,1);
  assert.equal(agenda.view().watches.length,1);
});
test('spreadsheet alerts use verified deltas, skip unchanged values and back off failed reads',async t=>{
  const {agenda,advance,messages}=fixture(t);
  const root=randomUUID(), ref='c'.repeat(64);
  let fail=false;
  agenda.library={config:()=>[{id:root}],read:async action=>{
    assert.equal(action,'watch');
    if(fail)throw Error('read failed');
    return {rows:[4,5],name:'week',sheet:'Sheet 1',old:'100',new:'121',difference:'21',percent:'21'};
  }};
  agenda.add({type:'column',root,ref,threshold:15,column:'Revenue',interval:15});
  agenda.configure({enabled:true});
  await agenda.tick();
  assert.equal(messages.length,1);
  advance(16);await agenda.tick();
  assert.equal(messages.length,1);
  fail=true;advance(16);await agenda.tick();
  const [w]=agenda.view().watches;
  assert.equal(w.next-w.checked,300000);
  assert.equal(w.verified,false);
  advance(6);await agenda.tick();
  advance(11);await agenda.tick();
  assert.equal(messages.length,2);
  agenda.dropRoot(root);
  assert.equal(agenda.view().watches.length,0);
});
