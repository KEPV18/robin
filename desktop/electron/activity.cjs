// Read completed local scheduler archives without copying prompts or credentials.
const fs=require('node:fs');
const path=require('node:path');
const clean=text=>String(text||'').replace(/(?:Bearer\s+|(?:api[_ -]?key|token|password)\s*[:=]\s*)\S+|(?:sk-|ghp_|github_pat_|AIza)[\w-]{15,}|data:image\/\S+/gi,'[redacted]').replace(/\bhermes(?:[ _-]+agent)?\b/gi,'Robin Agent');
function read(file,missing=null){
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}
  catch(error){if(error.code==='ENOENT') return missing;throw error;}
}
function archive(text){
  const index=text.lastIndexOf('\n## Response\n');
  if(index<0) return null;
  const body=text.slice(index+13).trim();
  if(!body || /^(?:\[SILENT\]|SILENT|NO_REPLY)(?:\n|$)/i.test(body)) return null;
  return clean(body).slice(0,24000);
}
function activity(profile){
  const cron=path.join(profile,'cron');
  const stored=read(path.join(cron,'jobs.json'),[]);
  const records=Array.isArray(stored)?stored:stored.jobs;
  const jobs=records.map(j=>({
    id:j.id,title:clean(j.name||'Scheduled task').slice(0,120),next:j.next_run_at,
    schedule:clean(j.schedule_display),enabled:j.enabled!==false && !j.paused_at,
    status:j.last_status||j.state||'scheduled'
  }));
  const entries=[];
  const output=path.join(cron,'output');
  if(fs.existsSync(output)) for(const dir of fs.readdirSync(output,{withFileTypes:true})){
    if(!dir.isDirectory() || !/^[a-z0-9_-]+$/i.test(dir.name)) continue;
    const folder=path.join(output,dir.name);
    for(const file of fs.readdirSync(folder,{withFileTypes:true})){
      if(!file.isFile() || !/^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.md$/.test(file.name)) continue;
      const source=path.join(folder,file.name);
      const stat=fs.statSync(source);
      if(stat.size>4000000) continue;
      entries.push({id:dir.name+'/'+file.name,at:stat.mtimeMs,source});
    }
  }
  const reports=[];
  for(const {id,at,source} of entries.sort((a,b)=>b.at-a.at).slice(0,60)){
    const text=fs.readFileSync(source,'utf8');
    const body=archive(text);
    if(body) reports.push({id,at,title:clean(text.match(/^# Cron Job: (.+)/)?.[1]||'Scheduled update').slice(0,120),body});
  }
  for(const j of records){
    if(['error','delivery_failed','interrupted'].includes(j.last_status) && j.last_run_at){
      reports.push({id:j.id+'-error-'+j.last_run_at,at:Date.parse(j.last_run_at),title:clean(j.name||'Scheduled task'),
        body:'Scheduled task needs attention. Check the run before retrying.'});
    }
  }
  const tick=Number(read(path.join(cron,'ticker_last_success'),0));
  return {jobs,reports:reports.sort((a,b)=>b.at-a.at),online:tick>0 && Date.now()/1000-tick<180};
}
function monitor(profile,account,notify){
  const state=path.join(profile,'activity-state.json');
  const readState=()=>read(state,{seen:[],mail:[],unread:0});
  let saved=readState(),running=false,mailAt=0,mailProblem='',failed=false;
  const connected=()=>fs.existsSync(path.join(profile,'connections','gmail_alerts.json'));
  saved.inbox??=[];saved.keys??=[];saved.problems??={};
  // Each notification is read on its own. Reports seen before this existed stay counted as read.
  const label=(type,item)=>type+':'+item.id;
  const everything=reports=>[...saved.inbox.map(i=>({...i,key:label(i.type,i)})),
    ...(connected()?saved.mail:[]).map(i=>({...i,type:'mail',key:label('mail',i)})),
    ...reports.map(i=>({...i,type:'schedule',key:label('schedule',i)}))].sort((a,b)=>b.at-a.at);
  const unreadCount=reports=>everything(reports).filter(i=>!saved.read.includes(i.key)).length;
  if(!Array.isArray(saved.read)){
    let known=[];
    try{known=everything(activity(profile).reports.filter(r=>saved.seen.includes(r.id)));}catch{}
    saved.read=known.slice(saved.unread||0).map(i=>i.key);
  }
  const connectionDir=path.join(profile,'connections');
  const granted=service=>fs.existsSync(connectionDir)&&fs.readdirSync(connectionDir).some(name=>
    name===service+'.json'||(name.startsWith('group-')&&name.slice(6,-5).split('+').includes(service)));
  function add(type,items){
    const fresh=items.filter(item=>!saved.keys.includes(type+':'+item.id));
    if(!fresh.length)return;
    saved.keys.push(...fresh.map(item=>type+':'+item.id));
    saved.inbox=[...fresh.map(item=>({...item,type,title:clean(item.title),body:clean(item.body)})),...saved.inbox].sort((a,b)=>b.at-a.at).slice(0,250);
    saved.unread=unreadCount(activity(profile).reports);store();notify(type,fresh.length,saved.unread,fresh[0]);
  }
  let nextGoogle=0;
  async function googleFeeds(){
    if(Date.now()<nextGoogle)return;
    nextGoogle=Date.now()+60000;
    for(const service of ['calendar','tasks','gmail']){
      if(!granted(service)||(service==='gmail'&&connected()))continue;
      const now=Math.floor(Date.now()/1000);
      saved.since??=now;
      try{
        const response=await account({action:'notificationFeed',target:service,since:saved.since});
        if(response.disconnected)continue;
        if(!Array.isArray(response.items))throw Error();
        delete saved.problems[service];
        add(service,response.items);
        if(service==='gmail')saved.since=now-2;
      }catch{
        const message='Could not check '+service+'. Check Google account settings.';
        if(!saved.problems[service])add('connection',[{id:service+'-'+now,at:Date.now(),title:'Connection needs attention',body:message}]);
        saved.problems[service]=message;
      }
      store();
    }
  }
  function store(){
    fs.writeFileSync(state+'.new',JSON.stringify(saved),{mode:0o600});
    fs.renameSync(state+'.new',state);
  }
  function snapshot(){
    try{const local=activity(profile),items=everything(local.reports);
      return {...local,items:items.map(i=>({...i,read:saved.read.includes(i.key)})),inbox:saved.inbox,problems:saved.problems,feeds:Object.fromEntries(['calendar','tasks','gmail'].map(s=>[s,granted(s)||(s==='gmail'&&connected())])),unread:unreadCount(local.reports),connected:connected(),mail:connected()?saved.mail:[],mailProblem};}
    catch{return {error:'Cannot read the local task schedule.'};}
  }
  async function poll(){
    if(running) return;
    running=true;
    try{
      const {reports}=activity(profile);
      const fresh=reports.filter(item=>!saved.seen.includes(item.id));
      if(fresh.length){
        saved.seen=reports.map(r=>r.id);
        saved.unread=unreadCount(reports);
        store();
        notify('schedule',fresh.length,saved.unread,fresh[0]);
      }
      await googleFeeds();
      if(connected() && Date.now()>=mailAt){
        mailAt=Date.now()+120000;
        const result=await account({action:'poll',target:'gmail_alerts'});
        if(!connected()) return;
        if(result.error){
          if(!mailProblem) notify('mail-error',0,saved.unread);
          mailProblem='Inbox unavailable. Check your connection or reconnect Gmail.';
        } else {
          mailProblem='';
          const incoming=result.messages.filter(m=>!saved.mail.some(v=>v.id===m.id));
          if(incoming.length){
            saved.mail=[...incoming,...saved.mail].slice(0,40);
            saved.unread=unreadCount(reports);
            store();
            notify('mail',incoming.length,saved.unread,incoming[0]);
          }
        }
      }
      failed=false;
    }catch{
      if(!failed) notify('error',0,saved.unread);
      failed=true;
    }finally{running=false;}
  }
  return {poll,snapshot,work(id,title,body){add('work',[{id,at:Date.now(),title,body}]);},timer(){add('timer',[{id:String(Date.now()),at:Date.now(),title:'Timer finished',body:''}]);},
    // One notification by its key, or all of them.
    read(key){
      const keys=everything(activity(profile).reports).map(i=>i.key);
      saved.read=keys.filter(k=>key===undefined||k===key||saved.read.includes(k));
      saved.unread=keys.length-saved.read.length;store();return snapshot();
    },
    resetMail(){mailAt=0;mailProblem='';saved.mail=[];store();}};
}
function morning(profile,data,now=new Date()){
  const end=new Date(now);end.setHours(0,0,0,0);
  const start=new Date(end);start.setDate(end.getDate()-1);
  // The page's own list holds the last forty requests; the memory holds three hundred, so a busy morning cannot push yesterday out.
  let known=[];try{known=read(path.join(data,'memory.json'),{}).jobs||[];}catch{}
  const tasks=known.length?known.map(j=>({createdAt:Date.parse(j.at),title:j.title,status:j.status,answer:j.summary})).reverse():read(path.join(data,'jobs.json'),[]);
  const {jobs,reports}=activity(profile);
  const yesterday=at=>at>=start && at<end;
  const date=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  return {yesterday:date(start),today:date(end),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
    recentTasks:tasks.filter(j=>yesterday(j.createdAt)).slice(-16).map(j=>({
      request:clean(j.title).slice(0,90),status:j.status,outcome:clean(j.answer).slice(0,220)
    })),reports:reports.filter(r=>yesterday(r.at)).slice(0,6).map(r=>({title:r.title,result:r.body.slice(0,220)})),
    upcoming:jobs.filter(j=>j.enabled && j.next).sort((a,b)=>Date.parse(a.next)-Date.parse(b.next)).slice(0,8)};
}
module.exports={activity,archive,monitor,morning};
