// Robin on the owner's iPhone: the same window, sent as pictures, and the finger sent back as the mouse.
// Nothing runs on the phone. Every request needs the key from the pairing code, over an encrypted connection
// whose certificate the phone knows by heart.
const https=require('node:https'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomBytes,createHash,timingSafeEqual,X509Certificate}=require('node:crypto');
const {execFileSync,execFile}=require('node:child_process');
const vault=require('../../../lib/vault.cjs');
const {voicePython,isolated}=require('../../../lib/windows.cjs');
const windows=process.platform==='win32';
const PORT=Number(process.env.ROBIN_PHONE_PORT)||17443;

// Home network, Tailscale and this computer. Never the open internet.
function near(address){
  const ip=String(address||'').replace(/^::ffff:/,'');
  if(ip==='::1'||/^f[cd]/i.test(ip)||/^fe80:/i.test(ip))return true;
  const [a,b]=ip.split('.').map(Number);
  return a===127||a===10||a===192&&b===168||a===172&&b>=16&&b<=31||a===100&&b>=64&&b<=127;
}
function hosts(){
  const found=[];
  for(const [name,list] of Object.entries(os.networkInterfaces()))
    if(!/^(?:lo|docker|br-|veth|virbr)/.test(name))for(const item of list)if(item.family==='IPv4'&&near(item.address))found.push(item.address);
  return [...found,os.hostname().toLowerCase()+'.local'];
}
class Pairing{
  constructor(dir){this.file=path.join(dir,'phone.json');this.python=voicePython(dir);}
  read(){try{return JSON.parse(vault.read(this.file));}catch{return null;}}
  helper(mode,input=''){
    const python=fs.existsSync(this.python)?this.python:process.versions.electron?null:'python';
    if(!python)throw Error('Repair the local voice environment to pair your phone.');
    return execFileSync(python,[...isolated,path.join(__dirname,'pair.py'),mode],
      {input,encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:2e6,stdio:['pipe','pipe','ignore']});
  }
  picture(saved){
    const link=this.link(saved);
    return windows?this.helper('picture',link):picture(link);
  }
  // A new code always replaces the old one, so a lost phone is shut out by pairing again.
  create(){
    if(windows){
      const saved={token:randomBytes(32).toString('base64url'),...JSON.parse(this.helper('certificate'))};
      vault.write(this.file,JSON.stringify(saved));
      return saved;
    }
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'robin-phone-'));
    try{
      const key=path.join(dir,'key'),cert=path.join(dir,'cert');
      execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-days','3650','-subj','/CN=Robin','-keyout',key,'-out',cert],{stdio:'ignore'});
      const saved={token:randomBytes(32).toString('base64url'),key:fs.readFileSync(key,'utf8'),cert:fs.readFileSync(cert,'utf8')};
      fs.writeFileSync(this.file,JSON.stringify(saved),{mode:0o600});fs.chmodSync(this.file,0o600);
      return saved;
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
  }
  forget(){fs.rmSync(this.file,{force:true});}
  link(saved){
    const print=createHash('sha256').update(new X509Certificate(saved.cert).raw).digest('base64url');
    return 'robin://pair?'+new URLSearchParams({h:hosts().join(','),p:String(PORT),k:saved.token,f:print});
  }
}
const picture=text=>new Promise((resolve,reject)=>{
  const child=execFile('qrencode',['-t','SVG','-m','2','-l','M'],{timeout:5000},(error,out)=>error?reject(error):resolve(out));
  child.stdin.end(text);
});

// A site of Robin's, drawn in the shape of the phone and as sharp as its screen. Robin's own window needs none of
// this: the phone draws that by itself, from what mirror.js reads.
const WIDE=[[/(^|\.)web\.whatsapp\.com$/,780],[/(^|\.)(?:docs|drive|sheets)\.google\.com$/,900]];
class Layer{
  constructor(view,wake){
    Object.assign(this,{wc:view.wc,site:view.site,density:view.density||1,wake,seq:0,image:null,ack:null,live:true,wide:0,w:view.w,h:view.h,fields:[]});
    const wc=this.wc;
    this.message=(_event,method,params)=>{
      if(method!=='Page.screencastFrame')return;
      this.image=Buffer.from(params.data,'base64');this.seq=Layer.next=(Layer.next||0)+1;this.ack=params.sessionId;this.at=Date.now();
      wake();
    };
    this.gone=()=>{this.live=false;wake();};
    this.moved=(_event,_url,inPlace,main=true)=>{if(main&&!inPlace){this.wide=0;void this.shape();}};
    this.loaded=()=>void this.measure();
    wc.debugger.on('message',this.message);wc.debugger.on('detach',this.gone);
    if(this.site){wc.on?.('did-navigate',this.moved);wc.on?.('did-finish-load',this.loaded);}
  }
  command(method,params){return this.wc.debugger.sendCommand(method,params);}
  async start(look,size){
    Object.assign(this,{look,size});
    try{
      if(!this.wc.debugger.isAttached())this.wc.debugger.attach('1.3');
      await this.command('Emulation.setFocusEmulationEnabled',{enabled:true});
      await this.shape();
      const most=Math.round(4000*size.part);
      await this.command('Page.startScreencast',{format:'jpeg',quality:size.quality,maxWidth:this.site?Math.round(look.w*Math.min(3,look.d)*size.part):Math.min(1920,most),maxHeight:most,everyNthFrame:2});
      void this.measure();
    }catch{this.live=false;}
  }
  async shape(){
    if(!this.site||!this.live||!this.look)return;
    const {w,h,d}=this.look;
    let host='';try{host=new URL(this.wc.getURL()).hostname;}catch{}
    this.w=Math.max(w,this.wide,w<700?WIDE.find(([match])=>match.test(host))?.[1]||0:0);this.h=Math.round(h*this.w/w);
    const zoom=Math.max(.3,Math.min(4,w*Math.min(3,d)/(this.w*this.density)));
    this.wc.setZoomFactor(zoom);
    await this.command('Emulation.setDeviceMetricsOverride',{width:Math.round(this.w*zoom),height:Math.round(this.h*zoom),deviceScaleFactor:0,mobile:false}).catch(()=>{});
    this.wake();
  }
  // A page that cannot get as narrow as the phone is drawn as wide as it needs to be.
  async measure(){
    if(!this.site||!this.live)return;
    const wide=Number(await inside(this.wc,'document.documentElement.scrollWidth'))||0;
    if(wide>this.w*1.06&&this.w<1200){this.wide=Math.min(1200,wide);await this.shape();}
  }
  // The next picture is drawn only after this one was taken, so a slow network never builds a queue.
  taken(){if(this.ack!==null){void this.command('Page.screencastFrameAck',{sessionId:this.ack}).catch(()=>{});this.ack=null;}}
  stop(){
    this.live=false;
    const wc=this.wc.isDestroyed()?null:this.wc,dbg=wc?.debugger;
    dbg?.off('message',this.message);dbg?.off('detach',this.gone);
    if(this.site){wc?.off?.('did-navigate',this.moved);wc?.off?.('did-finish-load',this.loaded);wc?.setZoomFactor?.(1);}
    try{if(dbg?.isAttached())dbg.detach();}catch{}
  }
}
const KEYS={Enter:13,Backspace:8,Escape:27,Tab:9,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40};
const PICK=`(x,y)=>{const e=document.elementFromPoint(x,y),s=e?.closest('select');if(s&&!s.disabled){globalThis.robinPick=s;return {options:[...s.options].map(o=>o.text.trim().slice(0,90)).slice(0,200),index:s.selectedIndex};}return null;}`;
const EDITABLE=`(()=>{let e=document.activeElement;while(e?.shadowRoot?.activeElement)e=e.shadowRoot.activeElement;return !!e&&(e.isContentEditable||e.tagName==='TEXTAREA'||e.tagName==='INPUT'&&!/^(?:button|checkbox|radio|range|file|color|submit)$/.test(e.type));})()`;
// Where a finger opens the keyboard. The phone must know it before the touch: iOS opens it for the touch itself only.
const FIELDS=`(()=>{const out=[];for(const e of document.querySelectorAll('input,textarea,[contenteditable=""],[contenteditable="true"]')){if(e.localName==='input'&&/^(?:button|checkbox|radio|range|file|color|submit|hidden|image|reset)$/.test(e.type)||e.disabled)continue;const r=e.getBoundingClientRect();if(r.width>8&&r.height>8&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth)out.push([r.left,r.top,r.width,r.height].map(Math.round));if(out.length>40)break;}return out;})()`;
const MIRROR=fs.readFileSync(path.join(__dirname,'mirror.js'),'utf8');
const inside=(wc,code)=>wc.executeJavaScriptInIsolatedWorld(907,[{code}]).catch(()=>null);

class Phone{
  // robin: {win, density(), onWatch(on), mic(pcm), quiet(), order(text), point(x,y), open(panel), stop(), history(id), listeners}
  constructor(robin,dir,{bind='0.0.0.0',port=PORT}={}){
    Object.assign(this,{bind,port,robin,pairing:new Pairing(dir),layers:new Map(),waiting:new Set(),viewers:new Set(),notes:[],watching:false,seen:0,size:{part:1,quality:62},streams:new Set(),parts:{},state:{},chat:{id:'',rows:[]},held:null,last:null,turn:Promise.resolve()});
    const file=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
    // The atom cloud is the laptop's own file, so both screens always show the same Robin.
    const cloud=()=>{try{return fs.readFileSync(path.join(__dirname,'../../../public/neural-orb.js'),'utf8');}catch{return '';}};
    this.page=()=>file('phone.html').replace('/*STYLE*/',()=>file('phone.css')).replace('/*CLOUD*/',cloud).replace('/*SCRIPT*/',()=>file('phone.js'));
  }
  start(){
    const saved=this.pairing.read();
    if(!saved||this.server)return;
    this.token=createHash('sha256').update(saved.token).digest();
    this.server=https.createServer({key:saved.key,cert:saved.cert,minVersion:'TLSv1.2'},(req,res)=>{
      this.handle(req,res).catch(error=>{if(!res.headersSent)res.writeHead(error.code===413?413:500);res.end();});
    });
    this.server.on('error',error=>console.error('[Robin Agent] phone:',error.message));
    this.server.on('tlsClientError',(error,socket)=>this.met(socket?.remoteAddress,'no secure connection ('+(error.code||'error')+')'));
    this.server.on('connection',socket=>this.met(socket.remoteAddress,'reached'));
    this.server.keepAliveTimeout=30000;
    this.server.listen(this.port,this.bind);
  }
  // Which network the phone came from, once a minute: the first thing to know when it does not connect.
  met(address,what){
    const ip=String(address||'').replace(/^::ffff:/,''),line=(/^100\./.test(ip)?'Tailscale':ip.startsWith('127.')||hosts().includes(ip)?'':'home network')+' '+what;
    if(line[0]===' '||Date.now()-(this.told?.[line]||0)<60000)return;
    (this.told||={})[line]=Date.now();console.log('[Robin Agent] phone: '+line);
  }
  stop(){this.token=null;this.rest();this.server?.close();this.server?.closeAllConnections();this.server=null;}
  async pair(){
    this.stop();
    try{
      const saved=this.pairing.create();
      const qr=await this.pairing.picture(saved);
      this.start();
      if(!this.server?.listening)await require('node:events').once(this.server,'listening',{signal:AbortSignal.timeout(5000)});
      return {picture:qr,watching:false};
    }catch{
      this.stop();
      this.pairing.forget();
      return {error:'Could not prepare a secure phone connection. Check the installation.'};
    }
  }
  status(){return {paired:!!this.pairing.read(),watching:this.watching,hosts:hosts(),port:PORT};}
  forget(){this.stop();this.pairing.forget();return this.status();}
  allowed(req){
    const given=/^Bearer (.{20,100})$/.exec(req.headers.authorization||'')?.[1];
    return !!this.token&&near(req.socket.remoteAddress)&&!!given&&timingSafeEqual(createHash('sha256').update(given).digest(),this.token);
  }
  async body(req,limit){
    const parts=[];let size=0;
    for await(const part of req){size+=part.length;if(size>limit)throw Object.assign(Error('too large'),{code:413});parts.push(part);}
    return Buffer.concat(parts);
  }
  async handle(req,res){
    if(!this.allowed(req)){res.writeHead(401);return res.end();}
    const url=new URL(req.url,'https://robin'),json=value=>{res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
    if(req.method==='GET'&&url.pathname==='/'){
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data: https:; connect-src 'self'"});
      return res.end(this.page());
    }
    if(req.method==='GET'&&url.pathname==='/hello')return json({robin:true,hosts:hosts()});
    if(req.method==='GET'&&url.pathname==='/frame')return this.frame(url.searchParams,req,res);
    if(req.method==='GET'&&url.pathname==='/frames')return this.frames(url.searchParams,req,res);
    if(req.method==='POST'&&url.pathname==='/input'){
      const events=JSON.parse(await this.body(req,200000));
      if(!Array.isArray(events)||events.length>200)return json({});
      return json(await (this.turn=this.turn.catch(()=>{}).then(()=>this.input(events))));
    }
    if(req.method==='POST'&&url.pathname==='/mic'){
      const sound=await this.body(req,200000);
      return json({heard:this.watching&&sound.length>0&&sound.length%2===0&&this.robin.mic(sound)});
    }
    if(req.method==='GET'&&url.pathname==='/sound'){
      res.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store'});res.flushHeaders();
      let quiet=99;
      const cushion=Buffer.alloc(35280);   // 200 ms: a network that stumbles now and then is not heard
      const tell=part=>{
        // Silence is not sent. A phone that cannot keep up misses a moment instead of falling behind.
        const before=quiet;
        quiet=part.some(value=>value)?0:quiet+1;
        if(quiet>=25||res.writableLength>=150000)return;
        if(before>=25)res.write(cushion);
        res.write(part);
      };
      this.robin.listeners.add(tell);res.on('close',()=>this.robin.listeners.delete(tell));
      return;
    }
    if(req.method==='GET'&&url.pathname==='/live')return this.live(res);
    if(req.method==='POST'&&url.pathname==='/here'){this.seen=Date.now();return json({watching:this.watching,hosts:hosts()});}
    if(req.method==='GET'&&url.pathname==='/chat'){
      const before=Math.max(0,Math.min(this.chat.rows.length,Number(url.searchParams.get('before'))||0)),from=Math.max(0,before-60);
      return json({id:this.chat.id,from,rows:this.chat.rows.slice(from,before)});
    }
    if(req.method==='POST'&&url.pathname==='/act'){
      const acts=JSON.parse(await this.body(req,200000));
      if(!Array.isArray(acts)||acts.length>50||!this.watching)return json({done:false});
      return json({done:await (this.turn=this.turn.catch(()=>{}).then(()=>this.act(acts)))});
    }
    if(req.method==='POST'&&url.pathname==='/ask'){
      const text=String(JSON.parse(await this.body(req,20000)||'{}')?.text??'').trim().slice(0,4000);
      if(!text)return json({done:false,said:''});
      if(this.asking)return json({done:false,busy:true,said:''});
      if(!this.allowed(req))return json({done:false,said:''});
      try{
        this.asking=Promise.resolve(this.robin.ask?.(text)??{done:false,said:''});
        return json(await this.asking);
      }finally{this.asking=null;}
    }
    if(req.method==='POST'&&url.pathname==='/bye'){this.rest();return json({});}
    res.writeHead(404);res.end();
  }
  wake=()=>{for(const look of [...this.waiting])look();};
  watch(){
    this.seen=Date.now();
    if(this.watching)return;
    this.watching=true;this.notes=[];
    this.robin.onWatch(true);
    this.timer=setInterval(()=>{
      if(Date.now()-this.seen>12000)return this.rest();
      // Pictures only while the phone looks at a site.
      if(this.layers.size&&Date.now()-(this.looked||0)>2500&&!this.waiting.size&&!this.viewers.size)this.blind();
      else if(this.look){this.sync();void this.check();}
    },400);
    void this.follow();
  }
  blind(){for(const layer of this.layers.values())layer.stop();this.layers.clear();this.look=this.layout=null;this.held=this.last=null;}
  rest(){
    if(!this.watching)return;
    this.watching=false;clearInterval(this.timer);this.blind();
    this.parts={};this.state={};this.chat={id:'',rows:[]};
    for(const stream of this.streams)stream.end();
    this.streams.clear();
    this.robin.onWatch(false);this.wake();
  }

  // ---- Robin's own window, as words and buttons. The phone draws them.
  live(res){
    res.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store'});res.flushHeaders();
    this.watch();
    const stream={tell:row=>res.write(JSON.stringify(row)+'\n'),busy:()=>res.writableLength>120000,end:()=>res.end()};
    stream.tell({all:true,parts:this.parts,state:this.state,chat:this.talk()});
    this.streams.add(stream);
    res.on('close',()=>this.streams.delete(stream));
  }
  tell(row){for(const stream of this.streams)stream.tell(row);}
  // The voice and the music, many times a second. Lost ones do not matter.
  beat(row){for(const stream of this.streams)if(!stream.busy())stream.tell(row);}
  async follow(){
    const wc=this.robin.win()?.webContents;
    let mine=null;
    while(this.watching&&wc&&!wc.isDestroyed()){
      if(!mine){
        mine=String(Date.now());
        await inside(wc,`globalThis.robinMirror={name:'${mine}',it:${MIRROR}};0`);
      }
      const text=await Promise.race([inside(wc,`globalThis.robinMirror?.name==='${mine}'?robinMirror.it.next():'new'`),new Promise(done=>setTimeout(()=>done('late'),16000))]);
      if(!this.watching)return;
      if(text==='late')continue;
      // Robin's page was loaded again.
      if(text==='new'||!text){mine=null;await new Promise(done=>setTimeout(done,500));continue;}
      let change;try{change=JSON.parse(text);}catch{continue;}
      if(!change.parts)continue;
      Object.assign(this.parts,change.parts);
      const was=this.state;
      if(change.state)this.state=change.state;
      this.tell(change);
      if(!change.state)continue;
      const busy=s=>!!s.stop||/thinking|executing|scanning|speaking/.test(s.mode||'');
      if(this.state.chatId!==was.chatId)void this.read();
      else if(busy(was)&&!busy(this.state)||this.state.said!==was.said&&!busy(this.state)){clearTimeout(this.later);this.later=setTimeout(()=>void this.read(),900);}
    }
  }
  talk(){const from=Math.max(0,this.chat.rows.length-60);return {id:this.chat.id,from,rows:this.chat.rows.slice(from)};}
  async read(){
    const id=this.state.chatId;
    if(!id||!this.watching)return;
    const rows=await this.robin.history(id);
    if(!this.watching||id!==this.state.chatId)return;
    this.chat={id,rows:Array.isArray(rows)?rows.map(row=>row.role==='user'?{...row,text:String(row.text||'').replace(/\s*\[(?:Reply in (?:English|my language)\]|Context: |Morning briefing)[\s\S]*$/,'').trim()}:row).filter(row=>row.text):[]};
    this.tell({chat:this.talk()});
  }
  async act(acts){
    let done=false;
    const wc=this.robin.win()?.webContents;
    for(const a of acts){
      if(!a||typeof a!=='object'||!wc)continue;
      if(a.act==='panel')done=/^[a-z]{2,20}$/.test(a.name)&&(this.robin.open(a.name),true);
      else if(a.act==='done'){this.robin.finish();done=true;}
      else if(a.act==='sleep'){this.robin.sleep();done=true;}
      else if(a.act==='stop'){this.robin.stop();done=true;}
      else if(a.act==='seek'&&Number(a.part)>=0&&Number(a.part)<=1)done=await wc.executeJavaScript(`window.robinMusicSeek?.(${Number(a.part)})===true`).catch(()=>false);
      else if(a.act==='order'&&typeof a.text==='string'&&a.text.trim()){this.robin.order(a.text.trim().slice(0,20000));done=true;}
      else if(/^(?:click|value|change|enter)$/.test(a.act)){
        const safe={act:a.act,r:Number(a.r)||0,id:/^[\w-]{1,40}$/.test(a.id||'')?a.id:'',value:typeof a.value==='boolean'?a.value:String(a.value??'').slice(0,20000)};
        done=await inside(wc,`globalThis.robinMirror?.it.act(${JSON.stringify(safe)})`)===true;
      }
    }
    return done;
  }
  // A window on a dark or locked screen is never drawn. Its page then answers no animation frame.
  async check(){
    const base=this.layers.values().next().value;
    if(this.checking||!base||Date.now()-(base.at||0)<3000||Date.now()-(this.checked||0)<5000)return;
    this.checking=true;this.checked=Date.now();
    const drawn=await Promise.race([inside(base.wc,'new Promise(done=>requestAnimationFrame(()=>done(true)))'),new Promise(done=>setTimeout(()=>done(false),2000))]);
    this.checking=false;
    if(drawn===false&&this.watching){if(!base.site)this.robin.stalled?.();base.live=false;}
  }
  // The site that is open in Robin, or Robin's whole window when none is.
  views(){
    const win=this.robin.win();
    if(!win||win.isDestroyed())return [];
    const site=win.contentView.children.filter(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents!==win.webContents&&v.getVisible()).at(-1);
    const [width,height]=win.getContentSize(),wc=site?site.webContents:win.webContents,layer=this.layers.get(wc.id);
    return [{wc,site:!!site,density:this.robin.density?.()||1,x:0,y:0,w:site&&layer?layer.w:site?this.look?.w||width:width,h:site&&layer?layer.h:site?this.look?.h||height:height}];
  }
  sync(){
    if(!this.watching||!this.look)return;
    const views=this.views(),ids=new Set(views.map(v=>v.wc.id));
    for(const [id,layer] of this.layers)if(!ids.has(id)||!layer.live){layer.stop();this.layers.delete(id);}
    for(const v of views){
      const layer=this.layers.get(v.wc.id);
      if(!layer){
        v.wc.setBackgroundThrottling(false);
        const made=new Layer(v,this.wake);this.layers.set(v.wc.id,made);void made.start(this.look,this.size);
      }else{
        if(layer.look&&JSON.stringify(layer.look)!==JSON.stringify(this.look)){layer.look=this.look;void layer.shape();}
        void inside(v.wc,FIELDS).then(fields=>{if(fields&&JSON.stringify(fields)!==JSON.stringify(layer.fields)){layer.fields=fields;this.moved=true;this.wake();}});
      }
    }
    const layout=JSON.stringify(this.views().map(v=>[v.wc.id,v.w,v.h]));
    if(layout!==this.layout){this.layout=layout;this.moved=true;this.wake();}
  }
  // Slower network, smaller pictures. Told by the phone, which knows how long the last one took.
  tune(ms){
    if(!(ms>0))return;
    this.slow=(this.slow??60)*.85+ms*.15;
    if(Date.now()-(this.tuned||0)<5000)return;
    const next=this.slow>260?{part:.55,quality:40}:this.slow>130?{part:.75,quality:50}:this.slow<70?{part:1,quality:66}:this.size;
    if(next.part===this.size.part)return;
    this.size=next;this.tuned=Date.now();
    for(const layer of this.layers.values())void layer.command('Page.stopScreencast').then(()=>layer.start(this.look,next)).catch(()=>{});
  }
  shapeFrom(query){
    const number=(name,least,most)=>Math.max(least,Math.min(most,Math.round(Number(query.get(name))*100)/100||least));
    this.look={w:Math.round(number('w',280,1400)),h:Math.round(number('h',180,1400)),d:number('d',1,3)};
  }
  fresh(have){return [...this.layers.values()].some(l=>l.seq>have)||this.notes.length||this.moved;}
  // Waits for a new picture, a note or a moved layout, at most eight seconds.
  ready(have,req){
    if(this.fresh(have))return Promise.resolve();
    return new Promise(resolve=>{
      const look=()=>{if(this.fresh(have)||!this.watching)done();},done=()=>{clearTimeout(timer);this.waiting.delete(look);req.socket.off('close',done);resolve();};
      const timer=setTimeout(done,8000);this.waiting.add(look);req.socket.once('close',done);
    });
  }
  // One packet: the layout, the notes, and each picture that is newer than the phone has.
  pack(have){
    const views=this.views(),images=[],layers=[];
    let top=have;
    for(const v of views){
      const layer=this.layers.get(v.wc.id),send=layer&&layer.image&&layer.seq>have;
      layers.push({id:v.wc.id,x:v.x,y:v.y,w:v.w,h:v.h,site:v.site,fields:layer?.fields||[],size:send?layer.image.length:0});
      if(send){images.push(layer.image);top=Math.max(top,layer.seq);layer.taken();}
    }
    this.moved=false;
    const head=Buffer.from(JSON.stringify({seq:top,layers,notes:this.notes.splice(0)}));
    const size=Buffer.alloc(4);size.writeUInt32BE(head.length);
    return {top,body:Buffer.concat([size,head,...images])};
  }
  async frame(query,req,res){
    const have=Number(query.get('have'))||0;
    if(!this.watching){res.writeHead(204);return res.end();}
    this.looked=this.seen=Date.now();
    this.shapeFrom(query);this.tune(Number(query.get('ms')));this.sync();
    await this.ready(have,req);
    this.looked=Date.now();
    if(res.destroyed||!this.watching)return res.destroyed||(res.writeHead(204),res.end());
    res.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store'});
    res.end(this.pack(have).body);
  }
  // The same pictures on one open line: each goes out the moment it is ready, with no request and no wait in
  // between. How long the network takes to swallow a picture sets the size of the next ones.
  async frames(query,req,res){
    if(!this.watching){res.writeHead(204);return res.end();}
    this.shapeFrom(query);this.sync();
    res.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store'});res.flushHeaders();
    req.socket.setNoDelay(true);
    let have=0,open=true;
    const viewer={};this.viewers.add(viewer);
    res.on('close',()=>{open=false;this.viewers.delete(viewer);this.wake();});
    while(open&&this.watching){
      this.looked=this.seen=Date.now();
      await this.ready(have,req);
      if(!open||!this.watching)break;
      this.looked=Date.now();
      const {top,body}=this.pack(have);have=top;
      const size=Buffer.alloc(4);size.writeUInt32BE(body.length);
      const sent=performance.now();
      if(!res.write(Buffer.concat([size,body])))await new Promise(done=>{res.once('drain',done);res.once('close',done);});
      if(body.length>20000)this.tune(Math.max(25,(performance.now()-sent)*60000/body.length));
    }
    if(!res.writableEnded)res.end();
  }
  note(text){if(this.watching){this.notes.push(String(text).slice(0,300));this.wake();}}
  at(x,y){
    const v=this.views().reverse().find(v=>x>=v.x&&y>=v.y&&x<v.x+v.w&&y<v.y+v.h),layer=v&&this.layers.get(v.wc.id);
    return layer?.live?{layer,x:x-v.x,y:y-v.y,left:v.x,top:v.y}:null;
  }
  async input(events){
    let answer={};
    for(const e of events){
      if(!this.watching||!e||typeof e!=='object')break;
      const x=Number(e.x),y=Number(e.y),placed=Number.isFinite(x)&&Number.isFinite(y);
      if(placed)this.robin.point(x,y);
      const mouse=(spot,type,more={})=>spot.layer.command('Input.dispatchMouseEvent',{type,x:spot.x,y:spot.y,button:'left',clickCount:1,...more});
      if(e.t==='tap'&&placed){
        const spot=this.at(x,y);if(!spot)continue;
        this.last=spot.layer;
        const pick=e.right?null:await inside(spot.layer.wc,`(${PICK})(${spot.x},${spot.y})`);
        if(pick){answer={pick};continue;}
        const button=e.right?'right':'left',count=e.twice?2:1;
        await mouse(spot,'mouseMoved',{button:'none',clickCount:0});
        await mouse(spot,'mousePressed',{button,clickCount:count,buttons:e.right?2:1});await mouse(spot,'mouseReleased',{button,clickCount:count});
        await new Promise(r=>setTimeout(r,60));
        answer={typing:spot.layer.live&&await inside(spot.layer.wc,EDITABLE)===true};
      }else if(e.t==='wheel'&&placed){
        const spot=this.at(x,y);
        if(spot)await mouse(spot,'mouseWheel',{button:'none',deltaX:Number(e.dx)||0,deltaY:Number(e.dy)||0});
      }else if(e.t==='down'&&placed){
        this.held=this.at(x,y);
        if(this.held){this.last=this.held.layer;await mouse(this.held,'mouseMoved',{button:'none'});await mouse(this.held,'mousePressed',{buttons:1});}
      }else if((e.t==='move'||e.t==='up')&&placed&&this.held){
        const spot={...this.held,x:x-this.held.left,y:y-this.held.top};
        await mouse(spot,e.t==='move'?'mouseMoved':'mouseReleased',{buttons:e.t==='move'?1:0});
        if(e.t==='up')this.held=null;
      }else if(e.t==='pick'&&Number.isInteger(e.index)&&this.last?.live){
        await inside(this.last.wc,`(()=>{const s=globalThis.robinPick;if(!s?.isConnected)return;s.selectedIndex=${e.index};for(const k of ['input','change'])s.dispatchEvent(new Event(k,{bubbles:true}));})()`);
      }else if(e.t==='text'&&typeof e.text==='string'){
        const text=e.text.slice(0,20000),layer=this.last?.live?this.last:null;
        if(layer&&await inside(layer.wc,EDITABLE)===true){if(text)await layer.command('Input.insertText',{text});if(e.enter)await this.key(layer,'Enter');}
        else if(text.trim())this.robin.order(text.trim());
      }else if(e.t==='key'&&KEYS[e.key]){
        const layer=this.last?.live?this.last:this.layers.values().next().value;
        if(layer)await this.key(layer,e.key);
      }else if(e.t==='quiet')this.robin.quiet();
    }
    return answer;
  }
  async key(layer,key){
    const base={key,code:key,windowsVirtualKeyCode:KEYS[key]};
    await layer.command('Input.dispatchKeyEvent',{type:key==='Enter'?'keyDown':'rawKeyDown',...base,...(key==='Enter'?{text:'\r'}:{})});
    await layer.command('Input.dispatchKeyEvent',{type:'keyUp',...base});
  }
}
module.exports={Phone,Pairing,near,hosts,PORT};
