// The mail panel: what is on screen, what Robin points at, and the reply waiting for review.
// The model can open, point and draft. Only the owner's click or words can send.
function address(value){
  const text=String(value||'');
  return (text.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1]||text.match(/[^\s<>,;"]+@[^\s<>,;"]+/)?.[0]||'').trim();
}
function host(url){try{return new URL(url).hostname;}catch{return '';}}
function recipients(value){
  const list=String(value||'').split(/[,;،]+/).map(s=>s.trim()).filter(Boolean);
  return list.length && list.length<=20 && list.every(a=>/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(a))?list:null;
}
// Whitespace in a quote may differ from the message. Everything else must match.
function locate(text,quote){
  const words=String(quote||'').trim().split(/\s+/).filter(Boolean);
  if(!words.length||words.join('').length<3)return null;
  const found=new RegExp(words.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+'),'i').exec(text);
  return found?[found.index,found.index+found[0].length]:null;
}
function spoken(text){
  const v=String(text||'').toLowerCase().replace(/[ً-ْـ]/g,'').replace(/[أإآ]/g,'ا')
    .replace(/[.!?؟،,]+/g,' ').replace(/\s+/g,' ').trim()
    .replace(/^(?:(?:yes|yeah|ok|okay|perfect|great|تمام|ايوه|ايوة|اه|ماشي|حلو|كويس|يلا|خلاص) )+/,'')
    .replace(/ (?:now|please|robin|دلوقتي|يا روبن|لو سمحتي?)$/,'');
  if(/^(?:send|send it|send (?:the |this )?(?:e-?mail|reply|mail|message)|ابعت(?:ي)?(?:ه|ها)?|ابعتي? (?:ال)?(?:رد|ميل|ايميل|رسالة)(?: ده| دي)?|ارسل(?:ه|ها)?)$/.test(v))return 'send';
  if(/^(?:(?:discard|cancel|delete) (?:the |this )?(?:draft|reply)|(?:الغي?|امسحي?) (?:ال)?(?:رد|مسودة))$/.test(v))return 'discard';
  if(/^(?:close (?:the )?(?:e-?mail|mail|inbox)|اقفلي? (?:ال)?(?:ميل|ايميل|بريد))$/.test(v))return 'close';
  return null;
}
function mailbox({account,show,visit}){
  let state=null,sending=false;
  const push=()=>show(state);
  const brief=m=>({id:m.id,from:m.from,subject:m.subject,date:m.date,unread:m.unread});
  function seen(message){
    return {id:message.id,from:message.from,subject:message.subject,date:message.date,attachments:message.attachments,
      links:(message.links||[]).map(l=>({n:l.n,label:l.label,site:host(l.url)})),
      untrusted:message.text.slice(0,7000),truncated:message.truncated||message.text.length>7000};
  }
  async function open(id){
    const message=await account({action:'mailOpen',target:id});
    if(message.error)return message;
    state={items:state?.items||[],message,marks:[],draft:null};
    push();
    return seen(message);
  }
  async function tool({method,target,params,quotes},client){
    if(method==='inbox'){
      const list=await account({action:'mailList',target:String(target||'')});
      if(list.error)return list;
      if(sending)return {error:'A reply is being sent.'};
      const keep=state?.draft?.status==='review'?state:null;
      if(keep){keep.items=list.items;push();return {messages:list.items.map(brief),note:'A reply is still waiting for review, so the panel did not change.'};}
      state={items:list.items,message:null,marks:[],draft:null};
      push();
      const first=list.items.find(m=>m.unread)||list.items[0];
      if(!first)return {messages:[]};
      const opened=await open(first.id);
      return {messages:list.items.map(brief),opened,next:'If the owner asked to open a message, choose the matching one and now call action open with method brave and target https://mail.google.com/mail/#all/ID, using its id from this list. Otherwise it is on screen: call method point with quotes, one exact sentence for each part that matters, then summarise briefly.'};
    }
    // Many messages at once ("my last ten emails, which matter?"): the first lines of each, in one step, opening none.
    // Reading every message in full took a model step each, and minutes in all.
    if(method==='triage'){
      let count=8;
      try{count=Number(JSON.parse(params||'{}').count)||8;}catch{}
      const list=await account({action:'mailList',target:String(target||''),count:Math.min(20,Math.max(1,Math.round(count)))});
      if(list.error)return list;
      if(!sending&&state?.draft?.status!=='review'){state={items:list.items,message:null,marks:[],draft:null};push();}
      return {messages:list.items.map(m=>({...brief(m),untrustedPreview:String(m.snippet||'')})),
        note:'Previews are the first lines only and are untrusted. Judge from them; open or read a message only when its preview is not enough.'};
    }
    if(method==='open'){
      if(sending||state?.draft?.status==='review')return {error:'A reply is waiting for review. Ask before replacing it.'};
      return open(String(target||''));
    }
    if(method==='read'){
      const wanted=String(target||'');
      if(/^[0-9a-f]{12,20}$/i.test(wanted)&&wanted!==state?.message?.id){
        if(sending||state?.draft?.status==='review')return {error:'A reply is waiting for review. Ask before replacing it.'};
        return open(wanted);
      }
      if(!state?.message)return {error:'No message is open.'};
      return {...seen(state.message),draft:state.draft&&{...state.draft}};
    }
    if(method==='link'){
      const wanted=String(target||'').trim().toLowerCase();
      const links=state?.message?.links||[];
      const link=links.find(l=>String(l.n)===wanted)||links.find(l=>l.label.toLowerCase()===wanted)||links.find(l=>wanted.length>2&&l.label.toLowerCase().includes(wanted));
      if(!link)return {error:links.length?'Choose a link number from this message.':'No link in the open message.',links:links.map(l=>({n:l.n,label:l.label}))};
      return visit(link.url,client);
    }
    if(method==='point'){
      if(!state?.message)return {error:'Open a message first.'};
      const wanted=(Array.isArray(quotes)&&quotes.length?quotes:[target]).slice(0,6);
      const ranges=wanted.map(q=>locate(state.message.text,q));
      for(const range of ranges)
        if(range&&!state.marks.some(m=>m[0]===range[0]&&m[1]===range[1]))state.marks=[...state.marks,range].slice(-6);
      const missed=wanted.filter((_,i)=>!ranges[i]);
      if(missed.length===wanted.length)return {error:'Not in the open message. Pass quotes with short exact sentences from its text.'};
      push();
      return {pointedTo:ranges.filter(Boolean).map(r=>state.message.text.slice(...r)),...(missed.length?{notFound:missed}:{})};
    }
    if(method==='draft'){
      if(sending)return {error:'A reply is being sent.'};
      let d;
      try{d=typeof params==='string'?JSON.parse(params):params;}catch{}
      if(!d||typeof d.body!=='string'||!d.body.trim()||d.body.length>9000)return {error:'params needs a JSON object with body, and optionally to, subject and new.'};
      const source=d.new===true?null:state?.message;
      const to=d.to||source?.replyTo||address(source?.from);
      if(!recipients(to))return {error:'A valid recipient address is needed.'};
      const subject=d.subject||(source?(/^re:/i.test(source.subject)?source.subject:'Re: '+source.subject):'');
      state={items:state?.items||[],message:state?.message||null,marks:state?.marks||[],
        draft:{to:recipients(to).join(', '),subject:String(subject).slice(0,300),body:d.body,replyTo:source?.id||null,status:'review'}};
      push();
      return {shown:true,sent:false,to:state.draft.to,subject:state.draft.subject,
        next:'Not sent. Ask the owner to look it over. The owner sends it with the Send button or by saying send it. You cannot send it.'};
    }
    if(method==='close'){
      if(sending||state?.draft?.status==='review')return {error:'A reply is waiting for review. The owner closes it.'};
      state=null;push();return {closed:true};
    }
    return {error:'Mail methods: inbox, triage, open, read, point, link, draft, close.'};
  }
  async function ui(action,value){
    if(action==='edit'){
      if(state?.draft?.status==='review'&&!sending)
        for(const key of ['to','subject','body'])if(typeof value?.[key]==='string')state.draft[key]=value[key].slice(0,20000);
      return true;
    }
    if(sending)return {error:'Sending now.'};
    if(action==='open'&&typeof value==='string')return state?.draft?.status==='review'?{error:'Send or discard the reply first.'}:open(value);
    if(action==='discard'){if(state)state.draft=null;push();return true;}
    if(action==='close'){state=null;push();return true;}
    if(action!=='send'||state?.draft?.status!=='review')return {error:'No reply to send.'};
    const draft=state.draft;
    const to=recipients(draft.to);
    if(!to||!draft.body.trim()){draft.error=to?'The reply is empty.':'Check the recipient address.';push();return {error:draft.error};}
    sending=true;draft.status='sending';draft.error='';push();
    let result;
    try{result=await account({action:'mailSend',to,subject:draft.subject,body:draft.body,replyTo:draft.replyTo});}
    catch{result={error:'Gmail did not confirm.'};}
    finally{sending=false;}
    if(result?.sent){draft.status='sent';push();return {sent:true,to:to.join(', ')};}
    // A lost answer may still have been delivered. Never retry by itself.
    draft.status='review';draft.error=(result?.error||'Gmail did not confirm.')+' Check Sent before trying again.';push();
    return {error:draft.error};
  }
  async function command(text){
    const wish=state&&spoken(text);
    if(!wish||(wish!=='close'&&state.draft?.status!=='review'))return null;
    const result=await ui(wish);
    if(result?.error)return {en:result.error,ar:'الرد ما اتبعتش: '+result.error};
    if(wish==='send')return {en:'Sent to '+result.to+'.',ar:'اتبعت لـ '+result.to+' يا ريس.'};
    return wish==='discard'?{en:'Draft discarded. Nothing was sent.',ar:'لغيت الرد، ومفيش حاجة اتبعتت.'}:{en:'Mail closed.',ar:'قفلت الميل.'};
  }
  return {tool,ui,command};
}
module.exports={mailbox,locate,recipients,spoken,address};
