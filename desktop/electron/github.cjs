// Only the private sign-in view receives the short-lived device code.
// The assistant and the main renderer receive fixed progress messages.
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const deviceURL='https://github.com/login/device';
function githubPage(url){
  try{
    const u=new URL(url);
    return u.origin==='https://github.com'&&!u.username&&!u.password;
  }catch{return false;}
}
function devicePage(url){
  return githubPage(url)&&new URL(url).pathname.replace(/\/$/,'')==='/login/device';
}
function parsePrompt(text){
  return text.replace(/\x1b\[[0-9;]*m/g,'').match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/i)?.[1]?.toUpperCase();
}
function failure(text){
  if(/expired|timed out|timeout/i.test(text))return 'The sign-in expired. Retry for a new code.';
  if(/access_denied|denied|declined/i.test(text))return 'GitHub access was denied. No approval was granted.';
  if(/network|connection|could not resolve|error connecting|no such host/i.test(text))return 'Cannot reach GitHub. Check the network and retry.';
  if(/unknown flag/i.test(text))return 'The installed GitHub CLI needs an update.';
  return 'GitHub did not confirm access. Retry and approve the request in GitHub.';
}
// Evaluated in a separate world, only on the exact device page. Do not
// interact with password, second-factor, login or authorization controls.
function fillDevice(code){
  if(location.origin!=='https://github.com'||location.pathname.replace(/\/$/,'')!=='/login/device')return false;
  const inputs=[...document.querySelectorAll('input')].filter(i=>
    /^(text|tel)$/i.test(i.type)&&!i.disabled&&!i.readOnly&&i.getClientRects().length&&
    (/^(user[-_]code|device[-_]code)([-_]?\d+)?$/i.test(i.id||'')||i.name==='user_code'));
  const digits=code.replace('-','');
  const cells=inputs.filter(i=>i.maxLength===1);
  const field=inputs.find(i=>i.maxLength===8||i.maxLength===9||i.maxLength<0);
  const targets=cells.length===8?cells:field?[field]:[];
  if(!targets.length||targets.some(i=>i.value))return false;
  const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  targets.forEach((i,n)=>{
    set.call(i,targets.length===8?digits[n]:i.maxLength===8?digits:code);
    i.dispatchEvent(new Event('input',{bubbles:true}));
    i.dispatchEvent(new Event('change',{bubbles:true}));
  });
  return targets.map(i=>i.value).join('').replace('-','')===digits;
}
function loginController({electron,win,profile,send,launch=spawn}){
  let current=null;
  const dir=path.join(profile,'connections','gh');
  const env={...process.env,GH_CONFIG_DIR:dir,GH_BROWSER:'/usr/bin/true',GH_PROMPT_DISABLED:'1',NO_COLOR:'1',LC_ALL:'C'};
  for(const key of ['GH_TOKEN','GITHUB_TOKEN','GH_ENTERPRISE_TOKEN','GITHUB_ENTERPRISE_TOKEN','GH_HOST','GH_DEBUG','GH_FORCE_TTY'])delete env[key];
  function resize(){
    const [w,h]=win.getContentSize();
    const left=Math.floor(w*.38);
    current?.view?.setBounds({x:left,y:52,width:w-left-12,height:h-64});
  }
  function report(s,message){
    if(current===s)send('githubProgress',{message,hasCode:!!s.code});
  }
  function closePage(s){
    if(!s.view)return;
    const view=s.view;
    s.view=null;
    if(!win.isDestroyed())win.contentView.removeChildView(view);
    if(!view.webContents.isDestroyed())view.webContents.close();
  }
  function finish(s,error){
    if(current!==s)return;
    current=null;
    clearTimeout(s.timer);clearInterval(s.scan);
    if(s.proc && s.proc.exitCode==null)s.proc.kill();
    closePage(s);
    if(s.copied && electron.clipboard.readText()===s.code)electron.clipboard.clear();
    try{fs.rmSync(s.stage,{recursive:true,force:true});}catch{}
    s.code='';s.buffer='';
    send('githubProgress',{done:true,success:!error,message:error||'Connected. GitHub verified your sign-in.'});
    s.resolve(error?{error}:{connected:true});
  }
  function page(s){
    const view=s.view=new electron.WebContentsView({webPreferences:{
      partition:'robin-github-'+randomUUID(),sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false
    }});
    const wc=view.webContents;
    wc.on('render-process-gone',()=>report(s,'Sign-in page stopped. Use Open in browser or cancel and retry.'));
    wc.on('destroyed',()=>{if(current===s&&s.view?.webContents===wc)report(s,'Page closed. Use Open in browser or cancel and retry.');});
    wc.session.setPermissionRequestHandler((_,__,cb)=>cb(false));
    wc.session.on('will-download',e=>e.preventDefault());
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for(const event of ['will-navigate','will-redirect'])wc.on(event,(e,url)=>{
      if(!githubPage(url)){e.preventDefault();report(s,'This sign-in needs an external site. Use Open in browser and Copy code.');}
    });
    win.contentView.addChildView(view);resize();
    report(s,'Sign in to GitHub on the right. Robin will fill the device code on the verification page.');
    wc.loadURL(deviceURL).catch(()=>report(s,'The page could not load. Use Open in browser or retry.'));
    let checking=false,attempts=0;
    s.scan=setInterval(async()=>{
      if(current!==s||checking||wc.isDestroyed()||!devicePage(wc.getURL())||wc.isLoading())return;
      checking=true;
      try{
        const ok=await wc.executeJavaScriptInIsolatedWorld(1002,[{code:'('+fillDevice.toString()+')('+JSON.stringify(s.code)+')'}]);
        if(ok||++attempts>10){
          clearInterval(s.scan);
          report(s,ok?'Code entered. Review the account and permissions. Continue and authorize only if you agree.':'Use Copy code, paste on the GitHub device page, then review the permissions.');
        }
      }catch{ /* A navigation can replace the frame during the check. */ }
      finally{checking=false;}
    },650);
  }
  function start(){
    if(current)return Promise.resolve({error:'A GitHub sign-in is already open.'});
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    if(fs.existsSync(path.join(dir,'hosts.yml')))return Promise.resolve({error:'A sign-in is already saved. Disconnect it before switching accounts.'});
    const stage=fs.mkdtempSync(path.join(dir,'.login-'));
    const privateEnv={...env,GH_CONFIG_DIR:stage};
    return new Promise(resolve=>{
      const s=current={resolve,stage,code:'',buffer:''};
      report(s,'Starting GitHub CLI and requesting a new device code…');
      s.timer=setTimeout(()=>finish(s,'Sign-in timed out. Retry for a fresh code.'),15*60*1000);
      const proc=s.proc=launch('gh',['auth','login','--hostname','github.com','--web','--clipboard=false','--expiring','--git-protocol','https','--skip-ssh-key'],
        {env:privateEnv,stdio:['ignore','pipe','pipe']});
      function data(part){
        if(current!==s)return;
        s.buffer=(s.buffer+part).slice(-4096);
        const code=parsePrompt(s.buffer);
        if(!s.code&&code){
          s.code=code;s.buffer='';
          try{page(s);}catch{report(s,'Embedded page unavailable. Use Open in browser and Copy code.');}
        }
      }
      proc.stderr.on('data',data);proc.stdout.on('data',data);
      proc.on('error',()=>finish(s,'Could not start GitHub CLI. Check that gh is installed.'));
      proc.on('close',exit=>{
        if(current!==s)return;
        if(exit!==0||!s.code)return finish(s,failure(s.buffer));
        report(s,'Verifying the signed-in account with GitHub…');
        const verify=s.proc=launch('gh',['api','--hostname','github.com','/user','--silent'],{env:privateEnv,stdio:'ignore',timeout:25000});
        verify.on('error',()=>finish(s,'Could not run account verification.'));
        verify.on('close',status=>{
          if(current!==s)return;
          if(status!==0)return finish(s,'GitHub sign-in could not be verified. Retry.');
          try{
            const file=path.join(stage,'hosts.yml');
            fs.chmodSync(file,0o600);
            fs.linkSync(file,path.join(dir,'hosts.yml'));
          }catch{return finish(s,'Could not save the verified account. Check storage and retry.');}
          finish(s,null);
        });
      });
    });
  }
  function control(action){
    const s=current;
    if(!s)return;
    if(action==='cancel')return finish(s,'Sign-in cancelled.');
    if(!s.code)return;
    if(action==='copy'){
      electron.clipboard.writeText(s.code);s.copied=true;
      report(s,'Code copied. Paste it only at github.com/login/device. Do not send it in chat.');
    }
    if(action==='external'){
      clearInterval(s.scan);closePage(s);
      electron.shell.openExternal(deviceURL).catch(()=>report(s,'Could not open the default browser. Visit github.com/login/device.'));
      report(s,'Open github.com/login/device in your browser and paste the code using Copy code.');
    }
  }
  return {start,control,resize,busy:()=>!!current};
}
module.exports={loginController,parsePrompt,githubPage,devicePage,fillDevice,failure};
