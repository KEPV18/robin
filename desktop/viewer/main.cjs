// Robin runs on another computer; this is only the window to it. Nothing of Robin is kept or run here.
const {app,BrowserWindow,ipcMain,session,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),https=require('node:https');
const {parse,same}=require('./link.cjs');
const file=process.env.ROBIN_WATCH_FILE||path.join(app.getPath('appData'),'robin-watch');
app.setName('Robin');app.setPath('userData',path.join(app.getPath('appData'),'robin-viewer'));
const answers=(link,host)=>new Promise(resolve=>{
  const req=https.request({host,port:link.port,path:'/hello',rejectUnauthorized:false,timeout:4000,headers:{}},res=>res.destroy());
  // The key goes out only after the other side has shown the right certificate.
  req.on('socket',s=>s.on('secureConnect',()=>{const raw=s.getPeerCertificate()?.raw;const ok=raw&&same('-----BEGIN CERTIFICATE-----\n'+raw.toString('base64')+'\n-----END CERTIFICATE-----',link.print);s.destroy();resolve(ok?host:null);}));
  req.on('error',()=>resolve(null));req.on('timeout',()=>{req.destroy();resolve(null);});req.end();
});
async function find(link){
  return new Promise(resolve=>{let left=link.hosts.length;for(const host of link.hosts)void answers(link,host).then(h=>{if(h)resolve(h);else if(!--left)resolve(null);});});
}
const words=text=>'data:text/html;charset=utf-8,'+encodeURIComponent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:#17181a;color:#dfe1e6;font:16px system-ui;text-align:center"><p style="max-width:22em;line-height:1.6">${text}</p>`);
app.whenReady().then(async()=>{
  let link=null;try{link=parse(fs.readFileSync(file,'utf8'));}catch{}
  ipcMain.on('key',event=>{event.returnValue=event.senderFrame?.url.startsWith('https://')&&link?link.key:'';});
  const own=session.fromPartition('robin-viewer');
  own.setCertificateVerifyProc((request,done)=>done(link&&same(request.certificate.data,link.print)?0:-2));
  own.setPermissionRequestHandler((_wc,_what,done)=>done(false));
  const win=new BrowserWindow({width:460,height:900,minWidth:340,minHeight:520,title:'Robin',backgroundColor:'#17181a',autoHideMenuBar:true,
    webPreferences:{session:own,preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.webContents.setWindowOpenHandler(({url})=>{if(/^https:/.test(url))void shell.openExternal(url);return {action:'deny'};});
  win.webContents.on('will-navigate',(event,url)=>{if(!link||!link.hosts.some(h=>url.startsWith(`https://${h}:${link.port}/`)))event.preventDefault();});
  if(!link)return void win.loadURL(words('No Robin is paired with this computer.<br>On the computer where Robin runs: <b>robin-agent pair</b><br>Here: <b>robin-agent watch "the link"</b>'));
  let trying=null;
  const open=()=>trying||=(async()=>{
    for(;;){
      if(win.isDestroyed())return;
      const host=await find(link);
      if(host&&!win.isDestroyed()){try{await win.loadURL(`https://${host}:${link.port}/`,{extraHeaders:'Authorization: Bearer '+link.key});return;}catch{}}
      if(!win.isDestroyed())await win.loadURL(words('Looking for Robin…<br>It tries again every few seconds.')).catch(()=>{});
      await new Promise(r=>setTimeout(r,4000));
    }
  })().finally(()=>{trying=null;});
  win.webContents.on('render-process-gone',()=>void open());
  void open();
});
app.on('window-all-closed',()=>app.quit());
