// Saves many people in WhatsApp under their names, in the background and slowly.
// WhatsApp refuses fast contact writes, so the pace and the pause come from the owner's own measurements.
const fs=require('node:fs');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const FINAL=['saved','already','renamed','notOnWhatsApp'];
const between=(low,high)=>Math.round(low+Math.random()*(high-low));

function namesJob({file,saveOne,finished,wait=pause}){
  let job=null;
  const load=()=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return {};}};
  const write=value=>{fs.writeFileSync(file+'.tmp',JSON.stringify(value),{mode:0o600});fs.renameSync(file+'.tmp',file);};
  // An approved list stays until it is finished or the owner stops it, so a restart can continue it.
  // The whole run is kept too, so the owner can ask about any person later.
  const store=()=>write({done:job.done,last:{at:job.at,people:job.people,problems:job.problems,stopped:job.stopped,over:!job.running},
    ...(job.over?{}:{approved:{at:job.at,people:job.people,problems:job.problems}})});
  const id=person=>person.phone+' '+person.name;
  function report(){
    const saved=job?null:load(),run=job||saved?.last&&{...saved.last,done:saved.done,running:false};
    if(!run)return {running:false,note:'No names were saved yet.'};
    const results=run.people.map(person=>({person,...run.done[id(person)]}));
    const count=status=>results.filter(r=>r.status===status).length;
    const list=status=>results.filter(r=>r.status===status).slice(0,30).map(r=>r.person.name+(r.detail?' ('+r.detail+')':''));
    const failed=results.filter(r=>r.status&&!FINAL.includes(r.status)),left=results.filter(r=>!r.status).length;
    return {running:run.running,startedAt:new Date(run.at).toISOString(),total:run.people.length,saved:count('saved'),alreadySaved:count('already'),left,
      renamed:list('renamed'),notOnWhatsApp:list('notOnWhatsApp'),
      failed:failed.slice(0,30).map(r=>r.person.name+' ('+(r.detail||r.status)+')'),sheetProblems:run.problems.slice(0,30),
      ...(run.running?{minutesLeft:Math.ceil(left*85/60)}:{}),...(run.stopped?{stopped:run.stopped}:{})};
  }
  const WORDS={saved:'saved under this name',already:'was already saved under this name',renamed:'renamed to match the sheet',notOnWhatsApp:'not saved: this number is not on WhatsApp'};
  // One person, by any part of the name or the number, from everything ever processed.
  function find(text){
    const plain=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim(),words=plain(text);
    const digits=words.replace(/[^\d]/g,'').replace(/^(00)?20(?=1)/,'').replace(/^0/,''),number=/^[+\d\s()-]+$/.test(words)&&digits.length>=4;
    if(!words)return {error:'Put a name or a number in target.'};
    const saved=load(),done=job?{...saved.done,...job.done}:saved.done||{},last=job||saved.last||{people:[],problems:[]};
    const all=new Map(last.people.map(p=>[id(p),{name:p.name,phone:'+'+p.phone,result:'not reached yet'}]));
    for(const [key,r] of Object.entries(done)){
      const at=key.indexOf(' ');
      all.set(key,{name:key.slice(at+1),phone:'+'+key.slice(0,at),result:WORDS[r.status]||'not saved: '+(r.detail||r.status),
        ...(r.status==='renamed'?{before:r.detail.replace(/^was /,'')}:{}),...(r.at?{when:r.at}:{})});
    }
    const hits=[...all.values()].filter(p=>number?p.phone.includes(digits):words.split(' ').every(w=>plain(p.name).includes(w)));
    const rows=last.problems.filter(p=>!number&&p.name&&plain(p.name).includes(words)||number&&p.problem.replace(/\D/g,'').includes(digits)).map(p=>({name:p.name,sheetRow:p.row,result:'not saved: '+p.problem}));
    const found=[...hits,...rows];
    return found.length?{matches:found.length,people:found.slice(0,15)}:{matches:0,note:'This person was not in any list that was processed.'};
  }
  // The same result as a status panel.
  function board(){
    const r=report();
    if(!r.total)return null;
    const split=line=>{const m=/^(.*?) \((.*)\)$/.exec(line);return m?{name:m[1],note:m[2]}:{name:line};};
    const group=(label,tone,note,items)=>items.length?[{label,tone,note,items}]:[];
    return {title:'WhatsApp names · '+(r.saved+r.alreadySaved+r.renamed.length)+' of '+r.total+' saved',groups:[
      ...(r.saved?[{label:'Newly saved',tone:'done',note:'Saved under the sheet name.',items:[String(r.saved)+' people'],count:r.saved}]:[]),
      ...(r.alreadySaved?[{label:'Already saved',tone:'done',note:'The name was right already.',items:[String(r.alreadySaved)+' people'],count:r.alreadySaved}]:[]),
      ...group('Renamed','active','They had another name in your contacts.',r.renamed.map(split)),
      ...group('Not on WhatsApp','problem','These numbers have no WhatsApp account, so there is nothing to save.',r.notOnWhatsApp.map(split)),
      ...group('Could not be saved','problem','',r.failed.map(split)),
      ...group('Missing in the sheet','waiting','Complete these rows in the sheet, then ask again.',r.sheetProblems.map(p=>({name:'Row '+p.row+(p.name?' · '+p.name:''),note:p.problem}))),
      ...(r.left?[{label:'Not reached yet',tone:'waiting',note:r.stopped||'',items:[String(r.left)+' people'],count:r.left}]:[])]};
  }
  async function work(mine){
    const attempt=person=>saveOne(person).catch(error=>({status:'failed',detail:String(error?.message||error).slice(0,100)}));
    // Never a fixed rhythm: an uneven gap after each person, and a longer rest after an uneven number of people.
    let failures=0,pauses=0,untilRest=between(6,13);
    for(const person of mine.people){
      if(mine.done[id(person)])continue;
      if(mine.stopped)break;
      let result=await attempt(person);
      if(result.status==='notOnWhatsApp'&&person.other){
        await wait(between(15000,40000));
        result=await attempt({...person,phone:person.other});
      }
      while(result.status==='throttled'&&!mine.stopped&&++pauses<=6){
        await wait(between(300000,720000));
        if(!mine.stopped)result=await attempt(person);
      }
      if(['throttled','signedOut'].includes(result.status)){
        mine.stopped||=result.status==='signedOut'?'WhatsApp is signed out.':'WhatsApp keeps refusing new contacts. Try again in a few hours.';
        break;
      }
      mine.done[id(person)]={...result,at:new Date().toISOString()};
      store();
      // The page probably changed: do not keep clicking through everyone.
      failures=FINAL.includes(result.status)?0:failures+1;
      if(failures>=4){mine.stopped='Four people in a row failed.';break;}
      const rest=--untilRest<=0;
      if(rest)untilRest=between(6,13);
      await wait(rest?between(130000,340000):between(24000,78000));
    }
    mine.running=false;
    mine.over=!mine.stopped||mine.byOwner;
    store();
    finished(report());
  }
  return {
    report,find,board,
    stop(){if(job?.running){job.stopped='Stopped by the owner.';job.byOwner=true;}return report();},
    running:()=>!!job?.running,
    resume(){
      const {approved}=load();
      return !job&&approved&&Date.now()-approved.at<86400000?this.start(approved.people,approved.problems,approved.at):null;
    },
    start(people,problems=[],at=Date.now()){
      if(job?.running)return {error:'Names are already being saved.',...report()};
      // Finished people are remembered, so a stop or a restart continues where it was. Failed ones are tried again.
      const done=Object.fromEntries(Object.entries(load().done||{}).filter(([,r])=>FINAL.includes(r.status)));
      job={people,problems,done,running:true,stopped:'',at};
      store();
      job.finish=work(job);
      return report();
    },
    idle:()=>job?.finish,
  };
}
module.exports={namesJob};
