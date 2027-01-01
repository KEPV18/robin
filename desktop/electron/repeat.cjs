// Messages that go out by themselves every few days, always with the same words. No model takes part, so not a letter changes.
// The owner names chat and text once, in <data>/repeat-messages.json: [{id, chat, text, everyDays, at:'HH:MM', until:'HH:MM', last:'YYYY-MM-DD', on, rest:'YYYY-MM-DD'}]
// rest: nothing goes out before that day. The panel "Automatic tasks" (schedule.cjs) writes the same file.
const fs=require('node:fs');
const {execFile}=require('node:child_process');

const day=now=>[now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
const clock=now=>[now.getHours(),now.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':');
const later=(date,days)=>{const [y,m,d]=date.split('-').map(Number);return day(new Date(y,m-1,d+days,12));};
const good=m=>m&&typeof m.id==='string'&&typeof m.chat==='string'&&m.chat.trim()&&typeof m.text==='string'&&m.text.trim()&&
  Number.isInteger(m.everyDays)&&m.everyDays>0&&/^\d{4}-\d\d-\d\d$/.test(m.last)&&/^\d\d:\d\d$/.test(m.at)&&/^\d\d:\d\d$/.test(m.until);
// A date that exists, and a time of day that does.
const aDate=t=>/^\d{4}-\d\d-\d\d$/.test(t)&&later(t,0)===t;
const aTime=t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const next=m=>{const due=later(m.last,m.everyDays);return m.rest>due?m.rest:due;};

// Another program is listening to the microphone: a call or a meeting. Robin's own ear is pw-record.
const inCall=()=>new Promise(resolve=>execFile('pactl',['-f','json','list','source-outputs'],{timeout:5000},(error,out)=>{
  try{resolve(JSON.parse(out).some(o=>!o.corked&&o.properties?.['application.name']!=='pw-record'));}catch{resolve(false);}
}));

function repeats({file,send,tell=()=>{},busy=inCall,pause=900000}){
  const waits=new Map(),told=new Map();
  let running=null;
  const load=()=>{try{const all=JSON.parse(fs.readFileSync(file,'utf8'));return Array.isArray(all)?all:[];}catch{return [];}};
  // Read again before each change: the owner may have edited the file in the meantime.
  const change=(id,set)=>{
    const all=load(),one=all.find(m=>m?.id===id);
    if(!one)return null;
    for(const [k,v] of Object.entries(set))if(v===undefined)delete one[k];else one[k]=v;
    fs.writeFileSync(file+'.t',JSON.stringify(all,null,2),{mode:0o600});fs.renameSync(file+'.t',file);
    return one;
  };
  const once=(m,date,title,text)=>{if(told.get(m.id)!==date){told.set(m.id,date);tell(title,text);}};
  async function look(now){
    const today=day(now),time=clock(now);
    for(const {id} of load().filter(good)){
      // Read again: the one before it may have taken minutes, and the owner may have changed this one meanwhile.
      const m=load().find(o=>o?.id===id);
      if(!good(m)||m.on===false)continue;
      if(m.sending){
        // Robin stopped in the middle of the last try. It may have gone out, so it is never sent twice.
        change(m.id,{sending:undefined,last:m.sending});
        tell('Check a message',`Robin stopped while the repeated message to ${m.chat} was going out on ${m.sending}. Please check that chat. The next one goes out on ${later(m.sending,m.everyDays)}.`);
        continue;
      }
      if(today<next(m)||time<m.at||time>=m.until||now.getTime()<(waits.get(m.id)||0))continue;
      if(await busy()){waits.set(m.id,now.getTime()+Math.min(pause,300000));continue;}
      change(m.id,{sending:today});
      let r;try{r=await send(m.chat,m.text);}catch(error){r={unknown:true,error:String(error?.message||error)};}
      if(r?.sent){
        change(m.id,{sending:undefined,last:today,sentAt:now.toISOString()});
        tell('Message sent',`The repeated message went out to ${m.chat}. The next one is on ${later(today,m.everyDays)}.`,true);
      }else if(r?.error&&!r.unknown){
        // Nothing went out: try again a little later.
        change(m.id,{sending:undefined});waits.set(m.id,now.getTime()+pause);
        once(m,today,'Message not sent',`The repeated message to ${m.chat} has not gone out yet. ${r.error} Robin tries again until ${m.until}.`);
      }else{
        change(m.id,{sending:undefined,last:today});
        tell('Check a message',`The repeated message to ${m.chat} may or may not have gone out. Please check that chat. The next one goes out on ${later(today,m.everyDays)}.`);
      }
    }
  }
  // What the owner typed in the panel, checked. Returns {error} or the fields to keep.
  function checked(v,old,now){
    const chat=String(v.chat??old?.chat??'').trim(),text=String(v.text??old?.text??'').replace(/\r/g,'').trim(),everyDays=Number(v.everyDays??old?.everyDays),
      time=String(v.at??old?.at??''),until=String(v.until??old?.until??''),from=String(v.next??(old?next(old):day(now)));
    if(!chat||chat.length>120)return {error:'Write the name of the chat exactly as the app shows it.'};
    if(!text||text.length>3000)return {error:'Write the message, up to 3000 characters.'};
    if(!Number.isInteger(everyDays)||everyDays<1||everyDays>365)return {error:'Choose a whole number of days, from 1 to 365.'};
    if(!aTime(time)||!aTime(until)||until<=time)return {error:'The last time of day must be later than the first one.'};
    if(!aDate(from))return {error:'Choose the day of the next message.'};
    if(from<day(now)&&!(old&&from===next(old)))return {error:'The next day cannot be in the past.'};
    return {chat,text,everyDays,at:time,until,last:later(from,-everyDays)};
  }
  return {
    add(v,now=new Date()){
      const set=checked(v,null,now);if(set.error)return set;
      const all=load(),id='m'+now.getTime().toString(36);
      if(all.some(m=>m?.chat===set.chat&&m?.text===set.text))return {error:'This message to this chat is already in the list.'};
      fs.writeFileSync(file+'.t',JSON.stringify([...all,{id,...set,on:true}],null,2),{mode:0o600});fs.renameSync(file+'.t',file);
      return {done:true,id,next:later(set.last,set.everyDays)};
    },
    edit(id,v,now=new Date()){
      const old=load().find(m=>m?.id===id);if(!good(old))return {error:'That message is no longer in the list.'};
      if(old.sending)return {error:'It is going out right now. Try again in a minute.'};
      const set=checked(v,old,now);if(set.error)return set;
      waits.delete(id);
      // A new day chosen by hand counts more than a pause that was set before it.
      change(id,{...set,...(v.next&&v.next!==next(old)?{rest:undefined}:{})});
      return {done:true,id,next:next(load().find(m=>m.id===id))};
    },
    remove(id){
      const all=load(),one=all.find(m=>m?.id===id);if(!one)return {error:'That message is no longer in the list.'};
      if(one.sending)return {error:'It is going out right now. Try again in a minute.'};
      fs.writeFileSync(file+'.t',JSON.stringify(all.filter(m=>m!==one),null,2),{mode:0o600});fs.renameSync(file+'.t',file);
      return {done:true,id};
    },
    // No message before that day; afterwards it goes on by itself.
    pause(id,until,now=new Date()){
      if(!aDate(until)||until<=day(now))return {error:'Choose a day after today.'};
      if(!change(id,{rest:until,on:true}))return {error:'That message is no longer in the list.'};
      return {done:true,id,next:until};
    },
    tick:(now=new Date())=>running||=look(now).finally(()=>{running=null;}),
    list:()=>load().filter(good).map(m=>({id:m.id,chat:m.chat,text:m.text,everyDays:m.everyDays,at:m.at,until:m.until,on:m.on!==false,last:m.last,...(m.rest>day(new Date())?{rest:m.rest}:{}),...(m.sentAt?{sentAt:m.sentAt}:{}),next:m.on===false?null:next(m)})),
    turn(id,on){
      const one=load().find(m=>m?.id===id);
      if(!one||!good(one))return {error:'No repeated message has that id. Use method repeats without params to see them.'};
      change(id,{on,...(on?{rest:undefined}:{})});waits.delete(id);
      return {done:true,id,on,next:on?later(one.last,one.everyDays):null};
    },
  };
}
module.exports={repeats,inCall,day,aDate,aTime};
