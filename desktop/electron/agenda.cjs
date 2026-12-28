// Local, explicit watches. No model, terminal, sending or device control is reachable from this loop.
const path=require('node:path');
const fs=require('node:fs');
const {randomUUID,createHash}=require('node:crypto');
const vault=require('../../lib/vault.cjs');
const {ProjectBook}=require('../../lib/projects.cjs');
const MINUTE=60000;
const day=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const clock=d=>d.getHours()*60+d.getMinutes();
function minutes(time){
  if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))throw Error('Use a valid local time.');
  return Number(time.slice(0,2))*60+Number(time.slice(-2));
}
function quiet(d,prefs){
  const now=clock(d),start=minutes(prefs.quietFrom),end=minutes(prefs.quietUntil);
  return start>end?now>=start||now<end:now>=start&&now<end;
}
const clean=value=>String(value||'').replace(/\s+/g,' ').trim().slice(0,220);
function brief({activity={},cards=[],yesterday={},today=new Date(),calendar=[],outlook=[]}){
  const now=today.getTime(),date=day(today);
  const mail=(activity.items||[]).filter(item=>['mail','gmail'].includes(item.type)&&
    (activity.feeds?.gmail||activity.connected)&&!item.read&&item.at>=now-7*86400000);
  const merged=[...mail,...outlook].filter((item,n,all)=>all.findIndex(m=>m.id===item.id)===n);
  const priority=merged.map(m=>{
    const subject=clean(m.title),snippet=clean(m.body);
    const urgent=m.important===true||/\b(urgent|today|deadline|overdue|asap|action required|approval needed|due by|please confirm)\b/i.test(subject+' '+snippet);
    const asks=/\?|\b(could you|can you|please|waiting|follow up|reply|confirm|review)\b/i.test(subject+' '+snippet);
    const old=now-m.at>=86400000;
    const auto=/no[-_. ]?reply|mailer-daemon|unsubscribe/i.test(clean(m.sender)+' '+snippet);
    const draft=asks&&!auto?'Hello,\n\nThank you for your message. I’ll review the details and get back to you.\n\nBest regards':'';
    return {subject,sender:clean(m.sender),at:m.at,urgent,old,draft,source:m.source||'Gmail',
      score:auto?0:(urgent?4:0)+(asks?2:0)+(old&&asks?1:0)};
  }).filter(m=>m.score>0).sort((a,b)=>b.score-a.score||a.at-b.at).slice(0,8);
  const due=cards.filter(c=>['task','project'].includes(c.kind)&&c.state!=='done'&&
      (c.state==='blocked'||(c.due&&c.due<=date))).sort((a,b)=>a.due.localeCompare(b.due))
    .map(c=>({id:c.id,name:c.name,state:c.state,due:c.due}));
  const externalTasks=activity.feeds?.tasks?(activity.items||[]).filter(c=>c.type==='tasks'&&!c.read&&day(new Date(c.at))===date)
    .map(c=>({name:clean(c.title),state:'Google Tasks',due:clean(c.body)})):[];
  const events=calendar.map(c=>({title:clean(c.title),when:clean(c.body),source:c.source||'Google Calendar'})).slice(0,20);
  const pending=(yesterday.recentTasks||[]).filter(t=>['stopped','failed','waiting'].includes(t.status)).slice(-5);
  const tasks=[...due,...externalTasks].slice(0,40);
  const count=(n,s)=>n+' '+s+(n===1?'':'s');
  const line=[count(priority.length,'message')+' to review',count(events.length,'upcoming event'),
    count(tasks.length,'task')+' due or blocked',count(pending.length,'unfinished request')+' from yesterday'].join(', ')+'.';
  return {date,line,priority,events,tasks,pending,problems:Object.keys(activity.problems||{}),
    coverage:{mail:!!(activity.feeds?.gmail||activity.connected),calendar:!!activity.feeds?.calendar,tasks:!!activity.feeds?.tasks}};
}

class Agenda {
  constructor({data,library,activity,account,morning,notify,locked,journal,metrics,clock:now=Date.now,microsoft}){
    this.file=path.join(data,'agenda.json');
    this.book=new ProjectBook(data,now);
    Object.assign(this,{data,library,activity,account,morning,notify,locked,journal,metrics,now,microsoft});
    this.busy=false;
    this.epoch=0;
    this.lastBrief=null;
  }
  read(){
    const existing=vault.get(this.file);
    return {enabled:false,daily:false,time:'08:00',quietFrom:'22:00',quietUntil:'07:30',watches:[],...existing};
  }
  save(next){
    fs.mkdirSync(this.data,{recursive:true,mode:0o700});
    vault.write(this.file,JSON.stringify(next));
  }
  view(){
    const prefs=this.read();
    const cards=this.book.view().cards;
    for(const watch of prefs.watches)if(watch.type==='project'){
      const project=cards.find(c=>c.id===watch.project);
      watch.label=project?.name||'Removed project';
      if(!project){watch.body='Source removed.';watch.verified=false;}
    }
    return {...prefs,projects:cards.filter(c=>c.kind==='project').map(({name,id})=>({name,id})),
      watches:prefs.watches.map(w=>({...w,ref:undefined})),busy:this.busy};
  }
  async summary(){
    const epoch=this.epoch;
    const state=this.activity();
    const date=new Date(this.now());
    let calendar=[];
    const problems={...state.problems};
    if(state.feeds?.calendar){
      try{
        const data=await this.account({action:'notificationFeed',target:'calendar',today:true});
        if(!Array.isArray(data.items))throw Error();
        calendar=data.items;
      }catch{problems.calendar=true;}
    }
    let microsoft={};
    if(this.microsoft){
      try{microsoft=await this.microsoft();}catch{problems.microsoft=true;}
    }
    if(this.locked()||epoch!==this.epoch)throw Error('Refresh the brief after unlocking.');
    const latest=this.activity();
    const out=brief({activity:{...latest,problems},cards:this.book.view().cards,yesterday:this.morning(),
      calendar:[...(latest.feeds?.calendar?calendar:[]),...(microsoft.events||[])],
      outlook:microsoft.mail||[],today:date});
    out.coverage.microsoft=!!microsoft.connected;
    this.lastBrief={date:out.date,line:out.line};
    return out;
  }
  configure(args){
    const prefs=this.read();
    for(const name of ['time','quietFrom','quietUntil']){
      if(args[name]!==undefined){
        minutes(args[name]);
        prefs[name]=args[name];
      }
    }
    for(const key of ['enabled','daily'])if(typeof args[key]==='boolean')prefs[key]=args[key];
    this.epoch++;
    this.save(prefs);
    this.journal.record('agenda',prefs.enabled?'Enabled local checks':'Paused local checks','saved');
    return this.view();
  }
  add(args){
    const prefs=this.read();
    if(prefs.watches.length>=24)throw Error('Remove an older check first.');
    const item={id:randomUUID(),enabled:true,type:args.type,interval:Number(args.interval||60),
      created:this.now(),next:this.now(),failures:0};
    if(![15,30,60,180,360,720,1440].includes(item.interval))throw Error('Choose a check interval.');
    if(args.type==='project'){
      const card=this.book.read().cards.find(c=>c.id===args.project&&c.kind==='project');
      if(!card)throw Error('Choose a project.');
      item.project=card.id;
      item.label='Project progress';
    }else if(args.type==='column'){
      if(!this.library||!this.library.config().some(r=>r.id===args.root)||!/^[0-9a-f]{64}$/.test(args.ref))throw Error('Choose an indexed spreadsheet.');
      const column=clean(args.column),threshold=Number(args.threshold);
      if(!column||!Number.isFinite(threshold)||threshold<0||threshold>100000)throw Error('Set a valid column and percentage.');
      Object.assign(item,{root:args.root,ref:args.ref,sheet:clean(args.sheet),column,threshold,label:'Spreadsheet · '+column});
    }else if(args.type==='device'){
      const threshold=Number(args.threshold);
      if(!Number.isInteger(threshold)||threshold<50||threshold>100)throw Error('Set a threshold between 50 and 100.');
      Object.assign(item,{threshold,label:'Storage and memory'});
    }else throw Error('Unsupported check.');
    prefs.watches.unshift(item);
    this.save(prefs);
    this.journal.record('agenda','Added a local '+item.type+' check','saved');
    return this.view();
  }
  modify(id,remove=false){
    const prefs=this.read();
    const watch=prefs.watches.find(w=>w.id===id);
    if(!watch)throw Error('Check unavailable.');
    if(remove)prefs.watches=prefs.watches.filter(w=>w.id!==id);
    else {watch.enabled=!watch.enabled;watch.next=this.now();}
    this.epoch++;
    this.save(prefs);
    this.journal.record('agenda',remove?'Removed a check':'Changed a check','saved');
    return this.view();
  }
  dropRoot(id){
    const state=this.read();
    const kept=state.watches.filter(w=>w.root!==id);
    this.epoch++;
    if(kept.length!==state.watches.length)this.save({...state,watches:kept});
  }
  async inspect(watch,date){
    if(watch.type==='project'){
      const result=this.book.report(watch.project);
      const overdue=result.open.filter(t=>t.due&&t.due<=day(date)).length;
      const body=result.done+' completed · '+result.open.length+' pending · '+result.blocked+' blocked · '+overdue+' due';
      return {alert:!!(overdue||result.blocked),body,evidence:result.open.map(c=>[c.id,c.updated])};
    }
    if(watch.type==='device'){
      const sample=await this.metrics();
      const {memPct,diskPct}=sample;
      if(![memPct,diskPct].every(Number.isFinite))throw Error('Sensor unavailable.');
      const limit=watch.threshold;
      const signal=[memPct>=limit,diskPct>=limit];
      return {body:'Memory '+memPct+'% · disk '+diskPct+'%',alert:signal.some(Boolean),evidence:signal};
    }
    if(watch.type==='column'){
      if(!this.library.config().some(r=>r.id===watch.root))throw Error('Access revoked.');
      const result=await this.library.read('watch',watch);
      const percent=result.percent===null?null:Number(result.percent);
      const alert=percent===null?Number(result.difference)!==0:Math.abs(percent)>=watch.threshold&&percent!==0;
      return {alert,body:result.name+' · '+result.sheet+' · rows '+result.rows.join(' → ')+'\n'+
        result.old+' → '+result.new+' · '+(percent===null?'baseline was zero':percent+'%'),
        evidence:[result.rows,result.old,result.new]};
    }
    throw Error('Unknown check.');
  }
  async tick(id=null){
    if(this.busy||this.locked())return {skipped:true};
    const settings=this.read(), date=new Date(this.now()),manual=!!id;
    if(!manual&&(!settings.enabled||quiet(date,settings)))return {skipped:true};
    const epoch=this.epoch;
    const valid=()=>!this.locked()&&epoch===this.epoch;
    this.busy=true;
    try{
      if(!manual&&settings.daily&&settings.lastDay!==day(date)&&clock(date)>=minutes(settings.time)&&
         this.now()>=(settings.retryDaily||0)){
        try{
          const report=await this.summary();
          if(!valid())return {skipped:true};
          this.save({...this.read(),lastDay:day(date),retryDaily:0});
          this.notify('brief-'+report.date,'Your daily brief is ready.',report.line);
        }catch{
          if(valid())this.save({...this.read(),retryDaily:this.now()+15*MINUTE});
        }
      }
      const selected=settings.watches.filter(w=>manual?w.id===id:w.enabled&&w.next<=this.now()).slice(0,4);
      for(const watch of selected){
        if(!valid())break;
        let result=null;
        try{result=await this.inspect(watch,date);}catch{}
        if(!valid())break;
        const current=this.read();
        const item=current.watches.find(w=>w.id===watch.id);
        if(!item)continue;
        item.checked=this.now();
        item.failures=result?0:item.failures+1;
        item.next=item.checked+MINUTE*(result?item.interval:Math.min(720,5*2**Math.min(8,item.failures-1)));
        const fingerprint=result?createHash('sha256').update(JSON.stringify(result.evidence)).digest('hex'):'unavailable';
        const changed=item.fingerprint!==fingerprint;
        const alert=result?result.alert:item.failures===3;
        item.body=result?result.body:'Could not verify this source. Check access or refresh the folder.';
        item.alert=!!result?.alert;
        item.verified=!!result;
        item.fingerprint=fingerprint;
        const notify=!manual&&alert&&(changed||item.failures===3)&&!quiet(new Date(this.now()),current);
        this.save(current);
        if(notify)this.notify(item.id+'-'+item.checked,'One of your checks needs attention.','Open Daily brief to review the source.');
        if(manual||notify)this.journal.record('agenda','Checked '+item.type,result?'verified':'unavailable');
      }
      return {checked:selected.length};
    }finally{this.busy=false;}
  }
  async ui(action,args={}){
    if(this.locked())throw Error('Unlock the desktop first.');
    switch(action){
      case 'status':return this.view();
      case 'summary':return this.summary();
      case 'save':return this.configure(args);
      case 'add':return this.add(args);
      case 'toggle':return this.modify(args.id);
      case 'forget':return this.modify(args.id,true);
      case 'check':if(!args.id)throw Error('Select a check.');return this.tick(args.id);
      default:throw Error('Unknown agenda operation.');
    }
  }
}
module.exports={Agenda,brief,quiet,day,minutes};
