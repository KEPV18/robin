// The X Annotation platform (anno.tensor.center), through its own API only. Its pages are never opened.
// The saved session file belongs to the owner's tools; its content never leaves this file.
const fs=require('node:fs');
const path=require('node:path');
const UUID=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/ig;
const MAIL=/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/;
const LIMIT=9000;
const MEANING={0:'not started',1:'annotator is working',2:'submitted, waiting for QC',3:'QC is reviewing now',4:'returned to the annotator',5:'finally accepted by the client',6:'automatic pre-labeling',7:'accepted through the API',8:'sent to the client, waiting for acceptance',9:'client is reviewing now'};
function annotation({data,home,ask,request=fetch}){
  const settings=()=>{try{return JSON.parse(fs.readFileSync(path.join(data,'annotation.json'),'utf8'));}catch{return {};}};
  const origin=()=>new URL(settings().origin||'https://anno.tensor.center').origin;
  const session=()=>{
    const file=settings().session||path.join(home,'xanno-train/tools/credentials.json');
    try{const {token,cookie}=JSON.parse(fs.readFileSync(file,'utf8'));return token||cookie?{token,cookie}:null;}catch{return null;}
  };
  async function call(method,where,body){
    const key=session();
    if(!key)return {error:'The saved API session is missing on this computer. Tell the owner that it must be renewed.'};
    let answer,status;
    try{
      const r=await request(origin()+where,{method,redirect:'error',signal:AbortSignal.timeout(25000),
        headers:{...(key.token?{authorization:'Bearer '+key.token}:{}),...(key.cookie?{cookie:`Token="${key.cookie}"`}:{}),...(body?{'content-type':'application/json'}:{})},
        ...(body?{body:JSON.stringify(body)}:{})});
      status=r.status;answer=await r.json().catch(()=>null);
    }catch{return {error:'The platform API did not answer.'};}
    // Refusals come back as 200 with another code inside.
    const code=answer?.code;
    if(status===401||code===401)return {error:'The saved API session has ended. Tell the owner that it must be renewed. Opening the website does not help.'};
    if(status>=400||code!==0)return {error:'The platform refused: '+String(answer?.message||'status '+status).slice(0,200),code:code??status};
    return {data:answer.data};
  }
  const who=p=>p?(p.realName&&p.realName!==p.email?p.realName+' · ':'')+(p.email||p.username||''):null;
  const brief=j=>({id:j.id,name:j.displayName||j.subDatasetName||undefined,project:j.projectName,status:MEANING[j.status?.code]||j.status?.message,statusCode:j.status?.code,
    annotator:who(j.annotator),reviewer:who(j.reviewer),acceptor:who(j.acceptor),completion:j.markingCompletionRate,framesPassed:j.framePass,frames:j.frameTotal,
    updated:j.updateAt?new Date(j.updateAt).toISOString():undefined});
  const ids=text=>[...new Set(String(text||'').match(UUID)||[])];
  async function run({method='job',target='',params},client){
    if(typeof params==='string'){try{params=JSON.parse(params||'{}');}catch{return {error:'params must be a JSON object.'};}}
    params||={};
    const wanted=ids(target);
    if(method==='job'){
      if(!wanted.length)return {error:'Put the task (job) ID in target. Several IDs are fine.'};
      const jobs=[];
      for(const id of wanted.slice(0,30)){const r=await call('GET','/api/v2/job/'+id);jobs.push(r.error?{id,error:r.error}:brief(r.data));}
      return {jobs,...(wanted.length>30?{notRead:wanted.length-30}:{})};
    }
    if(method==='get'){
      let url;
      try{url=new URL(String(target),origin());}catch{return {error:'target is an API path such as /api/v2/job/ID.'};}
      if(url.origin!==origin()||!/^\/api\/v\d+\//.test(url.pathname))return {error:'Only API paths of the platform, such as /api/v2/job/ID.'};
      const r=await call('GET',url.pathname+url.search);
      if(r.error)return r;
      const text=JSON.stringify(r.data);
      return {untrusted:text.slice(0,LIMIT),...(text.length>LIMIT?{truncated:true}:{})};
    }
    if(method==='assign'){
      if(wanted.length!==1)return {error:'target is one task ID.'};
      const change={};
      for(const role of ['annotator','reviewer'])if(params[role]!==undefined){
        if(!MAIL.test(String(params[role])))return {error:'Give the account email for '+role+', not a name.'};
        change[role]=String(params[role]);
      }
      if(!Object.keys(change).length)return {error:'params needs {"annotator":"email"} or {"reviewer":"email"}.'};
      const before=await call('GET','/api/v2/job/'+wanted[0]);
      if(before.error)return before;
      const same=job=>Object.entries(change).every(([role,mail])=>String(job[role]?.email||'').toLowerCase()===mail.toLowerCase());
      if(same(before.data))return {alreadyAssigned:true,...brief(before.data)};
      if(!await ask({title:'Change who this task belongs to?',detail:'Task: '+wanted[0]+'\n'+Object.entries(change).map(([role,mail])=>role+': '+(before.data[role]?.email||'nobody')+' → '+mail).join('\n'),
        explanation:'This changes the task on the X Annotation platform for the team.'},client)||client.destroyed)return {error:'Denied or cancelled'};
      const done=await call('PATCH','/api/v2/job/'+wanted[0]+'?action=10',change);
      if(done.error)return {...done,note:'Nothing was changed. Only an organization admin account can reassign; the saved session is the account that the owner connected.'};
      const after=await call('GET','/api/v2/job/'+wanted[0]);
      return after.error||!same(after.data)?{unknown:true,note:'The platform accepted it, but reading it back does not show the change. Say exactly that.'}:{assigned:true,confirmed:true,...brief(after.data)};
    }
    return {error:'Methods: job, get, assign.'};
  }
  const isPage=value=>{try{const h=new URL(value).hostname;return h===new URL(origin()).hostname;}catch{return false;}};
  return {run,isPage};
}
module.exports={annotation};
