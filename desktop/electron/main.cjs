const {app, BrowserWindow, WebContentsView, ipcMain, dialog, session} = require('electron');
const {destination,bounds,sheetLink,describe,Permissions,navigation,AccessRules,permissionKey}=require('./workspace.cjs');
const {spawn,execFile} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const readline = require('node:readline');
const data = process.env.ROBIN_DATA || path.join(app.getPath('home'), '.local/share/robin');
const profile = process.env.ROBIN_AGENT_HOME || path.join(data, 'agent');
const home = 'http://127.0.0.1:' + (process.env.ROBIN_PORT || 17170) + '/';
const access=new AccessRules(profile);
const permissions=new Permissions(info=>{
  tabs.get(active)?.setVisible?.(!info);
  send('permission',info);
  send('permissionState',!!info);
  if(info && win && !win.isDestroyed() && win.isVisible()) win.webContents.focus();
},access);
const endpoint = path.join(profile, 'desktop.sock');
const background=process.argv.includes('--robin-background');
function reveal(){
  if(!win || win.isDestroyed()) return;
  if(win.isMinimized()) win.restore();
  if(!win.isVisible()){
    win.setSkipTaskbar(false);
    win.show();
    win.setFullScreen(true);
  }
  win.focus();
}
const microphonePath=path.join(data,'microphone');
let microphone=fs.existsSync(microphonePath)?fs.readFileSync(microphonePath,'utf8'):'';
function sources(){
  return new Promise(resolve=>execFile('pw-dump',[],{maxBuffer:8388608,timeout:3000},(error,out)=>{
    try{
      const items=JSON.parse(out).map(n=>n.info?.props)
        .filter(p=>p?.['media.class']==='Audio/Source' && p['node.name'])
        .map(p=>({name:p['node.name'],label:p['node.description']||p['node.name']}));
      resolve({items,selected:microphone});
    }catch{resolve({items:[],selected:microphone});}
  }));
}
const tabs = new Map();
const searches = new Map();
const clips=new Map();
const ARABIC_VOICES=['Yasmin','Yara','Hadeer','Mariam','Sarah','Rana','Hanan'];
let speechOptions = {language:'auto',coach:false,output:true,sensitivity:'near',arabicVoice:'Yasmin'};
let githubLogin;
let win, worker, socket, active = 0, last = 0, serial = 0, voice = {state:'off'};
app.setName('Robin Agent');
fs.mkdirSync(path.join(data,'window'),{recursive:true,mode:0o700});
app.setPath('userData', path.join(data,'window'));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event,argv) => { if (!argv.includes('--robin-background')) reveal(); });
  app.whenReady().then(start).catch(() => {
    if(!background) dialog.showErrorBox('Robin Agent', 'Desktop startup failed. Check the local server and relaunch.');
    app.quit();
  });
}
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  githubLogin?.control('cancel');
  permissions.clear();
  stopVoice();
  socket?.close();
  for (const v of tabs.values()) v.webContents?.close();
});
function send(channel, value) {
  if (win && !win.isDestroyed() && win.webContents.getURL() === home) win.webContents.send(channel, value);
}
// Every launch starts listening. Turning the mic off lasts for this session only.
fs.rmSync(path.join(data,'mic-off'),{force:true});
let micMuted=false;
function state(d) { voice = {...d,muted:micMuted}; send('voice', voice); }
function stopVoice() {
  const child = worker;
  worker = null;
  if (child?.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
}
const MIC_OFF=/^(?:(?:من فضلك|لو سمحت[يى]?|يا روبن|روبن|robin|please)[\s،,]*)*(?:(?:ا?قفل[يى]?|إقفل[يى]?|اغلق[يى]?|أغلق[يى]?|اطف[يى]|طف[يى])\s+(?:ال)?(?:مايك|ميك|مايكروفون|ميكروفون)|(?:turn off|close|mute|shut off)\s+(?:the |your )?(?:mic|mike|microphone)|turn (?:the |your )?(?:mic|microphone) off)(?:[\s،,]*(?:من فضلك|لو سمحت[يى]?|يا روبن|دلوقت[يى]|بقى|please|robin))*[\s.!؟?،]*$/i;
function muteMic(muted){
  micMuted=muted;
  if(worker){
    worker.stdin.write(JSON.stringify({muted,source:microphone})+'\n');
    if(voice.state==='speaking')state(voice);
    else state({state:muted?'muted':'microphone'});
  }else startVoice();
}
function startVoice() {
  if (worker) return;
  state({state:'starting'});
  const child = worker = spawn('bash',[path.join(__dirname,'voice.sh')],{
    detached:true, env:{...process.env, ROBIN_DATA:data, ROBIN_MIC_SOURCE:microphone, ROBIN_MIC_MUTED:micMuted?'1':'0'}, stdio:['pipe','pipe','ignore']
  });
  child.stdin.on('error',()=>{});
  child.stdin.write(JSON.stringify(speechOptions)+'\n');
  readline.createInterface({input:child.stdout}).on('line', line => {
    if (child !== worker) return;
    try {
      const msg = JSON.parse(line);
      if(micMuted && ['level','activated','command','listening','ready','transcribing','microphone','test-result','unclear'].includes(msg.state))return;
      if(!micMuted && msg.state==='muted')return;
      if(msg.state==='test-result'){send('voiceTest',String(msg.text||''));return;}
      if(msg.state==='unclear'){send('notice','I missed part of that. Please repeat it.');return;}
      if(msg.state==='level'){if(win.isVisible()) send('level',msg.value);return;}
      if (msg.state === 'activated') { reveal(); return; }
      if (msg.state === 'failed') msg.stage = voice.state;
      if ((msg.state === 'listening' && !msg.followUp) || msg.state === 'command') {
        reveal();

      }
      if (msg.state === 'command' && githubLogin?.busy())return;
      if (msg.state === 'command' && MIC_OFF.test(msg.text.trim())) {
        muteMic(true);
        child.stdin.write(JSON.stringify({say:/[ء-ي]/.test(msg.text)?'تمام يا ريس، قفلت المايك.':'Okay, the microphone is off.'})+'\n');
        send('notice','Microphone off. Use the mic button to turn it on.');
        return;
      }
      if (msg.state === 'command') {
        const control=navigation(msg.text);
        const audioKey=require('node:crypto').randomUUID();
        if(msg.pcm){
          if(clips.size>=5)clips.delete(clips.keys().next().value);
          clips.set(audioKey,Buffer.from(msg.pcm,'base64'));
          setTimeout(()=>clips.delete(audioKey),120000).unref();
        }
        send('command',{text:msg.text,uncertain:msg.uncertain || [],interrupted:!!msg.interrupted,
          audioKey,...(control?{navigation:navigate(control)}:{})});
      }
      else state(msg);
    } catch {}
  });
  function ended() {
    if (child !== worker) return;
    worker = null;
    if (voice.state !== 'failed') state({state:'failed',stage:voice.state});
  }
  child.on('error',ended);
  child.on('close',ended);
}
function ipc(name, fn) {
  ipcMain.handle(name, (e,...args) => {
    if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame || e.senderFrame.url !== home)
      throw Error('Access denied');
    return fn(...args);
  });
}
function bindKeys(wc) {
  wc.on('before-input-event',(event,key) => {
    if(key.type !== 'keyDown' || key.isAutoRepeat) return;
    if(key.control && key.shift && ['o','h'].includes(key.key.toLowerCase()) && !permissions.queue.length){
      event.preventDefault();
      win.webContents.focus();
      send('chats',key.key.toLowerCase()==='o'?'new':'sessions');
      return;
    }
    if(key.control && key.key.toLowerCase()==='k' && !permissions.queue.length) {
      event.preventDefault();
      win.webContents.focus();
      send('quick');
    }
    if(key.key === 'F11') { event.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
    if(key.control && key.key.toLowerCase() === 'w' && active) { event.preventDefault(); close(active); }
    if(key.control && key.key === '1') { event.preventDefault(); select(0); }
  });
}
function update() {
  const search = searches.get(active);
  const url=tabs.get(active)?.webContents?.getURL();
  send('tabs',{active,sheet:tabs.get(active)?.sheet,origin:webURL(url)?new URL(url).origin:'',search:!!search,blocked:search?.blocked,items:[...tabs].map(([id,v])=>({id,title:titleOf(v).slice(0,36)}))});
}
function size() {
  githubLogin?.resize();
  const [width,height] = win.getContentSize();
  tabs.get(active)?.setBounds?.(bounds(width,height));
}
function select(id) {
  if (id && !tabs.has(id)) return;
  active = id;
  if(id) last=id;
  for(const [n,v] of tabs) v.setVisible?.(n===active && !permissions.queue.length);
  size(); update();
  (permissions.queue.length ? win.webContents : tabs.get(id)?.webContents || win.webContents).focus();
}
function close(id) {
  const v = tabs.get(id);
  if(!v) return;
  if(v.webContents)win.contentView.removeChildView(v);
  searches.delete(id);
  tabs.delete(id);
  v.webContents?.close();
  if(last === id) last = [...tabs.keys()].at(-1) || 0;
  select(id === active ? last : active);
}
function webURL(value) {
  try {
    const u = new URL(value);
    return ['https:','http:'].includes(u.protocol) && !u.username && !u.password &&
      !['localhost','[::1]','0.0.0.0'].includes(u.hostname) && !u.hostname.startsWith('127.');
  } catch { return false; }
}
async function loadSheet(ref,page=0){
  const result=await account({action:'sheetPreview',key:ref.key,gid:ref.gid,page});
  if(!Array.isArray(result?.values))return {error:result?.error||'Unable to read Google Sheets.'};
  return result;
}
async function openSheet(ref,client=win){
  if(!win.isVisible() || tabs.size>=16)return {error:'Show Robin and close unused tabs first.'};
  const approved=await permissions.ask({
    title:'Preview this Google Sheet?',
    detail:'Read worksheet names and up to 50 rows in columns A–Z with your connected Google account.',
    explanation:'The preview stays in Robin. Sharing data with the model uses a separate read permission.'
  },client,'Google · sheets · preview');
  if(!approved||client.destroyed)return {error:'Sheet preview declined.'};
  const sheet=await loadSheet(ref);
  if(sheet.error)return sheet;
  if(client.destroyed||win.isDestroyed()||tabs.size>=16)return {error:'Could not display this sheet.'};
  const id=++serial;
  tabs.set(id,{sheet,ref});
  select(id);
  return {tab:id,sheet:true,range:sheet.area,hasRows:sheet.values.length>0};
}
async function changeSheet(id,gid,page){
  const view=tabs.get(id);
  if(!view?.sheet || id!==active || !view.sheet.tabs.some(t=>t.id===gid))return {error:'Select an open worksheet.'};
  const next=await loadSheet({...view.ref,gid},page);
  if(next.error)return next;
  if(tabs.get(id)!==view)return {error:'Tab closed.'};
  view.sheet=next;
  update();
  return {ok:true};
}
function titleOf(view){return view.sheet?.title||view.webContents?.getTitle()||'Web';}
function open(value) {
  const ref=sheetLink(value);
  if(ref)return openSheet(ref);
  if(/^https:\/\/docs\.google\.com\/spreadsheets\//i.test(value))return {error:'Use the Google Sheets share link for this file.'};
  if (!webURL(value) || tabs.size >= 16) return {error:'Invalid site or tab limit reached'};
  const v = new WebContentsView({webPreferences:{partition:'persist:sites',sandbox:true,contextIsolation:true,nodeIntegration:false}});
  const wc=v.webContents, id=++serial;
  bindKeys(wc);
  for(const event of ['will-navigate','will-redirect']) wc.on(event,(e,url)=>{
    if(!webURL(url)){e.preventDefault();return;}
    if(sheetLink(url)){
      e.preventDefault();
      if(id===active)openSheet(sheetLink(url)).then(result=>{if(result.error)send('notice',result.error);});
    }
  });
  wc.setWindowOpenHandler(({url})=>{ if(id===active) open(url); return {action:'deny'}; });
  wc.on('page-title-updated',update);
  wc.on('did-navigate',update);
  const original = new URL(value);
  if (original.origin==='https://www.google.com' && original.pathname==='/search' && original.searchParams.get('q')) {
    // Never forward challenge tokens, page data or cookies to the system browser.
    const query=original.searchParams.get('q');
    const search={query,blocked:false};
    searches.set(id,search);
    wc.on('did-navigate',(_e,url)=>{
      const location=new URL(url);
      search.blocked=location.hostname.endsWith('.google.com') && location.pathname.startsWith('/sorry');
      if (location.origin==='https://www.google.com' && location.pathname==='/search')
        search.query=location.searchParams.get('q')||search.query;
      else if(!search.blocked && location.hostname!=='consent.google.com') searches.delete(id);
      update();
    });
  }
  win.contentView.addChildView(v); tabs.set(id,v); select(id);
  wc.loadURL(value).catch(e=>{ if(e.code!=='ERR_ABORTED' && tabs.has(id)) send('notice','Could not load site'); });
  return {tab:id};
}
function navigate({action,id,site}) {
  if(permissions.queue.length) return 'Please review the permission request first.';
  if(action==='home') {select(0);return 'Back to Robin.';}
  const ids=[...tabs.keys()];
  if(!ids.length) return 'No tabs are open.';
  if(action==='browser') id=last;
  if(action==='site'){
    const domain={google:'google.com',github:'github.com',youtube:'youtube.com',gmail:'mail.google.com'}[site];
    id=ids.find(n=>{
      const url=tabs.get(n).webContents?.getURL();
      if(!webURL(url)) return false;
      const host=new URL(url).hostname;
      return host===domain || host.endsWith('.'+domain);
    });
    if(!id) return 'That site is not open.';
  }
  if(action==='next' || action==='previous'){
    const offset=action==='next'?1:-1;
    id=ids[(ids.indexOf(active||last)+offset+ids.length)%ids.length];
  }
  if(id!==undefined){
    if(!tabs.has(id)) return 'That tab is not open.';
    select(id);
    return 'Tab '+id+'.';
  }
  const sheet=tabs.get(active)?.sheet;
  if(sheet){
    if(action==='close'){close(active);return 'Tab closed.';}
    if(['up','down'].includes(action)){send('sheetScroll',action);return '';}
    return 'Use the worksheet toolbar.';
  }
  const wc=tabs.get(active)?.webContents;
  if(!wc) return 'Show the browser first.';
  const history=wc.navigationHistory;
  switch(action){
    case 'close': close(active);return 'Tab closed.';
    case 'back': if(!history.canGoBack()) return 'No previous page.';history.goBack();break;
    case 'forward': if(!history.canGoForward()) return 'No next page.';history.goForward();break;
    case 'reload': wc.reload();break;
    case 'down': case 'up':
      wc.executeJavaScript(action==='up'?'scrollBy(0,-500)':'scrollBy(0,500)').catch(()=>send('notice','Unable to scroll.'));
      break;
  }
  return '';
}
// The owner's own Brave, with its saved sign-ins. Robin opens pages there but cannot read them.
function brave(url){
  if(!webURL(url))return Promise.resolve({error:'Invalid site.'});
  return new Promise(resolve=>{
    const child=spawn('brave',[new URL(url).href],{detached:true,stdio:'ignore'});
    child.once('error',()=>resolve({error:'Brave could not be started.'}));
    child.once('spawn',()=>{child.unref();resolve({openedIn:'Brave',note:'Opened in the owner\'s Brave. Robin cannot read that window.'});});
  });
}
// The engine folder in use; updates live beside the first one, and runtime.path names the current one.
function enginePython(){
  let root=path.join(__dirname,'../../runtime');
  try{const run=fs.readFileSync(path.join(profile,'runtime.path'),'utf8').trim();if(run)root=path.dirname(run);}catch{}
  return path.join(root,'venv/bin/python');
}
function helper(script,request) {
  return new Promise(resolve=>{
    const p=spawn(enginePython(),['-I',path.join(__dirname,script)],
      {env:{...process.env,ROBIN_AGENT_HOME:profile},timeout:request.action==='connect'?220000:135000,stdio:['pipe','pipe','pipe']});
    let result='',diagnostics='',settled=false;
    const finish=value=>{if(settled)return;settled=true;resolve(value);};
    const fail=reason=>{if(!settled)console.error('[Robin Agent] '+script+' failed: '+reason);finish({error:'Account operation failed'});};
    p.on('error',error=>fail(error?.message||'spawn error'));
    p.stdin.on('error',error=>fail(error?.message||'stdin error'));
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    p.stdout.on('data',b=>{result+=b;});
    p.stderr.on('data',b=>{if(diagnostics.length<4000)diagnostics+=b;});
    p.on('close',(code,signal)=>{
      try{
        const parsed=JSON.parse(result);
        if(parsed?.error)console.error('[Robin Agent] '+script+' returned error: '+parsed.error);
        finish(parsed);
      }catch{
        fail('exit '+(code??signal??'unknown')+(diagnostics.trim()?': '+diagnostics.trim().slice(-800):''));
      }
    });
    p.stdin.end(JSON.stringify(request));
  });
}
function account(request){return helper('accounts.py',request);}
// Follow a link from the open message, then hand back what the page says. Both steps use the usual web rules.
async function visit(url,client){
  const opened=await tool({action:'open',target:url},client);
  if(!opened.tab||opened.sheet)return opened;
  const wc=tabs.get(opened.tab)?.webContents;
  const end=Date.now()+45000;
  let before=-1,loaded=Date.now(),retries=0;
  while(wc&&!wc.isDestroyed()&&Date.now()<end){
    await new Promise(resolve=>setTimeout(resolve,900));
    const text=await wc.executeJavaScript('document.body?document.body.innerText.slice(0,4000):""').catch(()=>'');
    if(wc.isLoading())continue;
    // Some mail trackers check a link first and ask for it to be opened again.
    if(text.length<700&&/temporary redirect|link you clicked is being verified|try the original link/i.test(text)){
      if(retries>=2)break;
      if(Date.now()-loaded>4000){retries++;loaded=Date.now();wc.loadURL(retries===2&&destination(url)||url).catch(()=>{});}
      continue;
    }
    if(text.length>200&&text.length===before)break;
    if(Date.now()-loaded>14000)break;
    before=text.length;
  }
  const page=await tool({action:'read',tab:opened.tab},client);
  return {tab:opened.tab,...page,note:'The page is open on screen. If it asks for a sign-in, the owner signs in there, then use action read on this tab.'};
}
const mail=require('./mail.cjs').mailbox({account,visit,show:state=>{
  if(state&&active)select(0);
  send('mail',state);
}});
// KDE's own tool captures every monitor at once; Electron's capture on Wayland waits for a system picker.
async function spectacle(){
  const dir=fs.mkdtempSync(path.join(app.getPath('temp'),'robin-screen-')),file=path.join(dir,'screen.png');
  try{
    await require('node:util').promisify(require('node:child_process').execFile)('spectacle',['-b','-n','-f','-o',file],{timeout:10000});
    // It can return a moment before the picture is on disk.
    for(let i=0;i<20&&!fs.existsSync(file);i++)await new Promise(resolve=>setTimeout(resolve,100));
    const shot=require('electron').nativeImage.createFromPath(file);
    if(shot.isEmpty())return [];
    const image=shot.getSize().width>1920?shot.resize({width:1920,quality:'best'}):shot;
    return ['data:image/jpeg;base64,'+image.toJPEG(85).toString('base64')];
  }catch{return [];}
  finally{fs.rmSync(dir,{recursive:true,force:true});}
}
async function screenPreview(client) {
  // Capture only after the user has agreed to a local preview.
  await new Promise(resolve=>setTimeout(resolve,300));
  if(client.destroyed) return {error:'Cancelled'};
  let images=await spectacle();
  if(!images.length){
    const sources=await require('electron').desktopCapturer.getSources({
      types:['screen'],thumbnailSize:{width:1600,height:1000},fetchWindowIcons:false
    });
    images=sources.filter(s=>!s.thumbnail.isEmpty()).slice(0,6)
      .map(s=>'data:image/jpeg;base64,'+s.thumbnail.toJPEG(85).toString('base64'));
  }
  if(!images.length) return {error:'No screen available. Check desktop capture permission.'};
  const result=await permissions.ask({title:'Share this screenshot?',images,confirm:'Share once',
    explanation:'Only the selected image goes to the current model. It may remain in conversation history. Check for private information first.'},client);
  if(!result || client.destroyed) return {error:'Screenshot not shared'};
  return {image:images[result.choice]};
}
function deviceInfo(){
  const os=require('node:os');
  const info={system:os.type(),release:os.release(),arch:os.arch(),cpu:os.cpus()[0]?.model,
    freeMemory:os.freemem(),totalMemory:os.totalmem()};
  const disk=fs.statfsSync(app.getPath('home'));
  info.availableDisk=disk.bavail*disk.bsize;
  try {
    const root='/sys/class/power_supply';
    info.batteries=fs.readdirSync(root).filter(n=>/^BAT[0-9]+$/.test(n)).map(name=>({
      percent:Number(fs.readFileSync(path.join(root,name,'capacity'),'utf8')),
      status:fs.readFileSync(path.join(root,name,'status'),'utf8').trim()
    }));
  } catch {}
  return info;
}
async function tool(req,client) {
  if(req.action==='plan'){
    if(Array.isArray(req.items))send('plan',req.items);
    return {ok:true};
  }
  if(githubLogin?.busy())return {error:'Finish GitHub sign-in before using desktop tools.'};
  if(!win.isVisible()) return {error:'Open Robin to review this action.'};
  const {action,target,tab=last}=req;
  if(action==='open' && req.method!=='brave' && sheetLink(target))return openSheet(sheetLink(target),client);
  if(action==='mail'){
    // Pointing and drafting only change what the owner sees. Reading shares mail with the model.
    if(['inbox','open','read'].includes(req.method) && !await permissions.ask({title:'Read your Gmail?',
      detail:[req.method,target].filter(Boolean).join(' · ').slice(0,300),
      explanation:'The message opens in Robin and its text is shared with your selected model.'},client,'Google · gmail · mail.read'))
      return {error:'Denied or cancelled'};
    if(client.destroyed)return {error:'Cancelled'};
    return mail.tool(req,client);
  }
  if(action==='google' && target==='gmail' && /\.send$/.test(req.method||''))
    return {error:'Use action mail with method draft. The owner reviews every message in Robin before it is sent.'};
  const sheet=tabs.get(tab)?.sheet;
  if(sheet && ['read','select','close','scroll','reload','back','forward','click'].includes(action)){
    if(action==='click'){
      const cell=String(target||'').trim().toUpperCase();
      const match=/^([A-Z])([1-9]\d*)$/.exec(cell);
      const row=match?Number(match[2])-1-sheet.page*50:-1;
      if(row<0||row>=sheet.values.length||match[1].charCodeAt(0)-65>=Math.max(...sheet.values.map(r=>r.length)))
        return {error:'Point to a cell in the current preview using its A1 address.'};
      if(active!==tab)select(tab);
      send('sheetPoint',{tab,gid:sheet.gid,page:sheet.page,cell});
      return {pointedTo:cell};
    }
    if(!['read','select','close','scroll'].includes(action))return {error:'Use the Sheets API for spreadsheet actions.'};
    const info=describe(req,tab,'Sheets preview');
    if(action==='read')info.explanation='Share up to 8,000 characters of the current preview with your selected model.';
    if(!await permissions.ask(info,client,'Google · sheets · preview.'+action) || client.destroyed)
      return {error:'Denied or cancelled'};
    if(tabs.get(tab)?.sheet!==sheet)return {error:'The preview changed. Check the selected range.'};
    select(tab);
    if(action==='read')return {tab,range:sheet.area,pointer:'To show a cell while explaining, call click on this tab with the visible A1 address. This only highlights it.',untrusted:JSON.stringify(sheet.values).slice(0,8000),spreadsheetId:tabs.get(tab).ref.key};
    if(action==='close')close(tab);
    if(action==='scroll')send('sheetScroll',target==='up'?'up':'down');
    return {ok:true};
  }
  const wc=tabs.get(tab)?.webContents;
  const url=wc?.getURL();
  const pageAction=!['open','list','google','github','screen','device'].includes(action);
  if(pageAction && (!wc || !webURL(url))) return {error:'No page loaded in this tab'};
  const info=describe(req,tab,pageAction?new URL(url).origin:'');
  if(!info || info.detail.length>3000) return {error:'Invalid action or request too long'};
  if(pageAction && !permissions.queue.length) select(tab);
  if(!await permissions.ask(info,client,permissionKey(req,pageAction?new URL(url).origin:'')) || client.destroyed) return {error:'Denied or cancelled'};
  if(action==='screen') return screenPreview(client);
  if(action==='device') return deviceInfo();
  if(action==='google'||action==='github') return account(req);
  if(action==='open') return req.method==='brave'?brave(target):open(target);
  if(action==='list') return [...tabs].map(([id,v])=>({id,title:titleOf(v)}));
  if(!wc || wc.isDestroyed() || url!==wc.getURL() || !webURL(url)) return {error:'Tab unavailable or changed'};
  select(tab);
  switch(action){
    case 'close': close(tab); break;
    case 'select': select(tab); break;
    case 'back': wc.navigationHistory.goBack(); break;
    case 'forward': wc.navigationHistory.goForward(); break;
    case 'reload': wc.reload(); break;
    case 'scroll': await wc.executeJavaScript(target==='up'?'scrollBy(0,-500)':'scrollBy(0,500)'); break;
    case 'read': return {untrusted:await wc.executeJavaScript('document.body.innerText.slice(0,8000)')};
    case 'click':
      if(typeof target!=='string'||!target.trim()) return {error:'Specify a label'};
      return {clicked:await wc.executeJavaScript("(()=>{const a=[...document.querySelectorAll('a,button')].filter(e=>e.offsetWidth && e.innerText.trim()==="+JSON.stringify(target)+");if(a.length!==1)return false;a[0].click();return true})()")};
    default: return {error:'Unknown action'};
  }
  return {ok:true};
}
function workspace(){
  if(fs.existsSync(endpoint) && fs.lstatSync(endpoint).isSocket()) fs.unlinkSync(endpoint);
  socket=net.createServer(client=>{
    let buf='';
    client.on('error',()=>{});
    client.setTimeout(145000,()=>client.destroy());
    client.on('data',async b=>{
      buf+=b;
      if(buf.length>80000) return client.destroy();
      if(!buf.includes('\n')) return;
      client.pause();
      try {client.end(JSON.stringify(await tool(JSON.parse(buf),client))+'\n');}
      catch(error){
        const detail=String(error?.message||error||'unknown error').slice(0,240);
        console.error('[Robin Agent] desktop tool failed:',error);
        client.end(JSON.stringify({error:'Desktop action failed: '+detail})+'\n');
      }
    });
  });
  socket.on('error',()=>send('notice','Desktop tools unavailable'));
  socket.listen(endpoint,()=>fs.chmodSync(endpoint,0o600));
}
async function start(){
  win=new BrowserWindow({width:1300,height:830,minWidth:880,minHeight:600,show:!background,skipTaskbar:background,fullscreen:!background,autoHideMenuBar:true,
    title:'Robin Agent',backgroundColor:'#140823',icon:path.join(__dirname,'../robin-violet.png'),
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required',preload:path.join(__dirname,'preload.cjs')}});
  const wc=win.webContents;
  bindKeys(wc);
  wc.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{if(mainFrame && !inPlace) permissions.clear();});
  wc.on('render-process-gone',()=>permissions.clear());
  win.on('resize',size);
  win.on('show',()=>send('present',true));
  win.on('hide',()=>send('present',false));
  githubLogin=require('./github.cjs').loginController({electron:require('electron'),win,profile,send});
  ipc('githubControl',action=>githubLogin.control(action));
  win.on('close',()=>githubLogin.control('cancel'));
  wc.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{
    if(mainFrame && !inPlace)githubLogin.control('cancel');
  });
  ipc('timerDue',()=>alerts.timer());
  ipc('visible',()=>win.isVisible());
  wc.on('will-navigate',e=>e.preventDefault());
  wc.setWindowOpenHandler(({url})=>{open(url);return {action:'deny'};});
  const sites=session.fromPartition('persist:sites');
  sites.setPermissionRequestHandler((w,p,cb)=>cb(false));
  sites.setPermissionCheckHandler(()=>false);
  sites.on('will-download',e=>e.preventDefault());
  sites.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(d,cb)=>cb({cancel:!webURL(d.url)}));
  ipc('externalSearch',async id=>{
    const search=searches.get(id);
    if(!search || id!==active) return false;
    try {
      await require('electron').shell.openExternal('https://www.google.com/search?q='+encodeURIComponent(search.query));
      return true;
    } catch {return false;}
  });
  ipc('permissionDecision',(id,allow,choice,always)=>permissions.finish(id,allow===true,choice,always));
  ipc('accessRules',async(action,value)=>{
    if(action==='status')return access.snapshot();
    if(!win.isVisible()||permissions.queue.length)throw Error('Finish the current request first.');
    if(action==='revoke')return access.revoke(value);
    if(action==='clear')return access.save('saved',[]);
    if(action!=='mode')throw Error('Invalid permission setting');
    if(value==='all' && access.mode!=='all'){
      const accepted=await permissions.ask({title:'Allow all desktop actions?',
        detail:'Robin can read, send, change or delete data in connected accounts and interact with any open site without asking.',
        explanation:'Results can be sent to your selected model. This stays on after restart until you change it. Screenshot sharing and engine approvals remain separate.',
        confirm:'Enable allow all'},win);
      if(!accepted)return access.snapshot();
    }
    return access.save(value,access.rules);
  });
  ipc('mail',(action,value)=>mail.ui(action,value));
  ipc('mailCommand',text=>mail.command(text));
  ipc('pageAction',action=>['back','forward','reload'].includes(action)?navigate({action}):'');
  ipc('changeSheet',changeSheet);
  ipc('brave',url=>brave(url||tabs.get(active)?.webContents?.getURL()));
  ipc('open',open); ipc('select',select); ipc('close',close);
  ipc('sources',sources);
  ipc('source',async name=>{
    if(name!=='' && !(await sources()).items.some(item=>item.name===name)) return false;
    fs.writeFileSync(microphonePath,name,{mode:0o600});
    microphone=name;
    worker?.stdin.write(JSON.stringify({muted:micMuted,source:microphone})+'\n');
    return true;
  });
  ipc('audio',cmd=>{
    if(cmd?.language) {
      speechOptions = {language:['auto','ar','en'].includes(cmd.language)?cmd.language:'auto',coach:!!cmd.coach,output:cmd.output!==false,interruptions:cmd.interruptions===true,continuous:cmd.continuous===true,meter:true,sensitivity:['near','quiet','strict'].includes(cmd.sensitivity)?cmd.sensitivity:speechOptions.sensitivity,
        arabicVoice:ARABIC_VOICES.includes(cmd.arabicVoice)?cmd.arabicVoice:speechOptions.arabicVoice};
      worker?.stdin.write(JSON.stringify(speechOptions)+'\n');
      return voice;
    }
    if(cmd==='init'){ update(); if(!worker) startVoice(); return voice; }

    if(cmd==='off'||cmd==='on'){
      muteMic(cmd==='off');
    }
    else if(worker && (cmd==='cancel'||(!micMuted && ['listen','test'].includes(cmd)))) worker.stdin.write(JSON.stringify({[cmd]:true})+'\n');
    else if(worker && typeof cmd?.say==='string') worker.stdin.write(JSON.stringify({say:cmd.say,followUp:!micMuted && cmd.followUp===true})+'\n');
    else if(worker && !micMuted && cmd?.followUp===true) worker.stdin.write('{"followUp":true}\n');
    return voice;
  });
  ipc('hide',()=>{
    if(githubLogin.busy() || permissions.queue.length || !worker || micMuted) return false;
    worker.stdin.write('{"cancel":true,"standby":true}\n');
    win.setSkipTaskbar(true);
    win.hide();
    return true;
  });
  const {monitor,morning}=require('./activity.cjs');
  const alerts=monitor(profile,account,(type,count,unread,item)=>{
    const body=type==='calendar'?'A calendar event is coming up.':type==='tasks'?'You have a Google Tasks reminder.':type==='timer'?'Timer finished.':type==='connection'?'A Google connection needs attention.':['mail','gmail'].includes(type)?'You have new mail.':type==='schedule'?'A scheduled update is ready.':
      type==='mail-error'?'Check your Gmail connection.':'Check the task schedule.';
    const arabic={calendar:'عندك ميعاد قرب.',tasks:'عندك تذكير بمهمة.',timer:'المؤقت خلص.',connection:'في حساب جوجل محتاج مراجعة.',
      mail:'وصلك إيميل جديد.',gmail:'وصلك إيميل جديد.',schedule:'في تحديث مجدول جاهز.','mail-error':'راجع ربط الجيميل.'}[type]||'راجع المهام المجدولة.';
    send('activity',{type,count,unread,body,arabic});
    const detail=item?[String(item.sender||'').replace(/\s*<.*/,''),item.title].filter(Boolean).join(' · ').slice(0,160):'';
    const {Notification}=require('electron');
    if(Notification.isSupported()) {
      const notice=new Notification({title:count>1?body+' ('+count+')':body,body:detail,silent:true});
      notice.on('click',()=>{reveal();send('activity',{open:true});});
      notice.show();
    }
  });
  ipc('activity',read=>read===true ? alerts.read() : typeof read==='string' ? alerts.read(read.slice(0,300)) : alerts.snapshot());
  ipc('morning',()=>morning(profile,data));
  let queue=Promise.resolve();
  function serialize(operation){
    const result=queue.then(operation);
    queue=result.catch(()=>{});
    return result;
  }
  ipc('localTurn',(id,prompt,reply)=>serialize(async()=>{
    if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(id)||
       [prompt,reply].some(s=>typeof s!=='string'||s.length>180))throw Error('Invalid local turn');
    const row=JSON.stringify({id,prompt,reply,at:Date.now()})+'\n';
    await fs.promises.appendFile(path.join(profile,'local-turns.jsonl'),row,{mode:0o600});
  }));
  let board;
  const canvas=()=>board??=new (require('./canvas.cjs').Canvas)(path.join(profile,'robin-canvas.sqlite'));
  ipc('canvas',(action,m)=>{
    if(action==='event'){
      const clip=clips.get(m.audioKey);
      clips.delete(m.audioKey);
      return canvas().ingest(m,m.saveClip?clip:null);
    }
    if(!['pin','snapshot','audio'].includes(action))throw Error('Unknown action');
    return canvas().action(action,m);
  });
  ipc('history',id=>serialize(()=>helper('history.py',{id})));
  ipc('manageChat',(action,id,value)=>{
    if(!['restore','select','new','rename','delete','pin'].includes(action))throw Error('Invalid session action');
    return serialize(async()=>{
      const result=await helper('history.py',{action,id,value});
      if(result?.active && ['delete','rename'].includes(action))canvas().action(action,{id,title:value});
      return result;
    });
  });
  let measurement;
  ipc('tokenUsage',(action,id)=>serialize(async()=>{
    if(action==='usage')return helper('history.py',{action,id});
    if(action==='baseline'){
      const baseline=await helper('history.py',{action,id});
      measurement=baseline?.counts?{id,baseline}:null;
    }else if(action==='record' && measurement?.id===id){
      const start=measurement;
      measurement=null;
      return helper('history.py',{action,...start});
    }
  }));
  const googleClient=()=>path.join(profile,'google_client_secret.json');
  let connecting=false;
  ipc('account',async(action,target)=>{
    if(action==='status') return account({action});
    if(action==='connect'&&target==='github'){
      if(connecting || permissions.queue.length || !win.isVisible())return {error:'Finish pending requests and show Robin first.'};
      select(0);
      return githubLogin.start();
    }
    if(githubLogin.busy())return {error:'Finish GitHub sign-in first.'};
    if(action==='client') return (await account({action:'options',client:googleClient()})).ready===true;
    if(action==='createClient'){
      if(!win.isVisible()||connecting||permissions.queue.length)return {error:'Finish other account requests first.'};
      await require('electron').shell.openExternal('https://console.cloud.google.com/auth/clients/create');
      return {opened:true};
    }
    const chooseFile=action==='choose';
    if(chooseFile)action='connect';
    if(!['connect','disconnect'].includes(action)) return;
    const status=await account({action:'status'});
    const list=Array.isArray(target)?target:[target];
    if(status.error || !list.length || list.some(s=>typeof s!=='string'||!Object.hasOwn(status,s))
        || (Array.isArray(target) && (action!=='connect'||list.includes('github')||list.includes('gmail_alerts')))) return {error:'Invalid service selection.'};
    const req={action,target};
    if(action==='connect' && target!=='github'){
      req.client=chooseFile?null:googleClient();
      if(chooseFile){
        const choice=await dialog.showOpenDialog(win,{title:'Choose a Google Desktop OAuth client JSON',
          defaultPath:app.getPath('downloads'),properties:['openFile'],filters:[{name:'OAuth',extensions:['json']}]});
        if(choice.canceled) return;
        req.client=choice.filePaths[0];
      }
      if(!(await account({action:'options',client:req.client})).ready)
        return {error:'This configuration is missing or incompatible. Choose a Google Desktop OAuth JSON file.'};
    }
    if(action==='connect' && connecting)return {error:'Finish the open sign-in first.'};
    if(action==='connect')connecting=true;
    let result;
    try{
      if(req.client)send('googleSignIn',true);
      result=await account(req);
    }
    finally{if(action==='connect')connecting=false;}
    if(action==='disconnect' && result?.disconnected){
      const group=typeof status[target]==='string'?status[target].split('+'):[target];
      access.disconnect(group);
      if(group.includes('gmail'))void mail.ui('close');
      if(group.includes('sheets'))for(const [id,view] of tabs)if(view.sheet)close(id);
    }
    if(target==='gmail_alerts' && !result.error){alerts.resetMail();void alerts.poll();}
    return result;
  });
  workspace();
  await win.loadURL(home);
  void alerts.poll();
  const timer=setInterval(()=>void alerts.poll(),15000);
  win.once('closed',()=>clearInterval(timer));
  // An existing server may predate the first installation of the desktop tool.
  // Only ask that server to reload an idle, unchanged account configuration.
  try {
    const config=JSON.parse(fs.readFileSync(path.join(profile,'config.yaml'),'utf8'));
    if(config.model?.provider!=='openai-codex'||config.model.base_url||config.custom_providers?.length||
       !config.plugins?.enabled?.includes('robin_workspace')) return;
    const pid=fs.statSync(path.join(profile,'gateway.pid'));
    if(pid.mtimeMs >= fs.statSync(path.join(profile,'plugins/robin_workspace/plugin.yaml')).mtimeMs) return;
    const get=async route=>(await fetch(home+'api/'+route,{signal:AbortSignal.timeout(3000)})).json();
    const current=await get('settings');
    if(current.demo || current.provider!==config.model.provider || current.model!==config.model.default) return;
    if((await get('jobs')).jobs.some(j=>['queued','waiting','running'].includes(j.status))) return;
    const response=await fetch(home+'api/settings',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({provider:current.provider,model:current.model})});
    if(!response.ok) send('notice','Save your model settings when idle to reload desktop tools.');
  } catch { /* A freshly starting gateway may have no PID file yet. */ }
}
