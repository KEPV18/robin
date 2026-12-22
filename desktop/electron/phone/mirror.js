// Reads Robin's own window and tells the iPhone what changed, so the phone can draw it by itself. Runs beside the
// page, not in it: it sees and presses what is on the screen and nothing else. Expression: gives back a fresh mirror.
(()=>{
  const ids=new WeakMap(),byId=new Map();
  let count=0,waiting=null,again=0;
  const $=id=>document.getElementById(id);
  const idOf=el=>{let id=ids.get(el);if(!id){id=++count;ids.set(el,id);byId.set(id,new WeakRef(el));}return id;};
  const esc=text=>String(text).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
  const KEEP=/^(?:class|type|placeholder|dir|role|min|max|step|rows|maxlength|open|disabled|readonly|colspan|alt|value|viewbox|d|x|y|rx|ry|cx|cy|r|x1|y1|x2|y2|points|aria-(?:label|current|pressed|expanded|selected|checked|disabled)|data-[\w-]+)$/i;
  const SKIP=/^(?:script|style|canvas|iframe|object|embed|link|template|noscript|audio|video)$/i;
  // Long lists and the words of a song travel alone, so a ticking clock does not send them again.
  const ALONE=new Set(['musicWords','musicList']);
  const gone=el=>el.hidden||el.classList?.contains('is-hidden');
  function write(el,top=false){
    if(SKIP.test(el.localName)||!top&&gone(el))return '';
    const name=el.localName;
    let out=`<${name} data-r="${idOf(el)}"`;
    if(el.id)out+=` data-id="${esc(el.id)}"`;
    for(const a of el.attributes){
      if(!KEEP.test(a.name)||a.name==='value')continue;
      out+=` ${a.name}="${esc(a.value)}"`;
    }
    const style=[];
    for(const key of ['--left','--turn'])if(el.style?.getPropertyValue(key))style.push(key+':'+el.style.getPropertyValue(key));
    if(/^[\d.]+%$/.test(el.style?.width||''))style.push('width:'+el.style.width);
    if(style.length)out+=` style="${esc(style.join(';'))}"`;
    if(name==='input'&&el.type==='password')out+=' data-value=""';
    else if(name==='input'&&/^(?:checkbox|radio)$/.test(el.type))out+=` data-checked="${el.checked}"`;
    else if(/^(?:input|textarea|select|meter|progress)$/.test(name))out+=` data-value="${esc(el.value)}"`;
    if(name==='option')out+=` value="${esc(el.value)}"`;
    if(name==='img'){
      const from=el.getAttribute('src')||'';
      if(/^(?:data:image\/|https:)/.test(from))out+=` src="${esc(from)}"`;
    }
    if(ALONE.has(el.id)&&!top)return out+` data-slot="${el.id}"></${name}>`;
    out+='>';
    if(/^(?:input|img|br|hr)$/.test(name))return out;
    if(name==='textarea')return out+`</${name}>`;
    for(const child of el.childNodes)out+=child.nodeType===3?esc(child.data):child.nodeType===1?write(child):'';
    return out+`</${name}>`;
  }
  const card=id=>{const el=$(id);return el&&!gone(el)?write(el):'';};
  const one=(query,ok=()=>true)=>{const el=document.querySelector(query);return el&&!gone(el)&&ok(el)?write(el):'';};
  // name -> [where it lives, how it is written]
  const parts={
    panel:['#hologram',()=>{const box=$('hologram');return box&&!box.hidden?write($('panelContent'))+write($('panelNotice')):'';}],
    dialog:['dialog',()=>[...document.querySelectorAll('dialog[open]')].map(d=>write(d)).join('')],
    alerts:['#card-error',()=>card('card-error')],email:['#card-email',()=>card('card-email')],reply:['#card-reply',()=>card('card-reply')],
    plan:['#taskList',()=>{const el=$('taskList');return el&&!el.hidden?write(el,true):'';}],
    system:['#card-system',()=>write($('card-system'),true)],
    music:['#card-music',()=>write($('card-music'),true)],
    musicWords:['#musicWords',()=>write($('musicWords'),true)],musicList:['#musicList',()=>write($('musicList'),true)],
    team:['#team',()=>$('team')?.childElementCount?write($('team')):''],
    recent:['#recentTasks',()=>write($('recentTasks'),true)],log:['#logLines',()=>write($('logLines'),true)],
    limits:['#limitBar',()=>card('limitBar')],chips:['#quickChips',()=>write($('quickChips'),true)],
    ask:['#answerBox',()=>card('answerBox')],
    sky:['.sky',()=>one('.sky').replace(/<svg[\s\S]*?<\/svg>/g,'')],
    mail:['.mail-pane',()=>one('.mail-pane')],
    sites:['.workspace-bar',()=>one('.workspace-bar')],
    page:['.workspace-pane',()=>one('.workspace-pane')]
  };
  const text=id=>$(id)?.textContent.trim()||'';
  let toasts=0,toast='';
  function state(){
    const show=$('microAlert'),now=show?.matches('.show,.visible')?show.textContent.trim():'';
    if(now&&now!==toast)toasts++;
    toast=now;
    let chatId='',look='atoms';try{chatId=localStorage.getItem('robin.conversation')||'';if(/classic/.test(localStorage.getItem('robin.board.look')||''))look='classic';}catch{}
    const stop=$('quietNow'),panel=$('hologram'),song=$('musicTitle');
    return {mode:document.body.dataset.mode||'idle',mood:$('orb')?.dataset.mood||'idle',look,status:text('wakeBadge'),
      model:document.querySelector('#modelBadge .model-name')?.textContent||'',online:$('modelBadge')?.dataset.state==='online',
      mic:$('micToggle')?.getAttribute('aria-pressed')!=='false',sound:$('soundToggle')?.getAttribute('aria-pressed')!=='false',
      chat:text('currentChatName'),chatId,unread:$('moreButton')?.dataset.unread||'',
      heard:$('heard')?.hidden?'':document.querySelector('#heard span')?.textContent||'',said:$('transcript')?.textContent||'',
      stop:stop&&!stop.hidden?stop.textContent.replace(/^\W+/,''):'',
      panel:panel&&!panel.hidden?text('panelTitle')||'Robin':'',back:!!$('backPanel')&&!$('backPanel').hidden,
      playing:$('musicPlay')?.getAttribute('aria-label')==='Pause',song:song?.textContent||'',artist:text('musicArtist'),
      cover:$('musicCover')&&!$('musicCover').hidden?$('musicCover').getAttribute('src')||'':'',view:$('musicStage')?.dataset.view||'',
      site:document.body.classList.contains('split-view'),canvas:!!$('workBoard')&&!$('workBoard').hidden,
      toast,toasts};
  }
  let sent={},told='',dirty=new Set(Object.keys(parts)),seen=[];
  function collect(){
    const change={parts:{}};let any=false;
    for(const name of dirty){
      let html='';try{html=parts[name][1]();}catch{}
      if(sent[name]!==html){sent[name]=change.parts[name]=html;any=true;}
    }
    dirty.clear();
    const now=JSON.stringify(state());
    if(now!==told){told=now;change.state=JSON.parse(now);any=true;}
    return any?change:null;
  }
  function answer(){
    clearTimeout(again);again=0;
    if(!waiting)return;
    const change=collect();
    if(change){const done=waiting;waiting=null;done(JSON.stringify(change));}
  }
  const soon=()=>{if(!again)again=setTimeout(answer,45);};
  const watcher=new MutationObserver(records=>{
    for(const record of records)for(const [name,root] of seen)if(root.contains(record.target))dirty.add(name);
    soon();
  });
  const options={subtree:true,childList:true,characterData:true,attributes:true};
  function attach(){
    watcher.disconnect();seen=[];
    for(const [name,[query]] of Object.entries(parts))for(const root of document.querySelectorAll(query)){seen.push([name,root]);watcher.observe(root,options);}
    for(const id of ['wakeBadge','microAlert','moreButton','modelBadge','micToggle','soundToggle','currentChatName','quietNow','card-answer','musicStage'])if($(id))watcher.observe($(id),options);
    watcher.observe(document.body,{attributes:true,attributeFilter:['data-mode','class']});
    if($('orb'))watcher.observe($('orb'),{attributes:true,attributeFilter:['data-mood']});
  }
  // Windows that come and go with the page itself.
  new MutationObserver(records=>{
    if(!records.some(r=>[...r.addedNodes,...r.removedNodes].some(n=>n.nodeType===1&&n.localName!=='canvas')))return;
    attach();for(const name of ['dialog','sky','mail','sites','page'])dirty.add(name);soon();
  }).observe(document.body,{childList:true});
  attach();
  const all=()=>{for(const name of Object.keys(parts))dirty.add(name);soon();};
  function set(el,value){
    if(el.type==='checkbox'||el.type==='radio'){if(el.checked!==!!value)el.click();return;}
    const proto=el.localName==='textarea'?HTMLTextAreaElement:el.localName==='select'?HTMLSelectElement:HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype,'value').set.call(el,String(value));
    el.dispatchEvent(new Event('input',{bubbles:true}));
  }
  return {
    // What changed since the last answer. Waits until something does.
    next(){
      waiting?.(null);
      const change=collect();
      if(change)return JSON.stringify(change);
      return new Promise(done=>{waiting=done;setTimeout(()=>{if(waiting===done){waiting=null;done('{}');}},12000);});
    },
    act({r,id,act,value}){
      const el=id?$(id):byId.get(r)?.deref();
      if(!el?.isConnected)return false;
      if(act==='value')set(el,value);
      else if(act==='change')el.dispatchEvent(new Event('change',{bubbles:true}));
      else if(act==='enter'){
        const key=new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true});
        if(el.dispatchEvent(key))el.form?.requestSubmit();
      }else el.click();
      setTimeout(all,60);setTimeout(all,500);
      return true;
    }
  };
})()
