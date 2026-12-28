import test from 'node:test';
import { privateDirectory, assertPrivate } from './private-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const { Phone, Pairing, near } = createRequire(import.meta.url)('../desktop/electron/phone/remote.cjs');

test('only the home network and Tailscale are near', () => {
  for (const ip of ['192.168.1.9', '::ffff:10.0.0.4', '172.20.1.1', '100.101.2.3', '127.0.0.1']) assert.ok(near(ip), ip);
  for (const ip of ['8.8.8.8', '172.40.1.1', '100.20.1.1', '2a00::1', '']) assert.ok(!near(ip), ip);
});
test('a new code shuts out the old phone, and the file is private', (t) => {
  const dir = privateDirectory('robin-pair-'); t.after(() => fs.rmSync(dir, { recursive: true }));
  const pairing = new Pairing(dir), first = pairing.create(), second = pairing.create();
  assert.notEqual(first.token, second.token);
  assertPrivate(pairing.file);
  assert.equal(pairing.read().token, second.token);
  if (process.platform === 'win32') {
    const disk = fs.readFileSync(pairing.file, 'utf8');
    assert.equal(disk.includes(second.token), false);
    assert.equal(disk.includes(second.key), false);
  }
  const link = new URL(pairing.link(second));
  assert.equal(link.searchParams.get('k'), second.token);
  assert.equal(link.searchParams.get('f').length, 43);
  pairing.forget(); assert.equal(pairing.read(), null);
});
test('on the phone the open site alone is shown and touched; a wrong key reaches nothing', async () => {
  const page = (id) => {
    const calls = [], debug = Object.assign(new EventEmitter(), { isAttached: () => true, attach() {}, detach() {}, sendCommand: async (m, p) => { calls.push([m, p]); } });
    return { id, calls, debugger: debug, isDestroyed: () => false, setBackgroundThrottling() {}, executeJavaScriptInIsolatedWorld: async () => null, getURL: () => 'https://example.com/', setZoomFactor() {}, on() {}, off() {} };
  };
  const base = page(1), site = page(2), orders = [];
  const win = { isDestroyed: () => false, getContentSize: () => [1600, 760], webContents: base,
    contentView: { children: [{ webContents: site, getVisible: () => true, getBounds: () => ({ x: 800, y: 100, width: 700, height: 600 }) }] } };
  const phone = new Phone({ win: () => win, onWatch() {}, quiet() {}, order: (text) => orders.push(text), point() {}, mic: () => true, density: () => 1.25, history: async () => [], open() {}, stop() {}, sleep() {}, finish() {}, listeners: new Set() }, os.tmpdir());
  phone.watch();
  Object.assign(phone, { look: { w: 400, h: 700, d: 3 }, looked: Date.now() });
  phone.sync();
  const pressed = (p) => p.calls.filter(([m, v]) => m === 'Input.dispatchMouseEvent' && v.type === 'mousePressed').map(([, v]) => [v.x, v.y]);
  await phone.input([{ t: 'tap', x: 90, y: 150 }]);
  assert.deepEqual(pressed(site), [[90, 150]]);
  assert.deepEqual(pressed(base), []);
  // Nothing on the screen takes text, so the words are an order for Robin.
  await phone.input([{ t: 'text', text: ' what time is it ' }]);
  assert.deepEqual(orders, ['what time is it']);
  // Buttons of the phone do what they say, and nothing else is accepted.
  assert.equal(await phone.act([{ act: 'order', text: ' play music ' }]), true);
  assert.equal(await phone.act([{ act: 'run', text: 'rm' }]), false);
  assert.deepEqual(orders, ['what time is it', 'play music']);
  phone.token = Buffer.alloc(32);
  assert.equal(phone.allowed({ headers: { authorization: 'Bearer ' + 'x'.repeat(43) }, socket: { remoteAddress: '192.168.1.8' } }), false);
  phone.rest();
  assert.equal(phone.layers.size, 0);
});

test('the real TLS listener accepts a paired phone on loopback and revocation closes it', async t => {
  const {request} = await import('node:https');
  const {once} = await import('node:events');
  const dir=privateDirectory('robin-https-');
  const asked=[];
  const phone=new Phone({ask:async text=>{asked.push(text);return {done:true,said:'Local reply'};}},dir,{bind:'127.0.0.1',port:0});
  t.after(()=>{phone.stop();fs.rmSync(dir,{recursive:true,force:true});});
  const saved=phone.pairing.create();
  phone.start();
  if(!phone.server.listening)await once(phone.server,'listening');
  const send=token=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:phone.server.address().port,method:'POST',path:'/ask',
      ca:saved.cert,servername:'Robin',agent:false,headers:{authorization:'Bearer '+token}},
      res=>{let text='';res.on('data',p=>text+=p);res.on('end',()=>resolve([res.statusCode,text]));});
    req.on('error',reject);
    req.end(JSON.stringify({text:'Say hello'}));
  });
  assert.equal((await send('wrong'.repeat(9)))[0],401);
  assert.equal(JSON.parse((await send(saved.token))[1]).said,'Local reply');
  assert.deepEqual(asked,['Say hello']);
  phone.forget();
  assert.equal(phone.allowed({socket:{remoteAddress:'127.0.0.1'},headers:{authorization:'Bearer '+saved.token}}),false);
  assert.equal(phone.status().paired,false);
});
