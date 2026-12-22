import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const {free,shapeOf,ordered}=createRequire(import.meta.url)('../desktop/electron/free.cjs');

const big={id:2,label:'HDMI-A-1',bounds:{x:2048,y:0,width:1920,height:1080},workArea:{x:2048,y:0,width:1920,height:1040}};
const lap={id:1,label:'eDP-1',internal:true,bounds:{x:0,y:0,width:2048,height:1280},workArea:{x:0,y:0,width:2048,height:1240}};
function setup(){
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'robin-free-')),calls=[],sent=[];
  const w={isDestroyed:()=>false,isVisible:()=>true,isFullScreen:()=>false,getContentSize:()=>[1000,800],
    setShape:v=>calls.push(['shape',v]),setBounds:v=>calls.push(['bounds',v]),setAlwaysOnTop:v=>calls.push(['top',v]),setFullScreen:v=>calls.push(['full',v]),
    webContents:{send:(...a)=>sent.push(a)}};
  const made=[];
  class Window{constructor(o){made.push(o);this.webContents={setWindowOpenHandler(){},on(){},send(){}};}once(){}on(){}loadURL(){return Promise.resolve();}isDestroyed(){return false;}showInactive(){}close(){}show(){}getBounds(){return {x:0,y:0,width:1,height:1};}}
  const screen={getAllDisplays:()=>[big,lap],getCursorScreenPoint:()=>({x:10,y:10})};
  return {robin:free({BrowserWindow:Window,screen,win:()=>w,data,home:'http://127.0.0.1/',icon:''}),calls,sent,made,data};
}
const last=(calls,name)=>calls.filter(c=>c[0]===name).at(-1)?.[1];

test('only Robin\'s own parts are kept in the window; bad and outside boxes are dropped',()=>{
  assert.deepEqual(shapeOf([[10.4,20,30,40],[-5,-5,10,10],[990,0,50,10],[2000,0,5,5],['x',0,1,1],null,[0,0,NaN,1]],1000,800),
    [{x:10,y:20,width:31,height:40},{x:0,y:0,width:5,height:5},{x:990,y:0,width:10,height:10}]);
  assert.deepEqual(ordered([big,lap]).map(d=>d.id),[1,2]);
});

test('free is the way Robin opens: above the others, on the external screen, with the terminal in its own window',()=>{
  const {robin,calls,made}=setup();
  assert.equal(robin.on,true);
  robin.shown();
  assert.deepEqual(last(calls,'bounds'),big.workArea);
  assert.equal(last(calls,'top'),true);
  assert.equal(made.length,1);assert.equal(made[0].title,'Robin Terminal');
  // Nothing to show still never means “the whole window takes the clicks”.
  robin.actions.shape([]);
  assert.deepEqual(last(calls,'shape'),[{x:999,y:799,width:1,height:1}]);
});

test('Robin goes to a screen by words, by hand and by an order, and remembers it',()=>{
  const {robin,calls,sent,data}=setup();
  assert.equal(robin.actions.say('what is on screen 2'),null);
  assert.deepEqual(robin.actions.say('go to screen 1'),{ok:true,number:1,already:false});
  assert.deepEqual(last(calls,'bounds'),lap.workArea);
  assert.equal(robin.actions.say('روح شاشة 2').number,2);
  assert.match(robin.actions.say('go to screen 4').error,/2 screens/);
  assert.equal(robin.actions.carry({x:3000,y:500}),null);
  assert.deepEqual(robin.actions.carry({x:700,y:500}),{ok:true,number:1,already:false,x:700,y:500});
  assert.equal(JSON.parse(fs.readFileSync(path.join(data,'desktop-view.json'),'utf8')).screen,1);
  assert.equal(robin.to({name:'HDMI-A-1',...big.bounds},{x:300,y:200}).number,2);
  assert.deepEqual(sent.at(-1),['freeWalk',{x:300,y:200}]);
});

test('while a page fills the window, Robin can still be taken to the other screen',()=>{
  const {robin,calls}=setup();
  robin.actions.solid(true);
  assert.equal(robin.actions.carry({x:700,y:500}).number,1);
  assert.deepEqual(last(calls,'bounds'),lap.workArea);
});

test('on the desktop the system panel stays, and helper windows can be moved, hidden and always leave',()=>{
  const read=(f)=>fs.readFileSync(new URL('../public/'+f,import.meta.url),'utf8');
  const hidden=read('companion.css').split('\n').filter(l=>l.startsWith('.free:not(.free-solid, .free-open)')&&l.includes('display: none')).join();
  assert.ok(hidden.includes('.topbar'));assert.ok(!hidden.includes('card-system'));
  assert.match(read('team.js'),/move\(view, head\)/);assert.match(read('team.js'),/Hide\. The work goes on/);
  assert.match(read('bridge.js'),/Date\.now\(\)<until&&/);
});

test('Robin steps aside while it clicks or looks, and comes back as it was',async()=>{
  const {robin,calls}=setup();
  robin.actions.shape([[10,10,50,50]]);
  const back=await robin.aside();
  assert.deepEqual(last(calls,'shape'),[{x:999,y:799,width:1,height:1}]);
  // The page goes on reporting meanwhile: it must not bring Robin back in front of the click.
  robin.actions.shape([[20,20,50,50]]);
  assert.deepEqual(last(calls,'shape'),[{x:999,y:799,width:1,height:1}]);
  back();back();
  assert.deepEqual(last(calls,'shape'),[{x:20,y:20,width:50,height:50}]);
});
