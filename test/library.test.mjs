import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import library from '../desktop/electron/library.cjs';
import journal from '../desktop/electron/journal.cjs';

function setup(t){
  const parent=fs.mkdtempSync(path.join(os.homedir(),'robin-library-test-'));
  assert.ok(path.dirname(parent)===os.homedir()&&path.basename(parent).startsWith('robin-library-test-'));
  t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
  const data=path.join(parent,'data'),folder=path.join(parent,'docs');
  fs.mkdirSync(data);fs.mkdirSync(folder);
  const id=randomUUID(), log=new journal.Journal(data);
  const dialog={showOpenDialog:async()=>({filePaths:[folder]}),showMessageBox:async()=>({response:1})};
  const permissions={ask:async()=>false};
  const shell={trashItem:async file=>{assert.equal(file,path.join(folder,'note.docx'));fs.unlinkSync(file);}};
  let locked=false;
  const service=new library.LibraryService({data,dialog,shell,journal:log,permissions,window:()=>null,
    locked:()=>locked,run:async req=>{
      if(req.action==='refresh')return {files:1};
      if(req.action==='search')return {matches:[{name:'report.txt',excerpt:'sample text',location:'Line 2',private:'unshared'}]};
      throw Error('Unexpected operation');
    }});
  return {data,id,service,folder,permissions,dialog,log,lock:()=>{locked=true;}};
}
test('library model results require per-request approval, are minimal and never survive revocation',async t=>{
  const {service,folder,permissions,log,lock}=setup(t);
  const req={action:'library',method:'search',target:'report'};
  await assert.rejects(service.tool(req,{}),/Choose/);
  assert.equal((await service.ui('add',{path:'ignored',semantic:false})).files,1);
  const [root]=service.status().roots;
  assert.equal(root.path,folder);
  assert.deepEqual(await service.tool(req,{}),{error:'No excerpts shared.'});
  permissions.ask=async info=>{assert.match(info.detail,/sample text/);return true;};
  const out=await service.tool(req,{});
  assert.deepEqual(Object.keys(out.matches[0]),['name','location','excerpt']);
  assert.ok(!JSON.stringify(log.view()).includes('sample text'));
  permissions.ask=async()=>{await service.forget(root.id);return true;};
  assert.deepEqual(await service.tool(req,{}),{error:'No excerpts shared.'});
  assert.equal(service.status().roots.length,0);
  lock();
  await assert.rejects(service.ui('status'),/Unlock/);
});
test('revoking a pending scan cancels the worker before removing the index',async t=>{
  const {id,service,folder,data}=setup(t);
  service.save([{id,path:folder}]);
  const dest=path.join(data,'library',id);
  fs.mkdirSync(dest,{recursive:true});
  fs.writeFileSync(path.join(dest,'index'),'fixture');
  service.run=async(_req,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('Cancelled.'))));
  const work=assert.rejects(service.refresh(id),/Cancelled/);
  await service.forget(id);
  await work;
  assert.equal(fs.existsSync(dest),false);
  assert.equal(fs.existsSync(folder),true);
});
test('documents keep edited files, require consent and only undo an unchanged verified file once',async t=>{
  const {service,folder,dialog,log}=setup(t);
  const file=path.join(folder,'note.docx');
  let changed=true;
  dialog.showSaveDialog=async()=>({filePath:file});
  service.run=async req=>{
    if(req.action==='create'){fs.writeFileSync(req.destination,'file',{flag:'wx'});return {verified:true,sha256:'fixture',size:4};}
    assert.equal(req.action,'verify');return {verified:!changed};
  };
  const params={title:'Example'};
  assert.ok((await service.tool({action:'office',method:'create',target:'docx',params},{})).error);
  assert.equal(fs.existsSync(file),false);
  const proof=await service.create('docx',params);
  await assert.rejects(service.create('docx',params),/Existing files/);
  assert.equal(log.view()[0].restore,undefined);
  await assert.rejects(log.undo(proof.change),/edited/);
  assert.ok(fs.existsSync(file));
  changed=false;
  assert.ok((await log.undo(proof.change)).undone);
  assert.ok(!fs.existsSync(file));
  await assert.rejects(log.undo(proof.change),/no longer/);
});

test('folder grants reject volume roots, the home directory and application data',t=>{
  const {data}=setup(t);
  for(const forbidden of [path.parse(data).root,os.homedir(),data,'not-absolute','\\\\example\\private']){
    assert.throws(()=>library.checkFolder(forbidden,data));
  }
});
