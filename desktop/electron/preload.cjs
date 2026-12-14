const {contextBridge,ipcRenderer:ipc}=require('electron');
const on=(channel,handler)=>ipc.on(channel,(_,value)=>handler(value));
contextBridge.exposeInMainWorld('robinDesktop',{
  accessRules:(action,value)=>ipc.invoke('accessRules',action,value),
  googleSignIn:fn=>on('googleSignIn',fn),
  githubStatus:fn=>{on('githubProgress',event=>{if(event.done)fn(event.success===true);});},
  chats:fn=>{on('chats',fn);},
  quick:fn=>{on('quick',fn);},
  timerDue:()=>ipc.invoke('timerDue'),
  present:fn=>{on('present',fn);ipc.invoke('visible').then(fn);},
  sources:()=>ipc.invoke('sources'),
  source:name=>ipc.invoke('source',name),
  voiceTest:fn=>{on('voiceTest',fn);},
  level:fn=>{on('level',fn);},
  hide:()=>ipc.invoke('hide'),
  activity:read=>ipc.invoke('activity',read),
  morning:()=>ipc.invoke('morning'),
  watch:(update,permission)=>{on('activity',update);on('permissionState',permission);},
  localTurn:(id,prompt,reply)=>ipc.invoke('localTurn',id,prompt,reply),
  manageChat:(action,id,value)=>ipc.invoke('manageChat',action,id,value),
  history:id=>ipc.invoke('history',id),
  open:url=>ipc.invoke('open',url),
  audio:command=>ipc.invoke('audio',command),
  account:(action,target)=>ipc.invoke('account',action,target),
  subscribe:(audio,command,notice,navigate,toolVoice)=>{
    on('voice',audio); on('command',command); on('notice',notice); on('navigation',navigate); on('toolVoice',toolVoice);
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
  on('tabs',({active,items,search,blocked,origin})=>{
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
    for(const [label,action] of [['←','back'],['→','forward'],['↻','reload']]){
      button(tools,label,()=>ipc.invoke('pageAction',action)).title=action;
    }
    const address=element(tools,'span',blocked?'Google verification required':origin||'Loading…');
    address.title=origin;
    if(search) button(tools,'Default browser ↗',async()=>{
      if(!await ipc.invoke('externalSearch',active)) address.textContent='Browser unavailable';
    });
    button(tools,'Hide',()=>ipc.invoke('select',0));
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
    let choice=0;
    if(request.images){
      const preview=element(card,'img');
      preview.alt='Selected screenshot preview';
      preview.src=request.images[0];
      if(request.images.length>1){
        const picker=element(card,'select');
        request.images.forEach((_,i)=>element(picker,'option','Screen '+(i+1)));
        picker.onchange=()=>{choice=picker.selectedIndex;preview.src=request.images[choice];};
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
    button(row,request.confirm||'Allow once',()=>decide(true),true);
    if(request.remember)button(row,'Always allow',()=>decide(true,true));
    card.oncancel=event=>{event.preventDefault();decide(false);};
    card.showModal();
    deny.focus();
  });
});
