(()=>{
  const host=window.robinDesktop;
  if(!host?.canvas)return;
  const $=id=>document.getElementById(id);
  const icons={question:'◉',execution:'❯_',document:'▤',log:'≡'};
  const node=(tag,text='',cls='')=>{
    const n=document.createElement(tag);n.className=cls;n.textContent=text;return n;
  };
  function button(label,fn){
    const b=node('button',label);b.type='button';b.onclick=fn;return b;
  }
  const launch=button('◇ Canvas',()=>show(true));
  launch.id='boardLaunch';(document.getElementById('moreMenu')||document.body).append(launch);
  const board=node('section');board.id='workBoard';board.hidden=true;
  board.innerHTML=`
    <header><b>◈ ROBIN <span>/ Canvas</span></b>
      <select id="boardChats" aria-label="View a session"></select>
      <nav id="boardZoom"></nav><button id="boardMic"></button>
      <button id="boardClose" aria-label="Close canvas">✕</button></header>
    <div id="boardPins"></div>
    <div class="boardBody">
      <aside class="boardChat"><strong>Chat index</strong>
        <input id="boardFind" type="search" placeholder="Search all sessions" aria-label="Search cards">
        <div id="boardIndex"></div>
        <form id="boardAsk"><input aria-label="Message current chat" placeholder="Ask Robin…" required><button>↑</button></form>
      </aside>
      <main id="boardView"><div id="boardPlane"></div></main>
      <aside id="boardLogs"></aside>
      <aside id="boardDetail" hidden></aside>
    </div>
    <footer><span id="boardStatus"></span><button id="boardClips"></button></footer>`;
  document.body.append(board);
  const plane=$('boardPlane'),index=$('boardIndex'),logs=$('boardLogs'),detail=$('boardDetail'),view=$('boardView');
  let active='',session='',zoom='Generation',selected='',snapshot,frame,revision=0,editing=false;
  let saveClip=localStorage.getItem('robin.canvas.clips')!=='off';
  function clips(){
    $('boardClips').textContent='Save command audio locally · '+(saveClip?'On':'Off');
  }
  clips();$('boardClips').onclick=()=>{
    saveClip=!saveClip;localStorage.setItem('robin.canvas.clips',saveClip?'on':'off');clips();
  };
  function error(){
    launch.textContent='⚠ Canvas';$('boardStatus').textContent='Could not access the local canvas.';
  }
  async function call(action,data){
    try{return await host.canvas(action,data);}catch{error();}
  }
  function refresh(){
    if(!board.hidden&&!frame)frame=requestAnimationFrame(()=>{frame=null;load();});
  }
  function emit(run,event,data={}){
    return call('event',{run,event,data,at:data.at||Date.now()}).then(result=>{refresh();return result;});
  }
  window.robinCanvas={
    session(id){active=session=id;selected='';editing=false;refresh();},
    start(id,text,voice,{audioKey,parent}={}){
      const run=crypto.randomUUID();
      active=id;
      call('event',{run,session:id,event:'question',data:{text,voice},at:Date.now(),audioKey,saveClip,parent}).then(refresh);
      return {emit:(name,d)=>emit(run,name,d)};
    }
  };
  function show(on){
    board.hidden=!on;
    if(on){
      host.select?.(0);session=active;selected='';editing=false;load();
    }else{detail.replaceChildren();revision++;launch.focus();}
  }
  $('boardClose').onclick=()=>show(false);
  $('boardMic').onclick=()=>$('micToggle').click();
  const mic=()=>{$('boardMic').textContent=$('micToggle')?.textContent||'Mic';};
  if($('micToggle'))new MutationObserver(mic).observe($('micToggle'),{childList:true,subtree:true});
  mic();
  window.addEventListener('robin:panel',()=>{if(!board.hidden)show(false);});
  window.addEventListener('keydown',e=>{
    if(board.hidden||document.querySelector('dialog[open]'))return;
    if(e.key==='Escape'){e.preventDefault();selected?pick('Generation'):show(false);}
    if(e.key==='Escape'||board.contains(e.target))e.stopImmediatePropagation();
  },true);
  $('boardAsk').onsubmit=e=>{
    e.preventDefault();const input=e.target.querySelector('input');
    if(input.value.trim()&&window.robinBridge.rerun(input.value.trim()))input.value='';
    else $('boardStatus').textContent='Finish the current task first.';
  };
  $('boardFind').oninput=refresh;
  $('boardChats').onchange=e=>{session=e.target.value;pick('Generation');};
  for(const level of ['Session','Generation','Card'])$('boardZoom').append(button(level,()=>pick(level)));
  function pick(level,id){
    zoom=level;editing=false;
    selected=level==='Card'?(id||selected||snapshot?.cards.at(-1)?.id):'';
    load(true);
  }
  function open(c){
    session=c.session_id;pick('Card',c.id);
  }
  const time=t=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const date=t=>new Date(t).toLocaleDateString();
  function age(t){
    const m=Math.floor((Date.now()-t)/60000);
    return m<1?'now':m<60?m+'m ago':m<1440?Math.floor(m/60)+'h ago':date(t);
  }
  function content(c,full=false){
    const d=c.data;
    if(c.type==='log')return d.lines.map(x=>time(x.at)+'  '+x.line).join('\n');
    if(c.type==='question')return d.input+' · '+d.text+(d.answer?'\n↳ '+d.answer:'');
    const lines=(d.result||'').split('\n');
    const text=full?d.result:c.type==='document'?lines.slice(0,2).join('\n'):
      lines.length>4?[...lines.slice(0,2),'…',...lines.slice(-2)].join('\n'):d.result;
    const meta=c.type==='document'?(d.input||d.name)+' · '+(d.count??'—')+' items':
      'exit '+(d.exit??'—')+' · '+(d.duration??'—')+' ms';
    return [meta,full&&d.input,text,d.reason].filter(Boolean).join('\n');
  }
  function pin(c){call('pin',{id:c.id}).then(refresh);}
  function rerun(c){
    selected=c.id;editing=true;detail.hidden=false;detail.replaceChildren(button('← Details',()=>open(c)),node('h3','Review before running'));
    const input=node('textarea');
    const q=snapshot.cards.find(x=>x.id===c.run);
    input.value=c.data.name?'Repeat only the '+c.data.name+' step. Input preview: '+(c.data.input||'unavailable')+
      '. Ask me for missing or truncated inputs before acting.':q.data.text;
    detail.append(node('p','This sends a new request to your active chat. It may change files or external accounts. Check all inputs first.'),input,
      button('Confirm & run',()=>{
        if(input.value.trim()&&window.robinBridge.rerun(input.value.trim(),c.id)){
          session=active;pick('Generation');
        }else $('boardStatus').textContent='Enter a request and finish active work first.';
      }));
  }
  function tile(c){
    const n=node('article','','boardTile');n.dataset.id=c.id;
    n.innerHTML='<header><b></b><small></small><span></span></header><pre></pre><footer><small></small></footer>';
    n.querySelector('footer').append(button('Open',()=>open(c)),button('Pin',()=>pin(c)),button('Rerun',()=>rerun(snapshot.cards.find(item=>item.id===c.id))));
    return n;
  }
  function update(n,c,links){
    n.dataset.status=c.status;
    n.querySelector('b').textContent=icons[c.type]+'  '+c.title;
    n.querySelector('b').title=c.title;
    n.querySelector('small').textContent=c.type+' · '+c.source+' · '+age(c.created_at);
    n.querySelector('span').textContent=c.status;
    n.querySelector('footer small').textContent=(links?'● ':'')+links+' links';
    const actions=n.querySelectorAll('button');
    actions[1].textContent=c.pinned?'Unpin':'Pin';
    actions[2].disabled=!['done','failed'].includes(c.status);
    const pre=n.querySelector('pre'),text=content(c);
    if(pre.textContent!==text){
      const end=pre.scrollTop+pre.clientHeight>=pre.scrollHeight-8;
      pre.textContent=text;
      if(c.type==='log'&&end)pre.scrollTop=pre.scrollHeight;
    }
  }
  const x=c=>28+322*c.col,y=c=>26+232*c.row+c.col*18;
  function graph(cards,edges){
    const old=new Map([...board.querySelectorAll('.boardTile')].map(n=>[n.dataset.id,n]));
    const map=new Map(cards.map(c=>[c.id,c]));
    const counts=new Map(),paths=[];
    for(const e of edges){
      const a=map.get(e.from_card),b=map.get(e.to_card);
      for(const c of [a,b])if(c)counts.set(c.id,(counts.get(c.id)||0)+1);
      if(!a||!b||a.col<0||b.col<0)continue;
      paths.push('M'+(x(a)+278)+' '+(y(a)+98)+' C'+(x(a)+308)+' '+(y(a)+98)+' '+(x(b)-30)+' '+(y(b)+98)+' '+(x(b)-4)+' '+(y(b)+98));
    }
    const visible=cards.filter(c=>c.col>=0);
    plane.style.width=Math.max(0,...visible.map(c=>x(c)+306))+'px';
    plane.style.height=Math.max(0,...visible.map(c=>y(c)+228))+'px';
    let svg=plane.querySelector('svg');
    if(!svg){
      svg=document.createElementNS('http://www.w3.org/2000/svg','svg');plane.prepend(svg);
    }
    svg.innerHTML='<defs><marker id="boardArrow" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"><path d="M0 0L6 3L0 6Z" fill="#aa93ca"/></marker></defs>'+
      paths.map(d=>'<path d="'+d+'" fill="none" stroke="#aa93ca" stroke-width="1.4" marker-end="url(#boardArrow)"/>').join('');
    for(const c of cards){
      const n=old.get(c.id)||tile(c);old.delete(c.id);
      if(!n.parentNode)(c.col<0?logs:plane).append(n);
      if(c.col>=0){n.style.left=x(c)+'px';n.style.top=y(c)+'px';}
      update(n,c,counts.get(c.id)||0);
    }
    for(const n of old.values())n.remove();
    logs.hidden=!cards.some(c=>c.col<0);
  }
  function inspect(c){
    detail.hidden=!c;
    if(!c){detail.replaceChildren();return;}
    if(editing)return;
    if(detail.dataset.id!==c.id||!detail.querySelector('pre')){
      detail.dataset.id=c.id;
      detail.replaceChildren(button('← Back',()=>pick('Generation')),node('h3',c.title),node('small'),node('pre'));
      if(c.clip){
        const audio=node('audio');audio.controls=true;detail.append(audio);
        call('audio',{id:c.id}).then(v=>{if(v)audio.src='data:audio/wav;base64,'+v;});
      }
      detail.append(button('',()=>pin(c)),button('Rerun',()=>rerun(snapshot.cards.find(item=>item.id===c.id))));
    }
    detail.querySelector('small').textContent=[c.type,c.source,c.status,date(c.created_at),time(c.created_at)].join(' · ');
    const pre=detail.querySelector('pre'),body=content(c,true)+(c.source==='tool'?'\n\nTool preview · may be truncated by the provider.':'');
    if(pre.textContent!==body)pre.textContent=body;
    const buttons=detail.querySelectorAll('button');
    buttons[1].textContent=c.pinned?'Unpin':'Pin';
    buttons[2].disabled=['running','waiting'].includes(c.status);
  }
  function moments(cards){
    const groups=new Map();
    for(const c of cards){
      const key=Math.floor(c.created_at/60000);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(c);
    }
    plane.replaceChildren();plane.style.width=plane.style.height='auto';logs.hidden=true;
    for(const group of groups.values()){
      const failed=group.filter(c=>c.status==='failed').length;
      const b=button('Moment · '+time(group[0].created_at)+' · '+group.length+' cards · '+failed+' failed\n'+group[0].title,()=>{
        zoom='Generation';load(true,group[0].id);
      });
      if(failed)b.dataset.status='failed';plane.append(b);
    }
  }
  async function load(focus=false,target=''){
    const my=++revision;
    const s=await call('snapshot',{session,query:$('boardFind').value.trim()});
    if(my!==revision||!s||board.hidden)return;
    snapshot=s;
    const chats=$('boardChats');
    chats.replaceChildren();
    for(const chat of s.sessions)chats.add(new Option(date(chat.recent)+' · '+chat.title,chat.id));
    if(!s.sessions.some(c=>c.id===active))chats.add(new Option('Current chat',active),0);
    chats.value=session;
    $('boardAsk').hidden=session!==active;
    const pins=$('boardPins');pins.replaceChildren();index.replaceChildren();
    for(const c of s.index){
      const b=button(icons[c.type]+' '+c.title,()=>open(c));
      b.dataset.status=c.status;b.title=date(c.created_at)+' · '+time(c.created_at)+' · '+c.status;
      if(c.pinned)pins.append(button('◆ '+c.title,()=>open(c)));
      index.append(b);
    }
    pins.hidden=!pins.childElementCount;
    const failed=s.cards.filter(c=>c.status==='failed');
    const status=$('boardStatus');status.replaceChildren(node('span',s.cards.length+' cards · '+(session===active?'Current chat':'Viewing history')));
    if(failed.length){
      const jump=button(failed.length+' failed ↗',()=>open(failed.at(-1)));jump.dataset.status='failed';status.append(jump);
    }
    if(zoom==='Card'&&!selected)zoom='Generation';
    for(const b of $('boardZoom').children)b.setAttribute('aria-pressed',String(b.textContent===zoom));
    if(plane.dataset.zoom==='Session'||!s.cards.length||plane.querySelector('p'))plane.replaceChildren();
    plane.dataset.zoom=zoom;
    if(zoom==='Session')moments(s.cards);
    else graph(s.cards,s.edges);
    if(!s.cards.length)plane.append(node('p','Say “Hey Robin” or type a request to create your first card.'));
    inspect(s.cards.find(c=>c.id===selected));
    if(focus){
      const n=[...board.querySelectorAll('.boardTile')].find(n=>n.dataset.id===(target||selected));
      if(n)n.scrollIntoView?.({block:'nearest',inline:'center'});
      else view.scrollTop=view.scrollLeft=0;
    }
  }
  setInterval(refresh,60000);
})();
