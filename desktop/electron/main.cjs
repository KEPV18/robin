const {app, BrowserWindow, WebContentsView, ipcMain, dialog, session, screen, globalShortcut} = require('electron');
const {BRIEF,statusBoard,destination,bounds,sheetLink,sameSheet,samePage,gmailLink,describe,Permissions,navigation,AccessRules,permissionKey}=require('./workspace.cjs');
const {DiveSession}=require('./dive.cjs');
const {windowMatchesApp,isSite}=require('./pilot.cjs');
const {spawn,execFile} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const readline = require('node:readline');
const windows = process.platform === 'win32';
const winTools = windows && require('../../lib/windows.cjs');
const data = process.env.ROBIN_DATA || (windows
  ? path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'Robin')
  : path.join(app.getPath('home'), '.local/share/robin'));
const profile = process.env.ROBIN_AGENT_HOME || path.join(data, 'agent');
const home = 'http://127.0.0.1:' + (process.env.ROBIN_PORT || 17170) + '/';
if (windows) require('./windows.cjs').configure(data, profile);
const access=new AccessRules(profile);
let dive=null;
const CLOSED='Robin\'s window is closed, so this cannot be shown for approval. Ask the owner to open Robin, then repeat this call.';
// Silence is not a no: the model must not tell the owner that they refused.
const SILENT='The owner did not answer the approval request in time. They did NOT refuse it. Nothing was done. Say that no answer came, and offer to ask again.';
const permissions=new Permissions(info=>{
  tabs.get(active)?.setVisible?.(!info);
  send('permission',info);
  send('permissionState',!!info);
  if(info && win && !win.isDestroyed() && win.isVisible()) win.webContents.focus();
},access);
permissions.canShow=()=>seen();
// Nobody in front of Robin: the desktop says that something waits. The phone buzzes by itself while its app is open.
permissions.call=info=>{
  if(!win||win.isDestroyed()||win.isFocused())return;
  const {Notification}=require('electron');
  if(!Notification.isSupported())return;
  const notice=new Notification({title:'Robin needs your approval',body:String(info.title||'').slice(0,160)+'\nIt waits for 10 minutes.',urgency:'critical',silent:true});
  notice.on('click',()=>reveal());
  notice.show();
};
const endpoint = path.join(profile, 'desktop.sock');
const background=process.argv.includes('--robin-background');
function reveal(force=false){
  if(!win || win.isDestroyed()) return;
  if(win.isMinimized()) win.restore();
  if(!win.isVisible()){
    win.setSkipTaskbar(false);
    win.show();
    if(!freeRobin.on)win.setFullScreen(true);
  }
  win.focus();
}
const microphonePath=path.join(data,'microphone');
let microphone=fs.existsSync(microphonePath)?fs.readFileSync(microphonePath,'utf8'):'';
function sources(){
  if(windows)return once(winTools.voicePython(data),[...winTools.isolated,path.join(__dirname,'win_audio.py'),'list'],{},8000)
    .then(items=>({items:items||[],selected:microphone}));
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
const ARABIC_VOICES=windows?['off','eSpeak NG']:['off','Yasmin','Yara','Hadeer','Mariam','Sarah','Rana','Hanan'];
const BRITISH_VOICES=['robin','bf_isabella','bf_emma','bf_alice','bf_lily'];
let speechOptions = {language:'en',coach:false,output:true,sensitivity:'near',arabicVoice:'off',
  englishVoice:'robin',speechRate:1.02,quality:'fast'};
let githubLogin;
let freeRobin;
let win, worker, socket, active = 0, last = 0, serial = 0, voice = {state:'off'};
app.setName('Robin Agent');
if(windows)app.setAppUserModelId('Robin.Agent');
fs.mkdirSync(path.join(data,'window'),{recursive:true,mode:0o700});
app.setPath('userData', path.join(data,'window'));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event,argv) => { if (!argv.includes('--robin-background')) reveal(); });
  app.whenReady().then(()=>windows ? require('./windows.cjs').launch(data, profile, start) : start()).catch(error => {
    console.error(error);
    if(!background) dialog.showErrorBox('Robin Agent', 'Desktop startup failed. Check the local server and relaunch.');
    app.quit();
  });
}
app.on('window-all-closed', () => app.quit());
let quitting=false;
// Robin's eyes follow the mouse, also on the other screen. The position stays in this window.
let mouseWatcher;
function watchMouse(on){
  if(windows){
    clearInterval(mouseWatcher);
    if(on)mouseWatcher=setInterval(()=>{
      if(!win||win.isDestroyed())return;
      const point=screen.getCursorScreenPoint(),box=win.getContentBounds();
      send('gaze',{x:point.x-box.x,y:point.y-box.y,width:box.width,height:box.height});
    },50);
    return;
  }
  if(!on){mouseWatcher?.stdin.end();mouseWatcher=null;return;}
  if(mouseWatcher)return;
  const child=mouseWatcher=require('node:child_process').spawn('/usr/bin/python3',['-I',path.join(__dirname,'gaze.py'),String(process.pid)],{stdio:['pipe','pipe','ignore']});
  child.on('error',()=>{});child.stdin.on('error',()=>{});
  child.on('exit',()=>{if(mouseWatcher===child)mouseWatcher=null;});
  require('node:readline').createInterface({input:child.stdout}).on('line',line=>{
    const [x,y,width,height]=line.split(' ').map(Number);
    if(Number.isFinite(x)&&Number.isFinite(y))send('gaze',{x,y,width,height});
  });
}
app.on('before-quit', () => {
  watchMouse(false);
  quitting=true;
  githubLogin?.control('cancel');
  dive?.dispose?.();
  library?.cancel();
  microsoft?.stop();
  reviews?.stop();
  permissions.clear();
  stopVoice();
  socket?.close();
  phone.stop();if(!windows)phoneSound.stopNow();
  for (const v of tabs.values()) v.webContents?.close();
});
// The owner's iPhone shows this same window. While it looks, a closed window counts as one somebody sees.
const {Phone}=require('./phone/remote.cjs');
const {PhoneSound}=require('./phone/audio.cjs');
const phoneSound=new PhoneSound();
let mutedBefore=false,stayAwake=null,hiddenForPhone=false;
let screenLocked=false,agenda=null;
const journal=new (require('./journal.cjs').Journal)(data);
const library=windows?new (require('./library.cjs').LibraryService)({
  data,dialog,shell:require('electron').shell,window:()=>win,journal,locked:()=>screenLocked,permissions
}):null;
const {Home,Microsoft}=require('./connections.cjs');
const connectionOptions={data,journal,permissions,locked:()=>screenLocked||quitting,confirm:async info=>{
  if(screenLocked||!win?.isVisible())return false;
  const answer=await dialog.showMessageBox(win,{type:'question',buttons:['Cancel','Continue'],defaultId:0,cancelId:0,
    title:'Robin · Review',message:info.title,detail:info.detail+'\n\n'+info.explanation});
  return answer.response===1&&!screenLocked;
}};
const reviews=windows?new (require('./review.cjs').Review)(connectionOptions):null;
const homeDevices=new Home(connectionOptions);
const microsoft=windows?new Microsoft(connectionOptions):null;
const locked=()=>windows?Promise.resolve(screenLocked):new Promise(resolve=>execFile('busctl',['--user','call','org.freedesktop.ScreenSaver','/ScreenSaver','org.freedesktop.ScreenSaver','GetActive'],{timeout:1500},(error,out)=>resolve(!error&&/true/.test(out))));
const seen=()=>!!win&&!win.isDestroyed()&&(win.isVisible()||phone.watching||dive?.active);
const phone=new Phone({
  win:()=>win,
  listeners:phoneSound.listeners,
  density:()=>require('electron').screen.getDisplayMatching(win.getBounds()).scaleFactor||1,
  history:id=>helper('history.py',{id}),
  // The panels open through Robin's own page, exactly as its buttons do.
  open:name=>void win.webContents.executeJavaScript(`window.robinUi?.wake();window.robinOpenPanel?.(${JSON.stringify(name)});0`).catch(()=>{}),
  stop:()=>void win.webContents.executeJavaScript('window.robinBridge?.stop();0').catch(()=>{}),
  sleep:()=>void win.webContents.executeJavaScript('window.robinUi?.toggleSleep();0').catch(()=>{}),
  onWatch(on){
    if(!win||win.isDestroyed())return;
    const {powerSaveBlocker}=require('electron');
    // Made small by the owner, it stays out of the way there; small windows are not drawn, closed ones are.
    if(on&&win.isMinimized()){hiddenForPhone='small';win.hide();}
    const first=on&&stayAwake===null;
    if(first){
      stayAwake=powerSaveBlocker.start('prevent-app-suspension');
      // Opening Robin on the phone opens it on the laptop as well. A locked screen would not draw it.
      if(!win.isVisible()){
        send('present',true);
        void locked().then(yes=>{if(yes||hiddenForPhone||!phone.watching||win.isVisible())return;
          // Shown without taking the keyboard from what is being typed on the laptop.
          win.setSkipTaskbar(false);win.showInactive();});
      }
    }else if(!on&&stayAwake!==null){
      powerSaveBlocker.stop(stayAwake);stayAwake=null;
      if(!win.isVisible())send('present',false);
      const was=hiddenForPhone;hiddenForPhone=false;
      if(was){win.showInactive();if(was==='small')win.minimize();}
    }
    // The phone brings its own microphone. Afterwards the laptop's is as the owner left it.
    if(first){mutedBefore=micMuted;if(micMuted&&!windows)muteMic(false,false);}
    if(!on&&mutedBefore){mutedBefore=false;if(!micMuted&&(windows||win.isVisible()))muteMic(true);}
    if(first||!on){
      if(!windows)void phoneSound.set(on);
      worker?.stdin.write(JSON.stringify({phone:on})+'\n'+JSON.stringify({present:on||win.isVisible()})+'\n');
      size();
    }
  },
  // A locked or dark screen stops drawing a window that is open on it. Closed, it draws again.
  stalled(){if(win.isVisible()){hiddenForPhone=true;win.hide();send('present',true);}},
  mic(pcm){if(!worker||worker.stdin.writableLength>400000)return false;worker.stdin.write(JSON.stringify({mic:pcm.toString('base64')})+'\n');return true;},
  finish(){worker?.stdin.write('{"finish":true}\n');},
  quiet(){worker?.stdin.write('{"cancel":true}\n');send('quiet');},
  order(text){send('command',{text,uncertain:[],interrupted:false,phone:true,typed:true});},
  // Asked through Siri or the Action button on the iPhone, with the app closed: the answer is given back as words.
  async ask(text){
    if(!win||win.isDestroyed()||win.webContents.getURL()!==home)return {done:false,said:''};
    const js=code=>win.webContents.executeJavaScript(code).catch(()=>null),pause=ms=>new Promise(r=>setTimeout(r,ms));
    await js(`void window.robinBridge?.run(${JSON.stringify(text)});0`);
    await pause(500);
    for(const end=Date.now()+25000;Date.now()<end&&await js('window.robinBridge?.busy?.()')===true;)await pause(400);
    const done=await js('window.robinBridge?.busy?.()')===false,said=await js('document.getElementById("transcript")?.textContent||""');
    return {done,said:String(said||'').slice(0,1500)};
  },
  point(x,y){const [width,height]=win.getContentSize();send('gaze',{x,y,width,height});},
},data);
function send(channel, value) {
  if (win && !win.isDestroyed() && win.webContents.getURL() === home) win.webContents.send(channel, value);
}
// Every launch starts listening. Turning the mic off lasts for this session only.
fs.rmSync(path.join(data,'mic-off'),{force:true});
const mutePath=path.join(data,'microphone-off');
let micMuted=fs.existsSync(mutePath),voiceFalls=[];
function state(d) { voice = {...d,muted:micMuted}; send('voice', voice); dive?.voice?.(voice); music.duck(['listening','transcribing','speaking'].includes(d.state)); }
function stopVoice() {
  const child = worker;
  worker = null;
  if (windows) return winTools.stopTree(child);
  if (child?.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
}
const MIC_OFF=/^(?:(?:من فضلك|لو سمحت[يى]?|يا روبن|روبن|robin|please)[\s،,]*)*(?:(?:ا?قفل[يى]?|إقفل[يى]?|اغلق[يى]?|أغلق[يى]?|اطف[يى]|طف[يى])\s+(?:ال)?(?:مايك|ميك|مايكروفون|ميكروفون)|(?:turn off|close|mute|shut off)\s+(?:the |your )?(?:mic|mike|microphone)|turn (?:the |your )?(?:mic|microphone) off)(?:[\s،,]*(?:من فضلك|لو سمحت[يى]?|يا روبن|دلوقت[يى]|بقى|please|robin))*[\s.!؟?،]*$/i;
const QUIET=/^(?:(?:يا روبن|روبن|robin|خلاص|بس|طيب|عرفنا|فهمنا|فهمت|كفاي[ةه]|please)[\s،,]*)*(?:ا?سكت[يى]?|إسكت[يى]?|اسكتو|كفاي[ةه] كلام|بطل[يى]? كلام|stop talking|be quiet|shut up|silence)(?:[\s،,]*(?:يا روبن|روبن|خلاص|بقى|شوي[ةه]|robin|please))*[\s.!؟?،]*$/i;
function muteMic(muted,persist=true){
  micMuted=muted;
  if(persist){
    try{
      if(muted)fs.writeFileSync(mutePath,'',{mode:0o600});
      else fs.rmSync(mutePath,{force:true});
    }catch{send('notice','Could not save your microphone preference for next time.');}
  }
  if(worker){
    worker.stdin.write(JSON.stringify({muted,source:microphone})+'\n');
    if(voice.state==='speaking')state(voice);
    else state({state:muted?'muted':'microphone'});
  }else startVoice();
}
function startVoice() {
  // Tests run the window without hearing, so nothing is downloaded or listened to.
  if (worker || process.env.ROBIN_NO_VOICE==='1') return;
  state({state:'starting'});
  const command = windows ? winTools.voicePython(data) : 'bash';
  const args = windows ? [...winTools.isolated,path.join(__dirname,'voice.py')] : [path.join(__dirname,'voice.sh')];
  const child = worker = spawn(command,args,{
    windowsHide:true, detached:!windows, env:{...process.env, ROBIN_DATA:data, ROBIN_MIC_SOURCE:microphone, ROBIN_MIC_MUTED:micMuted?'1':'0', ROBIN_ARABIC_VOICE:speechOptions.arabicVoice,
      ROBIN_HEARING:speechOptions.language, ROBIN_HEARING_QUALITY:speechOptions.quality,
      ROBIN_ENGLISH_VOICE:speechOptions.englishVoice, ROBIN_SPEECH_RATE:String(speechOptions.speechRate), ROBIN_PRESENT:win.isVisible()?'1':'0'}, stdio:['pipe','pipe','ignore']
  });
  child.stdin.on('error',()=>{});
  child.stdin.write(JSON.stringify(speechOptions)+'\n');
  if(phone.watching)child.stdin.write('{"phone":true}\n{"present":true}\n');
  if(musicOn)child.stdin.write('{"music":true}\n');
  readline.createInterface({input:child.stdout}).on('line', line => {
    if (child !== worker) return;
    try {
      const msg = JSON.parse(line);
      if(msg.state==='phone-pcm'){
        if(windows&&phone.watching&&typeof msg.pcm==='string'&&msg.pcm.length<65536){
          const pcm=Buffer.from(msg.pcm,'base64');
          for(const listener of phoneSound.listeners)listener(pcm);
        }
        return;
      }
      if(micMuted && ['level','activated','command','listening','ready','transcribing','microphone','test-result','unclear'].includes(msg.state))return;
      if(!micMuted && msg.state==='muted')return;
      if(msg.state==='test-result'){send('voiceTest',String(msg.text||''));return;}
      if(msg.state==='voiceprint'){voiceprint=msg;send('voiceprint',msg);return;}
      if(msg.state==='stranger'){
        send('stranger',{score:msg.score,ask:msg.ask===true});
        return;
      }
      if(msg.state==='unclear'){send('notice','I missed part of that. Please repeat it.');return;}
      if(msg.state==='level'){if(seen()) send('level',msg.value);phone.beat({level:msg.value});dive?.voiceLevel?.(msg.value);return;}
      if (msg.state === 'activated') { reveal(); return; }
      if (msg.state === 'failed') msg.stage = voice.state;
      if ((msg.state === 'listening' && !msg.followUp) || msg.state === 'command') {
        reveal();

      }
      if (msg.state === 'command' && githubLogin?.busy())return;
      if (msg.state === 'command' && MIC_OFF.test(msg.text.trim())) {
        muteMic(true);
        child.stdin.write(JSON.stringify({say:speechOptions.arabicVoice!=='off'&&/[ء-ي]/.test(msg.text)?'تمام يا ريس، قفلت المايك.':'Okay, the microphone is off.'})+'\n');
        send('notice','Microphone off. Use the mic button to turn it on.');
        return;
      }
      if (msg.state === 'command' && QUIET.test(msg.text.trim())) {
        child.stdin.write('{"cancel":true}\n');
        send('quiet');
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
    // “Hey Robin” must keep working, so the listener comes back by itself: at most five times in ten minutes.
    voiceFalls=[...voiceFalls.filter(at=>Date.now()-at<600000),Date.now()];
    if(voiceFalls.length<=5)setTimeout(()=>{if(!worker&&!quitting)startVoice();},4000*voiceFalls.length).unref();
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
    if(key.key === 'F11') { event.preventDefault(); if(!freeRobin.on)win.setFullScreen(!win.isFullScreen()); }
    if(key.control && key.key.toLowerCase() === 'w' && active) { event.preventDefault(); close(active); }
    if(key.control && key.key === '1') { event.preventDefault(); select(0,true); }
  });
}
// WhatsApp stays loaded out of sight after it is closed, so new messages are still announced.
let resting=0,backTo=-1;
function update() {
  const search = searches.get(active);
  const url=tabs.get(active)?.webContents?.getURL();
  send('tabs',{active,sheet:tabs.get(active)?.sheet,origin:webURL(url)?new URL(url).origin:'',search:!!search,blocked:search?.blocked,items:[...tabs].filter(([id])=>id!==resting).map(([id,v])=>({id,title:titleOf(v).slice(0,36)}))});
}
function size() {
  githubLogin?.resize();
  const [width,height] = win.getContentSize();
  tabs.get(active)?.setBounds?.(bounds(width,height));
}
// The keyboard belongs to the owner: a page that Robin opens is shown, but only the owner's own click or key moves the typing there.
// Focusing a page also raises Robin over the program the owner is writing in.
function select(id,owner=false) {
  if (id && !tabs.has(id)) return;
  if(id&&id===resting)resting=0;
  active = id;
  if(id) last=id;
  for(const [n,v] of tabs) v.setVisible?.(n===active && !permissions.queue.length);
  size(); update();
  const page=permissions.queue.length?null:tabs.get(id)?.webContents;
  if(owner)(page||win.webContents).focus();
  else if(!page&&win.isFocused())win.webContents.focus();
}
// Robin opened WhatsApp to answer somebody. A moment after the answer it goes out of sight again, back to what was there.
let tidy=null;
function tidyWhatsapp(wait=5000){
  clearTimeout(tidy);
  if(backTo<0)return;
  tidy=setTimeout(async()=>{
    const id=whatsappTab,view=tabs.get(id);
    if(backTo<0||!view)return;
    if(whatsappBusy||permissions.queue.length||Date.now()-ownerTyped<20000)return tidyWhatsapp(wait);
    // The owner went on writing there by hand: leave it.
    if(active===id&&await view.webContents.executeJavaScript(`!!document.querySelector('#main footer div[contenteditable="true"]')?.innerText.trim()`).catch(()=>false))return;
    if(backTo<0||whatsappBusy)return;
    const to=tabs.has(backTo)&&backTo!==resting?backTo:0;
    backTo=-1;
    if(!alertsOn()||!seen())return close(id);
    resting=id;
    if(last===id)last=[...tabs.keys()].filter(n=>n!==id).at(-1)||0;
    select(active===id?to:active);
  },wait);
}
function close(id) {
  const v = tabs.get(id);
  if(!v) return;
  if(id===whatsappTab){
    send('activity',{type:'whatsapp-done'});
    if(alertsOn()&&seen()){
      resting=id;
      if(last===id)last=[...tabs.keys()].filter(n=>n!==id).at(-1)||0;
      return select(active===id?last:active);
    }
  }
  if(v.webContents)win.contentView.removeChildView(v);
  searches.delete(id);
  tabs.delete(id);
  if(id===whatsappTab)whatsappTab=0;
  if(id===resting)resting=0;
  v.webContents?.close();
  if(last === id) last = [...tabs.keys()].filter(n=>n!==resting).at(-1) || 0;
  select(id === active ? last : active);
}
function webURL(value) {
  try {
    const u = new URL(value);
    return ['https:','http:'].includes(u.protocol) && !u.username && !u.password &&
      !['localhost','[::1]','0.0.0.0'].includes(u.hostname) && !u.hostname.startsWith('127.');
  } catch { return false; }
}
const TAB_LIMIT=16;
function reuseTab(url){
  for(const [id,v] of tabs){
    if(id===resting) continue;
    const current=v?.webContents?.getURL?.();
    if(current && samePage(current,url)){select(id);return id;}
  }
  return 0;
}
function evictOldestTab(){
  const ids=[...tabs.keys()].filter(id=>id!==active && id!==resting && id!==whatsappTab);
  if(!ids.length) return false;
  close(ids[0]);
  return true;
}
function ensureTabRoom(){
  while(tabs.size>=TAB_LIMIT){
    if(!evictOldestTab()) return false;
  }
  return true;
}
async function loadSheet(ref,page=0){
  const result=await account({action:'sheetPreview',key:ref.key,gid:ref.gid,page});
  if(!Array.isArray(result?.values))return {error:result?.error||'Unable to read Google Sheets.'};
  return result;
}
async function openSheet(ref,client=win){
  if(!seen())return {error:'Show Robin first.'};
  for(const [id,v] of tabs){
    if(id===resting||!v?.sheet||!sameSheet(v.ref,ref))continue;
    select(id);
    // A link to another worksheet of the same file turns that tab to it; it never opens a second copy.
    const worksheet=ref.gid!=null&&ref.gid!==''&&String(ref.gid)!==String(v.ref.gid??'')
      ? v.sheet.tabs.find(t=>String(t.id)===String(ref.gid)) : null;
    if(worksheet){const moved=await changeSheet(id,worksheet.id,0);if(moved.error)return moved;}
    const sheet=tabs.get(id)?.sheet||v.sheet;
    return {tab:id,sheet:true,reused:true,alreadyOpen:'This sheet was already open. Robin went to its tab instead of opening it again.',
      range:sheet.area,hasRows:sheet.values.length>0};
  }
  if(!ensureTabRoom())return {error:'Show Robin and close unused tabs first.'};
  const approved=await permissions.ask({
    title:'Preview this Google Sheet?',
    detail:'Read worksheet names and up to 50 rows in columns A–Z with your connected Google account.',
    explanation:'The preview stays in Robin. Sharing data with the model uses a separate read permission.'
  },client,'Google · sheets · preview');
  if(!approved||client.destroyed)return {error:'Sheet preview declined.'};
  const sheet=await loadSheet(ref);
  if(sheet.error)return sheet;
  if(client.destroyed||win.isDestroyed()||!ensureTabRoom())return {error:'Could not display this sheet.'};
  const id=++serial;
  tabs.set(id,{sheet,ref});
  select(id);
  return {tab:id,sheet:true,range:sheet.area,hasRows:sheet.values.length>0};
}
// Whole rows only, and always say when something was left out.
function sheetText(tab,{sheet,ref}){
  const rows=[];
  let size=2;
  const start=sheet.start||0;
  for(const row of sheet.values.slice(start)){
    size+=JSON.stringify(row).length+1;
    if(size>8000&&rows.length)break;
    rows.push(row);
  }
  const first=sheet.page*50+1+start,left=sheet.values.length-start-rows.length;
  // Rows that did not fit come with the next read, before the next page.
  sheet.rest=left?start+rows.length:0;
  return {tab,range:sheet.area,worksheets:sheet.tabs.map(t=>t.name),firstRow:first,
    ...(left?{notShown:`Rows ${first+rows.length} to ${first+rows.length+left-1} did not fit. Call read with method next for them.`}:{}),
    ...(sheet.more&&!left?{more:'There are more rows. Call read on this tab with method next before you answer about the whole sheet.'}:{}),
    ...(sheet.beyond?.length?{hiddenColumns:sheet.beyond}:{}),
    filter:'To choose rows by a value, or to use hiddenColumns, do not page through: use google sheets find with this link. It searches every row.',
    pointer:'To show a cell while explaining, call click on this tab with the visible A1 address. This only highlights it.',
    untrusted:JSON.stringify(rows).slice(0,8000),spreadsheetId:ref.key};
}
async function changeSheet(id,gid,page){
  const view=tabs.get(id);
  if(!view?.sheet || id!==active || !view.sheet.tabs.some(t=>t.id===gid))return {error:'Select an open worksheet.'};
  const next=await loadSheet({...view.ref,gid},page);
  if(next.error)return next;
  if(tabs.get(id)!==view)return {error:'Tab closed.'};
  view.sheet=next;
  view.ref={...view.ref,gid};
  update();
  return {ok:true};
}
function titleOf(view){return view.sheet?.title||view.webContents?.getTitle()||'Web';}
function open(value) {
  const ref=sheetLink(value);
  if(ref)return openSheet(ref);
  if(gmailLink(value))return gmail(value);
  if(/^https:\/\/docs\.google\.com\/spreadsheets\//i.test(value))return {error:'Use the Google Sheets share link for this file.'};
  if (!webURL(value)) return {error:'Invalid site'};
  const already=reuseTab(value);
  if(already) return {tab:already,reused:true,alreadyOpen:'This page was already open. Robin went to its tab instead of opening it again.'};
  if(!ensureTabRoom()) return {error:'Close a tab first.'};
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
  wc.setWindowOpenHandler(({url})=>{
    // A popup from a site reuses the tab it came from instead of piling up tabs.
    if(webURL(url)) wc.loadURL(url).catch(()=>{});
    return {action:'deny'};
  });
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
  const ids=[...tabs.keys()].filter(n=>n!==resting);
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
let gmailAddress='';
async function gmail(url){
  gmailAddress ||= (await account({action:'mailAddress'})).address||'';
  return openBrave(gmailLink(url,gmailAddress));
}
function brave(url){return gmailLink(url)?gmail(url):openBrave(url);}
function openBrave(url){
  if(!webURL(url))return Promise.resolve({error:'Invalid site.'});
  if(windows)return require('electron').shell.openExternal(new URL(url).href)
    .then(()=>({openedIn:'default browser'}),()=>({error:'The default browser could not open the link.'}));
  return new Promise(resolve=>{
    const child=spawn('brave',[new URL(url).href],{detached:true,stdio:'ignore'});
    child.once('error',()=>resolve({error:'Brave could not be started.'}));
    child.once('spawn',()=>{child.unref();resolve({openedIn:'Brave',note:'Opened in the owner\'s Brave. Robin cannot read that window.'});});
  });
}
// The engine folder in use; updates live beside the first one, and runtime.path names the current one.
function enginePython(){
  if(windows)return winTools.enginePython(data);
  let root=path.join(__dirname,'../../runtime');
  try{const run=fs.readFileSync(path.join(profile,'runtime.path'),'utf8').trim();if(run)root=path.dirname(run);}catch{}
  return path.join(root,'venv/bin/python');
}
function helper(script,request) {
  return new Promise(resolve=>{
    const p=spawn(enginePython(),['-I','-X','utf8',path.join(__dirname,script)],
      {windowsHide:true,env:{...process.env,ROBIN_AGENT_HOME:profile},timeout:request.action==='connect'?220000:135000,stdio:['pipe','pipe','pipe']});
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
let whatsappTab=0,ownerTyped=0;
function whatsappPage(quiet){
  const before=active;
  let wc=tabs.get(whatsappTab)?.webContents;
  if(wc&&!wc.isDestroyed()){try{wc.setAudioMuted(true);}catch{}}
  if(!wc||wc.isDestroyed()||!wc.getURL().startsWith('https://web.whatsapp.com/')){
    const opened=open('https://web.whatsapp.com/');
    if(opened.error)return opened;
    if(quiet===true)select(before);
    whatsappTab=opened.tab;
    wc=tabs.get(whatsappTab).webContents;
    // WhatsApp refuses browsers it does not know, and must keep drawing while Robin is behind other windows.
    wc.setUserAgent(wc.getUserAgent().replace(/ (?:Electron|robin[\w-]*)\/\S+/gi,''));
    wc.setBackgroundThrottling(false);
    // Robin's own notice speaks; the embedded page must never add a second notification sound.
    try{wc.setAudioMuted(true);}catch{}
    // Keys of the owner and keys of Robin never mix: while Robin works in there, only its own are let in.
    const page=wc;
    page.on('before-input-event',event=>{
      if(page.robinKeys)return;
      if(whatsappBusy)event.preventDefault();else ownerTyped=Date.now();
    });
    wc.loadURL('https://web.whatsapp.com/').catch(()=>{});
  }
  // A long job must not pull the owner away from what they are looking at.
  if(quiet!==true){
    clearTimeout(tidy);
    if(before!==whatsappTab)backTo=before;else if(backTo<0)backTo=0;
    select(whatsappTab);
  }
  return wc;
}
// A small local program: one JSON line in, one out.
const once=(command,args,request,timeout,env={})=>new Promise(resolve=>{
  const p=spawn(command,args,{windowsHide:true,env:{...process.env,...env},timeout,stdio:['pipe','pipe','ignore']});
  let out='';
  p.stdout.setEncoding('utf8').on('data',b=>{out+=b;});
  p.on('error',()=>resolve(null));p.stdin.on('error',()=>{});
  p.on('close',()=>{try{resolve(JSON.parse(out));}catch{resolve(null);}});
  p.stdin.end(JSON.stringify(request)+'\n');
});
const hear=async sounds=>await once(windows?winTools.voicePython(data):path.join(data,'voice-313/bin/python'),['-I','-X','utf8',path.join(__dirname,'hear.py')],sounds,600000,{ROBIN_DATA:data})||sounds.map(()=>({error:'hearing failed'}));
const inboxStep=require('./whatsapp-inbox.cjs').inbox();
let autoWhatsappTimer=null;
async function autoWhatsapp(){
  if(!seen()||!alertsOn()||tabs.has(whatsappTab)||whatsappBusy)return;
  const result=whatsappPage(true);
  if(!result||result.error)return;
  if(!seen())return;
  if(tabs.has(whatsappTab)&&active!==whatsappTab){resting=whatsappTab;update();}
}
function scheduleAutoWhatsapp(ms=12000){
  if(autoWhatsappTimer||!seen()||!alertsOn()||tabs.has(whatsappTab))return;
  autoWhatsappTimer=setTimeout(()=>{autoWhatsappTimer=null;void autoWhatsapp();},ms);
  autoWhatsappTimer?.unref?.();
}
// Closed or hidden means Robin neither keeps WhatsApp loaded nor speaks its notices.
function releaseHiddenWhatsapp(){
  if(seen())return;
  if(autoWhatsappTimer){clearTimeout(autoWhatsappTimer);autoWhatsappTimer=null;}
  clearTimeout(tidy);tidy=null;backTo=-1;
  if(whatsappTab&&tabs.has(whatsappTab))close(whatsappTab);
}
const whatsapp=require('./whatsapp.cjs').whatsapp({page:whatsappPage,hear,follow:inboxStep,
  // Sending is the one question without a key. The owner's own request to send answers it.
  ask:async(info,client,key,kind)=>kind==='delete'?await ownerAskedToDelete()||permissions.ask(info,client):kind==='react'?await ownerAskedToReact()||permissions.ask(info,client):!key&&await ownerAskedToSend(/^To: ([^\n]*)/.exec(info.detail)?.[1]||'')||permissions.ask(info,client,key)});
// Several requests can run side by side. Only the words of the request that is asking count, never those of its neighbour.
const asking=new (require('node:async_hooks').AsyncLocalStorage)();
async function askingJob(){
  const session=asking.getStore()?.session;
  const jobs=(await (await fetch(new URL('/api/jobs',home),{signal:AbortSignal.timeout(3000)})).json()).jobs.filter(j=>j.status==='running');
  return jobs.find(j=>session&&j.conversation===session)||(jobs.length===1?jobs[0]:undefined);
}
async function ownerAskedToDelete(){
  try{
    const job=await askingJob();
    return /\b(?:delete|unsend|remove|take (?:it|that|this) back|undo)\b|[إا]?مسح|[إا]?حذف|شيل|[إا]سحب/i.test(String(job?.words||''));
  }catch{return false;}
}
async function ownerAskedToReact(){
  try{
    const job=await askingJob();
    return /\b(?:react(?:ion)?s?|heart|thumbs?|emoji|(?:like|love) (?:his|her|their|that|this|the|it|last))\b|ر[يى]?[اأئ]?[يى]?[اأ]?كت|ر[يى]اكشن|لايك|قلب|[إا]يموجي|تفاعل|\p{Extended_Pictographic}/iu.test(String(job?.words||''));
  }catch{return false;}
}
async function ownerAskedToControl(){
  try{
    const job=await askingJob();
    const words=String(job?.words||'');
    return /\b(?:click|double[- ]?click|right[- ]?click|tap|drag|scroll|type|write|paste|press|key(?:s|press|stroke)?|shortcut|mouse|cursor|pointer|move (?:the )?(?:mouse|cursor|pointer)|control (?:the )?(?:mouse|keyboard|screen|desktop))\b|اضغط|دوس|كليك|اسحب|سحب|حرك|سكرول|انزل|اطلع|اكتب|كتب|حط|ركز|اختار|علم|موس|ماوس|ماوسة|كيبورد|لوحة مفاتيح|مفاتيح/i.test(words);
  }catch{return false;}
}
// The owner pressed Send on the reply card: that press is the approval, for that chat only.
let pressedSend=null;
async function ownerAskedToSend(chat){
  if(pressedSend&&pressedSend===chat.replace(/ \(\+\d+\)$/,''))return true;
  try{
    const job=await askingJob();
    // "Do you want to reply to Omar?" was just asked, so what the owner says next is the reply to Omar, and to nobody else.
    // "Yes" or "what does it say" is not a text to send: then the approval window stays.
    const words=String(job?.words||'').trim();
    const onlyReading=!words||/^(?:yes|yeah|yep|ok|okay|sure|read|open|show|what|who|اه|آه|ايوه|أيوه|ايوة|تمام|ماشي|اقر|افتح|شوف|قال|مين|ايه|إيه)\b|^(?:اه|آه|ايوه|أيوه|ايوة|تمام|ماشي)[.!، ]*$|^(?:اقر|افتح|شوف|قال|مين|ايه|إيه)/i.test(words);
    return !!job&&(job.sendRequested===true||!onlyReading&&Date.now()-(askedAbout.get(chat.replace(/ \(\+\d+\)$/,''))||0)<600000);
  }
  catch{return false;}
}
let whatsappQueue=Promise.resolve();
let whatsappBusy=0;
// The owner is writing in WhatsApp at this moment: wait for a pause, at most twenty seconds.
const ownerRests=async()=>{for(let i=0;i<40&&Date.now()-ownerTyped<3000;i++)await new Promise(r=>setTimeout(r,500));};
const turn=run=>{const mine=whatsappQueue.then(ownerRests).then(()=>{whatsappBusy++;return run().finally(()=>whatsappBusy--);});whatsappQueue=mine.catch(()=>{});return mine;};
// New messages: Robin says who wrote and asks whether to reply.
const askedAbout=new Map(),alertsFile=path.join(data,'whatsapp-alerts.json');
const alertsOn=()=>{try{return JSON.parse(fs.readFileSync(alertsFile,'utf8')).on!==false;}catch{return true;}};
async function watchInbox(){
  if(!seen())return;
  const wc=tabs.get(whatsappTab)?.webContents;
  if(whatsappBusy||names.running()||!wc||wc.isDestroyed()||!wc.getURL().startsWith('https://web.whatsapp.com/'))return;
  const list=await whatsapp.peek(wc,active===whatsappTab&&seen());
  if(!seen())return;
  const chats=list?.chats;
  if(!chats?.length||whatsappBusy)return;
  const {phrase,spoken}=require('./whatsapp-inbox.cjs');
  const fresh=inboxStep(chats,Date.now(),list.title?list:null);
  // Answered from the phone or by hand: the card, the question and the waiting announcement go away.
  for(const name of inboxStep.answered()){askedAbout.delete(name);send('activity',{type:'whatsapp-done',name});}
  if(!fresh.length||!alertsOn()||!seen())return;
  for(const c of fresh)askedAbout.set(c.name,Date.now());
  const body=phrase(fresh);
  send('activity',{type:'whatsapp',count:fresh.length,unread:0,body,ask:fresh.map(c=>c.name),items:fresh.map(c=>({name:c.name,say:spoken(c.name),count:c.count,last:String(chats.find(o=>o.name===c.name)?.last||'').split(' · ').filter(l=>!/unread message|غير مقروء/i.test(l)&&!/^\d{1,2}:\d{2}\s?(?:[ap]m|ص|م)?$/i.test(l)).join(' · ')}))});
  const {Notification}=require('electron');
  if(Notification.isSupported()){
    const notice=new Notification({title:'WhatsApp',body:fresh.map(c=>c.name+(c.count>1?' ('+c.count+')':'')).join('\n'),silent:true});
    notice.on('click',()=>{reveal();if(tabs.has(whatsappTab)){backTo=-1;select(whatsappTab,true);}});
    notice.show();
  }
}
let announce=()=>{};
// WeChat: its own window on the desktop, used without taking the mouse. Same rule for sending as WhatsApp.
const wechatRun=request=>windows?Promise.resolve({error:'WeChat desktop requires Linux.'}):once('/usr/bin/python3',['-I',path.join(__dirname,'wechat.py')],request,150000).then(r=>r||{error:'WeChat did not answer.'});
async function wechat({method,target,params},client){
  let options={};
  try{options=params?JSON.parse(params):{};}catch{return {error:'params must be JSON.'};}
  if(method==='repeats')return options.id?repeating.turn(String(options.id),options.on!==false):{repeats:repeating.list()};
  if(!['status','open','chats','read','send'].includes(method))return {error:'Use method status, open, chats, read, send or repeats.'};
  if(['read','send'].includes(method)&&!String(target||'').trim())return {error:'Put the contact or group name in target.'};
  const text=String(options.text||'').replace(/\r/g,'').trim();
  if(method==='send'&&(!text||text.length>3000))return {error:'params needs {"text":"…"} of up to 3000 characters.'};
  if(method!=='send'&&!await permissions.ask({title:'Use your WeChat?',detail:[method,target].filter(Boolean).join(' · ').slice(0,300),
    explanation:'Robin opens the WeChat app and shares what it reads with your selected model.'},client,'WeChat · read'))return {error:'Denied or cancelled'};
  if(method==='open'&&!target)return wechatRun({method:'status'}).then(r=>r.error?r:{opened:true});
  if(method!=='send')return wechatRun({method,target,count:options.count});
  const chat=await wechatRun({method:'open',target});
  if(chat.error)return chat;
  // The owner's order: only to themselves, until they name others in this file.
  let allowed=['File Transfer'];
  try{allowed=[...allowed,...JSON.parse(fs.readFileSync(path.join(data,'wechat-allowed.json'),'utf8'))];}catch{}
  if(!allowed.includes(chat.chat))return {error:'Not sent. The owner allows WeChat messages only to: '+allowed.join(', ')+'. Tell the owner that this chat is locked; do not try another way.'};
  if(chat.draft)return {error:'There is already an unsent message in that chat. The owner must send or clear it first.'};
  if(!await ownerAskedToSend('')&&!await permissions.ask({title:'Send this WeChat message?',detail:'To: '+chat.chat+'\n\n'+text,
    explanation:'It is sent from your WeChat account right after you approve.',confirm:'Send'},client))return {error:'Not sent. The owner did not approve it.'};
  if(client.destroyed)return {error:'Cancelled. Nothing was sent.'};
  return wechatRun({method,target:chat.chat,text,again:options.again===true});
}
let wechatQueue=Promise.resolve();
// The owner named chat and words beforehand, so no question on screen; the window goes back to the tray afterwards.
const repeating=require('./repeat.cjs').repeats({file:path.join(data,'repeat-messages.json'),
  tell:(title,text,fine)=>fine?announceWork('repeat:'+Date.now(),title,text):announce(title,text,'schedule'),
  send:(chat,text)=>{
    const mine=wechatQueue.then(()=>once('/usr/bin/python3',['-I',path.join(__dirname,'wechat.py')],{method:'send',target:chat,text,again:true,exact:true,tidy:true},150000))
      .then(r=>r||{unknown:true,error:'WeChat did not answer.'});
    wechatQueue=mine.catch(()=>{});
    return mine;
  }});
const names=require('./whatsapp-names.cjs').namesJob({file:path.join(data,'whatsapp-names.json'),saveOne:person=>turn(()=>whatsapp.saveName(person)),
  finished:r=>{
    const people=n=>n===1?'1 person':n+' people',good=r.saved+r.alreadySaved+r.renamed.length;
    announce('WhatsApp names',(r.stopped?'The WhatsApp names ended early, Boss. '+r.stopped+' ':'The WhatsApp names are finished, Boss. ')+`${good} of ${r.total} are saved.`+
      (r.renamed.length?` I renamed ${people(r.renamed.length)} to match the sheet.`:'')+
      (r.notOnWhatsApp.length?` ${r.notOnWhatsApp.length===1?'1 number is':r.notOnWhatsApp.length+' numbers are'} not on WhatsApp at all.`:'')+
      (r.failed.length?` ${people(r.failed.length)} could not be saved.`:'')+
      (r.sheetProblems.length?` ${r.sheetProblems.length} sheet rows have no name or no valid number.`:'')+' The report is on your screen.','whatsapp');
    send('board',statusBoard(names.board()));
  }});
// The owner's own request is the approval: no message is sent, and a replaced name is reported.
async function saveNames(req){
  if(names.running())return {error:'Names are already being saved.',...names.report()};
  let params;
  try{params=JSON.parse(req.params||'{}');}catch{return {error:'params must be JSON.'};}
  const found=await account({action:'google',target:'people',method:'fromSheet',params});
  if(!found?.people)return found;
  if(!found.people.length)return {error:'No row has both a name and a valid phone number.',...found};
  const session=await turn(()=>whatsapp({method:'status'},new (require('node:events'))()));
  if(session.error)return session;
  return {started:true,...names.start(found.people,found.problems),note:'It runs in the background. Robin announces the end. Do not wait for it.'};
}
const tv=require('./tv.cjs').television({data});
let announceWork=()=>{};
// What an add-on of this computer may use. Addresses and names of the owner's own sites live with the add-on, never here.
const addons=require('./addons.cjs').addons({data,host:{data,home:app.getPath('home'),ask:(info,client)=>permissions.ask(info,client),
  google:(method,params,client)=>tool({action:'google',target:'sheets',method,params:JSON.stringify(params)},client),
  request:(url,options)=>session.fromPartition('persist:sites').fetch(url,options),
  // One value from the storage of a site that the owner is signed in to, read by an unseen page of that address.
  stored:async(address,key)=>{
    const page=new BrowserWindow({show:false,webPreferences:{partition:'persist:sites',sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:true}});
    try{
      await Promise.race([page.loadURL(new URL('/robots.txt',address).href).catch(()=>{}),new Promise(r=>setTimeout(r,15000))]);
      if(new URL(page.webContents.getURL()).origin!==new URL(address).origin)return '';
      return String(await page.webContents.executeJavaScriptInIsolatedWorld(908,[{code:`localStorage.getItem(${JSON.stringify(key)})||''`}])||'');
    }finally{page.destroy();}
  },
  board:rows=>{if(active)select(0);send('board',statusBoard(rows));},
  notify:text=>send('notice',text),tell:(id,title,text)=>announceWork(id,title,text)}});
const music=require('./music.cjs').music({
  view:()=>{
    const v=new WebContentsView({webPreferences:{partition:'persist:music',sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}});
    const wc=v.webContents;
    wc.setUserAgent(wc.getUserAgent().replace(/ (?:Electron|robin[\w-]*)\/\S+/gi,''));
    wc.session.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for(const event of ['will-navigate','will-redirect'])wc.on(event,(e,url)=>{if(!/^https:\/\/(?:[\w-]+\.)*(?:youtube|google)\.com\//.test(url))e.preventDefault();});
    return v;
  },
  // The songs come from the Google account that is connected already. No second sign-in.
  likes:()=>account({action:'google',target:'youtube',method:'likedMusic',params:{}}),
  levels:row=>row?(send('musicLevels',row),phone.beat({music:row})):seen()&&!win.isMinimized()&&!active,
  changed:state=>{
    send('music',state);
    // Songs have words too. While one plays, only "Hey Robin" opens a request.
    if(state.playing!==musicOn){musicOn=state.playing;worker?.stdin.write(JSON.stringify({music:musicOn})+'\n');}
  }
});
let musicOn=false;
const dictionary=require('./dictionary.cjs').dictionary(path.join(data,'dictionary.json'));
let voiceprint={ready:false,on:false,clips:0};
// KDE's own tool captures every monitor at once; Electron's capture on Wayland waits for a system picker.
async function spectacle(){
  if(windows)return [];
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
function screensShots(){
  if(windows)return require('./windows.cjs').captures(require('electron')).catch(()=>[]);
  return new Promise(resolve=>{
    execFile('/usr/bin/python3',['-I',path.join(__dirname,'screens.py')],
      {timeout:18000,maxBuffer:32*1024*1024},(error,out)=>{
        if(error)return resolve([]);
        try{
          const shots=JSON.parse(out);
          resolve(Array.isArray(shots)?shots.filter(s=>s&&s.image&&s.name):[]);
        }catch{resolve([]);}
      });
  });
}
function screensGridShot(name){
  const raw=String(name||'').trim();
  if(!raw)return Promise.resolve({ok:false,error:'A screen name is required.'});
  return new Promise(resolve=>{
    execFile('/usr/bin/python3',['-I',path.join(__dirname,'screens.py'),'--screen',raw,'--grid','100','--max-width','1280','--quality','82'],
      {timeout:18000,maxBuffer:32*1024*1024},(error,out)=>{
        try{
          const parsed=JSON.parse(out);
          if(parsed&&typeof parsed==='object'&&parsed.image)return resolve(parsed);
          resolve({ok:false,error:parsed?.error||(error?String(error.message||error):'Screen capture failed.')});
        }catch{
          resolve({ok:false,error:error?String(error.message||error):'Screen capture failed.'});
        }
      });
  });
}
async function screenPreview(client) {
  // Capture only after the user has agreed to a local preview.
  await new Promise(resolve=>setTimeout(resolve,300));
  if(client.destroyed) return {error:'Cancelled'};
  let images=[], labels=[];
  const shots=await screensShots();
  if(shots.length){
    images=shots.map(s=>s.image);
    labels=shots.map(s=>s.label||s.name);
  }else{
    images=await spectacle();
    if(images.length){
      labels=images.map((_,i)=>'Screen '+(i+1));
    }else{
      const sources=await require('electron').desktopCapturer.getSources({
        types:['screen'],thumbnailSize:{width:1600,height:1000},fetchWindowIcons:false
      });
      for(const source of sources.slice(0,6)){
        if(source.thumbnail.isEmpty())continue;
        images.push('data:image/jpeg;base64,'+source.thumbnail.toJPEG(85).toString('base64'));
        labels.push(source.name||('Screen '+(images.length)));
      }
    }
  }
  if(!images.length) return {error:'No screen available. Check desktop capture permission.'};
  const multiple=images.length>1;
  const result=await permissions.ask({title:multiple?'Share screenshots?':'Share this screenshot?',images,labels,
    ...(multiple?{detail:'Choose which screens to share with the current model.'}:{}),
    confirm:multiple?'Share selected':'Share once',
    explanation:'Only the selected image goes to the current model. It may remain in conversation history. Check for private information first.'},client);
  if(!result || client.destroyed) return {error:'Screenshot not shared'};
  const indexes=Array.isArray(result.choices)?result.choices:(Number.isInteger(result.choice)?[result.choice]:[]);
  const picked=[...new Set(indexes)].filter(i=>Number.isInteger(i)&&images[i]).sort((a,b)=>a-b);
  if(!picked.length) return {error:'Screenshot not shared'};
  const selected=picked.map(i=>({image:images[i],label:labels[i]}));
  if(selected.length===1) return {image:selected[0].image,label:selected[0].label};
  return {images:selected.map(s=>s.image),labels:selected.map(s=>s.label)};
}
function deviceInfo(){
  const os=require('node:os');
  const info={system:os.type(),release:os.release(),arch:os.arch(),cpu:os.cpus()[0]?.model,
    freeMemory:os.freemem(),totalMemory:os.totalmem()};
  const disk=fs.statfsSync(app.getPath('home'));
  info.availableDisk=disk.bavail*disk.bsize;
  if(windows)return info;
  try {
    const root='/sys/class/power_supply';
    info.batteries=fs.readdirSync(root).filter(n=>/^BAT[0-9]+$/.test(n)).map(name=>({
      percent:Number(fs.readFileSync(path.join(root,name,'capacity'),'utf8')),
      status:fs.readFileSync(path.join(root,name,'status'),'utf8').trim()
    }));
  } catch {}
  return info;
}
// Device info plus what the board's System Check already measures (load, temperatures, graphics card),
// so "how is the laptop" is one call instead of a terminal detour.
async function deviceStatus(){
  const info=deviceInfo();
  const gb=n=>Math.round(n/1e8)/10;
  Object.assign(info,{freeMemoryGB:gb(info.freeMemory),totalMemoryGB:gb(info.totalMemory),availableDiskGB:gb(info.availableDisk)});
  try{
    const m=await (await fetch(home+'api/metrics',{signal:AbortSignal.timeout(4000)})).json();
    Object.assign(info,{cpuPercent:m.cpuPct,cpuTempC:m.cpuTemp,cores:m.cores,memoryUsedPercent:m.memPct,diskUsedPercent:m.diskPct,
      gpu:m.gpu&&{percent:m.gpu.util,tempC:m.gpu.temp,usedMB:m.gpu.usedMb,totalMB:m.gpu.totalMb},
      wifiSignalPercent:m.wifi?.pct,uptimeHours:Math.round(m.uptime/360)/10,hotAboveC:m.thermalLimit});
  }catch{}
  const top=await busiest();
  if(top)info.busiestProgram=top;
  return info;
}
// The program using the most processor time, by its short name.
function busiest(){
  if(windows)return Promise.resolve('');
  return new Promise(resolve=>require('node:child_process').execFile('top',['-bn2','-d0.5','-o%CPU','-w200'],{timeout:5000,env:{...process.env,LC_ALL:'C'}},(error,out)=>{
    const rows=String(out||'').split(/^top - /m).at(-1).split('\n').map(line=>line.trim().split(/\s+/)).filter(c=>/^\d+$/.test(c[0])&&c.length>11&&c[11]!=='top');
    resolve(!error&&Number(rows[0]?.[8])>=40?rows[0].slice(11).join(' ').slice(0,40):'');
  }));
}
function controlPayload(req){
  let params={};
  if(typeof req.params==='string'&&req.params.trim()){
    try{params=JSON.parse(req.params);}catch{return {error:'params must be a JSON object'};}
  }else if(req.params&&typeof req.params==='object') params=req.params;
  if(!params||typeof params!=='object'||Array.isArray(params))return {error:'params must be a JSON object'};
  return {method:String(req.method||''),target:req.target==null?'':String(req.target),params};
}
const accessHelper=path.resolve(__dirname,'../../runtime/robin-access.exe');
function diveDisplays(){
  if(!dive?.active||dive.paused)return [];
  return require('./windows.cjs').displays(screen).filter(d=>dive.selected.some(s=>s.name===d.name));
}
function runControl(req){
  const payload=controlPayload(req);
  if(payload.error)return Promise.resolve(payload);
  if(windows){
    payload.screens=dive?.active?diveDisplays():require('./windows.cjs').displays(screen);
    if(!payload.screens.length)return Promise.resolve({error:'No display available for this action.'});
    if(dive?.active)payload.restrictToSelection=true;
    return once(enginePython(),[...winTools.isolated,path.join(__dirname,'win_control.py')],payload,22000)
      .then(result=>result||{error:'Windows could not complete the approved action.'});
  }
  return new Promise(resolve=>{
    const p=spawn('/usr/bin/python3',['-I',path.join(__dirname,'control.py')],{stdio:['pipe','pipe','pipe']});
    let out='',err='',done=false;
    const finish=value=>{if(done)return;done=true;clearTimeout(timer);resolve(value);};
    const typed=payload.method==='type'?String(payload.params?.text??payload.params?.target??'').length:0;
    const limit=Math.min(180000,22000+typed*40);
    const timer=setTimeout(()=>{try{p.kill();}catch{}finish({error:'Control action timed out'});},limit);
    p.stdout.setEncoding('utf8');p.stderr.setEncoding('utf8');
    p.stdout.on('data',b=>{if(out.length<200000)out+=b;});
    p.stderr.on('data',b=>{if(err.length<4000)err+=b;});
    p.stdin.on('error',()=>{});
    p.on('error',error=>finish({error:'Control failed: '+(error?.message||'spawn error')}));
    p.on('close',()=>{
      try{const parsed=JSON.parse(out);if(parsed&&typeof parsed==='object')return finish(parsed);}catch{}
      finish({error:'Control failed'+(err.trim()?': '+err.trim().slice(-400):'')});
    });
    p.stdin.end(JSON.stringify(payload));
  });
}
function controlLayout(){
  if(windows)return Promise.resolve({screens:require('./windows.cjs').displays(screen)});
  return new Promise(resolve=>{
    execFile('/usr/bin/python3',['-I',path.join(__dirname,'control.py'),'--layout'],
      {timeout:8000,maxBuffer:65536},(error,out)=>{
        if(error)return resolve(null);
        try{resolve(JSON.parse(out));}catch{resolve(null);}
      });
  });
}
function runAx(request){
  if(windows){
    const screens=diveDisplays();
    if(!screens.length)return Promise.resolve({ok:false,error:'Select a display before using Dive.'});
    return once(accessHelper,[],{...request,screens},9000)
      .then(result=>result||{ok:false,error:'Windows accessibility did not respond.'});
  }
  return new Promise(resolve=>{
    const p=spawn('/usr/bin/python3',['-I',path.join(__dirname,'desktop_ax.py')],{stdio:['pipe','pipe','pipe']});
    let out='',err='',done=false;
    const finish=value=>{if(done)return;done=true;clearTimeout(timer);resolve(value);};
    const timer=setTimeout(()=>{try{p.kill();}catch{}finish({ok:false,error:'Accessibility helper timed out.'});},18000);
    p.stdout.setEncoding('utf8');p.stderr.setEncoding('utf8');
    p.stdout.on('data',b=>{if(out.length<12000000)out+=b;});
    p.stderr.on('data',b=>{if(err.length<4000)err+=b;});
    p.stdin.on('error',()=>{});
    p.on('error',error=>finish({ok:false,error:'Accessibility helper failed: '+(error?.message||'spawn error')}));
    p.on('close',()=>{
      try{const parsed=JSON.parse(out);if(parsed&&typeof parsed==='object')return finish(parsed);}catch{}
      finish({ok:false,error:'Accessibility helper failed'+(err.trim()?': '+err.trim().slice(-400):'')});
    });
    try{p.stdin.end(JSON.stringify(request&&typeof request==='object'?request:{}));}catch{finish({ok:false,error:'Accessibility helper failed to start.'});}
  });
}
async function* streamPilotServer(messages,{signal}={}){
  const response=await fetch(home+'api/pilot',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({messages:Array.isArray(messages)?messages:[]}),signal,
  });
  if(!response.ok){
    let detail='';try{detail=await response.text();}catch{}
    throw new Error('The model failed ('+response.status+')'+(detail?': '+detail.slice(0,240):''));
  }
  const handle=line=>{
    if(!line.startsWith('data:'))return null;
    const payload=line.slice(5).trim();
    if(!payload||payload==='[DONE]')return null;
    let chunk;try{chunk=JSON.parse(payload);}catch{return null;}
    if(chunk.error)throw new Error(String(chunk.error));
    return typeof chunk.delta==='string'?chunk.delta:null;
  };
  if(!response.body||typeof response.body.getReader!=='function'){
    const text=await response.text();
    for(const line of String(text).split(/\r?\n/)){
      const delta=handle(line);if(delta)yield delta;
    }
    return;
  }
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let buffer='';
  try{
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      buffer+=decoder.decode(value,{stream:true});
      let index;
      while((index=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,index).replace(/\r$/,'');
        buffer=buffer.slice(index+1);
        const delta=handle(line);if(delta)yield delta;
      }
    }
    buffer+=decoder.decode();
    for(const line of buffer.split(/\r?\n/)){
      const delta=handle(line);if(delta)yield delta;
    }
  }finally{try{reader.releaseLock?.();}catch{}}
}
function splitCommand(line){
  const parts=[];let cur='',quote='',escaped=false;
  for(const ch of String(line||'')){
    if(escaped){cur+=ch;escaped=false;continue;}
    if(ch==='\\'&&quote!=='\''){escaped=true;continue;}
    if(quote){if(ch===quote)quote='';else cur+=ch;continue;}
    if(ch==='"'||ch==='\''){quote=ch;continue;}
    if(/\s/.test(ch)){if(cur){parts.push(cur);cur='';}continue;}
    cur+=ch;
  }
  if(cur)parts.push(cur);
  return parts;
}
function desktopEntryFor(query){
  const want=String(query||'').trim().toLowerCase();
  if(!want)return null;
  const dirs=[path.join(process.env.HOME||'', '.local/share/applications'),'/usr/local/share/applications','/usr/share/applications'];
  const entries=[];
  const seen=new Set();
  for(const dir of dirs){
    let files=[];try{files=fs.readdirSync(dir);}catch{continue;}
    for(const file of files){
      if(!file.endsWith('.desktop'))continue;
      const id=file.replace(/\.desktop$/,'');
      if(seen.has(id))continue;
      try{
        const text=fs.readFileSync(path.join(dir,file),'utf8');
        if(/^NoDisplay=true$/mi.test(text)||/^Hidden=true$/mi.test(text))continue;
        if(/^Type=Application$/mi.test(text)===false&&!/^Exec=/mi.test(text))continue;
        const name=(text.match(/^Name=(.+)$/mi)||[])[1]||'';
        const generic=(text.match(/^GenericName=(.+)$/mi)||[])[1]||'';
        const exec=(text.match(/^Exec=(.+)$/mi)||[])[1]||'';
        if(!exec||!name)continue;
        const lname=name.toLowerCase(),lgeneric=generic.toLowerCase(),lid=id.toLowerCase();
        let rank=0;
        if(lname===want)rank=6;
        else if(lid===want)rank=5;
        else if(lname.includes(want))rank=4;
        else if(lid.includes(want))rank=3;
        else if(lgeneric.includes(want))rank=2;
        else if(want.includes(lname))rank=1;
        if(!rank)continue;
        seen.add(id);
        entries.push({id,name,exec,file:path.join(dir,file),rank});
      }catch{}
    }
  }
  entries.sort((a,b)=>b.rank-a.rank||a.name.localeCompare(b.name));
  return entries[0]||null;
}
function spawnDetached(commandLine){
  try{
    const cleaned=String(commandLine||'').replace(/%[fFuUdDnNickvm]/g,'').replace(/\s+/g,' ').trim();
    const parts=splitCommand(cleaned);
    if(!parts.length)return {ok:false,error:'The app has no command to run.'};
    const child=spawn(parts[0],parts.slice(1),{detached:true,stdio:'ignore'});
    child.on('error',()=>{});
    child.unref();
    return {ok:true};
  }catch(error){return {ok:false,error:String(error?.message||error||'launch failed')};}
}
function launchDesktop(entry){
  return new Promise(resolve=>{
    let settled=false;
    const finish=value=>{if(settled)return;settled=true;resolve(value);};
    execFile('gtk-launch',[entry.id],{timeout:4000},error=>{
      if(!error)return finish({ok:true});
      finish(spawnDetached(entry.exec));
    });
  });
}
function axWindowList(){
  return runAx({action:'windows',excludePids:[process.pid]})
    .then(result=>Array.isArray(result?.windows)?result.windows:[])
    .catch(()=>[]);
}
async function waitForWindow(match,{timeout=8000,interval=180}={}){
  const deadline=Date.now()+timeout;
  let seenWindow=null;
  while(true){
    const windows=await axWindowList();
    const found=windows.find(match);
    if(found){
      seenWindow=found;
      const focused=await runAx({action:'focus',windowId:found.id}).catch(()=>null);
      if(focused?.ok!==false)return found;
    }
    if(Date.now()>=deadline)return seenWindow;
    await new Promise(resolve=>setTimeout(resolve,interval));
  }
}
function windowMatchesEntry(win,entry){
  if(!win||!entry)return false;
  const first=splitCommand(String(entry.exec||'').replace(/%[fFuUdDnNickvm]/g,'').replace(/\s+/g,' ').trim())[0]||'';
  const base=path.basename(first).replace(/\.(?:desktop|sh)$/i,'');
  const keys=[entry.name,entry.id,base,...String(entry.id||'').split('.')].filter(Boolean);
  return keys.some(key=>windowMatchesApp(win,key));
}
async function openTarget(text){
  const query=String(text??'').trim().slice(0,200);
  if(!query)return "That isn't something I can open.";
  if(isSite(query)){
    const url=/^https?:\/\//i.test(query)?query:'https://'+query;
    if(windows){
      const result=await openBrave(url);
      return result.error||`Opened ${query} in the default browser.`;
    }
    const before=await axWindowList();
    const beforeIds=new Set(before.map(win=>String(win.id)));
    const beforeTitles=new Map(before.map(win=>[String(win.id),String(win.title||'')]));
    try{
      const child=spawn('xdg-open',[url],{detached:true,stdio:'ignore'});
      child.on('error',()=>{});child.unref();
    }catch(error){return `I couldn't open ${query}: ${String(error?.message||error).slice(0,120)}`;}
    let host='';
    try{host=(new URL(url).hostname||'').replace(/^www\./,'');}catch{}
    const label=host.split('.')[0]||query;
    const browser=/^(?:firefox|chromium|chrome|brave|edge|opera|vivaldi|google-chrome)$/i;
    await waitForWindow(win=>{
      const id=String(win.id);
      const changed=!beforeIds.has(id)||beforeTitles.get(id)!==String(win.title||'');
      if(!changed)return false;
      return windowMatchesApp(win,label)||windowMatchesApp(win,host)||
        browser.test(String(win.app||''))||browser.test(String(win.class||''));
    },{timeout:4500});
    return `Opened ${query} in the browser.`;
  }
  try{
    const list=await axWindowList();
    const existing=list.find(win=>windowMatchesApp(win,query));
    if(existing){
      const focused=await runAx({action:'focus',windowId:existing.id}).catch(()=>null);
      if(focused?.ok!==false)return `Switched to ${existing.title||query}.`;
      const retry=await waitForWindow(win=>windowMatchesApp(win,query),{timeout:1000});
      if(retry)return `Switched to ${retry.title||query}.`;
    }
  }catch{}
  if(windows)return require('./windows.cjs').openApp(query,require('electron').shell);
  const entry=desktopEntryFor(query);
  if(!entry)return `I couldn't find an app called “${query}”.`;
  const before=await axWindowList();
  const beforeIds=new Set(before.map(win=>String(win.id)));
  const launched=await launchDesktop(entry);
  if(!launched.ok)return `I couldn't open ${entry.name}: ${launched.error||'launch failed'}`;
  await waitForWindow(win=>{
    const id=String(win.id);
    return windowMatchesEntry(win,entry)||(!beforeIds.has(id)&&windowMatchesApp(win,query));
  },{timeout:8000});
  return `Opened ${entry.name}.`;
}
async function tool(req,client) {
  if(windows&&req.action==='wechat')return {error:'This desktop action requires Linux.'};
  if(req.action==='shell'){
    send('shell',{session:String(req.session||''),id:String(req.id||''),command:String(req.command||''),output:String(req.output||''),done:!!req.done,failed:!!req.failed});
    return {ok:true};
  }
  if(req.action==='plan'){
    if(Array.isArray(req.items))send('plan',{items:req.items,session:String(req.session||'')});
    return {ok:true};
  }
  if(githubLogin?.busy())return {error:'Finish GitHub sign-in before using desktop tools.'};
  if(req.action==='home'||req.action==='microsoft'){
    if(!win?.isVisible()||screenLocked)return {error:CLOSED};
    const service=req.action==='home'?homeDevices:microsoft;
    if(!service)return {error:'This connector is unavailable.'};
    try{return await service.tool(req,client);}
    catch{return {error:'No verified result. Check the connected service and its permissions. Do not repeat a change automatically.'};}
  }
  if(req.action==='library'||(req.action==='office'&&req.method==='create')){
    if(!library)return {error:'Document tools require the Windows desktop.'};
    if(!seen()||screenLocked)return {error:CLOSED};
    try{return await library.tool(req,client);}
    catch{return {error:'Could not complete that request. Check the selected folders and document format in Files.'};}
  }
  if(req.action==='dictionary'){
    if(req.method==='list')return {terms:dictionary.list()};
    if(req.method==='remove')return dictionary.remove(req.target);
    let heard=[];
    try{heard=JSON.parse(req.params||'{}').heard||[];}catch{}
    const result=dictionary.add(req.target,heard);
    if(result.saved)send('notice','Learned: '+result.saved);
    return result;
  }
  if(req.action==='music'){
    let params={};
    try{params=JSON.parse(req.params||'{}')||{};}catch{}
    return music.control(req.method,req.target,params);
  }
  const added=addons.run(req,client);
  if(added)return added;
  const closed=req.action==='open'&&addons.refuse(req.target);
  if(closed)return {error:closed};
  if(req.action==='tv'){
    if(!await permissions.ask({title:'Control the TV?',detail:[req.method,req.target].filter(Boolean).join(' · ').slice(0,300),
      explanation:'Robin uses the remote keys and apps of your Sharp TV over the home network.'},client,'TV · control')||client.destroyed)return {error:'Denied or cancelled'};
    return tv(req);
  }
  if(req.action==='dive'){
    if(!dive)return {error:'Dive mode is unavailable.'};
    if(String(req.method).toLowerCase()==='act'&&!await ownerAskedToControl())return {error:'The owner did not ask to control the mouse or keyboard in this request.'};
    return dive.tool(req,client);
  }
  // Approval is shown in the window, so a closed one is never a reason to read it another way.
  // Reading mail, calendar and accounts needs the window only when a question must be asked (Permissions.canShow);
  // anything that clicks, types or sends on the owner's behalf still needs it open.
  if(!seen() && !['mail','google','github','device'].includes(req.action))
    return {error:['open','read'].includes(req.action)?CLOSED+' To only read a web page, use web_extract or web_search instead: they need no window.':CLOSED};
  if(req.action==='control'){
    if(!await ownerAskedToControl())return {error:'The owner did not ask to control the mouse or keyboard in this request.'};
    if(dive?.active){
      const payload=controlPayload(req);
      if(payload.error)return payload;
      return dive.act(payload,client);
    }
    const info=describe(req,0,'');
    if(!info || info.detail.length>3000)return {error:'Invalid control request or description too long'};
    if(!await permissions.ask(info,client,permissionKey(req)) || client.destroyed)return {error:'Denied or cancelled'};
    return runControl(req);
  }
  if(req.action==='whatsapp'){
    if(req.method==='find')return names.find(req.target);
    if(req.method==='progress'||req.method==='report'){
      const panel=req.method==='report'&&statusBoard(names.board());
      if(panel)send('board',panel);
      return {...names.report(),...(panel?{shown:'The report panel is on screen.'}:{})};
    }
    if(req.method==='stop')return names.stop();
    if(req.method==='alerts'){
      const on=!/^(?:off|false|no|0)$/i.test(String(req.target||'').trim());
      fs.writeFileSync(alertsFile,JSON.stringify({on}),{mode:0o600});
      return {newMessageAlerts:on?'on':'off'};
    }
    if(req.method==='save')return saveNames(req);
    // One at a time: they share one page.
    const result=await turn(()=>client.destroyed?{error:'Cancelled'}:whatsapp(req,client));
    // Answered: the reply card and the question about that chat are over.
    if(result?.sent){
      const name=String(result.chat||'').replace(/ \(\+\d+\)$/,'');
      askedAbout.delete(name);
      send('activity',{type:'whatsapp-done',name});
    }
    // Done, or it did not work: WhatsApp goes away again by itself. What was only read stays a little longer.
    tidyWhatsapp(result?.sent||result?.alreadySent||result?.reacted||result?.deleted?3000:20000);
    return result;
  }
  if(req.action==='wechat'){
    const mine=wechatQueue.then(()=>client.destroyed?{error:'Cancelled'}:wechat(req,client));
    wechatQueue=mine.catch(()=>{});
    return mine;
  }
  if(req.action==='board'){
    if(req.method==='close'){send('board',null);return {closed:true};}
    const board=statusBoard(req.params);
    if(!board)return {error:'Pass params as JSON: {title, groups:[{label, tone, note?, items:[{name, note?}]}]}.'};
    // Panels live on Robin's own screen, which an open page covers.
    if(active)select(0);
    send('board',board);
    return {shown:true,panels:board.groups.map(g=>g.label+': '+g.items.length),say:'Give the count and meaning of each panel. Do not list the items.'};
  }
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
    if(action==='read'){
      const step={next:1,previous:-1}[req.method]||0;
      if(step===1&&sheet.rest)sheet.start=sheet.rest;
      else if(step){
        const moved=await changeSheet(tab,sheet.gid,Math.max(0,sheet.page+step));
        if(moved.error)return moved;
      }
      return sheetText(tab,tabs.get(tab));
    }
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
  if(!await permissions.ask(info,client,permissionKey(req,pageAction?new URL(url).origin:''),pageAction?BRIEF:undefined) || client.destroyed) return {error:'Denied or cancelled'};
  if(action==='screen') return screenPreview(client);
  if(action==='device') return deviceStatus();
  if(action==='google'||action==='github') return account(req);
  if(action==='open') return req.method==='brave'?brave(target):open(target);
  if(action==='list') return [...tabs].filter(([id])=>id!==resting).map(([id,v])=>({id,title:titleOf(v)}));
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
  const token=windows?require('node:crypto').randomBytes(32).toString('hex'):null;
  if(!windows && fs.existsSync(endpoint) && fs.lstatSync(endpoint).isSocket()) fs.unlinkSync(endpoint);
  socket=net.createServer(client=>{
    let buf='';
    client.on('error',()=>{});
    client.setEncoding('utf8');
    client.setTimeout(windows?5000:840000,()=>client.destroy());   // longer than an approval waits, and the work after it
    client.on('data',async b=>{
      buf+=b;
      if(buf.length>80000) return client.destroy();
      if(!buf.includes('\n')) return;
      client.pause();
      try {
        const asked=JSON.parse(buf);
        if(windows){
          if(asked?._token!==token)return client.destroy();
          delete asked._token;
          client.setTimeout(840000);
        }
        let result=await asking.run({session:String(asked.session||'')},()=>tool(asked,client));
        if(client.unseen&&result?.error)result={...result,error:CLOSED};
        else if(client.unanswered&&/^(?:Denied|Not done)/.test(String(result?.error||'')))result={...result,error:SILENT};
        client.end(JSON.stringify(result)+'\n');}
      catch(error){
        const detail=String(error?.message||error||'unknown error').slice(0,240);
        console.error('[Robin Agent] desktop tool failed:',error);
        client.end(JSON.stringify({error:'Desktop action failed: '+detail})+'\n');
      }
    });
  });
  socket.on('error',()=>send('notice','Desktop tools unavailable'));
  if(windows){
    const file=path.join(profile,'desktop.json');
    socket.listen(0,'127.0.0.1',()=>{
      fs.writeFileSync(file,JSON.stringify({port:socket.address().port,token}),{mode:0o600});
      app.once('before-quit',()=>fs.rmSync(file,{force:true}));
    });
  }else socket.listen(endpoint,()=>fs.chmodSync(endpoint,0o600));
}
async function start(){
  win=new BrowserWindow({width:1300,height:830,minWidth:880,minHeight:600,show:!background,skipTaskbar:background,frame:false,transparent:true,backgroundColor:'#00000000',hasShadow:false,autoHideMenuBar:true,
    title:'Robin Agent',icon:path.join(__dirname,'../robin.png'),
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required',preload:path.join(__dirname,'preload.cjs')}});
  const wc=win.webContents;
  bindKeys(wc);
  freeRobin=require('./free.cjs').free({BrowserWindow,screen,win:()=>win,data,home,icon:path.join(__dirname,'../robin.png')});
  ipc('free',(action,value)=>{
    if(!Object.hasOwn(freeRobin.actions,action))throw Error('Unknown action');
    return freeRobin.actions[action](value);
  });
  dive=new DiveSession({
    BrowserWindow,globalShortcut,home,
    preload:path.join(__dirname,'dive-preload.cjs'),
    icon:path.join(__dirname,'../robin.png'),
    permissions,
    captureScreens:screensShots,
    captureGridScreen:windows?null:screensGridShot,
    readLayout:controlLayout,
    runControl:payload=>runControl({action:'control',method:payload.method,target:payload.target||'',params:payload.params}),
    getCursorPoint:()=>{try{const point=screen.getCursorScreenPoint();return {x:point.x,y:point.y};}catch{return null;}},
    getMainWindow:()=>win,
    revealMain:()=>reveal(true),
    notifyMain:summary=>send('diveState',summary),
    free:freeRobin,
    sendMain:(channel,value)=>send(channel,value),
    streamPilot:windows&&!fs.existsSync(accessHelper)?null:streamPilotServer,
    runAx,openTarget,
    ownPid:process.pid,
  });
  wc.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{if(mainFrame && !inPlace) permissions.clear();});
  wc.on('render-process-gone',()=>permissions.clear());
  win.on('resize',size);
  const present=open=>{send('present',open);worker?.stdin.write(JSON.stringify({present:open})+'\n');};
  win.on('show',()=>{present(true);watchMouse(true);scheduleAutoWhatsapp();});
  if(win.isVisible())watchMouse(true);
  // The owner wants Robin on the external screen each time it opens.
  // Through X11 a window can think it fills the screen while the window manager never heard of it.
  const filled=()=>{
    const {width,height}=require('electron').screen.getDisplayMatching(win.getBounds()).bounds,[w,h]=win.getContentSize();
    if(win.isFullScreen()&&Math.abs(w-width)<8&&Math.abs(h-height)<8)return;
    if(!win.isFullScreen())return win.setFullScreen(true);
    win.setFullScreen(false);
    setTimeout(()=>{if(!win.isDestroyed()&&win.isVisible())win.setFullScreen(true);},300);
  };
  const place=()=>freeRobin.on?freeRobin.shown():windows?filled():setTimeout(()=>require('./external-screen.cjs').toExternalScreen().catch(()=>{}).then(()=>{if(!win.isDestroyed()&&win.isVisible())filled();}),400);
  win.on('show',()=>{if(!win.isMinimized())place();});
  if(win.isVisible())place();
  win.on('hide',()=>{freeRobin.hidden();present(false);watchMouse(false);if(phone.watching||dive?.active)present(true);releaseHiddenWhatsapp();});
  githubLogin=require('./github.cjs').loginController({electron:require('electron'),win,profile,send});
  ipc('githubControl',action=>githubLogin.control(action));
  win.on('close',event=>{
    githubLogin.control('cancel');
    if(quitting)return;
    // Closed means waiting for “Hey Robin”, which needs this process. Quit is in Voice settings.
    event.preventDefault();
    permissions.clear();
    win.setSkipTaskbar(true);
    win.hide();
    // An explicit mute survives hiding, closing the window and restarting.
  });
  ipc('quit',()=>{app.quit();});
  wc.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{
    if(mainFrame && !inPlace)githubLogin.control('cancel');
  });
  ipc('timerDue',()=>alerts.timer());
  ipc('visible',()=>seen());
  ipc('review',async(action,args)=>{
    if(!reviews||screenLocked)return {error:'Review requires an unlocked Windows desktop.'};
    try{return await reviews.ui(action,args);}
    catch(error){return {error:error.message};}
  });
  ipc('connections',async(service,action,args)=>{
    if(screenLocked)return {error:'Unlock Robin first.'};
    const connector=service==='home'?homeDevices:service==='microsoft'?microsoft:null;
    if(!connector)return {error:'Unknown service.'};
    if(service==='microsoft'&&action==='loginPage'){
      if(!win.isVisible())return {error:'Show Robin first.'};
      await require('electron').shell.openExternal('https://microsoft.com/devicelogin');
      return {opened:true};
    }
    try{return await connector.ui(action,args);}
    catch(error){return {error:error.message};}
  });
  ipc('library',async(action,args)=>{
    if(!library)return {error:'Local library tools require Windows.'};
    try{
      const result=await library.ui(action,args);
      if(action==='forget'&&result.forgotten)agenda?.dropRoot(args.id);
      return result;
    }
    catch(e){return {error:e.message};}
  });
  ipc('phone',action=>action==='pair'&&!screenLocked?phone.pair():action==='forget'?phone.forget():phone.status());
  ipc('music',(method,target)=>method==='state'?music.state():method==='enable'?brave(music.state().fix):music.control(String(method||''),target));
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
  ipc('dive',async(action,value)=>{
    if(!dive)return {error:'Dive mode is unavailable.'};
    if(action==='start')return dive.start({source:String(value?.source||'button').slice(0,40)});
    if(action==='stop')return dive.stop('owner');
    if(action==='pause')return dive.pause();
    if(action==='resume')return dive.resume();
    if(action==='status')return dive.summary();
    if(action==='pilot')return dive.pilot(value,null);
    throw Error('Unknown Dive action');
  });
  const diveIpc=(name,fn,{bar=false}={})=>{
    ipcMain.handle(name,(event,...args)=>{
      const frame=event.senderFrame;
      const allowed=!!dive&&dive.isDiveSender(event.sender)&&!!frame&&frame===event.sender.mainFrame&&
        typeof frame.url==='string'&&frame.url.startsWith(home+'dive.html');
      if(!allowed||(bar&&!dive.isBarSender(event.sender)))throw Error('Access denied');
      return fn(event,...args);
    });
  };
  diveIpc('diveInit',event=>dive.initFor(event.sender));
  diveIpc('diveInput',(_event,text)=>dive.input(text),{bar:true});
  diveIpc('diveStop',()=>dive.stop('bar'),{bar:true});
  diveIpc('diveTakeover',()=>dive.stop('takeover'),{bar:true});
  diveIpc('divePause',()=>dive.pause(),{bar:true});
  diveIpc('diveResume',()=>dive.resume(),{bar:true});
  diveIpc('diveDrag',(event,value)=>dive.isHandleSender(event.sender)&&dive.drag(value));
  diveIpc('diveResize',(_event,height)=>dive.resizeBar(height),{bar:true});
  diveIpc('divePermissionDecision',(_event,id,allow,choice,always)=>permissions.finish(id,allow===true,choice,always===true),{bar:true});
  diveIpc('diveApprovalDecision',(_event,id,allow,always)=>{
    const approved=allow===true,remember=approved&&always===true;
    const matched=dive.decideApproval(id,approved,remember);
    if(matched)send('diveApprovalDecision',{id,allow:approved,always:remember});
    return {ok:matched};
  },{bar:true});
  ipc('accessRules',async(action,value)=>{
    if(action==='status')return access.snapshot();
    if(!seen()||permissions.queue.length)throw Error('Finish the current request first.');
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
  ipc('voiceprint',()=>voiceprint);
  ipc('dictionary',(action,term,heard)=>action==='add'?dictionary.add(term,heard):action==='remove'?dictionary.remove(term):dictionary.list());
  ipc('brave',url=>brave(url||tabs.get(active)?.webContents?.getURL()));
  ipc('open',(...args)=>{const opened=open(...args);if(win.isFocused())tabs.get(active)?.webContents?.focus();return opened;}); ipc('select',id=>{if(id===whatsappTab)backTo=-1;select(id,true);}); ipc('close',close);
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
      const prior=speechOptions;
      speechOptions = {language:['auto','ar','en'].includes(cmd.language)?cmd.language:'auto',coach:!!cmd.coach,output:cmd.output!==false,interruptions:cmd.interruptions===true,continuous:cmd.continuous===true,meter:true,sensitivity:['near','quiet','strict'].includes(cmd.sensitivity)?cmd.sensitivity:speechOptions.sensitivity,
        quality:['fast','accurate'].includes(cmd.quality)?cmd.quality:prior.quality,
        englishVoice:BRITISH_VOICES.includes(cmd.englishVoice)?cmd.englishVoice:prior.englishVoice,
        speechRate:Number.isFinite(cmd.speechRate)?Math.min(1.2,Math.max(.85,cmd.speechRate)):prior.speechRate,
        arabicVoice:ARABIC_VOICES.includes(cmd.arabicVoice)?cmd.arabicVoice:speechOptions.arabicVoice};
      if(worker && windows && ((prior.language==='en')!==(speechOptions.language==='en') ||
          (speechOptions.language==='en' && prior.quality!==speechOptions.quality))){
        stopVoice();
        startVoice();
      }else worker?.stdin.write(JSON.stringify(speechOptions)+'\n');
      return voice;
    }
    if(cmd?.voiceprint&&typeof cmd.voiceprint==='object'){
      if(!worker)return {error:'The voice service is not running.'};
      if(cmd.voiceprint.record&&micMuted)return {error:'Turn the microphone on first.'};
      const {record,cancel,forget,mine,on,level}=cmd.voiceprint;
      worker.stdin.write(JSON.stringify({voiceprint:{record:record===true,cancel:cancel===true,forget:forget===true,mine:mine===true,
        ...(typeof on==='boolean'?{on}:{}),...(['relaxed','standard','strict'].includes(level)?{level}:{})}})+'\n');
      return {ok:true};
    }
    if(cmd==='init'){ update(); if(!worker) startVoice(); return voice; }

    if(cmd==='off'||cmd==='on'){
      muteMic(cmd==='off');
    }
    else if(worker && (cmd==='cancel'||(!micMuted && ['listen','test'].includes(cmd)))) worker.stdin.write(JSON.stringify({[cmd]:true})+'\n');
    // Closed on the desktop (and not open on the phone), Robin does not speak at all.
    else if(typeof cmd?.say==='string'&&!seen()) return voice;
    else if(worker && typeof cmd?.say==='string') worker.stdin.write(JSON.stringify({say:cmd.say,followUp:!micMuted && cmd.followUp===true,ask:cmd.ask===true})+'\n');
    else if(worker && !micMuted && cmd?.followUp===true) worker.stdin.write('{"followUp":true}\n');
    return voice;
  });
  ipc('whatsappReply',(name,text)=>{
    if(typeof name!=='string'||typeof text!=='string'||!name||!text.trim())return {error:'Nothing to send.'};
    return turn(async()=>{
      pressedSend=name;
      try{return await whatsapp({method:'send',target:name,params:JSON.stringify({text:text.slice(0,3000)})},{destroyed:false});}
      finally{pressedSend=null;tidyWhatsapp();}
    });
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
    const body=type==='work'?item?.title||'News from the team\'s work.':type==='calendar'?'A calendar event is coming up.':type==='tasks'?'You have a Google Tasks reminder.':type==='timer'?'Timer finished.':type==='connection'?'A Google connection needs attention.':['mail','gmail'].includes(type)?'You have new mail.':type==='schedule'?'A scheduled update is ready.':
      type==='mail-error'?'Check your Gmail connection.':'Check the task schedule.';
    const arabic={calendar:'عندك ميعاد قرب.',tasks:'عندك تذكير بمهمة.',timer:'المؤقت خلص.',connection:'في حساب جوجل محتاج مراجعة.',
      mail:'وصلك إيميل جديد.',gmail:'وصلك إيميل جديد.',schedule:'في تحديث مجدول جاهز.',work:'في جديد في شغل الفريق.','mail-error':'راجع ربط الجيميل.'}[type]||'راجع المهام المجدولة.';
    const dailyBrief=type==='work'&&String(item?.id||'').startsWith('brief-');
    send('activity',{type,count,unread,body:dailyBrief?item.body:body,arabic:dailyBrief?item.body:arabic});
    const detail=item&&type==='work'?String(item.body||'').slice(0,400):item?[String(item.sender||'').replace(/\s*<.*/,''),item.title].filter(Boolean).join(' · ').slice(0,160):'';
    const {Notification}=require('electron');
    if(Notification.isSupported()) {
      const notice=new Notification({title:count>1?body+' ('+count+')':body,body:detail,silent:true});
      notice.on('click',()=>{reveal();send('activity',{open:true});});
      notice.show();
    }
  });
  const warn=(title,text,type)=>{
    send('activity',{type,count:1,unread:alerts.snapshot().unread||0,body:text,arabic:text,urgent:true});
    const {Notification}=require('electron');
    if(Notification.isSupported()){
      const notice=new Notification({title,body:text,silent:false,urgency:'critical'});
      notice.on('click',reveal);
      notice.show();
    }
  };
  announce=warn;
  announceWork=(id,title,text)=>alerts.work(id,title,text);
  addons.start();
  setInterval(()=>repeating.tick().catch(error=>console.error('[Robin Agent] repeated message: '+error.message)),60000).unref();
  // Hearing runs on the graphics card only with the charger, so it starts again when that changes. Never in the middle of a sentence.
  const {powerMonitor}=require('electron');
  let moving=null;
  powerMonitor.on('resume',()=>setTimeout(()=>void music.revive().catch(()=>{}),4000));
  for(const event of ['on-ac','on-battery'])powerMonitor.on(event,()=>{
    clearInterval(moving);
    moving=setInterval(()=>{
      if(!worker||['speaking','transcribing','starting'].includes(voice.state))return;
      clearInterval(moving);stopVoice();startVoice();
    },3000);
  });
  // WhatsApp opens quietly while Robin is open, so new messages are noticed without asking for it first.
  scheduleAutoWhatsapp(12000);
  setInterval(()=>watchInbox().catch(()=>{}),2500).unref();
  setTimeout(()=>{if(names.resume())send('notice','Continuing to save the WhatsApp names.');},20000).unref();
  const overheating=require('./heat.cjs').heatWatch(({text})=>warn('Too hot',text,'heat'));
  const limits=require('./limits.cjs').limitWatch((text,model)=>warn(model.label+' limit',text,'limit'));
  setInterval(async()=>{
    try{limits(await (await fetch(new URL('/api/limits',home),{signal:AbortSignal.timeout(25000)})).json());}catch{}
  },60000).unref();
  setInterval(async()=>{
    try{
      const metrics=await (await fetch(new URL('/api/metrics',home),{signal:AbortSignal.timeout(8000)})).json();
      overheating(metrics,await busiest());
    }catch{}
  },15000).unref();
  ipc('activity',read=>read===true ? alerts.read() : typeof read==='string' ? alerts.read(read.slice(0,300)) : alerts.snapshot());
  agenda=new (require('./agenda.cjs').Agenda)({
    data,library,account,journal,microsoft:microsoft?()=>microsoft.briefing():null,activity:()=>alerts.snapshot(),morning:()=>morning(profile,data),
    notify:(id,title,body)=>alerts.work(id,title,body),locked:()=>screenLocked||quitting,
    metrics:async()=>{
      const response=await fetch(new URL('/api/metrics',home),{signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw Error('No sensor data.');
      return response.json();
    }
  });
  ipc('agenda',async(action,args)=>{
    try{return await agenda.ui(action,args);}
    catch(error){return {error:error.message};}
  });
  ipc('morning',()=>{
    const snapshot=morning(profile,data);
    return {...snapshot,...addons.facts(),...(agenda.lastBrief?.date===snapshot.today?{localCounts:agenda.lastBrief.line}:{})};
  });
  // Once a day what Robin has learned goes to the owner's Drive. Keys and sign-ins never do.
  let backingUp=null;
  const backupNow=()=>backingUp||=account({action:'backup',data}).then(result=>{
    if(result?.error)console.error('[Robin Agent] backup: '+result.error);
    else console.log('[Robin Agent] backup '+result.name+', '+result.files+' files');
    return result;
  }).finally(()=>{backingUp=null;});
  const backupDue=()=>{try{return Date.now()/1000-JSON.parse(fs.readFileSync(path.join(data,'backup-state.json'),'utf8')).at>86400;}catch{return true;}};
  setTimeout(()=>{if(backupDue())void backupNow();},300000).unref();
  setInterval(()=>{if(backupDue())void backupNow();},3600000).unref();
  ipc('backup',()=>backupNow());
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
      if(connecting || permissions.queue.length || !seen())return {error:'Finish pending requests and show Robin first.'};
      select(0);
      return githubLogin.start();
    }
    if(githubLogin.busy())return {error:'Finish GitHub sign-in first.'};
    if(action==='client') return (await account({action:'options',client:googleClient()})).ready===true;
    if(action==='createClient'){
      if(!seen()||connecting||permissions.queue.length)return {error:'Finish other account requests first.'};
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
  if(windows)require('./windows.cjs').trayMenu(reveal);
  if(!windows)void phoneSound.clear();
  else {
    const power=require('electron').powerMonitor;
    power.on('lock-screen',()=>{screenLocked=true;permissions.clear();if(agenda)agenda.epoch++;library?.cancel();microsoft?.stop();reviews?.stop();homeDevices.revision++;phone.stop();});
    power.on('unlock-screen',()=>{screenLocked=false;phone.start();});
  }
  phone.start();
  void alerts.poll();
  // Share the existing foreground service timer. Disabled agendas make no account or folder calls.
  const poll=()=>{void alerts.poll();void agenda.tick().catch(()=>{});};
  const timer=setInterval(poll,15000);
  setTimeout(()=>{if(!quitting)void agenda.tick().catch(()=>{});},5000).unref();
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
