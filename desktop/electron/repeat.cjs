// Messages that go out by themselves every few days, always with the same words. No model takes part, so not a letter changes.
// The owner names chat and text once, in <data>/repeat-messages.json: [{id, chat, text, everyDays, at:'HH:MM', until:'HH:MM', last:'YYYY-MM-DD', on}]
const fs=require('node:fs');
const {execFile}=require('node:child_process');

const day=now=>[now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
const clock=now=>[now.getHours(),now.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':');
const later=(date,days)=>{const [y,m,d]=date.split('-').map(Number);return day(new Date(y,m-1,d+days,12));};
const good=m=>m&&typeof m.id==='string'&&typeof m.chat==='string'&&m.chat.trim()&&typeof m.text==='string'&&m.text.trim()&&
  Number.isInteger(m.everyDays)&&m.everyDays>0&&/^\d{4}-\d\d-\d\d$/.test(m.last)&&/^\d\d:\d\d$/.test(m.at)&&/^\d\d:\d\d$/.test(m.until);
const next=m=>later(m.last,m.everyDays);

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
    for(const m of load().filter(good)){
      if(m.on===false)continue;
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
  return {
    tick:(now=new Date())=>running||=look(now).finally(()=>{running=null;}),
    list:()=>load().filter(good).map(m=>({id:m.id,chat:m.chat,text:m.text,everyDays:m.everyDays,at:m.at,on:m.on!==false,last:m.last,next:m.on===false?null:next(m)})),
    turn(id,on){
      const one=load().find(m=>m?.id===id);
      if(!one||!good(one))return {error:'No repeated message has that id. Use method repeats without params to see them.'};
      change(id,{on});waits.delete(id);
      return {done:true,id,on,next:on?next(one):null};
    },
  };
}
module.exports={repeats,inCall};
