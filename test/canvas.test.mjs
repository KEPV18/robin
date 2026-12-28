import test from 'node:test';
import { privateDirectory, assertPrivate } from './private-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const hasSqlite=process.getBuiltinModule?.('node:sqlite');
const sqlite=hasSqlite?test:test.skip;
function setup(t){
  const {Canvas}=require('../desktop/electron/canvas.cjs');
  const dir=privateDirectory('robin-test-');
  const file=path.join(dir,'board.sqlite');
  let store=new Canvas(file);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true});});
  const restart=()=>{store.db.close();store=new Canvas(file);return store;};
  return {file,store,restart};
}
sqlite('live reference task, immutable positions, failed HTTP, search, pins, WAV, retry and recovery',t=>{
  const {file,store:b,restart}=setup(t);
  const send=(event,data,at)=>b.ingest({session:'s',run:'a',event,data,at},event==='question'?Buffer.alloc(64):null);
  send('question',{text:'Read these documents',voice:true},100);
  send('begin',{},101);
  let at=110;
  for(const [i,name] of ['search_files','read_file','read_file','read_file','build_payload','http_request'].entries()){
    const id='t'+i;
    send('tool_start',{id,name,args:{preview:'file '+i}},at++);
    const running=b.get('a/step/'+id);
    assert.equal(running.status,'running');
    if(i===5){
      send('approval_required',{},at++);
      assert.equal(b.get(running.id).status,'waiting');
      send('approval_resolved',{approved:true},at++);
    }
    send('tool_result',{id,name,result:i?'line1\nline2\nline3\nline4\nline5':'library search',count:3,exitCode:i===5?1:0},at++);
    const closed=b.get(running.id);
    assert.equal(closed.col,running.col);assert.equal(closed.row,running.row);
    assert.equal(closed.status,i===5?'failed':'done');
  }
  for(let i=99;i>=0;i--)send('log',{text:'entry '+i},200+i);
  send('answer',{text:'Review the failed request.'},310);
  assert.deepEqual(send('done',{},320),{done:7,failed:1});
  send('job_end',{},330);
  send('tool_result',{id:'t5',name:'http_request',exitCode:0},340);
  b.action('pin',{id:'a'});
  const snapshot=b.snapshot('s');
  assert.equal(snapshot.cards.length,8);
  assert.equal(snapshot.cards.filter(c=>c.type==='document').length,4);
  assert.ok(snapshot.cards.every(c=>c.type&&c.status&&c.source&&c.created_at&&c.updated_at));
  assert.equal(snapshot.cards.filter(c=>c.status==='failed').length,1);
  assert.equal(snapshot.edges.length,7);
  const lines=b.detail('a/log').data.lines.filter(x=>x.line.startsWith('entry'));
  assert.equal(lines.length,100);assert.equal(lines[0].line,'entry 0');
  assertPrivate(file);
  assert.equal(Buffer.from(b.action('audio',{id:'a'}),'base64').toString('ascii',0,4),'RIFF');
  const next=restart();
  assert.deepEqual(next.snapshot('s'),snapshot);
  next.ingest({run:'retry',session:'s',event:'question',data:{text:'Try again'},parent:'a/step/t5'});
  const after=next.snapshot('s');
  assert.equal(after.cards.length,snapshot.cards.length+1);
  assert.deepEqual(after.cards.slice(0,-1),snapshot.cards);
  assert.equal(after.edges.at(-1).kind,'retry');
  assert.ok(next.snapshot('other','library').index.some(c=>c.id==='a/step/t0'));
  assert.ok(next.snapshot('other').index.some(c=>c.pinned));
  const reopened=restart();
  assert.equal(reopened.get('retry').status,'failed');
  reopened.action('delete',{id:'s'});assert.equal(reopened.snapshot('s').cards.length,0);
  assert.equal(reopened.db.prepare('select count(*) n from event').get().n,0);
});
sqlite('late starts, redaction, cancellation and missing completion never imply success',t=>{
  const {store:b}=setup(t);
  for(const run of ['cancel','end']){
    const send=(event,data,at)=>b.ingest({session:'s',run,event,data,at});
    send('question',{text:'check'},1);
    send('tool_result',{id:'a',name:'terminal',result:'access_token=PRIVATE'},100);
    send('tool_start',{id:'a',name:'terminal',args:{command:'task'}},10);
    send('tool_start',{id:'b',name:'terminal'},101);
    send(run==='cancel'?'done':'job_end',{aborted:run==='cancel'},110);
    assert.equal(b.get(run+'/step/a').created_at,10);
    assert.equal(b.get(run+'/step/a').data.duration,90);
    assert.equal(b.get(run+'/step/b').status,'failed');
    assert.equal(b.get(run).status,'failed');
    assert.doesNotMatch(JSON.stringify(b.snapshot('s')),/PRIVATE/);
  }
});

test('original launch sequence finishes, skips and honors reduced motion',()=>{
  let frame,removed=0,reduce=false,draws=0;
  const noop=()=>{};
  const ctx=new Proxy({createLinearGradient:()=>({addColorStop:noop}),createRadialGradient:()=>({addColorStop:noop}),fillText:()=>draws++},{get:(o,k)=>o[k]||noop});
  const canvas={style:{},getContext:()=>ctx,setAttribute:noop,remove(){removed++;}};
  const env={innerWidth:1400,innerHeight:900,devicePixelRatio:1,matchMedia:()=>({matches:reduce}),performance:{now:()=>0},
    document:{body:{append:noop},createElement:()=>canvas},window:{addEventListener:noop},
    requestAnimationFrame:f=>{frame=f;return 1;},cancelAnimationFrame:noop};
  vm.runInNewContext(fs.readFileSync('public/intro.js','utf8'),env);
  const intro=env.window.robinIntro;
  intro.start(noop);
  for(const n of [300,1200,1780,2400,3150]){frame(n);assert.equal(removed,0);}
  frame(3700);assert.equal(removed,1);assert.ok(draws);
  intro.start(noop);intro.stop();assert.equal(removed,2);
  reduce=true;intro.start(noop);intro.stop();assert.equal(removed,2);
});

let JSDOM;
try{({JSDOM}=require(require.resolve('jsdom',{paths:[path.resolve('runtime/engine'),process.env.ROBIN_TEST_DOM||'.']})));}catch{}
test('canvas DOM, moment, audio attachment, rerun review and steady scroll',{skip:!JSDOM||!hasSqlite},async t=>{
  const {store:b}=setup(t);
  const {window:w}=new JSDOM('<button id="micToggle">Mic</button>',{runScripts:'outside-only',url:'http://localhost',pretendToBeVisual:true});
  t.after(()=>w.close());
  let next;
  w.robinDesktop={canvas:async(kind,m)=>kind==='event'?b.ingest(m,m.saveClip?Buffer.alloc(20):null):b.action(kind,m)};
  w.robinBridge={rerun:(text,id)=>{next={text,id};return true;}};
  w.eval(fs.readFileSync('public/canvas.js','utf8'));
  const el=q=>w.document.querySelector(q);
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  const api=w.robinCanvas;api.session('a');
  el('#boardLaunch').click();
  const start=performance.now();
  const task=api.start('a','Review my notes',true,{});
  await task.emit('begin');
  await task.emit('tool_start',{name:'terminal',id:'tool'});
  while(!el('#boardPlane article')&&performance.now()-start<300)await wait(5);
  assert.ok(el('#boardPlane article'));
  t.diagnostic('First DOM card '+Math.round(performance.now()-start)+' ms');
  const tile=el('#boardPlane article:last-child'),view=el('#boardView');
  const pos=tile.style.cssText;view.scrollLeft=37;view.scrollTop=45;
  for(let i=0;i<100;i++){
    await task.emit('log',{text:'line '+i});
    if(process.env.ROBIN_TEST_CADENCE)await wait(100);
  }
  await task.emit('tool_result',{id:'tool',name:'terminal',error:true});
  await task.emit('done');await wait(65);
  assert.equal(el('#boardPlane [data-status=failed]'),tile);
  assert.equal(tile.style.cssText,pos);assert.equal(view.scrollTop,45);assert.equal(view.scrollLeft,37);
  assert.match(el('#boardLogs pre').textContent,/line 99/);
  tile.querySelector('button:last-child').click();assert.ok(!el('#boardDetail').hidden);assert.ok(!next);
  el('#boardDetail button:last-child').click();assert.match(next.text,/terminal/);
  await wait(40);
  el('#boardZoom button').click();await wait(40);
  assert.ok(el('#boardPlane button').textContent.includes('Moment'));
  el('#boardPlane button').click();await wait(40);
  el('#boardPlane article button').click();await wait(40);
  assert.match(el('#boardDetail audio').src,/^data:audio\/wav/);
});

test('spoken quota notice uses provider hints, with an explicit unknown time',()=>{
  const ctx={};vm.runInNewContext(fs.readFileSync('public/quota.js','utf8'),ctx);
  assert.match(ctx.robinQuota('HTTP 429: The usage limit has been reached'),/no retry time/);
  assert.match(ctx.robinQuota('HTTP 429 retry after 120 seconds'),/2 minutes/);
  assert.match(ctx.robinQuota('HTTP 429',95000,false,5000),/2 دقيقة/);
  assert.equal(ctx.robinQuota('HTTP 401 unauthorized'),'');
});
