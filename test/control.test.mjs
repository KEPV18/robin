import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const script=path.resolve(import.meta.dirname,'../desktop/electron/control.py');
const run=(args,request)=>spawnSync('/usr/bin/python3',['-I',script,...args],{
  input:request===undefined?undefined:JSON.stringify(request),encoding:'utf8',timeout:30000,
});

// It maps real screens through KDE's kscreen-doctor, so it needs a KDE desktop as well as /dev/uinput.
const onPath=name=>(process.env.PATH||'').split(':').some(dir=>dir&&fs.existsSync(path.join(dir,name)));
const missing=!fs.existsSync('/dev/uinput')?'/dev/uinput is unavailable':!onPath('kscreen-doctor')?'kscreen-doctor (KDE) is not installed':'';

test('desktop control helper creates temporary devices, maps screens, and validates without injecting',{skip:missing||false},()=>{
  const self=run(['--selftest']);
  assert.equal(self.status,0,self.stderr||self.stdout);
  const info=JSON.parse(self.stdout);
  assert.equal(info.ok,true);
  assert.ok(info.devices>=2);
  assert.ok(info.layout.width>0&&info.layout.height>0&&info.layout.screens.length>=1);
  assert.deepEqual(info.keyMap.a,[30,false]);
  assert.deepEqual(info.keyMap.A,[30,true]);
  assert.deepEqual(info.keyMap['?'],[53,true]);

  const layout=run(['--layout']);
  assert.equal(layout.status,0,layout.stderr||layout.stdout);
  const box=JSON.parse(layout.stdout);
  assert.deepEqual(box,info.layout);
  assert.equal(box.width,Math.max(...box.screens.map(s=>s.x+s.width))-box.minX);
  assert.equal(box.height,Math.max(...box.screens.map(s=>s.y+s.height))-box.minY);
  assert.ok(box.screens.every(s=>s.name&&s.width>0&&s.height>0));

  const screen=info.layout.screens[0];
  const click=run(['--dry'],{method:'click',screen:screen.name,x:25,y:40,button:'right',count:2,prepareMs:380});
  assert.equal(click.status,0,click.stderr||click.stdout);
  const plan=JSON.parse(click.stdout).plan;
  assert.equal(plan.x,screen.x+25);
  assert.equal(plan.y,screen.y+40);
  assert.equal(plan.button,'right');
  assert.equal(plan.count,2);

  const move=run(['--dry'],{method:'move',params:{x:screen.x+5,y:screen.y+7}});
  assert.equal(move.status,0,move.stdout);
  assert.deepEqual(JSON.parse(move.stdout).plan,{method:'move',x:screen.x+5,y:screen.y+7});

  const ascii=run(['--dry'],{method:'type',text:'Hello, World! 123'});
  assert.equal(JSON.parse(ascii.stdout).plan.via,'keyboard');
  const arabic=run(['--dry'],{method:'type',params:{text:'مرحبا'}});
  assert.equal(JSON.parse(arabic.stdout).plan.via,'clipboard');
  const keys=run(['--dry'],{method:'key',keys:['ctrl+c','alt+tab','enter']});
  assert.equal(keys.status,0,keys.stdout);
  assert.deepEqual(JSON.parse(keys.stdout).plan.keys,['ctrl+c','alt+tab','enter']);

  const bad=run(['--dry'],{method:'key',keys:'boguskey'});
  assert.notEqual(bad.status,0);
  assert.match(JSON.parse(bad.stdout).error,/Unknown key/);
  const unknown=run(['--dry'],{method:'jump'});
  assert.match(JSON.parse(unknown.stdout).error,/Unknown control method/);
});
