const path=require('node:path');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const vault=require('../../lib/vault.cjs');

// Keep a bounded local log, excluding requests, raw screenshots, prompts, documents and tokens.
class Journal {
  constructor(data){
    this.file=path.join(data,'operation-journal.json');
    this.undoHandlers=new Map();
    this.active=new Set();
  }
  entries(){return vault.get(this.file).entries||[];}
  record(type,summary,status='verified',restore=null){
    const entries=this.entries();
    const entry={id:randomUUID(),at:Date.now(),type,summary:String(summary).slice(0,220),status,restore};
    entries.unshift(entry);
    fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
    vault.write(this.file,JSON.stringify({entries:entries.slice(0,300)}));
    return entry.id;
  }
  view(){
    return this.entries().map(({restore,...entry})=>({...entry,
      undo:!!restore&&this.undoHandlers.has(entry.type)&&!this.active.has(entry.id)}));
  }
  async undo(id){
    const entry=this.entries().find(item=>item.id===id);
    const handler=this.undoHandlers.get(entry?.type);
    if(!handler||!entry.restore||this.active.has(id))throw Error('This change can no longer be undone.');
    this.active.add(id);
    try{
      const done=await handler(entry.restore);
      if(!done)return {cancelled:true};
      const entries=this.entries();
      const item=entries.find(e=>e.id===id);
      if(item){delete item.restore;item.status='undone';}
      vault.write(this.file,JSON.stringify({entries}));
      this.record('undo',entry.summary);
      return {undone:true};
    }finally{this.active.delete(id);}
  }
}
module.exports={Journal};
