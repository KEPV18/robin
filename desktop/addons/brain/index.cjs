// The shared brain for Robin: the same notes that other programs reach through tools/brain.mjs.
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

function create(){
  const lib=import(pathToFileURL(path.join(fs.readFileSync(path.join(__dirname,'app.path'),'utf8').trim(),'lib/brain.mjs')).href);
  lib.catch(()=>{});
  return {
    async run({method,target,params}){
      try{
        const b=await lib,more=typeof params==='string'&&params.trim()?JSON.parse(params):params||{};
        if(method==='search')return {notes:await b.search(target,{limit:8})};
        if(method==='notes'||!method)return {notes:await b.notes()};
        if(method==='read')return await b.read(target);
        if(method==='save')return await b.save({title:target,text:more.text,kind:more.kind,by:'Robin'});
        if(method==='fix')return await b.fix({note:target,before:more.before,after:more.after});
        return {error:'Unknown method. Use search, notes, read, save or fix.'};
      }catch(error){return {error:String(error?.message||error).slice(0,300)};}
    },
  };
}
module.exports={create};
