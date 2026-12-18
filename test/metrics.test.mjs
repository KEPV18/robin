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

test('heat is announced once, then only when it climbs or lasts',async()=>{
  const {heatWatch}=(await import('../desktop/electron/heat.cjs')).default;
  const said=[];
  const watch=heatWatch(m=>said.push(m.text));
  const at=(gpu,now,cpu=60)=>watch({gpu:{temp:gpu},cpuTemp:cpu,thermalLimit:{gpu:82,cpu:85}},'brave',now);
  at(95,0);assert.equal(said.length,0);
  at(95,1000);assert.match(said[0],/GPU 1 is at 95 degrees, Boss\. brave/);
  at(95,2000);at(96,3000);assert.equal(said.length,1);
  at(95,700000);assert.equal(said.length,2);
  at(60,710000);at(84,720000);at(84,730000);assert.equal(said.length,3);
  at(null,740000,90);at(null,750000,90);assert.equal(said.length,3);
  at(null,760000,96);at(null,770000,96);assert.match(said[3],/processor is at 96/);
});
