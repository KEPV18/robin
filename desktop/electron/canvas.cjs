'use strict';
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const types=['question','document','execution','log','payload','media','value','progress'];
const terminal=s=>s==='done'||s==='failed';
function clean(value){
  return String(value??'').replace(/\b(?:Bearer\s+\S+|sk-[\w-]{12,}|gh[pousr]_[\w-]+|github_pat_\w+|AIza[\w-]{25,})/gi,'[private]')
    .replace(/(["']?(?:[\w-]*(?:api[_-]?key|token|password|secret|authorization|cookie))["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi,'$1[private]');
}
function wav(bytes){
  if(!bytes)return null;
  const b=Buffer.alloc(44);
  b.write('RIFF');b.writeUInt32LE(36+bytes.length,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);
  b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(bytes.length,40);
  return Buffer.concat([b,bytes]).toString('base64');
}
class Canvas {
  constructor(file){
    fs.closeSync(fs.openSync(file,'a',0o600));
    const db=this.db=new DatabaseSync(file);
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS session(id TEXT PRIMARY KEY,started INTEGER,title TEXT,status TEXT);
      CREATE TABLE IF NOT EXISTS card(id TEXT PRIMARY KEY,session_id TEXT REFERENCES session ON DELETE CASCADE,
        run TEXT,type TEXT CHECK(type IN ('${types.join("','")}')),status TEXT,title TEXT,source TEXT,
        created_at INTEGER,updated_at INTEGER,pinned INTEGER DEFAULT 0,parent_card_id TEXT,data TEXT,
        col INTEGER,row INTEGER,audio BLOB);
      CREATE INDEX IF NOT EXISTS cards ON card(session_id,col,row);
      CREATE INDEX IF NOT EXISTS runs ON card(run);
      CREATE TABLE IF NOT EXISTS edge(from_card TEXT REFERENCES card ON DELETE CASCADE,
        to_card TEXT REFERENCES card ON DELETE CASCADE,kind TEXT,PRIMARY KEY(from_card,to_card));
      CREATE TABLE IF NOT EXISTS event(seq INTEGER PRIMARY KEY,card_id TEXT REFERENCES card ON DELETE CASCADE,
        at INTEGER,type TEXT,payload TEXT);
      CREATE INDEX IF NOT EXISTS timeline ON event(card_id,at,seq);`);
    this.read=db.prepare('SELECT id,session_id,run,type,status,title,source,created_at,updated_at,pinned,parent_card_id,data,col,row,audio IS NOT NULL AS clip FROM card WHERE id=?');
    this.tx(()=>{
      for(const c of db.prepare("SELECT id FROM card WHERE status IN ('running','waiting')").all())
        this.change(c.id,'failed',{reason:'Interrupted before confirmation'},Date.now());
      db.exec("UPDATE session SET status='failed' WHERE status IN ('running','waiting')");
    });
  }
  tx(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const x=fn();this.db.exec('COMMIT');return x;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  get(id){
    const c=this.read.get(id);
    return c && {...c,data:JSON.parse(c.data)};
  }
  record(id,at,type,payload){
    this.db.prepare('INSERT INTO event(card_id,at,type,payload) VALUES(?,?,?,?)').run(id,at,type,JSON.stringify(payload));
  }
  create(id,session,run,type,title,source,at,parent,data={},clip=null){
    const p=parent&&this.get(parent);
    const col=type==='log'?-1:p?.session_id===session?p.col+1:0;
    const row=Math.max(p?.session_id===session?p.row:0,this.db.prepare(
      'SELECT coalesce(max(row)+1,0) n FROM card WHERE session_id=? AND col=?').get(session,col).n);
    title=Array.from(clean(title).replace(/\s+/g,' ')).slice(0,60).join('');
    this.db.prepare(`INSERT INTO card VALUES(?,?,?,?,'running',?,?,?,?,0,?,?,?,?,?)`)
      .run(id,session,run,type,title,source,at,at,p?.id||null,JSON.stringify(data),col,row,clip);
    if(p)this.db.prepare('INSERT INTO edge VALUES(?,?,?)').run(parent,id,type==='question'?'retry':'step');
    this.record(id,at,'created',{type,title,source,status:'running',data});
  }
  change(id,status,data,at){
    const c=this.get(id);
    if(!c||terminal(c.status)||at<c.updated_at)return;
    this.record(id,at,terminal(status)?'closed':'updated',{status,...data});
    this.db.prepare('UPDATE card SET status=?,updated_at=?,data=? WHERE id=?')
      .run(status,at,JSON.stringify({...c.data,...data}),id);
  }
  ingest(m,clip=null){
    return this.tx(()=>this.apply(m,clip));
  }
  apply({run,session,event,data:d={},at=Date.now(),parent},clip){
    const db=this.db,log=run+'/log';
    if(event==='question'){
      if(this.get(run))return;
      const text=clean(d.text);
      db.prepare("INSERT INTO session VALUES(?,?,?,'running') ON CONFLICT(id) DO UPDATE SET status='running',started=min(started,excluded.started)")
        .run(session,at,Array.from(text).slice(0,60).join(''));
      this.create(run,session,run,'question',text,'user',at,parent,{text,input:d.voice?'voice':'text'},clip);
      return;
    }
    const q=this.get(run);
    if(!q||terminal(q.status))return;
    session=q.session_id;
    if(!this.get(log)&&event!=='local')this.create(log,session,run,'log','Event stream','model',q.created_at,run);
    const append=text=>{
      if(!text)return;
      this.record(log,at,'updated',{line:clean(text)});
      db.prepare('UPDATE card SET updated_at=max(updated_at,?) WHERE id=?').run(at,log);
    };
    const id=run+'/step/'+String(d.id??d.name);
    if(['tool_start','tool_result','subagent_start','subagent_done'].includes(event)){
      const start=event.endsWith('start'),name=clean(d.name||'Agent');
      const type=/read_file|search|list_dir|web_extract|fetch_document|read_document/i.test(name)?'document':'execution';
      const input=clean(d.args?.preview??d.args?.path??d.args?.query??d.args?.command);
      const before=this.get(id);
      if(!before){
        const cause=d.parentId?run+'/step/'+d.parentId:null;
        const prior=db.prepare("SELECT id FROM card WHERE run=? AND type NOT IN ('question','log') AND status='done' AND updated_at<=? ORDER BY updated_at DESC,rowid DESC LIMIT 1").get(run,at);
        this.create(id,session,run,type,name+(input?' · '+input:''),event.startsWith('tool')?'tool':'model',at,
          cause&&this.get(cause)?cause:prior?.id||run,{name,input});
      }else if(start&&at<before.created_at){
        db.prepare('UPDATE card SET created_at=?,data=? WHERE id=?').run(at,JSON.stringify({...before.data,input,duration:before.updated_at-at}),id);
        db.prepare("UPDATE event SET at=? WHERE card_id=? AND type='created'").run(at,id);
      }else if(terminal(before.status)||start)return;
      if(start)append('Started · '+name+(input?' · '+input:''));
      else{
        const result=clean(d.result??d.text);
        let obj;
        try{obj=JSON.parse(result);}catch{}
        const exit=d.exitCode??obj?.exit_code??null;
        const failed=d.error||d.failed||d.status==='failed'||(Number.isInteger(exit)&&exit!==0);
        this.change(id,failed?'failed':'done',{result,exit,count:d.count??obj?.total??obj?.count??(Array.isArray(obj?.results)?obj.results.length:null),
          duration:d.durationMs??Math.max(0,at-this.get(id).created_at)},at);
        append((failed?'Failed':'Done')+' · '+name+(result?'\n'+result:''));
      }
    }else if(event.startsWith('approval_')){
      const state=event==='approval_required'?'waiting':'running';
      this.change(run,state,{},at);
      const active=db.prepare("SELECT id FROM card WHERE run=? AND type='execution' AND status IN ('running','waiting') ORDER BY rowid DESC LIMIT 1").get(run);
      if(active)this.change(active.id,state,{},at);
      append(state==='waiting'?'Waiting for permission':d.approved?'Allowed':'Denied');
    }else if(event==='answer'||event==='local'){
      this.change(run,'running',{answer:clean(d.text)},at);
      if(event==='answer')append(d.text);
    }else if(['notice','log','begin'].includes(event))append(d.text||'Task started');
    if(['done','local','error','job_end'].includes(event)){
      const status=event==='error'||event==='job_end'||d.aborted||d.error?'failed':'done';
      const reason=clean(d.message||(d.aborted?'Cancelled':status==='failed'?'No confirmed completion':''));
      if(this.get(log)){
        append(reason||'Task completed');
        this.change(log,status,{reason},Math.max(at,this.get(log).updated_at));
      }
      for(const c of db.prepare("SELECT id,updated_at FROM card WHERE run=? AND id<>? AND status IN ('running','waiting')").all(run,run))
        this.change(c.id,'failed',{reason:'No confirmed result'},Math.max(at,c.updated_at));
      this.change(run,status,{reason},Math.max(q.updated_at,at));
      const rows=db.prepare('SELECT status,count(*) n FROM card WHERE run=? GROUP BY status').all(run);
      const totals=Object.fromEntries(rows.map(r=>[r.status,r.n]));
      db.prepare('UPDATE session SET status=? WHERE id=?').run(totals.failed?'failed':'done',session);
      return totals;
    }
  }
  snapshot(session,query=''){
    const db=this.db;
    const sessions=db.prepare('SELECT s.*,max(c.updated_at) recent FROM session s JOIN card c ON s.id=c.session_id GROUP BY s.id ORDER BY recent DESC').all();
    const cards=db.prepare('SELECT id FROM card WHERE session_id=? ORDER BY created_at,rowid').all(session).map(({id})=>this.detail(id));
    const index=db.prepare(`SELECT id,title,type,status,pinned,session_id,created_at FROM card
      WHERE pinned OR ?='' OR instr(lower(title||data),lower(?)) OR EXISTS
      (SELECT 1 FROM event WHERE card_id=card.id AND instr(lower(payload),lower(?)))
      ORDER BY created_at DESC,rowid DESC`).all(query,query,query);
    const edges=db.prepare('SELECT e.* FROM edge e JOIN card c ON c.id=e.to_card WHERE c.session_id=?').all(session);
    return {sessions,index,cards,edges};
  }
  detail(id){
    const c=this.get(id);
    if(c?.type==='log')c.data.lines=this.db.prepare("SELECT at,json_extract(payload,'$.line') line FROM event WHERE card_id=? AND json_extract(payload,'$.line') IS NOT NULL ORDER BY at,seq").all(id);
    return c;
  }
  action(kind,m){
    switch(kind){
      case 'snapshot':return this.snapshot(m.session,m.query);
      case 'audio':return wav(this.db.prepare('SELECT audio FROM card WHERE id=?').get(m.id)?.audio);
      case 'pin':return this.db.prepare('UPDATE card SET pinned=1-pinned WHERE id=?').run(m.id).changes;
      case 'delete':return this.db.prepare('DELETE FROM session WHERE id=?').run(m.id).changes;
      case 'rename':return this.db.prepare('UPDATE session SET title=? WHERE id=?').run(clean(m.title),m.id).changes;
      default:throw Error('Unknown canvas action');
    }
  }
}
module.exports={Canvas,types};
