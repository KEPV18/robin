import {test} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {archive,monitor,morning} from '../desktop/electron/activity.cjs';
import '../public/assistant.js';
const {greeting,requestKind,followup,checklist}=globalThis.robinAssistant;
test('requested task references and links get appropriate input forms',()=>{
  assert.equal(requestKind('راجعي حالة التاسكات'),'tasks');
  assert.equal(requestKind('شوفي اللينك'),'link');
  assert.equal(requestKind('Check the status of my tasks'),'tasks');
  assert.equal(requestKind('Review task QA-101'),null);
  assert.equal(requestKind('Open https://example.org'),null);
  assert.equal(greeting('Good morning, Robin!'),true);
  assert.equal(greeting('صباح الخير'),true);
  assert.equal(greeting('Schedule a good morning note'),false);
  assert.throws(()=>followup('link','review','file:///test'));
  assert.throws(()=>followup('link','review','https://user:pass@example.org'));
  assert.equal(followup('link','review','https://example.org').url,'https://example.org/');
  assert.match(followup('tasks','check','QA-001, QA-002').request,/QA-001/);
});
test('checklist distinguishes tools, waiting, missing results and final answers',()=>{
  let rows=checklist('begin');
  for(const [event,data] of [['tool_start',{name:'terminal',id:'t'}],['permission'],['decision',{approved:true}],['answer'],['done']])
    rows=checklist(event,data,rows);
  assert.equal(rows.find(x=>x.id==='t').state,'unconfirmed');
  assert.equal(rows.at(-1).state,'done');
  assert.equal(checklist('error',{},checklist('begin')).at(-1).state,'error');
});
test('local reports and read-only mail are deduplicated and morning data uses calendar boundaries',async t=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'robin-notify-'));
  t.after(()=>fs.rmSync(profile,{recursive:true,force:true}));
  const folder=path.join(profile,'cron/output/test-job');
  fs.mkdirSync(folder,{recursive:true});
  fs.mkdirSync(path.join(profile,'connections'));
  fs.writeFileSync(path.join(profile,'connections/gmail_alerts.json'),'{}');
  const report=path.join(folder,'2025-03-09_12-30-00.md');
  fs.writeFileSync(report,'# Cron Job: Status\n## Prompt\nprivate\n## Response\n\nAll clear.');
  assert.equal(archive('## Prompt\ntext\n## Response\n\n[SILENT]'),null);
  const yesterday=new Date(2025,2,9,12,30);
  fs.utimesSync(report,yesterday,yesterday);
  const today=new Date(2025,2,10,6);
  fs.writeFileSync(path.join(profile,'jobs.json'),JSON.stringify([{createdAt:+yesterday,title:'old'},{createdAt:+today,title:'new'}]));
  const facts=morning(profile,profile,today);
  assert.deepEqual(facts.recentTasks.map(x=>x.request),['old']);
  assert.equal(facts.reports[0].result,'All clear.');
  const notices=[];
  const run=()=>monitor(profile,async()=>({messages:[{id:'1',title:'Mail'}]}),type=>notices.push(type));
  const m=run();
  await m.poll();await run().poll();
  assert.deepEqual(notices,['schedule','mail']);
  assert.equal(m.snapshot().unread,2);
  assert.equal(m.read().unread,0);
  assert.equal(fs.statSync(path.join(profile,'activity-state.json')).mode&0o777,0o600);
});
test('local timers require explicit commands and bounded durations',()=>{
  const {duration}=globalThis.robinAssistant;
  assert.equal(duration('Set a timer for 3 minutes.'),180);
  assert.equal(duration('شغلي مؤقت لمدة ٥ دقايق'),300);
  assert.equal(duration('timer 1 hour'),3600);
  for(const text of ['timer 30 hours','10 seconds','timer 0 minutes','timer 4 minutes then delete']) assert.equal(duration(text),null);
});
test('Google setup phrases open account settings, not a search or a consent grant',()=>{
  const {googleSetup}=globalThis.robinAssistant;
  for(const text of ['Connect my Google account','اربطي حساب جوجل','وصلي حسابي بجوجل','ازاي اوصلك بجوجل اكونت','Give Robin access to my Google account','Open Google settings']) assert.ok(googleSetup(text),text);
  for(const text of ['Open Google','افتح جوجل','Disconnect Google','Search Google for news','Check my Gmail','افصلي جوجل']) assert.ok(!googleSetup(text),text);
});
