// A small, local graph. The owner chooses which individual records can enter model context.
// Deletion removes inbound edges too. A single in-memory undo expires on exit or the next edit.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vault = require('./vault.cjs');
const kinds = ['project', 'person', 'decision', 'file', 'task', 'note'];
const statuses = ['open', 'blocked', 'done'];
const normal = text => String(text || '').normalize('NFKD').toLowerCase().replace(/\p{M}|\u0640/gu,'')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const clean = (text, max) => typeof text === 'string' ? text.replace(/[\0-\x08\x0b-\x1f]/g,' ').trim().slice(0,max) : '';
const secret = /(?:\b(?:access[_-]?token|password|api[_-]?key|secret|authorization)\s*[:=]\s*\S|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:gh[pousr]_|sk-(?:proj-)?)[a-zA-Z0-9_-]{16,})/i;
const named = (query, item) => [item.name,...item.aliases].some(label => {
  const n = normal(label);
  return n && (' '+query+' ').includes(' '+n+' ');
});
function relations(cards, card) {
  return cards.filter(other => other.id!==card.id &&
    (other.links.includes(card.id) || card.links.includes(other.id)));
}

function rank(cards, text, limit=50) {
  const query=normal(text);
  if(!query)return cards.slice(0,limit);
  const terms=[...new Set(query.split(' ').filter(w=>w.length>2))].slice(0,32);
  const direct=new Set(cards.filter(c=>named(query,c)).map(c=>c.id));
  const linked=new Set(cards.filter(c=>direct.has(c.id)).flatMap(c=>c.links));
  return cards.map(card=>{
    const value=normal([card.name,...card.aliases,card.detail,card.source].join(' '));
    const score=(direct.has(card.id)?100:0)+(linked.has(card.id)||card.links.some(id=>direct.has(id))?45:0)
      +terms.filter(w=>(' '+value+' ').includes(' '+w+' ')).length;
    return {card,score};
  }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,limit).map(x=>x.card);
}

function normalise(raw, previous, cards, now) {
  const kind = previous?.kind || raw.kind;
  if(!kinds.includes(kind))throw Error('Select a record type.');
  const name=clean(raw.name,140);
  if(!normal(name))throw Error('Give the record a name.');
  const id=previous?.id || randomUUID();
  if(cards.some(c=>c.id!==id && c.kind===kind && normal(c.name)===normal(name) && ['project','person'].includes(kind)))
    throw Error('A record with this name exists. Edit it or use a more specific name.');
  const detail=clean(raw.detail,1800), source=clean(raw.source,260);
  const aliases=[...new Set((Array.isArray(raw.aliases)?raw.aliases:[]).map(a=>clean(a,80)).filter(a=>normal(a)))].slice(0,8);
  if(secret.test([name,detail,source,...aliases].join(' ')))throw Error('Keep credentials out of project memory.');
  const links=[...new Set(Array.isArray(raw.links)?raw.links:[])];
  if(links.length>60||links.some(k=>k===id||!cards.some(c=>c.id===k)))throw Error('A link is missing or invalid.');
  const task=['project','task'].includes(kind);
  const state=task ? raw.state||'open' : null;
  if(task && !statuses.includes(state))throw Error('Unknown status.');
  const due=task ? clean(raw.due,40) : '';
  if(due && (!/^\d{4}-\d\d-\d\d$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due))
    throw Error('Choose a valid date.');
  return {id,kind,name,detail,source,links,aliases,state,due,share:raw.share===true,
    created:previous?.created||now, updated:now};
}

class ProjectBook {
  constructor(folder, clock=Date.now) {
    this.folder=folder;
    this.file=path.join(folder,'project-book.json');
    this.clock=clock;
    this.undo=null;
  }
  read(){
    const state=vault.get(this.file);
    if(Object.keys(state).length===0)return {version:1,revision:0,cards:[],audit:[]};
    if(state.version!==1||!Array.isArray(state.cards)||!Array.isArray(state.audit))throw Error('Unsupported project book.');
    return state;
  }
  view(){
    const {revision,cards,audit}=this.read();
    return {revision,cards,audit:audit.slice(0,10),undo:this.undo?.revision===revision && this.clock()<this.undo.expires};
  }
  change(cmd){
    const before=this.read();
    if(cmd.revision!==before.revision)throw Error('Memory changed in another window. Refresh and try again.');
    const now=this.clock(), {cards}=before;
    let next,kind=null;
    const index=cards.findIndex(x=>x.id===cmd.id);
    if(cmd.action==='save'){
      if(cmd.id && index<0)throw Error('This record no longer exists.');
      const item=normalise(cmd.card||{},cards[index],cards,now);
      kind=item.kind;
      next=[item,...cards.filter(c=>c.id!==item.id)];
    }else if(cmd.action==='forget' && index>=0){
      kind=cards[index].kind;
      next=cards.filter(c=>c.id!==cmd.id).map(c=>c.links.includes(cmd.id)?
        {...c,links:c.links.filter(id=>id!==cmd.id),updated:now}:c);
    }else if(cmd.action==='undo' && this.undo?.revision===before.revision && now<this.undo.expires){
      next=this.undo.cards;
    }else throw Error('This action is unavailable.');
    const revision=before.revision+1;
    const audit=[{at:now,action:cmd.action,kind},...before.audit].slice(0,100);
    const json=JSON.stringify({version:1,revision,cards:next,audit});
    if(next.length>1000||Buffer.byteLength(json)>1500000)throw Error('Project memory is full. Remove an older record first.');
    fs.mkdirSync(this.folder,{recursive:true,mode:0o700});
    vault.write(this.file,json);
    this.undo=cmd.action==='undo'?null:{revision,cards,expires:now+300000};
    return this.view();
  }
  // Naming a relevant shared entity is required. Generic words must not recall unrelated notes.
  context(text){
    const allowed=this.read().cards.filter(c=>c.share);
    const q=normal(text);
    const roots=allowed.filter(c=>named(q,c));
    if(!q || !roots.length)return [];
    const visible=new Set(roots.flatMap(c=>[c.id,...relations(allowed,c).map(x=>x.id)]));
    const matches=rank(allowed.filter(c=>visible.has(c.id)),text,8);
    return matches.map(c=>({type:c.kind,name:c.name,detail:c.detail.slice(0,450),
      source:c.source,state:c.state,due:c.due,related:relations(allowed,c).map(x=>x.name).slice(0,6)}));
  }
  report(id, jobs=[]){
    const {cards}=this.read();
    const current=cards.find(c=>c.id===id);
    if(!current)throw Error('This record no longer exists.');
    const related=relations(cards,current);
    const tasks=related.filter(c=>c.kind==='task');
    const evidence=jobs.filter(job=>named(normal(job.title),current)).slice(0,6)
      .map(j=>({title:j.title,status:j.status,at:j.at,summary:j.summary,proof:j.proof}));
    return {current,related,evidence,open:tasks.filter(t=>t.state!=='done'),
      blocked:tasks.filter(t=>t.state==='blocked').length,done:tasks.filter(t=>t.state==='done').length};
  }
}
module.exports={ProjectBook,normal,rank,relations,kinds,secret};
