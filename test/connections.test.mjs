import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Home,Microsoft,address,allowedEntity} from '../desktop/electron/connections.cjs';
import {Journal} from '../desktop/electron/journal.cjs';
import vault from '../lib/vault.cjs';

function profile(t){
  const data=mkdtempSync(path.join(os.tmpdir(),'robin-connected-'));
  t.after(()=>rmSync(data,{recursive:true,force:true,maxRetries:4}));
  const fixture={data,journal:new Journal(data),permissions:{ask:async()=>false},locked:()=>false,
    confirm:async()=>false,wait:async()=>{}};
  return fixture;
}

test('device credentials can only be sent to an explicit server origin, never a redirect or arbitrary path',async t=>{
  for(const input of ['http://home.local','https://u:p@host','https://ha.local/api/states',
    'file:///etc/hosts','https://home.local?token=foo','http://127.0.0.1.example.org','http://[::2]'])
    assert.throws(()=>address(input));
  assert.equal(address('https://ha.local/'),'https://ha.local');
  for(const id of ['lock.door','switch.office/../../','update.firmware','light.0?','alarm_control_panel.guard',['light.test']])
    assert.equal(allowedEntity(id),false);
  const config=profile(t);
  let redirected=false;
  const server=createServer((request,response)=>{
    if(request.url==='/api/'){response.writeHead(302,{Location:'/redirect'});response.end();}
    else{redirected=true;response.end('{}');}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const home=new Home(config);
  await assert.rejects(home.connect({base:'http://127.0.0.1:'+server.address().port,token:'x'.repeat(25)}),/Cannot reach/);
  assert.equal(redirected,false);
  assert.equal(home.status().connected,false);
});

async function house(t){
  const fixture=profile(t);
  const state={entity_id:'light.study',state:'off',attributes:{friendly_name:'Study'},last_changed:'0'};
  const data={state,posts:0,allow:false,deliver:true,locked:false};
  const token='fake-private-home-token';
  const base='https://local.example';
  const request=async(url,opts)=>{
    assert.equal(opts.headers.Authorization,'Bearer '+token);
    assert.equal(opts.redirect,'error');
    const route=url.slice(base.length);
    if(route==='/api/')return Response.json({message:'API running.'});
    if(route==='/api/states')return Response.json([state,{entity_id:'lock.front',state:'locked'}]);
    if(route==='/api/states/light.study')return Response.json(state);
    assert.match(route,/^\/api\/services\/light\/turn_(on|off)$/);
    assert.equal(opts.method,'POST');
    assert.deepEqual(JSON.parse(opts.body),{entity_id:state.entity_id});
    data.posts++;
    if(data.deliver){
      state.state=route.endsWith('_on')?'on':'off';
      state.last_changed=String(Number(state.last_changed)+1);
    }
    // Server may have applied an action, then lost the connection.
    throw Error('connection dropped');
  };
  const home=new Home({...fixture,request,confirm:async()=>data.allow,locked:()=>data.locked});
  const status=await home.connect({base,token});
  assert.equal(status.connected,true);
  assert.equal(JSON.stringify(status).includes(token),false);
  if(process.platform==='win32')assert.equal(readFileSync(home.file,'utf8').includes(token),false);
  assert.equal((await home.entities()).length,1);
  await assert.rejects(home.set(state.entity_id,'on'),/access/);
  await assert.rejects(home.grant(['lock.front']),/compatible/);
  await assert.rejects(home.grant(['light.other']),/Unknown/);
  await home.grant([state.entity_id]);
  return {home,data,id:state.entity_id,journal:fixture.journal};
}

test('home changes require confirmation, verify after a lost reply, and undo only unchanged devices',async t=>{
  const {home,data,id,journal}=await house(t);
  assert.ok((await home.set(id,'on')).cancelled);
  assert.equal(data.posts,0);
  data.allow=true;
  assert.ok((await home.set(id,'on')).verified);
  assert.ok((await home.set(id,'on')).unchanged);
  assert.equal(data.posts,1);
  let latest=journal.view()[0];
  assert.ok(latest.undo);
  assert.equal(latest.restore,undefined);
  assert.ok((await journal.undo(latest.id)).undone);
  assert.equal(data.state.state,'off');
  assert.equal(data.posts,2);
  await assert.rejects(journal.undo(latest.id));
  await home.set(id,'on');
  latest=journal.view()[0];
  data.state.last_changed='external';
  await assert.rejects(journal.undo(latest.id),/changed/);
  assert.equal(data.posts,3);
  data.deliver=false;
  await assert.rejects(home.set(id,'off'),/could not be verified/);
  assert.equal(data.posts,4);
  assert.equal(journal.view()[0].status,'unverified');
  assert.equal(journal.view()[0].undo,false);
  assert.equal(JSON.stringify(journal.view()).includes('fake-private'),false);
});

test('permission, screen lock and entity state are checked again after approval',async t=>{
  const {home,data,id}=await house(t);
  const client={destroyed:false};
  assert.deepEqual(await home.tool({method:'state',target:id},client),{error:'Not shared.'});
  home.permissions.ask=async()=>true;
  assert.equal((await home.tool({method:'state',target:id},client)).state,'off');
  home.permissions.ask=async()=>{data.state.last_changed='another';return true;};
  await assert.rejects(home.tool({method:'on',target:id},client),/state changed/);
  home.permissions.ask=async()=>{data.locked=true;return true;};
  await assert.rejects(home.tool({method:'on',target:id},client),/locked/);
  data.locked=false;
  home.permissions.ask=async()=>{client.destroyed=true;return true;};
  assert.ok((await home.tool({method:'on',target:id},client)).cancelled);
  client.destroyed=false;
  home.permissions.ask=async()=>{await home.ui('disconnect');return true;};
  await assert.rejects(home.tool({method:'on',target:id},client),/permissions changed/);
  assert.equal(home.status().connected,false);
  assert.equal(data.posts,0);
  assert.equal(existsSync(home.file),false);
});

test('model has read-only Microsoft operations with individual prompts, drafts stay in the owner interface',async t=>{
  const fixture=profile(t);
  let calls=0;
  const ms=new Microsoft({...fixture,run:async req=>{calls++;return req.action==='draft'?{verified:true,sent:false}:{mail:[]};}});
  assert.deepEqual(await ms.briefing(),{});
  assert.equal((await ms.ui('status')).connected,false);
  await assert.rejects(ms.tool({method:'draft'},{}),/read operation/);
  await assert.rejects(ms.ui('send',{}),/Unsupported/);
  assert.ok((await ms.ui('draft',{subject:'A',text:'B'})).cancelled);
  assert.ok((await ms.tool({method:'inbox'},{})).error);
  assert.equal(calls,0);
  ms.permissions.ask=async()=>true;
  assert.deepEqual((await ms.tool({method:'inbox'},{})).mail,[]);
  ms.confirm=async()=>true;
  assert.equal((await ms.ui('draft',{subject:'A',text:'B'})).sent,false);
  const file=path.join(fixture.data,'graph-session.json');
  vault.write(file,JSON.stringify({id:'fixture',cache:'private value',options:{mail:true,brief:false}}));
  assert.equal(JSON.stringify(await ms.ui('status')).includes('private value'),false);
  assert.deepEqual(await ms.briefing(),{});
  assert.equal(calls,2);
  ms.run=async(req,{signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>{
    setImmediate(()=>{vault.write(file,JSON.stringify({id:'renewed'}));resolve({});});
  }));
  const task=ms.ui('inbox');
  const stopped=assert.rejects(task,/Cancelled/);
  await assert.rejects(ms.ui('calendar'),/running/);
  await ms.ui('disconnect');
  await stopped;
  assert.equal(existsSync(file),false);
});
