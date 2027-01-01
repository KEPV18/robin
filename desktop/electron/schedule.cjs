// Everything Robin does by the clock, in one place, for the panel "Automatic tasks":
//   messages   the same words to one chat every few days (repeat.cjs)
//   jobs       requests the engine does again and again (its own cron list)
//   routines   Robin's own regular work, such as the backup; add-ons may add theirs
// Only the owner's own clicks reach act(). The model has its own tools, with their own limits.
const fs=require('node:fs');
const path=require('node:path');
const {day,aDate,aTime}=require('./repeat.cjs');
const DAYS=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];

// The choices of the panel, in the words the engine understands.
function wordsOf(plan){
  const n=Number(plan?.n),whole=(from,to)=>Number.isInteger(n)&&n>=from&&n<=to;
  const at=()=>{if(!aTime(plan.at))throw Error('Choose a time of day.');const [h,m]=plan.at.split(':').map(Number);return m+' '+h;};
  switch(plan?.every){
    case 'minutes':if(!whole(5,1439))throw Error('Choose between 5 and 1439 minutes.');return `every ${n}m`;
    case 'hours':if(!whole(1,720))throw Error('Choose between 1 and 720 hours.');return `every ${n}h`;
    case 'days':if(!whole(1,365))throw Error('Choose between 1 and 365 days.');return `every ${n}d`;
    case 'day':return at()+' * * *';
    case 'workdays':return at()+' * * 0-4';
    case 'week':if(!(Number.isInteger(Number(plan.on))&&plan.on>=0&&plan.on<=6))throw Error('Choose a day of the week.');return `${at()} * * ${Number(plan.on)}`;
    case 'month':if(!whole(1,28))throw Error('Choose a day of the month, from 1 to 28.');return `${at()} ${n} * *`;
    case 'once':if(!aDate(plan.date)||!aTime(plan.at))throw Error('Choose a day and a time.');return `${plan.date}T${plan.at}:00`;
    default:throw Error('Choose how often.');
  }
}
// The other way round, to fill the form. null: a schedule the form has no words for; it is shown as it is.
function planOf(s){
  if(!s||typeof s!=='object')return null;
  if(s.kind==='interval'){
    const m=Number(s.minutes);if(!(m>0))return null;
    return m%1440===0?{every:'days',n:m/1440}:m%60===0?{every:'hours',n:m/60}:{every:'minutes',n:m};
  }
  if(s.kind==='once'){const t=/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(s.run_at||'');return t&&{every:'once',date:t[1],at:t[2]};}
  const c=/^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) \* (\*|[0-6]|0-4)$/.exec(String(s.expr||'').trim());
  if(!c||c[1]>59||c[2]>23)return null;
  const at=c[2].padStart(2,'0')+':'+c[1].padStart(2,'0');
  if(c[3]!=='*')return c[4]==='*'&&c[3]>=1&&c[3]<=28?{every:'month',n:Number(c[3]),at}:null;
  return c[4]==='*'?{every:'day',at}:c[4]==='0-4'?{every:'workdays',at}:{every:'week',on:Number(c[4]),at};
}

function schedule({file,jobsFile,messages,engine,say=line=>console.error('[Robin Agent] '+line)}){
  const routines=new Map(),busy=new Set();
  const load=()=>{try{const s=JSON.parse(fs.readFileSync(file,'utf8'));return {routines:s.routines||{},jobs:s.jobs||{}};}catch{return {routines:{},jobs:{}};}};
  const keep=state=>{fs.writeFileSync(file+'.t',JSON.stringify(state,null,2),{mode:0o600});fs.renameSync(file+'.t',file);};
  const jobs=()=>{try{const all=JSON.parse(fs.readFileSync(jobsFile,'utf8'));return (Array.isArray(all)?all:all.jobs)||[];}catch{return [];}};
  const resting=(r,now)=>r.off||r.rest>day(now);
  async function tick(now=new Date()){
    const state=load();
    for(const r of routines.values()){
      // event: not by the clock, but when something happens elsewhere. Here it is only tried out.
      if(r.event&&!r.forced)continue;
      const set=state.routines[r.id]||{};
      if(resting(set,now)||busy.has(r.id)||now.getTime()<r.last+(set.minutes||r.minutes)*60000)continue;
      r.last=now.getTime();busy.add(r.id);
      const forced=!!r.forced;r.forced=false;
      Promise.resolve().then(()=>r.run(forced)).catch(error=>say(`${r.id}: ${String(error?.message||error).slice(0,200)}`)).finally(()=>busy.delete(r.id));
    }
    // A task paused until a day goes on by itself on that day.
    for(const [id,until] of Object.entries(state.jobs)){
      if(until>day(now))continue;
      const job=jobs().find(j=>j.id===id);
      const r=job&&(job.enabled===false||job.paused_at)?await engine({action:'resume',job_id:id}):{done:true};
      if(r?.done){const s=load();delete s.jobs[id];keep(s);}else say('could not resume a paused task: '+(r?.error||'no answer'));
    }
  }
  function list(now=new Date()){
    const state=load();
    return {messages:messages.list(),
      jobs:jobs().map(j=>({id:j.id,title:String(j.name||'Task').slice(0,120),prompt:String(j.prompt||'').slice(0,6000),plan:planOf(j.schedule),words:String(j.schedule_display||j.schedule?.display||''),
        on:j.enabled!==false&&!j.paused_at,next:j.next_run_at||null,last:j.last_run_at||null,status:j.last_status||'',...(state.jobs[j.id]>day(now)?{rest:state.jobs[j.id]}:{})})),
      routines:[...routines.values()].map(r=>{const set=state.routines[r.id]||{};
        return {id:r.id,title:r.title,about:r.about,minutes:set.minutes||r.minutes,usual:r.minutes,fixed:r.fixed,...(r.event?{event:r.event,label:r.label}:{}),on:!set.off,...(set.rest>day(now)?{rest:set.rest}:{})};})};
  }
  async function change(req,now){
    const {kind,id,act}=req;
    if(!['save','on','off','pause','remove','run'].includes(act))return {error:'Unknown action.'};
    if(act==='pause'&&(!aDate(req.until)||req.until<=day(now)))return {error:'Choose a day after today.'};
    if(kind==='message'){
      if(act==='save')return id?messages.edit(id,req,now):messages.add(req,now);
      if(act==='pause')return messages.pause(id,req.until,now);
      if(act==='remove')return messages.remove(id);
      return act==='run'?{error:'Change the next day to send it earlier.'}:messages.turn(id,act==='on');
    }
    if(kind==='routine'){
      const r=routines.get(id);if(!r)return {error:'That is no longer in the list.'};
      const s=load(),set=s.routines[id]={...s.routines[id]};
      if(act==='on'||act==='off'){set.off=act==='off';delete set.rest;}
      else if(act==='pause'){set.rest=req.until;delete set.off;}
      else if(act==='save'){
        const m=Number(req.minutes);
        if(r.fixed)return {error:'Its time cannot be changed here.'};
        if(!Number.isInteger(m)||m<r.least||m>10080)return {error:`Choose between ${r.least} and 10080 minutes.`};
        set.minutes=m;
      }else if(act==='run'){if(busy.has(id))return {error:'It is running already.'};r.last=-1e15;r.forced=true;if(resting(set,now))return {error:'Turn it on first.'};await tick(now);return {done:true,id};}
      else return {error:'Robin\'s own work can be turned off, not deleted.'};
      keep(s);return {done:true,id};
    }
    if(kind!=='job')return {error:'Unknown kind.'};
    const old=id&&jobs().find(j=>j.id===id);
    if(id&&!old)return {error:'That task is no longer in the list.'};
    if(act==='save'){
      const name=String(req.title||'').trim().slice(0,120),prompt=String(req.prompt||'').trim();
      if(!name||!prompt||prompt.length>6000)return {error:'Give it a name, and say what Robin should do.'};
      let words='';
      if(req.plan)try{words=wordsOf(req.plan);}catch(error){return {error:error.message};}
      else if(!id)return {error:'Choose how often.'};
      if(req.plan?.every==='once'&&new Date(words)<=now)return {error:'That time has passed.'};
      // Saving the words alone must not start the waiting time again.
      if(id&&req.plan){const was=planOf(old.schedule);if(was&&wordsOf(was)===words)words='';}
      return engine({action:id?'update':'create',...(id?{job_id:id}:{}),name,prompt,...(words?{schedule:words}:{})});
    }
    if(!id)return {error:'Choose a task.'};
    const r=await engine({action:{on:'resume',off:'pause',pause:'pause',remove:'remove',run:'run'}[act],job_id:id});
    if(r?.done&&act!=='run'){const s=load();delete s.jobs[id];if(act==='pause')s.jobs[id]=req.until;keep(s);}
    return r||{error:'The engine did not answer.'};
  }
  // One change at a time: two at once would write over each other.
  let queue=Promise.resolve();
  return {
    // first: minutes after the start of Robin before it runs for the first time.
    add({id,title,about='',minutes,least=5,first=minutes,fixed=false,event='',label=''},run){routines.set(id,{id,title,about,minutes,least,fixed,event,label,run,last:Date.now()-(minutes-first)*60000});},
    tick,list,
    act(req,now=new Date()){const mine=queue.then(()=>change(req&&typeof req==='object'?req:{},now)).catch(error=>({error:String(error?.message||error).slice(0,300)}));queue=mine;return mine;},
  };
}
module.exports={schedule,wordsOf,planOf,DAYS};
