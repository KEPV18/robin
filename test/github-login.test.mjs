import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {loginController,parsePrompt,devicePage,fillDevice} from '../desktop/electron/github.cjs';

const example='ABCD-1234';
test('device entry is limited to the GitHub device form and never confirms consent',()=>{
  assert.equal(parsePrompt('First copy your one-time code: '+example),example);
  assert.equal(parsePrompt('A different value: '+example),undefined);
  for(const url of ['https://github.com/login','https://github.com.example.org/login/device','http://github.com/login/device','https://github.com/login/device/authorize'])assert.equal(devicePage(url),false);
  class Field {
    constructor(id,type='text'){Object.assign(this,{id,type,maxLength:1});}
    getClientRects(){return [1];}
    dispatchEvent(){}
    set value(text){this.text=text;}
    get value(){return this.text||'';}
  }
  const cells=Array.from({length:8},(_,i)=>new Field('user-code-'+i));
  const secret=new Field('user_code','password');
  const context={location:new URL('https://github.com/login/device'),document:{querySelectorAll:()=>[secret,...cells]},HTMLInputElement:Field,Event,example};
  const evaluate=()=>vm.runInNewContext('('+fillDevice.toString()+')(example)',context);
  assert.equal(evaluate(),true);
  assert.equal(cells.map(c=>c.value).join(''),'ABCD1234');
  assert.equal(secret.value,'');
  assert.equal(evaluate(),false);
});

test('embedded GitHub flow keeps code private, verifies before saving, and supports retry',async t=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'robin-login-'));
  t.after(()=>fs.rmSync(profile,{recursive:true,force:true}));
  const messages=[],commands=[];
  let clipboard='',page;
  class View{
    constructor(){
      this.webContents=Object.assign(new EventEmitter(),{
        session:{on(){},setPermissionRequestHandler(){}},setWindowOpenHandler(){},
        async loadURL(url){page=url;},isDestroyed:()=>false,close(){},isLoading:()=>false,getURL:()=>page,
        executeJavaScriptInIsolatedWorld:async()=>true
      });
    }
    setBounds(){}
  }
  const electron={WebContentsView:View,clipboard:{writeText:v=>clipboard=v,readText:()=>clipboard,clear:()=>clipboard=''}};
  const win={getContentSize:()=>[1200,800],contentView:{addChildView(){},removeChildView(){}},isDestroyed:()=>false};
  function launch(bin,args,opts){
    assert.equal(bin,'gh');
    assert.equal(opts.env.GH_TOKEN,undefined);
    const child=Object.assign(new EventEmitter(),{args,opts,stdout:new EventEmitter(),stderr:new EventEmitter(),kill(){}});
    commands.push(child);return child;
  }
  const login=loginController({profile,win,electron,launch,send:(_,message)=>messages.push(message)});
  t.after(()=>login.control('cancel'));
  const first=login.start();
  commands.at(-1).stderr.emit('data','error connecting to github.com');
  commands.at(-1).emit('close',1);
  assert.match((await first).error,/network/);
  const cancelled=login.start();
  login.control('cancel');
  assert.match((await cancelled).error,/cancelled/);
  for(const status of [1,0]){
    const pending=login.start(),cli=commands.at(-1);
    assert.ok(cli.args.includes('--clipboard=false'));
    cli.stderr.emit('data','First copy your one-');
    cli.stderr.emit('data','time code: '+example);
    assert.equal(page,'https://github.com/login/device');
    login.control('copy');
    assert.equal(clipboard,example);
    fs.writeFileSync(path.join(cli.opts.env.GH_CONFIG_DIR,'hosts.yml'),'fixture');
    cli.emit('close',0);
    const verify=commands.at(-1);
    assert.ok(verify.args.includes('/user'));
    assert.equal(login.busy(),true);
    verify.emit('close',status);
    assert.equal(!!(await pending).connected,status===0);
    assert.equal(fs.existsSync(path.join(profile,'connections/gh/hosts.yml')),status===0);
    assert.equal(clipboard,'');
  }
  assert.equal(JSON.stringify(messages).includes(example),false);
});
