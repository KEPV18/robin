'use strict';
// Robin on the iPhone: drawn here, done on the laptop.
const $=id=>document.getElementById(id),key=window.robinKey||'',native=window.webkit?.messageHandlers?.robin;
const call=(path,options={})=>fetch(path,{...options,headers:{authorization:'Bearer '+key,...options.headers}});
const el=(tag,text='',cls='')=>{const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;};
const app=$('app');
let state={},off=false,tab='chat';
const toast=(text,ms=2600)=>{const t=$('toast');clearTimeout(toast.timer);if(text)t.textContent=text;t.classList.toggle('on',!!text);if(text&&ms)toast.timer=setTimeout(()=>t.classList.remove('on'),ms);};

// ---- orders, in the sequence they were pressed
let queue=[],sending=false,whole=false;
async function flush(){
  if(sending)return;sending=true;
  while(queue.length){
    const acts=queue.splice(0);
    try{await call('/act',{method:'POST',body:JSON.stringify(acts)});}
    catch{if(acts.some(a=>a.act==='order'))toast('Robin did not get that. Please send it again.');}
  }
  sending=false;
}
const act=a=>{queue.push(a);void flush();};
const press=id=>act({act:'click',id});
// The song's line: drag or tap on it to move inside the song.
{
  let held=null;
  const part=e=>{const r=held.getBoundingClientRect();return Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));};
  const show=p=>{const line=held?.querySelector('[data-id=musicLine]');if(line){line.style.transition='none';line.style.width=p*100+'%';}};
  document.addEventListener('pointerdown',e=>{const t=e.target.closest?.('.music-track');if(!t)return;held=t;t.setPointerCapture?.(e.pointerId);show(part(e));e.preventDefault();});
  document.addEventListener('pointermove',e=>{if(held)show(part(e));});
  document.addEventListener('pointerup',e=>{if(!held)return;const p=part(e),line=held.querySelector('[data-id=musicLine]');held=null;if(line)line.style.transition='';act({act:'seek',part:p});});
  document.addEventListener('pointercancel',()=>{held=null;});
}

// ---- tabs
const TABS=[['chat','Robin'],['work','Work'],['music','Music'],['screen','Screen'],['control','Control']];
$('nav').append(...TABS.map(([id,name])=>{
  const b=el('button');b.dataset.tab=id;b.innerHTML=`<svg class="i"><use href="#i-${id==='control'?'set':id}"/></svg><span>${name}</span>`;
  b.onclick=()=>{if(tab===id&&id==='chat')latest(true);go(id);};return b;
}));
function go(id){
  const at=n=>TABS.findIndex(([x])=>x===n),to=at(id);
  for(const [name] of TABS){
    $(name).style.setProperty('--from',at(name)<to?'-30px':'30px');
    $(name).classList.toggle('on',name===id);
  }
  document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('on',b.dataset.tab===id));
  if(id!=='screen'){whole=false;$('none').hidden=!!state.site;}
  tab=id;document.activeElement?.blur?.();
  if(id==='screen'){place();wakeLook();}
  drift();
}

// ---- parts of Robin's window: kept in step with the laptop without drawing them anew
const hold=new WeakMap();   // field -> time of the owner's last change, so an older value does not come back
function values(node){
  if(node.nodeType!==1)return;
  const d=node.dataset;
  if(d.checked!==undefined)node.checked=d.checked==='true';
  else if(d.value!==undefined&&node!==document.activeElement&&Date.now()-(hold.get(node)||0)>1500&&node.value!==d.value)node.value=d.value;
}
function morph(from,to){
  for(const a of [...from.attributes])if(!to.hasAttribute(a.name))from.removeAttribute(a.name);
  for(const a of to.attributes)if(from.getAttribute(a.name)!==a.value)from.setAttribute(a.name,a.value);
  if(!from.dataset.slot)children(from,to);
  values(from);
}
function children(from,to){
  const known=new Map();
  for(const c of from.children)if(c.dataset?.r)known.set(c.dataset.r,c);
  let here=from.firstChild;
  for(const n of [...to.childNodes]){
    const match=n.nodeType===1?known.get(n.dataset?.r):here?.nodeType===3?here:null;
    if(match&&match.nodeName===n.nodeName){
      if(match===here)here=here.nextSibling;else from.insertBefore(match,here);
      if(n.nodeType===3){if(match.data!==n.data)match.data=n.data;}else morph(match,n);
    }else{
      from.insertBefore(n,here);
      if(n.nodeType===1){values(n);n.querySelectorAll('[data-value],[data-checked]').forEach(values);}
    }
  }
  while(here){const next=here.nextSibling;here.remove();here=next;}
}
const html={};
const template=text=>{const t=document.createElement('template');t.innerHTML=text;return t.content;};
function slot(name){
  for(const box of document.querySelectorAll(`[data-slot="${name}"]`)){
    const fresh=template(html[name]||'').firstElementChild;
    if(!fresh)continue;
    box.className=fresh.className;children(box,fresh);
    if(name==='musicWords')sing(box);
    else if(html.song!==state.song){html.song=state.song;const on=box.querySelector('.active');if(on)box.scrollTop=on.offsetTop-box.clientHeight/2;}
  }
}
let sung=0;
function sing(box){
  box.ontouchstart??=()=>{sung=Date.now();};
  if(Date.now()-sung<4000)return;
  const now=box.querySelector('.now');
  if(now){const top=now.offsetTop-box.clientHeight/2+now.offsetHeight/2;if(Math.abs(box.scrollTop-top)>3)box.scrollTo({top,behavior:'smooth'});}
  else if(!box.classList.contains('timed')){
    const part=parseFloat(document.querySelector('[data-id=musicLine]')?.style.width)/100||0;
    box.scrollTo({top:part*(box.scrollHeight-box.clientHeight),behavior:'smooth'});
  }
}
function paint(name){
  if(name==='musicWords'||name==='musicList')return slot(name);
  const follow=tab==='chat'&&stick;
  for(const box of document.querySelectorAll(`.mirror[data-part="${name}"]`)){
    const fresh=template(html[name]||'');
    if(name==='plan'&&!fresh.querySelector('li'))box.replaceChildren();else children(box,fresh);
  }
  if(name==='page'){
    const sheet=/sheet-grid/.test(html.page||'');
    $('sheetHold').hidden=!sheet;view.hidden=sheet;
    children($('sheetHold'),template(sheet?html.page:''));
  }
  if(name==='music'){slot('musicWords');slot('musicList');}
  if(name==='log'){const log=document.querySelector('[data-id=logLines]');if(log)log.scrollTop=log.scrollHeight;}
  if(name==='dialog'||name==='mail')sheets();
  home();
  if(name==='plan'||name==='team')$('calm').hidden=!!document.querySelector('#work [data-part=plan] li,#work [data-part=team] article');
  if(follow)latest();
}
// A touch on one of them is a press on the laptop.
const later=new Map();
function keep(node,now){
  clearTimeout(later.get(node)?.timer);
  const tell=()=>{later.delete(node);act({act:'value',r:+node.dataset.r,value:node.value});};
  hold.set(node,Date.now());
  if(now)tell();else later.set(node,{timer:setTimeout(tell,220),tell});
}
const settle=()=>{for(const {timer,tell} of [...later.values()]){clearTimeout(timer);tell();}};
document.addEventListener('click',e=>{
  const own=e.target.closest('[data-panel],[data-click]');
  if(own){
    if(own.dataset.click)press(own.dataset.click);else open(own.dataset.panel,own.getAttribute('aria-label')||'');
    return;
  }
  const hit=e.target.closest('.mirror :is(button,a,summary,[role=button],input[type=checkbox],input[type=radio])');
  if(!hit||hit.disabled)return;
  e.preventDefault();settle();
  const part=hit.closest('.mirror').dataset.part;
  act({act:'click',r:+hit.dataset.r});
  if(part==='recent')go('chat');
  if(part==='sites')wakeLook();
  if(part==='chips'&&/canvas/i.test(hit.textContent))go('screen');
});
const typedIn=e=>e.target.matches?.('.mirror :is(input,textarea,select)')&&!/checkbox|radio/.test(e.target.type);
document.addEventListener('input',e=>{if(typedIn(e))keep(e.target);});
document.addEventListener('change',e=>{if(typedIn(e)){keep(e.target,true);act({act:'change',r:+e.target.dataset.r});}});
document.addEventListener('submit',e=>{if(e.target.closest('.mirror'))e.preventDefault();},true);
document.addEventListener('keydown',e=>{
  if(e.key!=='Enter'||e.isComposing||!e.target.matches('.mirror input'))return;
  e.preventDefault();keep(e.target,true);act({act:'enter',r:+e.target.dataset.r});e.target.blur();
});

// ---- sheets
let opening=0,closing=0,choices=null;
function sheets(){
  const panel=(!!state.panel||Date.now()-opening<1600)&&Date.now()-closing>900,mail=!!html.mail,ask=!!html.dialog||!!choices;
  $('panel').classList.toggle('on',panel);$('mail').classList.toggle('on',mail);$('shade').classList.toggle('on',panel||mail);
  $('dialog').classList.toggle('on',ask);$('shadeHigh').classList.toggle('on',ask);
  if(state.panel){const b=$('panel').querySelector('b');if(b.textContent!==state.panel){b.textContent=state.panel;$('panel').querySelector('.scroll').scrollTop=0;}}
  $('pBack').hidden=!state.back;
}
function open(name,title){
  opening=Date.now();closing=0;
  $('panel').querySelector('b').textContent=title;
  if(!state.panel)document.querySelector('[data-part=panel]').replaceChildren();
  sheets();act({act:'panel',name});setTimeout(sheets,1700);
}
function shut(name){
  if(name==='mail'){const x=document.querySelector('#mail .mail-pane header button');if(x)act({act:'click',r:+x.dataset.r});html.mail='';}
  else{closing=Date.now();opening=0;press('closePanel');setTimeout(sheets,950);}
  document.activeElement?.blur?.();sheets();
}
$('pShut').onclick=()=>shut('panel');$('mShut').onclick=()=>shut('mail');$('shade').onclick=()=>shut(html.mail?'mail':'panel');
$('pBack').onclick=()=>press('backPanel');
$('shadeHigh').onclick=()=>{if(choices)pick(null);};
for(const name of ['panel','mail']){
  const sheet=$(name),head=sheet.querySelector('header');
  let y=0,at=0,pull=0;
  head.addEventListener('touchstart',e=>{y=e.touches[0].clientY;at=Date.now();pull=0;sheet.classList.add('pull');},{passive:true});
  head.addEventListener('touchmove',e=>{pull=Math.max(0,e.touches[0].clientY-y);sheet.style.setProperty('--pull',pull+'px');},{passive:true});
  const end=()=>{sheet.classList.remove('pull');sheet.style.removeProperty('--pull');if(pull>110||pull>24&&pull/(Date.now()-at)>.55)shut(name);pull=0;};
  head.addEventListener('touchend',end);head.addEventListener('touchcancel',end);
}

// ---- conversation
const plain=t=>String(t||'').replace(/\s+/g,' ').trim();
const safe=t=>String(t).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'})[c]);
const pretty=t=>safe(t).split(/```(?:\w*\n)?/).map((part,i)=>i%2?`<pre>${part.trimEnd()}</pre>`:part.replace(/`([^`\n]+)`/g,'<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g,'<b>$1</b>').replace(/^#{1,4} +(.+)$/gm,'<b>$1</b>').replace(/^\s*[-*] +/gm,'• ')).join('');
const talk=$('talk'),lines=$('lines');
let chat={id:'',from:0,rows:[]},mine=[],drawn=new Map(),stick=true;
const below=()=>talk.scrollHeight-talk.scrollTop-talk.clientHeight;
function latest(smooth){stick=true;talk.scrollTo({top:talk.scrollHeight,behavior:smooth?'smooth':'auto'});}
function made(id,make){let n=drawn.get(id);if(!n){n=make();drawn.set(id,n);}return n;}
function bubble(id,who,text,fresh){
  const node=made(id,()=>{const n=el('div','','say'+(who==='user'?' me':'')+(fresh?' new':''));n.dir='auto';return n;});
  if(node.said!==text){node.said=text;if(who==='user')node.textContent=text;else node.innerHTML=pretty(text);}
  return node;
}
const clock=at=>{const d=new Date(at),today=d.toDateString()===new Date().toDateString();return d.toLocaleString([],today?{hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});};
function converse(fresh=true){
  const want=new Map(),rows=chat.rows,follow=stick;
  if(chat.from>0)want.set('older',made('older',()=>{const b=el('button','Earlier messages');b.id='older';b.onclick=older;return b;}));
  let last=0;
  rows.forEach((row,i)=>{
    if(row.at-last>3600000)want.set('t'+row.at,made('t'+row.at,()=>el('div',clock(row.at),'when')));
    last=row.at;
    const id=chat.id+(chat.from+i);want.set(id,bubble(id,row.role,row.text,false));
  });
  // What is being said now, until the saved conversation has it.
  const has=(text,role)=>rows.slice(-6).some(r=>r.role===role&&plain(r.text).slice(0,160)===plain(text).slice(0,160));
  mine=mine.filter(m=>!has(m.text,'user')&&plain(m.text)!==plain(state.heard)&&Date.now()-m.at<20000);
  if(state.heard&&!has(state.heard,'user'))want.set('heard',bubble('heard','user',state.heard,fresh));
  for(const m of mine)want.set('m'+m.at,bubble('m'+m.at,'user',m.text,true));
  if(state.said&&!has(state.said,'assistant'))want.set('said',bubble('said','assistant',state.said,fresh));
  else if(/thinking|executing|scanning/.test(state.mode)||mine.length)want.set('dots',made('dots',()=>{const d=el('div','','dots');d.append(el('i'),el('i'),el('i'));return d;}));
  if(!want.size)want.set('hi',made('hi',()=>el('div','Say something, or write to me.','when hi')));
  let i=0;
  for(const n of want.values()){if(lines.children[i]!==n)lines.insertBefore(n,lines.children[i]||null);i++;}
  while(lines.children.length>i)lines.lastChild.remove();
  for(const id of drawn.keys())if(!want.has(id))drawn.delete(id);
  home();
  if(follow)latest();
}
let reading=false;
async function older(){
  if(reading||!chat.from)return;reading=true;
  try{
    const more=await (await call('/chat?before='+chat.from)).json();
    if(more.id===chat.id&&more.from<chat.from){
      const far=talk.scrollHeight-talk.scrollTop;
      chat={id:chat.id,from:more.from,rows:[...more.rows,...chat.rows]};stick=false;converse(false);
      talk.scrollTop=talk.scrollHeight-far;
    }
  }catch{}finally{reading=false;}
}
const small=()=>app.classList.toggle('small',app.classList.contains('typing')||below()>150);
talk.addEventListener('scroll',()=>{
  const far=below();stick=far<70;
  $('down').classList.toggle('on',far>240);small();
  if(talk.scrollTop<260&&chat.from&&!stick)void older();
},{passive:true});
$('down').onclick=()=>latest(true);

// ---- writing to Robin
const words=$('words');
const button=()=>$('go').classList.toggle('stop',!words.value.trim()&&!!state.stop);
const grow=()=>{words.style.height='46px';words.style.height=Math.min(150,words.scrollHeight+2)+'px';button();};
words.oninput=grow;
words.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey){e.preventDefault();$('box').requestSubmit();}};
$('box').onsubmit=e=>{
  e.preventDefault();
  const text=words.value.trim();
  if(!text){if(state.stop)act(/silence/i.test(state.stop)?{act:'click',id:'quietNow'}:{act:'stop'});else words.focus();return;}
  mine.push({text,at:Date.now()});words.value='';grow();stick=true;converse();act({act:'order',text});
};
$('mic').onclick=$('tMic').onclick=()=>press('micToggle');
$('tSound').onclick=()=>press('soundToggle');
$('tListen').onclick=()=>{press('micButton');go('chat');};
$('tSleep').onclick=()=>act({act:'sleep'});
$('orb').onclick=()=>state.mood==='speaking'&&state.stop?press('quietNow'):state.mood==='listening'?act({act:'done'}):press('micButton');
$('mini').onclick=e=>{if(e.target.closest('span'))press('musicPlay');else go('music');};

// ---- control
$('rows').append(...[
  ['voice','mic','Voice and microphone','Your voice and spoken replies'],['models','model','Model','Which one answers, and its limits'],
  ['security','lock','Accounts and permissions','Google, GitHub and what needs you'],['activity','bell','Notifications','Messages and finished tasks'],
  ['repeats','past','Automatic tasks','What runs by itself, and when'],
  ['sessions','past','Chats','Open, rename, pin or delete'],['quick','clock','To do and timers','Tasks of your own and countdowns'],
  ['memory','brain','Memory','What Robin remembers about you'],['usage','chart','Token usage','What each conversation used'],['capabilities','info','What Robin can do','Abilities and limits']
].map(([name,icon,title,about])=>{
  const b=el('button');b.dataset.panel=name;b.setAttribute('aria-label',title);
  b.innerHTML=`<svg class="i"><use href="#i-${icon}"/></svg><div>${title}<small>${about}</small></div>`;
  if(name==='activity'){const n=el('em');n.id='unread';n.hidden=true;b.append(n);}
  return b;
}));
const board=el('button');board.innerHTML='<svg class="i"><use href="#i-canvas"/></svg><div>Canvas<small>Your conversations as a map</small></div>';
board.onclick=()=>{press('boardLaunch');go('screen');};$('rows').append(board);

// ---- the atom cloud, the same one as on the laptop. The solid ball stays where it cannot be drawn.
let cloud=null,cloudAt=-1e9;
function drift(){
  const wanted=state.look!=='classic',seen=wanted&&!off&&!document.hidden&&tab==='chat';
  if(seen&&!cloud&&performance.now()-cloudAt>5000){
    cloudAt=performance.now();
    try{cloud=window.RobinAtomCloud?.mount($('cloud'),{size:200,maxPx:600,grains:30000,fps:30})||null;}catch{cloud=null;}
    // iOS takes the drawing away from an app in the background: a new canvas is made on the way back.
    if(cloud)$('cloud').addEventListener('robin-orb-lost',e=>{cloud=null;const fresh=e.target.cloneNode();e.target.replaceWith(fresh);$('orb').classList.remove('cloud');setTimeout(drift,300);},{once:true});
  }
  $('orb').classList.toggle('cloud',wanted&&!!cloud);
  if(!cloud)return;
  cloud.mood(state.mood==='sleep'?'sleep':state.mode||'idle');
  cloud.quiet(!state.mode||state.mode==='idle');
  if(seen)cloud.start();else cloud.stop();
}
// Nothing said and nothing waiting: Robin stands in the middle of the screen.
function home(){
  const empty=lines.children.length<2&&!!lines.querySelector('.hi')&&!document.querySelector('#now .mirror:not(:empty)');
  if(empty){const hour=new Date().getHours();$('greet').textContent=hour<5?'Good night':hour<12?'Good morning':hour<18?'Good afternoon':'Good evening';}
  app.classList.toggle('home',empty);
}

// ---- what Robin is doing
const MOOD={idle:'#e2e4ea',listening:'#f4f6fa',thinking:'#c4c6cb',speaking:'#dfe6f2',happy:'#34d399',alert:'#fbbf24',sleep:'#717275'};
let nag=0;
function paintState(was){
  const s=state;
  // A tap in the hand when Robin starts hearing, a firmer one when a job is done. The app does it; a browser does nothing.
  if(was&&was.mood!==s.mood){
    if(s.mood==='listening')native?.postMessage({do:'buzz',kind:'light'});
    else if(s.mood==='happy')native?.postMessage({do:'buzz',kind:'success'});
    else if(s.mood==='alert')native?.postMessage({do:'buzz',kind:'warning'});
  }
  // Robin waits for a yes or a no: the hand is told again until it is answered.
  if(s.mood==='alert'&&!nag)nag=setInterval(()=>{if(state.mood==='alert'&&!document.hidden)native?.postMessage({do:'buzz',kind:'warning'});},15000);
  else if(s.mood!=='alert'&&nag){clearInterval(nag);nag=0;}
  drift();
  $('orb').dataset.mood=s.mood;app.style.setProperty('--mood',MOOD[s.mood]||MOOD.idle);
  $('status').textContent=s.mood==='listening'&&s.mic?'Listening. Tap me when you finish.':s.status||'';
  $('model').classList.toggle('on',!!s.online);$('model').querySelector('span').textContent=String(s.model||'').split(' · ')[0];
  if(s.site)whole=false;$('none').hidden=!!s.site||whole;
  $('mic').classList.toggle('off',!s.mic);$('tMic').classList.toggle('on',!!s.mic);
  $('tSound').classList.toggle('on',!!s.sound);$('tSleep').classList.toggle('on',s.mood==='sleep');$('tListen').classList.toggle('on',s.mood==='listening');
  $('unread').hidden=!s.unread;$('unread').textContent=s.unread;
  const song=(s.playing||s.cover)&&s.song,mini=$('mini');
  mini.hidden=!song;
  if(song){
    mini.querySelector('b').textContent=s.song;mini.querySelector('small').textContent=s.artist;
    const img=mini.querySelector('img');if(s.cover&&img.getAttribute('src')!==s.cover)img.src=s.cover;
    img.hidden=!s.cover;mini.querySelector('.art').hidden=!!s.cover;
    mini.querySelector('path').setAttribute('d',s.playing?'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z':'M8 5l11 7-11 7z');
  }
  const mark=(name,on)=>{const b=document.querySelector(`#nav [data-tab=${name}]`),dot=b.querySelector('b');if(on&&!dot)b.append(el('b'));else if(!on)dot?.remove();};
  mark('work',/thinking|executing|scanning/.test(s.mode));mark('music',!!s.playing);mark('screen',!!s.site);
  if(s.toast&&s.toasts!==was.toasts&&was.toasts!==undefined)toast(s.toast);
  if(s.site&&!was.site&&was.mode&&tab!=='screen')toast('A page opened. It is in Screen.');
  if(s.panel&&!was.panel)closing=0;
  button();sheets();
  if(s.heard!==was.heard||s.said!==was.said||s.mode!==was.mode){if(s.heard!==was.heard)stick=true;converse(!!was.mode);}
}

// ---- voice and music, many times a second
let level=0,aim=0,bars=[],goal=[],heard=-9e9,running=false;
const beats=$('beats'),pen=beats.getContext('2d');beats.width=beats.height=424;
function beat(row){
  if(row.level!==undefined){aim=Math.min(1,row.level*1.3);cloud?.level(aim);}
  if(row.music){const top=Math.max(.12,...row.music);goal=row.music.map(v=>Math.min(1,v/top));heard=performance.now();}
  if(!running&&tab==='chat'&&!off){running=true;requestAnimationFrame(move);}
}
function move(now){
  level+=(aim-level)*.28;aim*=.94;
  const v=level.toFixed(3);$('orb').style.setProperty('--v',v);$('mic').style.setProperty('--v',state.mic?v:0);
  const playing=now-heard<600;let most=0;
  pen.clearRect(0,0,424,424);
  for(let i=0;i<24;i++){bars[i]=(bars[i]||0)+((playing?goal[i]||0:0)-(bars[i]||0))*.25;most=Math.max(most,bars[i]);}
  if(most>.02){
    pen.lineWidth=5;pen.lineCap='round';pen.strokeStyle='rgba(226,231,240,.75)';pen.beginPath();
    for(let i=0;i<48;i++){const b=bars[i<24?i:47-i],a=i/48*Math.PI*2+Math.PI/2,c=Math.cos(a),s=Math.sin(a),r=156,f=r+3+b*46;pen.moveTo(212+c*r,212+s*r);pen.lineTo(212+c*f,212+s*f);}
    pen.stroke();
  }
  if(tab==='chat'&&(level>.01||most>.02||playing))requestAnimationFrame(move);
  else{running=false;$('orb').style.setProperty('--v',0);$('mic').style.setProperty('--v',0);}
}

// ---- the line to the laptop
let line=null,failures=0,known='';
async function live(){
  for(;;){
    if(off){await new Promise(r=>setTimeout(r,200));continue;}
    try{
      line=new AbortController();
      const answer=await call('/live',{signal:line.signal});
      if(answer.status===401){native?.postMessage({do:'lost'});return;}
      if(!answer.ok)throw Error();
      if(failures>2)toast('');
      failures=0;
      const reader=answer.body.getReader(),text=new TextDecoder();let rest='';
      for(;;){
        const {value,done}=await reader.read();if(done)break;
        const rows=(rest+text.decode(value,{stream:true})).split('\n');rest=rows.pop();
        for(const row of rows)if(row)take(JSON.parse(row));
      }
    }catch{}
    if(off)continue;
    if(++failures===3)toast('Looking for Robin…',0);
    if(failures>12){native?.postMessage({do:'search'});failures=3;}
    await new Promise(r=>setTimeout(r,failures<3?150:700));
  }
}
function take(row){
  if(row.level!==undefined||row.music)return beat(row);
  const was=state;
  if(row.state)state=row.state;
  if(row.parts){Object.assign(html,row.parts);for(const name of Object.keys(row.parts))paint(name);}
  if(row.state)paintState(row.all?{...was,toasts:row.state.toasts}:was);
  if(row.chat){
    // Earlier messages that were opened stay open.
    const c=row.chat;
    if(c.id===chat.id&&chat.from<c.from&&chat.from+chat.rows.length>=c.from){c.rows=[...chat.rows.slice(0,c.from-chat.from),...c.rows];c.from=chat.from;}
    if(c.id!==chat.id)stick=true;
    chat=c;converse(false);
  }
}
setInterval(async()=>{
  if(off)return;
  try{const r=await (await call('/here',{method:'POST'})).json();if(!r.watching)line?.abort();const all=String(r.hosts);if(r.hosts&&all!==known){known=all;native?.postMessage({do:'hosts',hosts:r.hosts});}}catch{line?.abort();}
},4000);

// ---- a site, as pictures
const view=$('view'),stage=$('stage'),canvases=new Map(),shape={w:0,h:0};
let wide=0,high=0,scale=1,left=0,top_=0,fit=1,zoomed=false,have=0,took=0,fields=[],waker=null;
const wakeLook=()=>{waker?.();};
function place(){
  const w=view.clientWidth,h=view.clientHeight;if(!wide||!w)return;
  fit=w/wide;
  if(!zoomed)scale=fit;
  scale=Math.max(fit,Math.min(scale,fit*6));
  const pw=wide*scale,ph=high*scale;
  left=Math.min(0,Math.max(w-pw,left));top_=ph<=h+1?0:Math.min(0,Math.max(h-ph,top_));
  stage.style.transform=`translate(${left}px,${top_}px) scale(${scale})`;
}
addEventListener('resize',()=>{place();if(stick)latest();});
async function show(buffer){
  const size=new DataView(buffer).getUint32(0),head=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,4,size)));
  let from=4+size;
  const pictures=await Promise.all(head.layers.map(l=>{const bytes=l.size?new Uint8Array(buffer,from,l.size):null;from+=l.size;return bytes&&createImageBitmap(new Blob([bytes],{type:'image/jpeg'})).catch(()=>null);}));
  head.layers.forEach((l,i)=>{
    let c=canvases.get(l.id);if(!c){c=document.createElement('canvas');canvases.set(l.id,c);stage.append(c);}
    c.style.width=l.w+'px';c.style.height=l.h+'px';
    const p=pictures[i];if(p){if(c.width!==p.width||c.height!==p.height){c.width=p.width;c.height=p.height;}c.getContext('2d').drawImage(p,0,0);p.close();}
  });
  for(const [id,c] of canvases)if(!head.layers.some(l=>l.id===id)){c.remove();canvases.delete(id);}
  const base=head.layers[0];
  if(base){fields=base.fields;if(base.w!==wide||base.h!==high){wide=base.w;high=base.h;zoomed=false;place();}}
  have=head.seq;for(const text of head.notes)toast(text);
}
// Pictures come on one open line, each the moment it is ready. A laptop without that line is asked one picture at a time.
let streams=true;
async function look(){
  for(;;){
    if(off||tab!=='screen'||view.hidden||!$('none').hidden){await new Promise(r=>{waker=r;setTimeout(r,400);});continue;}
    // The keyboard covers the page, it does not change its shape.
    if(!app.classList.contains('typing')||!shape.h){shape.w=view.clientWidth;shape.h=view.clientHeight;}
    if(streams){await watchLine();continue;}
    try{
      const answer=await call(`/frame?have=${have}&w=${shape.w}&h=${shape.h}&d=${devicePixelRatio}&ms=${Math.round(took)}`),start=performance.now();
      if(answer.status===200){const data=await answer.arrayBuffer();took=performance.now()-start;await show(data);}
      else await new Promise(r=>setTimeout(r,300));
    }catch{await new Promise(r=>setTimeout(r,500));}
  }
}
async function watchLine(){
  const stop=new AbortController(),w=shape.w,h=shape.h;
  // A new shape, another tab or a paused app closes the line; the next one is opened with the new shape.
  const guard=setInterval(()=>{
    const typing=app.classList.contains('typing');
    if(off||tab!=='screen'||view.hidden||!$('none').hidden||(!typing&&(view.clientWidth!==w||view.clientHeight!==h)))stop.abort();
  },300);
  try{
    const answer=await call(`/frames?w=${w}&h=${h}&d=${devicePixelRatio}`,{signal:stop.signal});
    if(answer.status===404){streams=false;return;}
    if(answer.status!==200){await new Promise(r=>setTimeout(r,300));return;}
    const reader=answer.body.getReader();
    let pending=new Uint8Array(0);
    for(;;){
      const {value,done}=await reader.read();if(done)break;
      const joined=new Uint8Array(pending.length+value.length);joined.set(pending);joined.set(value,pending.length);pending=joined;
      while(pending.length>=4){
        const size=new DataView(pending.buffer,pending.byteOffset).getUint32(0);
        if(pending.length<4+size)break;
        const packet=pending.slice(4,4+size);pending=pending.slice(4+size);
        await show(packet.buffer);
      }
    }
  }catch{if(!stop.signal.aborted)await new Promise(r=>setTimeout(r,500));}
  finally{clearInterval(guard);}
}
let touches=[],giving=false;
async function give(){
  if(giving)return;giving=true;
  while(touches.length){
    const events=touches.splice(0);
    try{const answer=await (await call('/input',{method:'POST',body:JSON.stringify(events)})).json();if(answer.pick)pick(answer.pick);if(answer.typing)write(true);}catch{}
  }
  giving=false;
}
const send=event=>{
  const before=touches.at(-1);
  if(before&&before.t===event.t&&event.t==='move')Object.assign(before,event);
  else if(before&&before.t===event.t&&event.t==='wheel'){before.dx+=event.dx;before.dy+=event.dy;}
  else touches.push(event);
  void give();
};
const edge=()=>view.getBoundingClientRect();
const spot=t=>{const b=edge();return {x:Math.round((t.clientX-b.left-left)/scale),y:Math.round((t.clientY-b.top-top_)/scale)};};
const flash=t=>{const d=$('dot'),b=edge();d.style.left=t.clientX-b.left+'px';d.style.top=t.clientY-b.top+'px';d.style.transition='none';d.style.opacity=1;requestAnimationFrame(()=>{d.style.transition='';d.style.opacity=0;});};
let hand=null,glide=0,tapped=0;
$('none').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.open){act({act:'order',text:b.dataset.open});toast('Opening…');}else{whole=true;$('none').hidden=true;wakeLook();}
};
view.addEventListener('touchstart',e=>{
  if(!$('none').hidden)return;
  e.preventDefault();cancelAnimationFrame(glide);
  if(e.touches.length===1){
    const t=e.touches[0];hand={kind:'wait',x:t.clientX,y:t.clientY,lx:t.clientX,ly:t.clientY,from:spot(t),vx:0,vy:0};
    const own=hand;hand.timer=setTimeout(()=>{if(hand===own&&own.kind==='wait'){own.kind='hold';flash(t);send({t:'down',...own.from});}},420);
  }else if(e.touches.length===2){
    if(hand){clearTimeout(hand.timer);if(hand.kind==='hold')send({t:'up',...spot(e.touches[0])});}
    const [a,b]=e.touches,r=edge(),mx=(a.clientX+b.clientX)/2-r.left,my=(a.clientY+b.clientY)/2-r.top;
    hand={kind:'zoom',far:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY),scale,px:(mx-left)/scale,py:(my-top_)/scale,at:Date.now(),mx,my};
  }
},{passive:false});
view.addEventListener('touchmove',e=>{
  if(!$('none').hidden)return;e.preventDefault();if(!hand)return;
  if(hand.kind==='zoom'){
    if(e.touches.length<2)return;
    const [a,b]=e.touches,r=edge(),mx=(a.clientX+b.clientX)/2-r.left,my=(a.clientY+b.clientY)/2-r.top,far=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
    if(Math.abs(far-hand.far)>8||Math.hypot(mx-hand.mx,my-hand.my)>8)hand.moved=true;
    scale=Math.max(fit,Math.min(hand.scale*far/hand.far,fit*6));zoomed=scale>fit*1.03;left=mx-hand.px*scale;top_=my-hand.py*scale;place();return;
  }
  const t=e.touches[0];
  if(hand.kind==='wait'&&Math.hypot(t.clientX-hand.x,t.clientY-hand.y)>9){clearTimeout(hand.timer);hand.kind='scroll';}
  if(hand.kind==='scroll'){const dx=(hand.lx-t.clientX)/scale,dy=(hand.ly-t.clientY)/scale;hand.vx=dx;hand.vy=dy;send({t:'wheel',...hand.from,dx,dy});}
  else if(hand.kind==='hold')send({t:'move',...spot(t)});
  hand.lx=t.clientX;hand.ly=t.clientY;
},{passive:false});
const ended=e=>{
  if(!$('none').hidden)return;e.preventDefault();if(!hand)return;
  const h=hand,t=e.changedTouches[0];
  if(h.kind==='zoom'){if(!e.touches.length)hand=null;if(!h.moved&&Date.now()-h.at<300&&!h.done){h.done=true;send({t:'tap',right:true,x:Math.round(h.px),y:Math.round(h.py)});}return;}
  clearTimeout(h.timer);hand=null;
  if(h.kind==='wait'&&e.type==='touchend'){
    const twice=Date.now()-tapped<320,{x,y}=h.from;tapped=Date.now();flash(t);
    // iOS opens its keyboard only during the touch itself, so the fields are known beforehand.
    if(fields.some(([fx,fy,w,hh])=>x>=fx&&y>=fy&&x<=fx+w&&y<=fy+hh))write(true);
    send({t:'tap',twice,x,y});
  }else if(h.kind==='hold')send({t:'up',...spot(t)});
  else if(h.kind==='scroll'){
    let {vx,vy}=h;const roll=()=>{vx*=.94;vy*=.94;if(Math.hypot(vx,vy)<.6)return;send({t:'wheel',...h.from,dx:vx,dy:vy});glide=requestAnimationFrame(roll);};
    if(Math.hypot(vx,vy)>3)roll();
  }
};
view.addEventListener('touchend',ended,{passive:false});view.addEventListener('touchcancel',ended,{passive:false});
function write(on){$('write').hidden=!on;if(on)$('typed').focus();else $('typed').blur();}
$('type').onclick=()=>write(true);$('shut').onclick=()=>write(false);
$('back').onclick=()=>{const t=$('typed');if(t.value)t.value=t.value.slice(0,-1);else send({t:'key',key:'Backspace'});t.focus();};
const put=enter=>{send({t:'text',text:$('typed').value,enter});$('typed').value='';};
$('put').onclick=()=>{put(false);write(false);};
$('write').onsubmit=e=>{e.preventDefault();put(true);write(false);};
$('typed').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('write').requestSubmit();}};
function pick(found){
  choices=found;
  $('pick').replaceChildren(...(found?.options||[]).map((text,index)=>{const b=el('button',text);b.dir='auto';b.style.cssText='min-height:48px;padding:10px 15px;border-radius:14px;text-align:start;background:'+(index===found.index?'rgba(226,230,238,.2)':'var(--lift)');b.onclick=()=>{send({t:'pick',index});pick(null);};return b;}));
  sheets();
}

// ---- keyboard: everything stays above it
const vv=window.visualViewport;
function room(){
  const up=innerHeight-vv.height>120;
  app.style.height=up?vv.height+'px':'';app.style.transform=up&&vv.offsetTop?`translateY(${vv.offsetTop}px)`:'';
  if(app.classList.contains('typing')!==up){app.classList.toggle('typing',up);small();if(document.activeElement===words)latest();}
  if(!up)scrollTo(0,0);else if(document.activeElement?.closest?.('.mirror'))document.activeElement.scrollIntoView({block:'nearest'});
}
if(vv){vv.addEventListener('resize',room);vv.addEventListener('scroll',room);}

// ---- the app around this page
window.robinProblem=text=>toast(text,6000);
window.robinAway=away=>{
  if(off===away)return;off=away;drift();
  if(away){void call('/bye',{method:'POST',keepalive:true}).catch(()=>{});line?.abort();}else{have=0;failures=0;}
};
document.addEventListener('visibilitychange',()=>window.robinAway(document.hidden));
call('/hello').then(r=>r.json()).then(r=>native?.postMessage({do:'hosts',hosts:r.hosts})).catch(()=>{});
native?.postMessage({do:'mic',on:true});
go('chat');void live();void look();
