const {contextBridge,ipcRenderer:ipc}=require('electron');
const on=(channel,handler)=>ipc.on(channel,(_,value)=>handler(value));
contextBridge.exposeInMainWorld('robinDesktop',{
  canvas:(action,m)=>ipc.invoke('canvas',action,m),
  tokenUsage:(action,id)=>ipc.invoke('tokenUsage',action,id),
  accessRules:(action,value)=>ipc.invoke('accessRules',action,value),
  googleSignIn:fn=>on('googleSignIn',fn),
  githubStatus:fn=>{on('githubProgress',event=>{if(event.done)fn(event.success===true);});},
  chats:fn=>{on('chats',fn);},
  quick:fn=>{on('quick',fn);},
  review:(action,args)=>ipc.invoke('review',action,args),
  connections:(service,action,args)=>ipc.invoke('connections',service,action,args),
  agenda:(action,args)=>ipc.invoke('agenda',action,args),
  library:(action,args)=>ipc.invoke('library',action,args),
  phone:action=>ipc.invoke('phone',action),
  timerDue:()=>ipc.invoke('timerDue'),
  present:fn=>{on('present',fn);ipc.invoke('visible').then(fn);},
  sources:()=>ipc.invoke('sources'),
  source:name=>ipc.invoke('source',name),
  voiceTest:fn=>{on('voiceTest',fn);},
  level:fn=>{on('level',fn);},
  hide:()=>ipc.invoke('hide'),
  activity:read=>ipc.invoke('activity',read),
  morning:()=>ipc.invoke('morning'),
  backup:()=>ipc.invoke('backup'),
  watch:(update,permission)=>{on('activity',update);on('permissionState',permission);},
  localTurn:(id,prompt,reply)=>ipc.invoke('localTurn',id,prompt,reply),
  manageChat:(action,id,value)=>ipc.invoke('manageChat',action,id,value),
  history:id=>ipc.invoke('history',id),
  open:url=>ipc.invoke('open',url),
  brave:url=>ipc.invoke('brave',url),
  plan:fn=>{on('plan',fn);},
  shell:fn=>on('shell',fn),
  music:(method,target)=>ipc.invoke('music',method,target),
  musicState:fn=>on('music',fn),
  musicLevels:fn=>on('musicLevels',fn),
  dive:(action,value)=>ipc.invoke('dive',action,value),
  diveState:fn=>on('diveState',fn),
  quiet:fn=>on('quiet',fn),
  board:fn=>on('board',fn),
  freeWalk:fn=>on('freeWalk',fn),
  freeSay:fn=>on('freeSay',fn),
  free:(action,value)=>ipc.invoke('free',action,value),
  gaze:fn=>on('gaze',fn),
  quit:()=>ipc.invoke('quit'),
  voiceprint:fn=>{if(fn)on('voiceprint',fn);return ipc.invoke('voiceprint');},
  stranger:fn=>on('stranger',fn),
  dictionary:(action,term,heard)=>ipc.invoke('dictionary',action,term,heard),
  mailCommand:text=>ipc.invoke('mailCommand',text),
  audio:command=>ipc.invoke('audio',command),
  whatsappReply:(name,text)=>ipc.invoke('whatsappReply',name,text),
  account:(action,target)=>ipc.invoke('account',action,target),
  subscribe:(audio,command,notice,navigate)=>{
    on('voice',audio); on('command',command); on('notice',notice); on('navigation',navigate);
  }
});
window.addEventListener('DOMContentLoaded',()=>{
  function element(parent,tag,text,cls){
    const el=document.createElement(tag);
    if(text) el.textContent=text;
    if(cls) el.className=cls;
    parent.append(el);
    return el;
  }
  const bar=element(document.body,'nav',null,'workspace-bar');
  const pane=element(document.body,'div',null,'workspace-pane');
  bar.hidden=pane.hidden=true;
  function button(parent,label,action,selected=false){
    const b=element(parent,'button',label,selected?'chosen':'');
    b.type='button';
    b.onclick=action;
    return b;
  }
  const login=element(document.body,'dialog',null,'github-login');
  login.setAttribute('aria-label','GitHub connection');
  let log,copy,external,cancel,retry;
  login.oncancel=e=>{e.preventDefault();cancel.click();};
  on('githubProgress',event=>{
    if(!login.open || retry && !retry.hidden && !event.done){
      login.replaceChildren();login.removeAttribute('data-result');
      element(login,'small','ROBIN  /  CONNECTIONS');
      element(login,'h2','GitHub sign-in');
      element(login,'p','Sign in only on github.com. Review the requested access yourself.');
      log=element(login,'div',null,'github-log');
      log.setAttribute('role','log');
      const buttons=element(login,'div',null,'github-actions');
      copy=button(buttons,'Copy code',()=>ipc.invoke('githubControl','copy'));
      external=button(buttons,'Open in browser',()=>ipc.invoke('githubControl','external'));
      retry=button(buttons,'Retry',async()=>{
        const result=await ipc.invoke('account','connect','github');
        if(result?.connected)window.dispatchEvent(new CustomEvent('robin:githubConnected'));
      });
      cancel=button(buttons,'Cancel',()=>ipc.invoke('githubControl','cancel'));
      if(!login.open)login.showModal();
    }
    element(log,'div','› '+event.message);
    log.scrollTop=log.scrollHeight;
    copy.hidden=external.hidden=!event.hasCode||!!event.done;
    retry.hidden=!event.done||event.success;
    if(event.done){
      login.dataset.result=event.success?'connected':'failed';
      login.querySelector('h2').textContent=event.success?'✓ GitHub connected':'GitHub not connected';
      cancel.textContent='Close';
      cancel.onclick=()=>login.close();
    }
  });
  on('sheetPoint',({cell,tab,gid,page})=>{
    if(pane.dataset.location!==[tab,gid,page].join('/'))return;
    const item=[...pane.querySelectorAll('[data-cell]')].find(el=>el.dataset.cell===cell);
    if(!item)return;
    pane.querySelector('.sheet-point')?.classList.remove('sheet-point');
    item.classList.add('sheet-point');
    item.scrollIntoView({block:'center',inline:'center'});
    pane.querySelector('.sheet-note').textContent='Robin is pointing to '+cell+' · Read-only preview';
  });
  on('sheetScroll',direction=>pane.querySelector('.sheet-grid')?.scrollBy(0,direction==='up'?-350:350));
  function sheetView(sheet,active,tools){
    const title=element(tools,'span','▦  '+sheet.title);
    title.title='Google Sheets · Connected account';
    const select=element(tools,'select');
    select.setAttribute('aria-label','Worksheet');
    for(const tab of sheet.tabs){
      const option=element(select,'option',tab.name);
      option.value=String(tab.id);
    }
    select.value=String(sheet.gid);
    const status=element(pane,'div','Google Sheets · Read-only preview · '+sheet.area+' · 300 characters per cell','sheet-note');
    let loading=false;
    async function load(id,page){
      if(loading)return;
      loading=true;
      status.textContent='Checking Google Sheets…';
      select.disabled=true;
      try{
        const result=await ipc.invoke('changeSheet',active,id,page);
        if(!result?.ok)status.textContent=(result?.error||'Unable to refresh.')+' Showing previous preview · '+sheet.area;
      }catch{status.textContent='Unable to refresh. Showing previous preview · '+sheet.area;}
      finally{loading=false;select.disabled=false;select.value=String(sheet.gid);}
    }
    select.onchange=()=>load(Number(select.value),0);
    button(tools,'←',()=>load(sheet.gid,sheet.page-1)).disabled=sheet.page===0;
    button(tools,'→',()=>load(sheet.gid,sheet.page+1)).disabled=!sheet.more;
    button(tools,'↻',()=>load(sheet.gid,sheet.page)).title='Refresh';
    const grid=element(pane,'div',null,'sheet-grid');
    if(!sheet.values.length){
      element(grid,'p','No values returned in this range.');
      return;
    }
    const table=element(grid,'table');
    const head=element(element(table,'thead'),'tr');
    element(head,'th','#');
    const columns=Math.max(...sheet.values.map(row=>row.length));
    for(let i=0;i<columns;i++)element(head,'th',String.fromCharCode(65+i));
    const body=element(table,'tbody');
    sheet.values.forEach((row,index)=>{
      const tr=element(body,'tr');
      element(tr,'th',String(sheet.page*50+index+1));
      for(let i=0;i<columns;i++){
        const cell=element(tr,'td',row[i]||'');
        cell.dir='auto';
        cell.dataset.cell=String.fromCharCode(65+i)+(sheet.page*50+index+1);
      }
    });
  }
  on('tabs',({active,items,search,blocked,origin,sheet})=>{
    pane.dataset.location=sheet?[active,sheet.gid,sheet.page].join('/'):'';
    bar.replaceChildren(); pane.replaceChildren();
    bar.hidden=!items.length;
    pane.hidden=!active;
    document.body.classList.toggle('split-view',!!active);
    document.body.classList.toggle('has-sites',!!items.length);
    button(bar,'ROBIN',()=>ipc.invoke('select',0),!active);
    for(const {id,title} of items){
      const item=button(bar,id+' · '+title,()=>ipc.invoke('select',id),id===active);
      const close=button(bar,'×',()=>ipc.invoke('close',id));
      close.setAttribute('aria-label','Close tab '+id);
      if(id===active) item.scrollIntoView({inline:'nearest'});
    }
    if(!active) return;
    const tools=element(pane,'div',null,'page-tools');
    if(sheet){
      sheetView(sheet,active,tools);
      button(tools,'Hide',()=>ipc.invoke('select',0));
      button(tools,'×',()=>ipc.invoke('close',active)).title='Close sheet';
      return;
    }
    for(const [label,action] of [['←','back'],['→','forward'],['↻','reload']]){
      button(tools,label,()=>ipc.invoke('pageAction',action)).title=action;
    }
    const address=element(tools,'span',blocked?'Google verification required':origin||'Loading…');
    address.title=origin;
    if(search) button(tools,'Default browser ↗',async()=>{
      if(!await ipc.invoke('externalSearch',active)) address.textContent='Browser unavailable';
    });
    button(tools,'Brave ↗',async()=>{
      const result=await ipc.invoke('brave');
      if(result?.error)address.textContent=result.error;
    }).title='Open this page in your Brave, where you are signed in';
    button(tools,'Hide',()=>ipc.invoke('select',0));
  });
  const mailPane=element(document.body,'aside',null,'mail-pane');
  mailPane.hidden=true;
  mailPane.setAttribute('aria-label','Email');
  on('mail',state=>{
    // A draft is written on its own card. The letter it answers stays in the side panel.
    const slot=document.getElementById('emailDraft')||mailPane,letters=!!(state&&(state.message||!state.draft));
    mailPane.replaceChildren();
    mailPane.hidden=!letters;
    document.body.classList.toggle('mail-view',letters);
    if(slot!==mailPane&&!state?.draft)slot.replaceChildren();
    setTimeout(()=>window.dispatchEvent(new CustomEvent('robin:mail')));
    if(!state)return;
    const {items,message,marks,draft}=state;
    const act=(...args)=>ipc.invoke('mail',...args);
    const head=element(mailPane,'header');
    element(head,'b','✉ GMAIL');
    button(head,'×',()=>act('close')).setAttribute('aria-label','Close email');
    if(items.length>1){
      const picker=element(head,'select');
      picker.setAttribute('aria-label','Choose a message');
      for(const item of items){
        const option=element(picker,'option',(item.unread?'● ':'')+item.from.replace(/\s*<.*/,'').replaceAll('"','')+' · '+item.subject);
        option.value=item.id;
      }
      picker.value=message?.id||'';
      picker.disabled=!!draft&&draft.status!=='sent';
      picker.onchange=()=>act('open',picker.value);
    }
    if(message){
      const letter=element(mailPane,'article');
      element(letter,'h2',message.subject).dir='auto';
      element(letter,'small',message.from+'  ·  '+new Date(message.date).toLocaleString()).dir='auto';
      if(message.attachments.length)element(letter,'small','📎 '+message.attachments.join(', ')).dir='auto';
      const body=element(letter,'div',null,'mail-text');
      body.dir='auto';
      let at=0;
      for(const [start,end] of [...marks].sort((a,b)=>a[0]-b[0])){
        if(start<at)continue;
        body.append(message.text.slice(at,start));
        element(body,'mark',message.text.slice(start,end));
        at=end;
      }
      body.append(message.text.slice(at));
      const latest=marks.at(-1);
      if(latest&&!draft)[...body.querySelectorAll('mark')].find(m=>m.textContent===message.text.slice(...latest))
        ?.scrollIntoView({block:'center'});
    }else if(!items.length)element(mailPane,'p','No messages found.');
    else if(!draft)element(mailPane,'p','Opening…');
    if(!draft)return;
    if(slot!==mailPane)slot.replaceChildren();
    const form=element(slot,'form',null,'mail-draft');
    element(form,'strong',{review:'Review before sending',sending:'Sending…',sent:'✓ Sent'}[draft.status]);
    const locked=draft.status!=='review';
    if(!locked)form.dataset.waiting='1';
    const fields={};
    for(const [key,label,tag] of [['to','To','input'],['subject','Subject','input'],['body','Message','textarea']]){
      const field=fields[key]=element(form,tag);
      field.value=draft[key];field.dir=key==='to'?'ltr':'auto';
      field.setAttribute('aria-label',label);field.placeholder=label;field.readOnly=locked;
      field.oninput=()=>act('edit',{[key]:field.value});
      field.addEventListener('keydown',e=>e.stopPropagation());
    }
    if(message&&draft.replyTo&&draft.to!==message.replyTo)element(form,'p','This goes to a different address than the sender: '+draft.to,'mail-error');
    if(draft.error)element(form,'p',draft.error,'mail-error').setAttribute('role','alert');
    form.onsubmit=e=>{e.preventDefault();};
    if(locked)return;
    const row=element(form,'div',null,'decision-buttons');
    button(row,'Discard',()=>act('discard'));
    button(row,'Approve & Send',()=>act('send'),true);
    if(slot===mailPane)form.scrollIntoView({block:'end'});
  });
  const card=element(document.body,'dialog',null,'robin-permission');
  card.setAttribute('aria-labelledby','action-title');
  card.addEventListener('keydown',event=>event.stopPropagation());
  on('permission',request=>{
    if(card.open) card.close();
    card.replaceChildren();
    if(!request) return;
    element(card,'small','ROBIN  /  PERMISSION');
    element(card,'h2',request.title).id='action-title';
    if(request.detail) element(card,'pre',request.detail);
    element(card,'p',request.explanation);
    if(request.remember)element(card,'p','Always allow covers all requests for this operation, with any parameters. '+request.remember);
    let choice=0, updateChoice=null, share=null;
    if(request.images){
      const labels=Array.isArray(request.labels)?request.labels:[];
      const preview=element(card,'img');
      preview.alt='Selected screenshot preview';
      preview.src=request.images[0];
      if(request.images.length>1){
        const picker=element(card,'div',null,'screen-picker');
        const boxes=request.images.map((_,i)=>{
          const row=element(picker,'label',null,'screen-choice');
          const box=element(row,'input');
          box.type='checkbox'; box.checked=i===0;
          element(row,'span',labels[i]||('Screen '+(i+1)));
          box.onchange=()=>updateChoice?.();
          return box;
        });
        updateChoice=()=>{
          const selected=boxes.map((box,i)=>box.checked?i:-1).filter(i=>i>=0);
          choice=selected;
          if(share) share.disabled=!selected.length;
          if(selected.length) preview.src=request.images[selected[0]];
        };
      } else if(labels[0]){
        element(card,'p',labels[0],'screen-caption');
      }
    }
    const row=element(card,'div',null,'decision-buttons');
    let decided=false;
    function decide(allow,always=false){
      if(decided) return;
      decided=true;
      ipc.invoke('permissionDecision',request.id,allow,choice,always);
    }
    const deny=button(row,'Deny',()=>decide(false));
    share=button(row,request.confirm||'Allow once',()=>decide(true),true);
    if(request.remember)button(row,'Always allow',()=>decide(true,true));
    card.oncancel=event=>{event.preventDefault();decide(false);};
    card.showModal();
    deny.focus();
  });
});
