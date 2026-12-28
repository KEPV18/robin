import test from 'node:test';
import assert from 'node:assert/strict';
import {recordResult,receipt,toolResult,canResume} from '../lib/verification.mjs';

test('tool results honour exit codes, denials, failed verification and missing tools',()=>{
  for (const result of [{exitCode:9},{error:true},{result:'{"status":"partial"}'},{result:'{"verified":false}'},
    {result:'{"success":false}'},{result:'{"error":"denied"}'},{result:'Permission denied'},{result:'فشل'}]) {
    assert.equal(toolResult(result).error,true);
  }
  assert.equal(toolResult({result:'No error: normal text'}).error,false);
  const steps=[];
  recordResult(steps,{id:'1',name:'robin_workspace',result:'{"verified":true}'});
  assert.equal(receipt({steps}).state,'verified');
  assert.equal(receipt({steps,denied:true}).state,'declined');
  assert.equal(receipt({steps,helpers:new Set(['research'])}).state,'incomplete');
});

test('failed writes and unrelated reads cannot be hidden by another successful tool call',()=>{
  for (const [name,a,b] of [['terminal','run','run'],['read_file','a','b'],['web_search','test…','test…']]) {
    const steps=[{id:1,name,input:a,status:'running'},{id:2,name,input:b,status:'running'}];
    recordResult(steps,{id:1,error:true});
    recordResult(steps,{id:2,result:'ok'});
    assert.equal(receipt({steps}).state,'incomplete');
    assert.equal(steps[0].status,'failed');
  }
  assert.ok(canResume({status:'running',steps:[{name:'read_file'}]}));
  assert.equal(canResume({status:'running',steps:[{name:'read_file'}],resume:{dispatched:true}}),false);
  assert.equal(canResume({status:'waiting',steps:[]}),false);
});
