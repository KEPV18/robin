import test from 'node:test';
import assert from 'node:assert/strict';
import {Review} from '../desktop/electron/review.cjs';

const route={provider:'custom',model:'fixture',base:'https://example.org',key:'private-key',available:true};
const input={objective:'Compare two periods',roles:['operations','finance'],provider:'custom',model:'fixture',sources:['Jan 10','Feb 15']};

test('reviews use a fixed approved route and pass no account, file or private memory data',async()=>{
  let approved=false,ran=0,events=[];
  let settings={...route};
  const service=new Review({settings:async()=>settings,journal:{record:(...args)=>events.push(args)},
    locked:()=>false,confirm:async info=>{assert.ok(!JSON.stringify(info).includes(route.key));return approved;},
    run:async args=>{
      ran++;
      assert.deepEqual(Object.keys(args).sort(),['objective','roles','route','sources']);
      return {reviews:{finance:'Five more'},summary:'Check',missing:['operations'],complete:false};
    }});
  assert.ok(!JSON.stringify(await service.ui('status')).includes(route.key));
  assert.ok((await service.ui('start',input)).cancelled);
  await assert.rejects(service.ui('start',{...input,roles:['constructor']}));
  await assert.rejects(service.ui('start',{...input,model:'wrong'}));
  assert.equal(ran,0);
  approved=true;
  const value=await service.ui('start',{...input,extra:'unrelated'});
  assert.deepEqual(value.missing,['operations']);
  assert.equal(events.at(-1)[2],'incomplete');
  assert.equal(JSON.stringify(events).includes('Jan 10'),false);
  assert.equal(ran,1);
  service.confirm=async()=>{settings={...route,key:'new'};return true;};
  await assert.rejects(service.ui('start',input),/access changed/);
  assert.equal(ran,1);
});

test('locking or cancelling a specialist review stops publication of late results',async()=>{
  let finish;
  const running=new Promise(resolve=>{finish=resolve;});
  const service=new Review({settings:async()=>route,journal:{record:()=>{}},locked:()=>false,
    confirm:async()=>true,run:()=>running});
  const pending=service.ui('start',input);
  await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(service.ui('start',input),/already/);
  await service.ui('cancel');
  finish({reviews:{},complete:true});
  await assert.rejects(pending,/cancelled/);
});
