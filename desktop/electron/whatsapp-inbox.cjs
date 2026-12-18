// Notices new WhatsApp messages from the chat list alone, and says who wrote. The message text is never spoken or stored.
const COMMON={'أحمد':'Ahmed','احمد':'Ahmed','محمد':'Mohamed','محمود':'Mahmoud','خالد':'Khaled','علي':'Ali','علاء':'Alaa','عمر':'Omar','عمرو':'Amr','مريم':'Mariam','سارة':'Sara','ساره':'Sara',
  'فاطمة':'Fatma','فاطمه':'Fatma','يوسف':'Youssef','مصطفى':'Mostafa','مصطفي':'Mostafa','إبراهيم':'Ibrahim','ابراهيم':'Ibrahim','حسن':'Hassan','حسين':'Hussein','إسلام':'Eslam','اسلام':'Eslam','نور':'Nour','رانيا':'Rania',
  'شروق':'Shorouk','هشام':'Hesham','كريم':'Karim','طارق':'Tarek','ياسر':'Yasser','سلمى':'Salma','آية':'Aya','اية':'Aya','عبدالله':'Abdallah','عبدالرحمن':'Abdelrahman','ماما':'Mama','بابا':'Baba'};
const LETTERS={'ا':'a','أ':'a','إ':'e','آ':'a','ب':'b','ت':'t','ث':'th','ج':'g','ح':'h','خ':'kh','د':'d','ذ':'z','ر':'r','ز':'z','س':'s','ش':'sh','ص':'s','ض':'d','ط':'t','ظ':'z','ع':'a','غ':'gh','ف':'f','ق':'k','ك':'k','ل':'l','م':'m','ن':'n','ه':'h','ة':'a','و':'o','ي':'i','ى':'a','ئ':'e','ؤ':'o','ء':''};
// The voice is English, so an Arabic name is written the way it sounds.
function spoken(name){
  const clean=String(name).replace(/[^\p{L}\p{N}\s+@._-]/gu,' ').replace(/\s+/g,' ').trim();
  if(/^\+?[\d\s-]{8,}$/.test(clean))return 'A number ending in '+clean.replace(/\D/g,'').slice(-3).split('').join(' ');
  const words=clean.replace(/^@/,'').split(' ').slice(0,3).map(word=>COMMON[word]||(/[ء-ي]/.test(word)?[...word].map(c=>LETTERS[c]??'').join('').replace(/^./,c=>c.toUpperCase()):word));
  return words.join(' ')||'Someone';
}
function phrase(chats){
  const names=chats.map(c=>spoken(c.name));
  if(chats.length===1&&chats[0].reply)return chats[0].count>1?`${names[0]} replied to you on WhatsApp with ${chats[0].count} messages. Do you want to answer, or not?`:`${names[0]} replied to you on WhatsApp. Do you want to answer, or not?`;
  if(chats.length===1)return chats[0].count>1?`${names[0]} sent you ${chats[0].count} WhatsApp messages. Do you want to reply, or not?`:`${names[0]} sent you a WhatsApp message. Do you want to reply, or not?`;
  if(chats.length<4)return `${names.slice(0,-1).join(', ')} and ${names.at(-1)} sent you WhatsApp messages. Do you want to reply to anyone?`;
  return `${chats.length} people sent you WhatsApp messages. ${names.slice(0,3).join(', ')}, and others. Do you want to reply to anyone?`;
}
// What was written after the last look at an open chat. Older lines that load while scrolling, and edits, are not new.
const mark=m=>[m.from,m.time,m.text].join('|');
// Day lines and notices sit between the messages; they carry no time.
const written=m=>!!(m.time||/^\[(?:picture|voice message)\]$/.test(m.text)||/\d{1,2}:\d{2}/.test(m.text))&&!/^(?:this message was deleted|تم حذف هذه الرسالة)/i.test(m.text);
function added(before,messages){
  const now=messages.map(mark);
  // The last known line may be gone or changed, so the ones above it can also show the place.
  for(let cut=0;cut<3&&cut<before.length;cut++){
    const tail=before.slice(0,before.length-cut);
    let best=0,at=-1;
    for(let end=now.length-1;end>=0;end--){
      let same=0;
      while(same<tail.length&&same<=end&&now[end-same]===tail[tail.length-1-same])same++;
      if(same>best){best=same;at=end;}
    }
    if(best)return messages.slice(at+1+cut);
  }
  return null;
}
// Waits a little: someone often writes several lines, and a chat the owner is answering elsewhere is read by then.
// A chat that is open on screen is marked as read at once, so there the messages themselves are followed.
function inbox({settle=8000,longest=25000,expect=3600000}={}){
  let known=null,open=null;
  const pending=new Map(),waiting=new Map(),told=new Set();
  const expected=(name,now)=>now-(waiting.get(name)?.at??-Infinity)<expect;
  const add=(name,count,now,kept,wait)=>{
    const p=pending.get(name);
    pending.set(name,{name,first:p?.first??now,last:now,count:(p?.count||0)+count,kept:kept||!!p?.kept,wait:Math.min(wait,p?.wait??wait)});
  };
  const tail=messages=>messages.filter(written).slice(-8).map(mark);
  function chat(title,messages,now){
    const lines=messages.filter(written);
    let fresh=null;
    if(open?.title!==title||!open.tail.length){
      // Nothing known yet. After a message Robin just sent, its own line shows where the answers start.
      const sent=open?.title===title&&expected(title,now)?lines.findLastIndex(m=>m.from==='me'&&m.text.slice(0,200)===waiting.get(title).text):-1;
      if(sent<0){open={title,tail:tail(lines)};return;}
      fresh=lines.slice(sent+1);
    }else fresh=added(open.tail,lines);
    // Scrolled far up: the known lines are off the page. Wait for them, and go by the list meanwhile.
    open.lost=!fresh;
    if(!fresh)return;
    for(const m of fresh){
      if(m.from!=='me')add(title,1,now,true,settle/2);
      // The owner answered by hand, so there is nothing to tell. What Robin sent itself does not count as that.
      else if(waiting.get(title)?.text!==m.text.slice(0,200))pending.delete(title);
    }
    if(lines.length)open.tail=tail(lines);
  }
  let over=[];
  function list(chats,now){
    const seen=new Map();
    for(const c of chats)if(!seen.has(c.name))seen.set(c.name,c);else if(c.unread>seen.get(c.name).unread)seen.set(c.name,c);
    // The owner wrote last, on the phone or anywhere else: what was waiting there is over. Robin's own sending is not that.
    for(const [name,c] of seen){
      if(!c.mine||c.unread)continue;
      const p=pending.get(name);
      if(p&&!((waiting.get(name)?.at??-Infinity)>=p.first))pending.delete(name);
      if(told.delete(name))over.push(name);
    }
    if(!known){known=new Map([...seen].map(([n,c])=>[n,c.unread]));return;}
    for(const [name,c] of seen){
      const before=known.get(name)||0;
      known.set(name,c.unread);
      if(c.unread>before){if((open?.title!==name||open.lost)&&(!c.muted||expected(name,now)))add(name,c.unread-before,now,false,settle);}
      else if(!c.unread&&!pending.get(name)?.kept)pending.delete(name);
    }
  }
  function step(chats,now=Date.now(),page=null){
    if(page?.title){
      // A chat that was just opened: its unread lines are judged by the list, later ones by the chat.
      if(open?.title!==page.title)open=null;
      list(chats,now);
      chat(page.title,page.messages||[],now);
    }else{open=null;list(chats,now);}
    const ready=[...pending.values()];
    if(!ready.some(p=>now-p.last>=p.wait||now-p.first>=longest))return [];
    pending.clear();
    for(const p of ready)told.add(p.name);
    return ready.map(({name,count})=>({name,count,...(expected(name,now)?{reply:true}:{})}));
  }
  // Robin is about to open a chat itself: what is unread now must not get lost by that.
  step.list=(chats,page=null,now=Date.now())=>{
    list(chats,now);
    if(page?.title&&page.title===open?.title)chat(page.title,page.messages||[],now);
  };
  // Chats that were announced and that the owner has answered since then. Each is given once.
  step.answered=()=>{const names=over;over=[];return names;};
  // Robin is sending into this chat. Whatever arrives after these messages is an answer.
  step.sending=(title,messages,text,now=Date.now())=>{
    if(open?.title===title)chat(title,messages,now);
    else open={title,tail:tail(messages)};
    waiting.set(title,{at:now,text:String(text).slice(0,200)});
    const p=pending.get(title);
    if(p)p.kept=true;
  };
  // Robin read this chat to the owner: that much is not news.
  step.read=(title,messages)=>{open={title,tail:tail(messages)};pending.delete(title);};
  return step;
}
module.exports={inbox,phrase,spoken};
