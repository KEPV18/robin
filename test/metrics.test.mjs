import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cachedMetrics} from '../lib/metrics.mjs';

test('metrics cache coalesces concurrent polls, reuses fresh samples and recovers from errors',async()=>{
  let calls=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  const sample=async()=>{calls++;await gate;return {sampledAt:calls,cpuPct:12};};
  const read=cachedMetrics(sample,40);
  const a=read(),b=read();
  release();
  const [first,second]=await Promise.all([a,b]);
  assert.equal(calls,1);
  assert.equal(first,second);
  assert.equal(await read(),first);
  assert.equal(calls,1);
  await new Promise(resolve=>setTimeout(resolve,55));
  const refreshed=await read();
  assert.equal(calls,2);
  assert.notEqual(refreshed,first);
  let failures=0;
  const flaky=cachedMetrics(async()=>{failures++;if(failures===1)throw new Error('sensor');return {sampledAt:7};},1000);
  await assert.rejects(flaky(),/sensor/);
  assert.deepEqual(await flaky(),{sampledAt:7});
  assert.equal(failures,2);
});
