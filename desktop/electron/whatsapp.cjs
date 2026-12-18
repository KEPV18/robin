// The owner's WhatsApp, in Robin's own tab. Sign-in is the normal QR code and stays on this computer.
// Page structure and the send checks come from the owner's whatsapp-ahmed-training script.
const HOME='https://web.whatsapp.com/';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const flat=text=>String(text||'').replace(/[‎‏‪-‮⁦-⁩]/g,'').replace(/ /g,' ').replace(/\s+/g,' ').trim();
const key=text=>flat(text).normalize('NFKC').toLowerCase();
// WhatsApp draws emojis as pictures, so a sent message is recognised by its letters and numbers.
const letters=text=>key(text).replace(/[^\p{L}\p{N}]+/gu,'');
// 01xxxxxxxxx and +20… are the same person.
function phone(value){
  const text=String(value||'').trim();
  if(!/^[+\d\s().-]+$/.test(text))return null;
  let digits=text.replace(/\D/g,'').replace(/^00/,'');
  if(/^01\d{9}$/.test(digits))digits='2'+digits;
  else if(/^1\d{9}$/.test(digits)&&!text.startsWith('+'))digits='20'+digits;
  return /^\d{10,15}$/.test(digits)&&!digits.startsWith('0')?digits:null;
}
// The play button of a voice message, as a function of its row.
const PLAY=`row=>[...row.querySelectorAll('button,[role="button"]')].find(b=>/play voice|تشغيل (?:الرسالة الصوتية|المقطع الصوتي)/i.test(b.getAttribute('aria-label')||''))||(i=>i&&(i.closest('button,[role="button"]')||i))(row.querySelector('[data-icon="audio-play"],[data-icon="ptt-play"],[data-testid="audio-play"],[data-testid="ptt-play"]'))`;
// Takes the sound of one voice message from the page: press play without any noise, copy what the player got, stop it.
const HEAR=row=>`(async()=>{
  if(!window.robinEar){
    const ear=window.robinEar={on:false,media:null},play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(){if(ear.on){this.muted=true;ear.media=this;}return play.apply(this,arguments);};
  }
  const ear=window.robinEar,row=document.querySelectorAll('#main div[role="row"]')[${Number(row)}],play=()=>(${PLAY})(row);
  let button=row&&play();
  if(row&&!button){
    // Not on this computer yet: fetch it first, then the play button appears.
    const get=[...row.querySelectorAll('button,[role="button"]')].find(b=>/download|تنزيل|تحميل/i.test(b.getAttribute('aria-label')||''));
    if(get){
      row.scrollIntoView({block:'center'});get.click();
      for(let i=0;i<120&&!(button=play());i++)await new Promise(r=>setTimeout(r,250));
      if(!button)return {error:'it could not be downloaded; the phone may be offline'};
    }
  }
  if(!button)return {error:'no play button'};
  row.scrollIntoView({block:'center'});ear.on=true;ear.media=null;button.click();
  try{
    for(let i=0;i<60&&!(ear.media&&(ear.media.currentSrc||ear.media.src));i++)await new Promise(r=>setTimeout(r,250));
    const media=ear.media;
    if(!media)return {error:'it did not play'};
    const blob=await (await fetch(media.currentSrc||media.src)).blob();
    media.pause();media.muted=false;
    if(blob.size>24e6)return {error:'too long'};
    return {data:await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result.split(',')[1]);r.onerror=no;r.readAsDataURL(blob);})};
  }catch(e){return {error:String(e.message||e).slice(0,80)};}finally{ear.on=false;}
})()`;
// Runs inside the page. Reads only what is on screen.
const PAGE=`(()=>{
  const flat=t=>String(t||'').replace(/[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/g,'').replace(/\\u00a0/g,' ').trim();
  const VOICE=${PLAY};
  const main=document.querySelector('#main'),composer=main&&main.querySelector('footer div[contenteditable="true"]');
  const title=main&&(main.querySelector('[data-testid="conversation-info-header-chat-title"]')||main.querySelector('header span[title]'));
  const rows=main?[...main.querySelectorAll('div[role="row"]')]:[];
  const messages=rows.map(row=>{
    const holder=row.querySelector('[data-pre-plain-text]'),stamp=holder&&holder.getAttribute('data-pre-plain-text')||'';
    // A reply carries the older message it answers inside it. That part belongs to somebody else, so it is kept apart.
    const texts=[...(holder||row).querySelectorAll('.selectable-text')].filter(e=>!e.parentElement.closest('.selectable-text'));
    const quote=row.querySelector('[data-testid="quoted-message"],[aria-label="Quoted message"],[aria-label*="مقتبسة"],[aria-label*="مقتبس"]')||(q=>q&&(q.closest('[role="button"]')||q.parentElement.parentElement))(row.querySelector('.quoted-mention'));
    const own=texts.filter(e=>!quote||!quote.contains(e)),older=quote?null:own.length>1?own[0].closest('[role="button"]')||own[0]:null;
    const cut=quote||older,outside=sel=>[...row.querySelectorAll(sel)].filter(e=>!cut||!cut.contains(e));
    const without=t=>{const q=cut?flat(cut.innerText):'';return flat(q?flat(t).replace(q,''):t);};
    const labels=outside('span[aria-label]').map(s=>flat(s.getAttribute('aria-label'))),state=labels.find(a=>/^(Sent|Delivered|Read|Played|Pending|تم الإرسال|تم التسليم|مقروءة?|تم التشغيل|قيد الانتظار)$/i.test(a))||'';
    const mine=outside('.message-out').length>0||!!row.closest('.message-out')||labels.some(a=>/^(You|أنت)\\s*:$/i.test(a));
    const name=flat((stamp.match(/\\]\\s*(.*?):\\s*$/)||[])[1])||(labels.find(a=>/:$/.test(a))||'').replace(/\\s*:$/,'')||flat((outside('[data-testid="author"]')[0]||{}).textContent);
    const voice=!!VOICE(row)||!!row.querySelector('[data-testid="ptt_audio_body"],button[aria-label="Download voice message"]')||labels.some(a=>/^(voice message|رسالة صوتية)$/i.test(a)),media=voice?'[voice message]':outside('img[src^="blob:"]').length?'[picture]':'';
    const said=cut?flat(cut.innerText).split('\\n').map(flat).filter(Boolean):[],who=said.length>1?said[0]:'',what=(who?said.slice(1):said).join(' ');
    return {row:rows.indexOf(row),from:mine?'me':name||(title?flat(title.getAttribute('title')||title.textContent):''),time:flat((stamp.match(/^\\[(.*?)\\]/)||[])[1])||(voice?(without(row.innerText).match(/\\d{1,2}:\\d{2}\\s?(?:[AP]M|ص|م)/i)||[''])[0]:''),
      text:(voice?media:flat(own.length?own.at(-1).innerText:without((holder||row).innerText))||media).slice(0,1500),
      ...(voice?{voice:rows.indexOf(row),length:(without(row.innerText).match(/\\d{1,2}:\\d{2}(?!\\s?[AP]M)/)||[''])[0]}:{}),
      ...(what?{replyingTo:{from:/^(you|أنت)$/i.test(who)?'me':who,text:(/^\\d{1,2}:\\d{2}$/.test(what)?'[voice message, '+what+']':what).slice(0,300)}}:{}),
      shortened:!!row.querySelector('[data-testid="caption-read-more-button"]'),state};
  }).filter(m=>m.text&&!/end-to-end encrypted|مشفرة تمامًا/i.test(m.text));
  // Search results have a Messages part: lines that contain the words, under the name of their chat. Those are not chats.
  const heads=[...document.querySelectorAll('#pane-side span,#pane-side div')].filter(e=>!e.children.length&&/^(messages|الرسائل|رسائل)$/i.test(flat(e.textContent))&&!e.closest('[role="gridcell"]')).map(e=>e.getBoundingClientRect().top);
  const below=heads.length?Math.min(...heads):Infinity;
  const chats=[...document.querySelectorAll('#pane-side [role="listitem"],#pane-side [role="row"]')].map(row=>{
    const name=row.querySelector('span[title]'),box=row.getBoundingClientRect(),badge=[...row.querySelectorAll('[aria-label]')].map(e=>e.getAttribute('aria-label')).find(a=>/unread|غير مقروء/i.test(a));
    const lines=flat(row.innerText).split('\\n').map(flat).filter(Boolean),label=name?flat(name.getAttribute('title')):'';
    return {name:label,hit:box.top>below,muted:!!row.querySelector('[data-icon*="muted"],[data-testid*="muted"],[aria-label*="muted" i],[aria-label*="مكتوم"]'),unread:badge?Number((badge.match(/\\d+/)||[1])[0]):0,mine:[...row.querySelectorAll('svg title')].some(e=>/^wds-ic-(?:read|delivered|sent|played|check|dbl-?check|pending|time|clock)(?![a-z])/i.test(flat(e.textContent)))||[...row.querySelectorAll('[data-icon]')].some(e=>/^(?:status|msg|wds-ic)-(?:dbl-?check|check|time|read|delivered|sent|pending)/i.test(e.getAttribute('data-icon')))||[...row.querySelectorAll('[aria-label]')].some(e=>/^(?:Sent|Delivered|Read|Played|Pending|You:|تم الإرسال|تم التسليم|مقروءة?|تم التشغيل|قيد الانتظار|أنت:)$/i.test(flat(e.getAttribute('aria-label'))))||lines.some(l=>l!==label&&/^(?:You reacted |تفاعلت )/i.test(l)),last:lines.filter(l=>l!==label).slice(0,3).join(' · ').slice(0,200),talk:lines.some(l=>l!==label&&l.length>1&&!/^(\\d{1,2}:\\d{2}\\s?([ap]m|ص|م)|\\d+|\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}|today|yesterday|أمس|اليوم|\\w+day)$/i.test(l)&&!/unread message|غير مقروء/i.test(l)),top:box.top,x:box.left+box.width/2,y:box.top+box.height/2};
  }).filter((c,i,all)=>c.name&&all.findIndex(o=>o.name===c.name&&Math.abs(o.top-c.top)<4)===i).sort((a,b)=>a.top-b.top);
  const dialog=[...document.querySelectorAll('div[role="dialog"],[data-animate-modal-body]')].map(d=>flat(d.innerText)).filter(Boolean).join(' ').slice(0,200);
  return {signedIn:!!document.querySelector('#pane-side'),qr:!!document.querySelector('canvas[aria-label],div[data-ref] canvas,[data-testid="qrcode"]'),
    open:!!main,title:title?flat(title.getAttribute('title')||title.textContent):'',composer:composer?flat(composer.innerText):null,readOnly:!!main&&!composer,
    messages,chats,dialog,searching:!!(q=>q&&(q.value??q.innerText).trim())(document.querySelector('input[data-tab="3"],div[contenteditable="true"][data-tab="3"]')),fresh:!window.robinOld,url:location.href};
})()`;
const FOCUS=selector=>`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;e.focus();if(e.select)e.select();else{const r=document.createRange();r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r);}return true;})()`;
const COMPOSER='#main footer div[contenteditable="true"]';
const SEARCH='input[data-tab="3"],div[contenteditable="true"][data-tab="3"]';
const SEND=`(()=>{const b=document.querySelector('#main footer button[aria-label="Send"],#main footer button[aria-label="إرسال"],#main footer [data-testid="compose-btn-send"]');if(!b)return false;(b.closest('button')||b).click();return true;})()`;

function whatsapp({page,ask,hear,follow=null,wait=pause,limit=25000}){
  const look=wc=>wc.executeJavaScript(PAGE);
  async function until(wc,test,ms=limit){
    const end=Date.now()+ms;
    let state;
    do{
      state=await look(wc).catch(()=>null);
      if(state&&test(state))return state;
      await wait(200);
    }while(Date.now()<end);
    return null;
  }
  const press=(wc,keyCode,modifiers=[])=>{wc.robinKeys=true;try{for(const type of ['keyDown',...(keyCode==='Enter'?['char']:[]),'keyUp'])wc.sendInputEvent({type,keyCode,modifiers});}finally{wc.robinKeys=false;}};
  async function ready(quiet){
    const wc=page(quiet);
    if(wc.error)return wc;
    const state=await until(wc,s=>s.signedIn||s.qr,40000);
    if(!state)return {error:'WhatsApp did not finish loading. It is open on screen; check it, then try again.'};
    if(!state.signedIn)return {error:'WhatsApp needs a one-time sign-in. The QR code is on screen in Robin: on the phone open WhatsApp, Settings, Linked devices, Link a device, and scan it.',signIn:true};
    return {wc,state};
  }
  async function search(wc,text){
    // Keys can get lost while the page is busy, so the box itself is checked.
    for(let i=0;i<4;i++){
      if(!await wc.executeJavaScript(FOCUS(SEARCH)))return false;
      if(text)await wc.insertText(text);else press(wc,'Backspace');
      let there=false;
      for(let n=0;n<(text?9:4)&&!there;n++){
        await wait(100);
        there=key(await wc.executeJavaScript(`(()=>{const e=document.querySelector(${JSON.stringify(SEARCH)});return e?String(e.value??e.innerText):'';})()`))===key(text);
      }
      if(there)break;
    }
    // The results follow a moment after the words. An emptied box needs no waiting.
    if(text)await wait(700);
    return true;
  }
  async function openPick(wc,pick){
    for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,x:Math.round(pick.x),y:Math.round(pick.y),button:'left',clickCount:1});
    const there=s=>s.open&&key(s.title)===key(pick.name);
    const open=await until(wc,there,3500);
    if(open)return open;
    // The list moved under the click, or the page is shown in another size: press the row itself.
    await wc.executeJavaScript(`(()=>{const flat=t=>String(t||'').replace(/[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]/g,'').replace(/\\u00a0/g,' ').trim(),middle=e=>{const b=e.getBoundingClientRect();return b.top+b.height/2;};
      const e=[...document.querySelectorAll('#pane-side span[title]')].filter(e=>flat(e.getAttribute('title'))===${JSON.stringify(flat(pick.name))}).sort((a,b)=>Math.abs(middle(a)-${Math.round(pick.y)})-Math.abs(middle(b)-${Math.round(pick.y)}))[0];
      if(e)for(const type of ['mousedown','mouseup','click'])e.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,view:window,button:0}));return !!e;})()`);
    return until(wc,there,6000);
  }
  // A heard name is often spelled another way, so offer what its single words find.
  async function nearNames(wc,target){
    const names=new Set();
    for(const word of flat(target).split(' ').filter(w=>w.length>2).slice(0,3)){
      await search(wc,word);
      for(const c of (await look(wc)).chats)if(!c.hit&&key(c.name).includes(key(word)))names.add(c.name);
    }
    await search(wc,'');
    return {error:'No chat or contact with that name.',...(names.size?{similar:[...names].slice(0,12),note:'If one of these is clearly the same person spelled another way, repeat with that exact name. Otherwise ask the owner.'}:{})};
  }
  // Open exactly one chat, or say which ones could be meant.
  async function openChat(wc,target){
    const number=phone(target),wanted=key(target);
    if(number){
      // WhatsApp removes the number from the address once the chat is open, so a fresh page with an open chat is the proof.
      await wc.executeJavaScript('window.robinOld=1');
      await wc.loadURL(HOME+'send?phone='+number).catch(()=>{});
      const state=await until(wc,s=>s.fresh&&s.signedIn&&s.open&&!!s.title||/isn.t on whatsapp|invalid|غير صحيح|ليس على واتساب/i.test(s.dialog),40000);
      if(!state)return {error:'That chat did not open.'};
      if(!state.open)return {error:'This number is not on WhatsApp.'};
      const shown=state.title.replace(/\D/g,'');
      if(/^[+\d\s()-]+$/.test(state.title)&&shown.length>=10&&shown!==number)return {error:'Another chat opened. Nothing was done.'};
      return {state,number};
    }
    const current=await look(wc);
    if(current.open&&key(current.title)===wanted)return {state:current};
    if(!await search(wc,flat(target)))return {error:'WhatsApp search was not found on the page.'};
    const found=await until(wc,s=>s.chats.some(c=>!c.hit&&key(c.name).includes(wanted)),6000);
    const matches=(found?.chats||[]).filter(c=>!c.hit&&key(c.name).includes(wanted)),whole=matches.filter(c=>key(c.name)===wanted);
    // Part of a name is enough when every match is the same full name.
    const exact=whole.length?whole:matches.length&&matches.every(c=>key(c.name)===key(matches[0].name))?matches:[];
    // The search can list one person twice: the chat, and an empty one made when the contact was saved. The one with a conversation is meant.
    const talk=exact.filter(c=>c.talk),one=exact.length>1&&talk.length===1?talk[0]:null;
    if(exact.length>1&&!one){
      await search(wc,'');
      return {error:'Several chats have this name. Ask the owner which one, or use the phone number as target.',matches:exact.slice(0,8).map(({name,last})=>({name,last}))};
    }
    const pick=one||(exact.length===1?exact[0]:!exact.length&&matches.length===1?matches[0]:null);
    if(!pick){
      await search(wc,'');
      return matches.length?{error:'More than one chat matches. Ask the owner which one.',matches:matches.slice(0,8).map(c=>c.name)}:await nearNames(wc,target);
    }
    const state=await openPick(wc,pick);
    await search(wc,'');
    return state?{state}:{error:'That chat did not open.'};
  }

  // Save one number under its name. A different saved name is replaced, and the old one is reported.
  const FIELD='[data-testid="contact-first-name-input"]',DRAWER='[data-testid="drawer-right"]';
  const FORM=`(()=>{const text=e=>e?String(e.innerText??'').trim():'',d=document.querySelector('${DRAWER}'),f=document.querySelector('${FIELD}'),p=document.querySelector('input[data-testid="phone-number-input"]');
    const all=[...document.querySelectorAll('button,[role="button"]')],save=all.find(x=>/^(save contact|save|حفظ جهة الاتصال|حفظ)$/i.test((x.getAttribute('aria-label')||text(x)).trim()));
    return {drawer:text(d).slice(0,400),edit:all.some(x=>['Edit','تعديل'].includes(x.getAttribute('aria-label'))),add:!!d&&[...d.querySelectorAll('button,[role="button"]')].some(x=>/^(add|إضافة)$/i.test(text(x))),
      labels:d?[...d.querySelectorAll('button,[role="button"]')].map(x=>x.getAttribute('aria-label')||text(x)).join('|').slice(0,160):'no panel',form:!!f,name:f?(f.value??text(f)):'',phone:p?p.value.replace(/\\D/g,''):'',save:!!save&&save.getAttribute('aria-disabled')!=='true'&&!save.disabled,header:!!document.querySelector('[data-testid="conversation-info-header-button"],[data-testid="conversation-info-header"]')};})()`;
  const CLICK={
    info:`(()=>{const w=document.querySelector('.app-wrapper-web');if(w)w.scrollTop=0;const b=document.querySelector('[data-testid="conversation-info-header-button"]')||document.querySelector('[data-testid="conversation-info-header"]');if(b)b.click();return !!b;})()`,
    edit:`(()=>{const b=[...document.querySelectorAll('button,[role="button"]')].find(x=>['Edit','تعديل'].includes(x.getAttribute('aria-label')));if(b)b.click();return !!b;})()`,
    add:`(()=>{const b=[...document.querySelectorAll('${DRAWER} button,${DRAWER} [role="button"]')].find(x=>/^(add|إضافة)$/i.test((x.innerText||'').trim()));if(b)b.click();return !!b;})()`,
    save:`(()=>{const b=[...document.querySelectorAll('button,[role="button"]')].find(x=>/^(save contact|save|حفظ جهة الاتصال|حفظ)$/i.test((x.getAttribute('aria-label')||x.innerText||'').trim()));if(!b||b.disabled||b.getAttribute('aria-disabled')==='true')return false;b.click();return true;})()`,
    ok:`(()=>{for(const b of document.querySelectorAll('div[role="dialog"] button,[data-animate-modal-body] button'))if(/^(ok|موافق|got it|close|إغلاق)$/i.test((b.innerText||'').trim())){b.click();return true;}return false;})()`,
  };
  async function form(wc,test,ms=8000){
    const end=Date.now()+ms;
    let state;
    do{
      state=await wc.executeJavaScript(FORM).catch(()=>null);
      if(state&&test(state))return state;
      await wait(300);
    }while(Date.now()<end);
    return null;
  }
  const sameNumber=(shown,number)=>shown.length>=8&&number.endsWith(shown.slice(-9));
  const numberIn=text=>(text.split('\n').find(l=>/^\+?[\d\s()-]{9,}$/.test(l.trim()))||'').replace(/\D/g,'');
  async function openInfo(wc){
    // The button toggles, so a drawer left open is closed first.
    const now=await form(wc,s=>s.header,12000);
    if(!now)return null;
    if(now.drawer){await wc.executeJavaScript(CLICK.info);await form(wc,s=>!s.drawer,4000);}
    await wc.executeJavaScript(CLICK.info);
    return form(wc,s=>s.drawer.length>15&&(s.edit||s.add),12000);
  }
  async function saveName({name,phone:number}){
    const session=await ready(true);
    if(session.error)return {status:session.signIn?'signedOut':'failed',detail:session.error.slice(0,90)};
    const {wc}=session,wanted=key(name);
    const leave=async result=>{press(wc,'Escape');await wait(300);return result;};
    // Open by number, never by search: a person without an earlier chat is not in the list.
    const chat=await openChat(wc,'+'+number);
    if(chat.error)return /not on WhatsApp/.test(chat.error)?{status:'notOnWhatsApp',detail:'+'+number}:{status:'failed',detail:chat.error};
    await wait(800);
    const info=await openInfo(wc);
    if(!info){
      const s=await form(wc,()=>true,1000);
      return leave({status:'failed',detail:`contact details did not open: header ${s?.header}, buttons ${s?.labels}`});
    }
    const shown=numberIn(info.drawer);
    if(shown&&!sameNumber(shown,number))return leave({status:'failed',detail:'another number was shown'});
    let old='';
    const good=()=>old?{status:'renamed',detail:'was '+old}:{status:'saved'};
    // Uneven short pauses between the steps, as a person would make.
    const calm=()=>wait(900+Math.random()*2600);
    await calm();
    if(info.edit){
      await wc.executeJavaScript(CLICK.edit);
      const current=await form(wc,s=>s.form&&s.name,5000);
      if(!current)return leave({status:'failed',detail:'saved name could not be read'});
      if(key(current.name)===wanted)return leave({status:'already'});
      old=flat(current.name);
    }else{
      await calm();
      await wc.executeJavaScript(CLICK.add);
    }
    const blank=await form(wc,s=>s.form,6000);
    if(!blank)return leave({status:'failed',detail:'the new contact form did not open'});
    if(blank.phone&&!sameNumber(blank.phone,number))return leave({status:'failed',detail:'the number could not be confirmed'});
    let typed=null;
    for(let i=0;i<3&&!typed;i++){
      await wc.executeJavaScript(FOCUS(FIELD));
      press(wc,'Backspace');
      await wait(250);
      // The second way types inside the page itself, for when the window does not take input.
      if(i%2)await wc.executeJavaScript(`document.execCommand('selectAll');document.execCommand('insertText',false,${JSON.stringify(name)})`);
      else await wc.insertText(name);
      typed=await form(wc,s=>key(s.name)===wanted&&s.save,4000);
    }
    if(!typed){
      const s=await form(wc,()=>true,1000);
      return leave({status:'failed',detail:`the name could not be typed: field "${s?.name}", save ready ${s?.save}`});
    }
    await calm();
    await wc.executeJavaScript(CLICK.save);
    const refused=s=>/can.t save|تعذر حفظ|لا يمكن حفظ/i.test(s.dialog);
    const after=await until(wc,s=>refused(s)||key(s.title)===wanted,9000);
    if(after&&refused(after)){await wc.executeJavaScript(CLICK.ok);return leave({status:'throttled'});}
    if(after)return leave(good());
    // The title may stay a username, so read the saved name itself.
    const again=await openInfo(wc);
    if(again?.edit){
      await wc.executeJavaScript(CLICK.edit);
      const stored=await form(wc,s=>s.form&&s.name,5000);
      if(stored&&key(stored.name)===wanted)return leave(good());
    }
    return leave({status:'failed',detail:'saving was not confirmed'});
  }
  // Voice messages of both sides, as text. Each one is heard once.
  const heard=new Map();
  async function listen(wc,state,count){
    if(!hear)return;
    const voices=state.messages.slice(-count).filter(m=>m.voice!==undefined).slice(-6),todo=[];
    const same=(a,b)=>a.voice!==undefined&&a.length===b.length&&a.time===b.time&&a.from===b.from;
    const id=m=>[state.title,m.from,m.time,m.length,state.messages.filter(o=>same(o,m)).indexOf(m)].join('|');
    for(const m of voices){
      if(heard.has(id(m)))continue;
      const sound=await wc.executeJavaScript(HEAR(m.voice),true).catch(e=>({error:String(e.message||e).slice(0,80)}));
      if(sound.data)todo.push([m,sound.data]);else m.text='[voice message, could not be opened: '+sound.error+']';
      await wait(300);
    }
    if(todo.length){
      const texts=await hear(todo.map(([,data])=>data));
      todo.forEach(([m],i)=>{if(texts[i]?.text)heard.set(id(m),texts[i].text);else m.text='[voice message, '+(texts[i]?.error||'no words were heard')+']';});
    }
    for(const m of voices)if(heard.has(id(m)))m.text='[voice message, heard by Robin] '+heard.get(id(m));
  }
  // Take back one of the owner's own messages, for everyone. "Delete for me" is never pressed: the other side would still see it.
  async function unsend(wc,state,part,client){
    const gone=/you deleted this message|(?:لقد )?حذفت هذه الرسالة/i,wanted=key(part);
    const mine=s=>s.messages.filter(m=>m.from==='me'&&!gone.test(m.text));
    const pick=mine(state).filter(m=>!wanted||key(m.text).includes(wanted)).at(-1);
    if(!pick)return {error:wanted?'None of the owner\'s own messages on screen contains that text. Read the chat and use words from it.':'There is no message of the owner on screen.',chat:state.title};
    if(!await ask({title:'Delete this WhatsApp message for everyone?',detail:'In: '+state.title+'\n\n'+pick.text.slice(0,600),
      explanation:'It disappears for everyone in the chat, and WhatsApp shows that a message was deleted.',confirm:'Delete for everyone'},client,undefined,'delete'))return {error:'Not deleted. The owner did not approve it.'};
    const now=await look(wc),again=mine(now).filter(m=>m.text===pick.text&&m.time===pick.time).at(-1);
    if(client.destroyed||key(now.title)!==key(state.title)||!again)return {error:'The chat changed while waiting. Nothing was deleted.'};
    const count=mine(now).length;
    const at=await wc.executeJavaScript(`(()=>{const r=document.querySelectorAll('#main div[role="row"]')[${again.row}];if(!r)return null;r.scrollIntoView({block:'center'});const b=(r.querySelector('[data-pre-plain-text]')||r.querySelector('.message-out')||r).getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2};})()`);
    if(!at)return {error:'The message was not found on the page.'};
    // The small menu arrow exists only under the mouse.
    for(const dx of [-6,0])wc.sendInputEvent({type:'mouseMove',x:Math.round(at.x+dx),y:Math.round(at.y)});
    const press1=code=>wc.executeJavaScript(code,true).catch(()=>false);
    const tryFor=async(code,ms)=>{const end=Date.now()+ms;do{if(await press1(code))return true;await wait(250);}while(Date.now()<end);return false;};
    const back=async error=>{for(let i=0;i<2;i++){press(wc,'Escape');await wait(300);}return {error};};
    const menu=`(()=>{const r=document.querySelectorAll('#main div[role="row"]')[${again.row}];if(!r)return false;for(const t of ['mouseover','mouseenter','mousemove'])(r.querySelector('[data-pre-plain-text]')||r).dispatchEvent(new MouseEvent(t,{bubbles:true}));const i=r.querySelector('[aria-label="Context menu"],[aria-label="قائمة السياق"],[data-icon="down-context"],[data-icon="ic-chevron-down-menu"],[data-testid="icon-down-context"]');if(!i)return false;(i.closest('button,[role="button"]')||i).click();return true;})()`;
    if(!await tryFor(menu,4000))return back('The menu of that message did not open. Nothing was deleted.');
    const button=(scope,words)=>`(()=>{const ok=new RegExp(${JSON.stringify(words)},'i');const b=[...document.querySelectorAll(${JSON.stringify(scope)})].find(e=>ok.test((e.innerText||e.getAttribute('aria-label')||'').trim())&&e.getClientRects().length);if(!b)return false;b.click();return true;})()`;
    if(!await tryFor(button('[role="menuitem"],[role="application"] li,[role="menu"] [role="button"],li[role="button"],[data-animate-dropdown-item]','^(?:delete|حذف)$'),4000))return back('WhatsApp offers no delete for that message. Nothing was deleted.');
    const dialog='div[role="dialog"] button,div[role="dialog"] [role="button"],[data-animate-modal-body] button,[data-animate-modal-popup] button',everyone=button(dialog,'^(?:delete for everyone|(?:ال)?حذف (?:لدى|من عند|عند|ل)?\\s?(?:الجميع|لجميع|للجميع))$');
    if(!await tryFor(everyone,2500)){
      // Some versions first mark the message and show a bin below.
      await press1(button('#main footer button,#main button[aria-label],#main [role="button"][aria-label]','^(?:delete|delete messages?|حذف|حذف الرسائل?)$'));
      if(!await tryFor(everyone,3500))return back('WhatsApp does not offer "Delete for everyone" for that message any more, perhaps because it is too old. Nothing was deleted.');
    }
    const after=await until(wc,s=>mine(s).length<count,10000);
    await press1(button('div[role="dialog"] button','^(?:ok|موافق|حسنًا)$'));
    return after?{deletedForEveryone:true,chat:state.title,message:pick.text.slice(0,300)}:{unknown:true,chat:state.title,error:'Delete for everyone was pressed, but the message still shows. Check the screen.'};
  }
  // Put one emoji on a message. The message and the result are checked on the page itself.
  async function react(wc,state,{text,emoji,from,remove},client){
    const wanted=key(text),whose=/^(?:me|mine|my|owner)$/i.test(String(from||''))?'me':'them';
    const fits=m=>(whose==='me')===(m.from==='me')&&(!wanted||key(m.text).includes(wanted)),pick=state.messages.filter(fits).at(-1);
    if(!pick)return {error:wanted?'No message on screen contains that text. Read the chat and use words from the message.':'There is no such message on screen.',chat:state.title};
    const bare=value=>String(value||'').replace(/[\ufe0e\ufe0f\u{1f3fb}-\u{1f3ff}]/gu,''),face=bare(emoji);
    if(!await ask({title:remove?'Remove this WhatsApp reaction?':'React to this WhatsApp message?',detail:(remove?'Remove ':'')+emoji+'  In: '+state.title+'\n\n'+pick.text.slice(0,600),
      explanation:'Everyone in the chat can see the reaction.',confirm:remove?'Remove':'React'},client,undefined,'react'))return {error:'No reaction. The owner did not approve it.'};
    const now=await look(wc),again=now.messages.filter(m=>m.text===pick.text&&m.time===pick.time&&m.from===pick.from).at(-1);
    if(client.destroyed||key(now.title)!==key(state.title)||!again)return {error:'The chat changed while waiting. Nothing was done.'};
    const row=`document.querySelectorAll('#main div[role="row"]')[${again.row}]`,BARE=`const bare=v=>String(v||'').replace(/[\\ufe0e\\ufe0f\\u{1f3fb}-\\u{1f3ff}]/gu,''),face=${JSON.stringify(face)},has=e=>[e.getAttribute('aria-label'),e.getAttribute('data-emoji'),...[...e.querySelectorAll('img[alt],[aria-label],[data-emoji]')].flatMap(x=>[x.getAttribute('alt'),x.getAttribute('aria-label'),x.getAttribute('data-emoji')]),e.textContent].some(v=>v&&bare(v).includes(face));`;
    const run=code=>wc.executeJavaScript(code,true).catch(()=>false);
    const tryFor=async(code,ms)=>{const end=Date.now()+ms;do{const got=await run(code);if(got)return got;await wait(250);}while(Date.now()<end);return false;};
    // The small bubble under the message. One's own reaction is there when the emoji is in it.
    const shown=`(()=>{${BARE}const r=${row};return !!r&&[...r.querySelectorAll('[data-testid="reaction-bubble"],button[aria-haspopup][aria-label*="reaction" i],button[aria-label*="تفاعل"]')].some(has);})()`;
    const before=await run(shown);
    const back=async error=>{for(let i=0;i<2;i++){press(wc,'Escape');await wait(250);}return {error,chat:state.title};};
    const at=await run(`(()=>{const r=${row};if(!r)return null;r.scrollIntoView({block:'center'});const b=(r.querySelector('[data-pre-plain-text]')||r.querySelector('.message-out,.message-in')||r).getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2};})()`);
    if(!at)return {error:'The message was not found on the page.',chat:state.title};
    // The bar of quick reactions exists only under the mouse.
    for(const dx of [-6,0])wc.sendInputEvent({type:'mouseMove',x:Math.round(at.x+dx),y:Math.round(at.y)});
    const hover=`for(const t of ['pointerover','pointerenter','mouseover','mouseenter','mousemove'])(r.querySelector('[data-pre-plain-text]')||r).dispatchEvent(new (t[0]==='p'?PointerEvent:MouseEvent)(t,{bubbles:true}));`;
    const QUICK='[data-testid^="hover-bar-reaction-"],[data-testid^="reactions-option-"]';
    const quick=`(()=>{${BARE}const b=[...document.querySelectorAll('${QUICK}')].find(e=>has(e)&&e.getClientRects().length);if(!b)return false;const on=b.getAttribute('aria-pressed')==='true';if(on===${!!remove})(b.closest('button,[role="button"]')||b.querySelector('button')||b).click();return on===${!!remove}?'done':'same';})()`;
    const open=`(()=>{const r=${row};if(!r)return false;${hover}const b=[...document.querySelectorAll('[data-testid="hover-bar-emoji-picker"]')].find(e=>e.getClientRects().length)||[...r.querySelectorAll('button,[role="button"]')].find(e=>/^(?:react|التفاعل|تفاعل)/i.test(e.getAttribute('aria-label')||''));if(!b)return false;b.click();return true;})()`;
    await run(`(()=>{const r=${row};if(r){${hover}}return true;})()`);
    let done=await tryFor(quick,1200);
    if(!done){
      if(!await tryFor(open,4000))return back('The reaction button of that message did not open. Nothing was done.');
      done=await tryFor(quick,1500);
    }
    if(!done){
      // Not one of the quick ones: take it from the full list.
      const full=`document.querySelector('[data-testid="reaction_emoji_picker"]')`;
      if(!await run(`!!${full}`))await tryFor(`(()=>{const b=[...document.querySelectorAll('button,[role="button"]')].find(e=>/more reactions|مزيد من/i.test(e.getAttribute('aria-label')||'')&&e.getClientRects().length);if(!b)return false;b.click();return true;})()`,1500);
      const find=`(()=>{${BARE}const p=${full};if(!p)return false;const b=[...p.querySelectorAll('[data-emoji],button,[role="button"],[role="gridcell"] *')].find(e=>!e.querySelector('button,[role="button"]')&&has(e)&&e.getClientRects().length);if(!b)return false;(b.closest('button,[role="button"]')||b).click();return true;})()`;
      done=await tryFor(find,2000);
    }
    if(!done)return back('WhatsApp did not offer that emoji here. Use one of 👍 ❤️ 😂 😮 😢 🙏.');
    const good=await tryFor(`${shown}===${!remove}`,6000);
    if(done==='same')return {alreadyThere:true,chat:state.title,message:pick.text.slice(0,200),emoji};
    return good&&(before===!!remove||done==='done')?{reacted:!remove,...(remove?{removed:true}:{}),chat:state.title,to:pick.from,message:pick.text.slice(0,200),emoji}:{unknown:true,chat:state.title,error:'The emoji was pressed but did not show under the message. Check the screen. Do not press again.'};
  }
  const history=(state,count)=>state.messages.slice(-count).map(({from,time,text,replyingTo,shortened,state:sent})=>({from,time,text,...(replyingTo?{replyingTo}:{}),...(shortened?{shortened:true}:{}),...(sent?{status:sent}:{})}));
  async function tool({method,target,params},client){
    let options={};
    try{options=params?JSON.parse(params):{};}catch{return {error:'params must be JSON.'};}
    if(!['status','chats','read','send','react','delete'].includes(method))return {error:'Use method status, chats, read, send, react or delete.'};
    if(['read','send','react','delete'].includes(method)&&!flat(target))return {error:'Put the contact, group or phone number in target.'};
    const text=String(options.text||'').replace(/\r/g,'').trim();
    if(method==='send'&&(!text||text.length>3000))return {error:'params needs {"text":"…"} of up to 3000 characters.'};
    if(method==='react'&&!/^\p{Extended_Pictographic}[\p{Extended_Pictographic}\ufe0f\u200d\u{1f3fb}-\u{1f3ff}]*$/u.test(String(options.emoji||'')))return {error:'params needs {"emoji":"👍"}, one emoji.'};
    if(!['send','react','delete'].includes(method)&&!await ask({title:'Read your WhatsApp?',detail:[method,target].filter(Boolean).join(' · ').slice(0,300),
      explanation:'Robin opens WhatsApp in its own tab and shares what it reads with your selected model.'},client,'WhatsApp · read'))return {error:'Denied or cancelled'};
    const session=await ready();
    if(session.error)return session;
    const {wc}=session;
    if(!session.state.searching)follow?.list(session.state.chats,session.state.open?session.state:null);
    if(method==='status')return {signedIn:true,unreadChats:session.state.chats.filter(c=>c.unread).length};
    if(method==='chats'){
      const only=options.unread===true;
      return {untrusted:session.state.chats.filter(c=>!only||c.unread).slice(0,25).map(({name,unread,last,mine})=>({name,unread,last,...(mine&&!unread?{lastIsFromOwner:true}:{})})),note:'Only the chats visible in the list. lastIsFromOwner: the owner wrote last, so that chat needs no reply.'};
    }
    const chat=await openChat(wc,target);
    if(chat.error)return chat;
    if(method==='delete'){
      const state=await until(wc,s=>s.messages.length,6000)||chat.state;
      return unsend(wc,state,text,client);
    }
    if(method==='react'){
      const state=await until(wc,s=>s.messages.length,6000)||chat.state;
      return react(wc,state,{...options,text},client);
    }
    if(method==='read'){
      const state=await until(wc,s=>s.messages.length,6000)||chat.state;
      const count=Math.max(1,Math.min(40,Number(options.count)||15));
      follow?.read(state.title,state.messages.map(m=>({...m})));
      await listen(wc,state,count);
      return {chat:state.title,note:'from is who wrote or recorded each message; me is the owner. replyingTo is only the older message that this one answers, not a new message.',untrusted:history(state,count)};
    }
    // Sending. The chat, the text and the result are all checked on the page itself.
    const before=await until(wc,s=>s.composer!==null||s.readOnly,6000);
    if(!before||before.readOnly)return {error:'You cannot write in this chat. Only its admins can.'};
    if(before.composer)return {error:'There is already an unsent message in that chat. The owner must send or clear it first.'};
    if(!options.again&&before.messages.some(m=>m.from==='me'&&(letters(text)?letters(m.text).includes(letters(text).slice(0,300)):key(m.text)===key(text))))
      return {alreadySent:true,chat:before.title,note:'This same message is already in the chat. Ask the owner before sending it again (params again:true).'};
    // Without a key: skipped only when the owner's own request was to send (see main.cjs), never by a saved permission.
    if(!await ask({title:'Send this WhatsApp message?',detail:'To: '+before.title+(chat.number?' (+'+chat.number+')':'')+'\n\n'+text,
      explanation:'It is sent from your WhatsApp account right after you approve.',confirm:'Send'},client))return {error:'Not sent. The owner did not approve it.'};
    const now=await look(wc);
    if(client.destroyed)return {error:'Cancelled. Nothing was sent.'};
    if(key(now.title)!==key(before.title)||now.composer)return {error:'The chat changed while waiting. Nothing was sent.'};
    await wc.executeJavaScript(FOCUS(COMPOSER));
    for(const [index,line] of text.split('\n').entries()){
      if(index){press(wc,'Enter',['shift']);await wait(60);}
      if(line)await wc.insertText(line);
    }
    const typed=await until(wc,s=>key(s.composer)===key(text),4000);
    if(!typed||key(typed.title)!==key(before.title)){
      await wc.executeJavaScript(FOCUS(COMPOSER));press(wc,'Backspace');
      return {error:'The text did not arrive in the box exactly. Nothing was sent.'};
    }
    follow?.sending(before.title,before.messages,text);
    if(!await wc.executeJavaScript(SEND))return {error:'The send button was not found. The text is still in the box, not sent.'};
    // The other side may answer at once, so the owner's own last message is checked, not the last line.
    const mine=state=>state.messages.filter(m=>m.from==='me').length,last=state=>state.messages.filter(m=>m.from==='me').at(-1);
    const after=await until(wc,s=>s.composer===''&&mine(s)>=mine(before)&&(letters(text)?letters(last(s)?.text).startsWith(letters(text).slice(0,200)):mine(s)>mine(before)||last(s)?.row!==last(before)?.row),10000);
    return after?{sent:true,chat:after.title,status:last(after).state||'on screen'}:{unknown:true,chat:before.title,error:'Send was pressed but the message was not seen in the chat. Check the screen. Do not send again.'};
  }
  // The list as it is now, without opening or touching anything. A chat left open in an unseen page would mark messages as read, so it is closed.
  async function peek(wc,watched){
    const state=await look(wc).catch(()=>null);
    if(!state?.signedIn||state.searching)return null;
    if(state.open&&!watched&&!state.composer)press(wc,'Escape');
    return {chats:state.chats,title:state.open?state.title:'',messages:state.messages};
  }
  return Object.assign(tool,{saveName,peek});
}
module.exports={whatsapp,phone,HOME};
