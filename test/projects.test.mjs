import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import projects from '../lib/projects.cjs';

function setup(t) {
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'project-test-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  let time=1000;
  const book=new projects.ProjectBook(folder,()=>time);
  const add=card=>book.change({action:'save',revision:book.view().revision,card}).cards[0];
  return {folder,book,add,advance:ms=>{time+=ms;}};
}

test('project books protect private neighbours and cite shared evidence without cross-project leakage', t=>{
  const {book,add,folder}=setup(t);
  const project=add({kind:'project',name:'Café North',aliases:['الشَّمال'],share:true});
  const person=add({kind:'person',name:'Laila',links:[project.id]});
  const task=add({kind:'task',name:'Approve launch',links:[project.id,person.id],state:'blocked',due:'2027-01-05',share:true});
  add({kind:'decision',name:'Ship the blue box',links:[project.id],source:'Minutes, 5 May',share:true});
  add({kind:'note',name:'North market',detail:'Other client',share:true});
  assert.equal(book.view().cards.length,5);
  const found=book.context('What is happening with Cafe North?');
  assert.deepEqual(found.map(c=>c.name),['Café North','Ship the blue box','Approve launch']);
  assert.ok(!JSON.stringify(found).includes('Laila'));
  assert.equal(found[1].source,'Minutes, 5 May');
  assert.equal(book.context('الشمال').length,3);
  assert.deepEqual(book.context('Show all projects'),[]);
  const report=book.report(project.id,[{title:'Review Café North release',proof:['file ✓']},{title:'Review other release'}]);
  assert.equal(report.open[0].id,task.id);
  assert.equal(report.evidence.length,1);
  assert.equal(report.blocked,1);
  assert.equal(projects.rank(book.view().cards,'Laila').length,3);
  assert.equal(new projects.ProjectBook(folder).view().cards.length,5);
  if(process.platform==='win32')assert.ok(!fs.readFileSync(book.file,'utf8').includes('Laila'));
});

test('forget removes all inbound links, undo expires and stale editors cannot overwrite',t=>{
  const {book,add,advance,folder}=setup(t);
  const a=add({kind:'project',name:'Sample'}),b=add({kind:'file',name:'Deck',links:[a.id]});
  const deleted=book.change({action:'forget',id:a.id,revision:2});
  assert.deepEqual(deleted.cards[0].links,[]);
  assert.equal(new projects.ProjectBook(folder).view().undo,false);
  assert.throws(()=>book.change({action:'forget',revision:2,id:b.id}),/changed/);
  book.change({action:'undo',revision:3});
  assert.equal(book.report(b.id).related[0].id,a.id);
  advance(600);
  book.change({action:'forget',id:a.id,revision:4});
  advance(300001);
  assert.throws(()=>book.change({action:'undo',revision:5}));
  assert.ok(!JSON.stringify(book.view()).includes('Sample'));
});

test('records reject secrets, bad dates, ambiguous names, invalid references and corrupted profiles',t=>{
  const {book,add}=setup(t);
  add({kind:'project',name:'Launch'});
  for(const card of [{kind:'secret',name:'X'},{kind:'project',name:'launch'},{kind:'task',name:'X',due:'2027-02-30'},
    {kind:'person',name:'X',links:['?']},{kind:'note',name:'X',detail:'password=unsafe'}]){
    assert.throws(()=>add(card));
  }
  fs.writeFileSync(book.file,'{');
  assert.throws(()=>book.view());
  assert.equal(fs.readFileSync(book.file,'utf8'),'{');
});

test('simultaneous first memory writes survive reload and the snapshot includes summaries',async t=>{
  const {folder}=setup(t);
  const original=process.env.ROBIN_DATA;
  process.env.ROBIN_DATA=folder;
  t.after(()=>{if(original)process.env.ROBIN_DATA=original;else delete process.env.ROBIN_DATA;});
  const m=await import('../lib/memory.mjs?test=concurrent');
  await Promise.all(Array.from({length:20},(_,n)=>m.remember('Review '+n)));
  await m.recordJob({title:'Review',status:'done',answer:'Checks passed'});
  const reload=await import('../lib/memory.mjs?test=after');
  const snapshot=await reload.memorySnapshot();
  assert.equal(snapshot.facts.length,20);
  assert.equal(snapshot.jobs[0].answer,'Checks passed');
});
