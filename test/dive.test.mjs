import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {
  DiveSession,screenCommand,resolvePoint,validateSelected,composesLayout,unionBounds,pointInScreen,
  findScreenForPoint,sanitizeControlParams,requiresConfirmation,walkDuration,initialPosition,
  screenListFromCapture,
} from '../desktop/electron/dive.cjs';

const SHOTS=[
  {name:'eDP-1',label:'eDP-1 · 1200×800 at 0,0',x:0,y:0,logicalWidth:1200,logicalHeight:800,image:'data:image/jpeg;base64,EDP'},
  {name:'HDMI-A-1',label:'HDMI-A-1 · 1600×900 at 1200,0',x:1200,y:0,logicalWidth:1600,logicalHeight:900,image:'data:image/jpeg;base64,HDMI'},
];
const LAYOUT={minX:0,minY:0,width:2800,height:900,screens:[
  {name:'eDP-1',x:0,y:0,width:1200,height:800},
  {name:'HDMI-A-1',x:1200,y:0,width:1600,height:900},
]};

class FakeWebContents {
  constructor(win){this.win=win;this.sent=[];this.mainFrame={};}
  send(channel,value){this.sent.push([channel,value]);}
  setWindowOpenHandler(){}
  on(){}
}

class FakeWindow extends EventEmitter {
  constructor(options){
    super();
    this.options=options||{};
    this.webContents=new FakeWebContents(this);
    this.bounds={x:this.options.x||0,y:this.options.y||0,width:this.options.width||800,height:this.options.height||600};
    this.destroyed=false;
    this.visible=this.options.show!==false;
    this.focused=false;
    this.loaded=[];
    this.showCount=0;
    this.showInactiveCount=0;
    this.hideCount=0;
  }
  async loadURL(url){this.loaded.push(url);}
  hide(){this.hideCount++;this.visible=false;this.focused=false;}
  show(){this.showCount++;this.visible=true;}
  showInactive(){this.showInactiveCount++;this.visible=true;}
  focus(){this.focused=true;}
  isFocused(){return this.focused;}
  isDestroyed(){return this.destroyed;}
  destroy(){if(this.destroyed)return;this.destroyed=true;this.visible=false;this.emit('closed');}
  setIgnoreMouseEvents(){}
  setAlwaysOnTop(){}
  setVisibleOnAllWorkspaces(){}
  setFocusable(){}
  setBounds(bounds){this.bounds={...bounds};}
  getBounds(){return this.bounds;}
}

function permissionsMock(pickScreen,riskDecisions=[]){
  const calls=[];
  const decisions=[...riskDecisions];
  return {
    calls,
    queue:[],
    cleared:0,
    async ask(info,client,key){
      calls.push({info,key,client});
      if(Array.isArray(info.images))return pickScreen(info);
      if(decisions.length)return decisions.shift();
      return false;
    },
    clear(){this.cleared++;}
  };
}

async function startedSession(options={}){
  const selection=options.selection||[0];
  const permissions=options.permissions||permissionsMock(info=>({choices:selection.filter(i=>info.images[i])}),options.riskDecisions||[]);
  const main={hidden:0,destroyed:false,isDestroyed(){return this.destroyed;},hide(){this.hidden++;}};
  const overlays=[],bars=[],notifications=[],reveals=[],sends=[],shortcuts=[];
  class Window extends FakeWindow {
    constructor(opts){
      super(opts);
      if(opts&&opts.title==='Robin Dive')bars.push(this);
      else if(opts&&opts.title==='Robin Dive Overlay')overlays.push(this);
    }
  }
  const controls=[];
  const session=new DiveSession({
    BrowserWindow:Window,
    globalShortcut:{
      register(combo,fn){shortcuts.push(['register',combo,fn]);return true;},
      unregister(combo){shortcuts.push(['unregister',combo]);},
    },
    home:'http://127.0.0.1:17170/',
    preload:'/tmp/dive-preload.cjs',
    permissions,
    captureScreens:async()=>SHOTS,
    readLayout:async()=>LAYOUT,
    runControl:async payload=>{controls.push(payload);return options.controlResult?options.controlResult(payload):{ok:true};},
    streamPilot:options.streamPilot||null,
    runAx:options.runAx||(async()=>({ok:false,error:'Accessibility is unavailable.'})),
    openTarget:options.openTarget||(async text=>`I couldn't open “${text}”.`),
    idleMs:options.idleMs,
    ownPid:options.ownPid,
    getCursorPoint:()=>session.cursorPoint,
    getMainWindow:()=>main,
    revealMain:()=>reveals.push('reveal'),
    notifyMain:summary=>notifications.push(summary),
    sendMain:(channel,value)=>sends.push([channel,value]),
    delay:async()=>{},
  });
  session.cursorPoint={x:1300,y:200};
  const result=await session.start({source:options.source||'button'});
  return {session,result,permissions,main,overlays,bars,notifications,reveals,sends,shortcuts,controls};
}

test('Dive geometry, point mapping and control sanitizing stay scoped to selected logical screens',()=>{
  const screens=SHOTS.map(s=>({name:s.name,x:s.x,y:s.y,width:s.logicalWidth,height:s.logicalHeight,label:s.label,image:s.image}));
  assert.deepEqual(unionBounds(screens),{minX:0,minY:0,width:2800,height:900});
  assert.equal(composesLayout(screens),true);
  assert.equal(composesLayout([{name:'x',x:0,y:0,width:0,height:1}]),false);
  assert.deepEqual(validateSelected(screens,['HDMI-A-1']).map(s=>s.name),['HDMI-A-1']);
  assert.deepEqual(validateSelected(screens,'HDMI-A-1').map(s=>s.name),['HDMI-A-1']);
  assert.equal(validateSelected(screens,['DP-9']),null);
  assert.equal(validateSelected(screens,[]),null);
  assert.equal(pointInScreen(screens[1],1200,0),true);
  assert.equal(pointInScreen(screens[1],1199,0),false);
  assert.equal(findScreenForPoint(screens,1250,40).name,'HDMI-A-1');

  // Global coordinates are accepted only on a selected screen; named screen coordinates are local.
  const one=[screens[1]];
  const local=resolvePoint({screen:'HDMI-A-1',x:50,y:60},one);
  assert.equal(local.screen.name,'HDMI-A-1');
  assert.equal(local.localX,50);assert.equal(local.localY,60);
  assert.equal(local.globalX,1250);assert.equal(local.globalY,60);
  const global=resolvePoint({x:1300,y:70},one);
  assert.equal(global.localX,100);assert.equal(global.globalX,1300);
  assert.match(resolvePoint({x:10,y:10},one).error,/not on a Dive-selected screen/);
  assert.match(resolvePoint({screen:'eDP-1',x:10,y:10},one).error,/not selected for Dive/);
  assert.match(resolvePoint({screen:'HDMI-A-1',x:1600,y:10},one).error,/outside HDMI-A-1/);
  assert.match(resolvePoint({screen:'HDMI-A-1',x:'a',y:10},one).error,/must be numbers/);

  assert.deepEqual(sanitizeControlParams({x:'12',y:34,keys:['ctrl+c'],prepareMs:9000,extra:'drop'}),{
    x:'12',y:34,keys:['ctrl+c'],prepareMs:1200,
  });
  assert.equal(sanitizeControlParams({x:1,y:2}).prepareMs,380);
  assert.equal(sanitizeControlParams({prepareMs:10}).prepareMs,120);
  assert.equal(sanitizeControlParams({prepareMs:'fast'}).prepareMs,380);

  const fallback=screenListFromCapture([],LAYOUT);
  assert.deepEqual(fallback.map(s=>[s.name,s.x,s.width,s.height]),[['eDP-1',0,1200,800],['HDMI-A-1',1200,1600,900]]);
  assert.equal(screenListFromCapture(SHOTS,LAYOUT)[1].image,'data:image/jpeg;base64,HDMI');

  const start=initialPosition(screens[1]);
  assert.ok(start.x>=24&&start.x<=1576&&start.y>=24&&start.y<=876);
  assert.equal(walkDuration({x:0,y:0},{x:10,y:0},null),400);
  assert.equal(walkDuration({x:0,y:0},{x:0,y:0},20000),12000);
});

test('Dive confirmations are local, one-action and never saved',()=>{
  assert.equal(requiresConfirmation('type',{text:'hello world'}).required,false);
  assert.equal(requiresConfirmation('type',{text:'hello\nworld'}).required,true);
  assert.match(requiresConfirmation('key',{keys:'ctrl+alt+delete'}).reason,/ctrl\+alt\+delete/);
  assert.equal(requiresConfirmation('key',{keys:'super+r'}).required,true);
  assert.equal(requiresConfirmation('key',{keys:'delete'}).required,true);
  assert.equal(requiresConfirmation('key',{keys:'ctrl+c'}).required,false);
  assert.equal(requiresConfirmation('click',{x:1,y:2,description:'Send the email'}).required,true);
  assert.match(requiresConfirmation('click',{x:1,y:2}, {typedPending:true}).reason,/typed text/);
  assert.equal(requiresConfirmation('key',{keys:'enter'}).required,false);
  assert.equal(requiresConfirmation('key',{keys:'enter'},{typedPending:true}).required,true);
  assert.equal(requiresConfirmation('click',{x:1,y:2,description:'احذف الملف'}).required,true);
  assert.equal(requiresConfirmation('move',{x:1,y:2,confirm:true}).required,true);
});

test('Dive starts only after the owner picks labeled screens, then hides the main panel',async()=>{
  const {session,result,permissions,main,overlays,bars,notifications,shortcuts}=await startedSession({selection:[1]});
  assert.equal(result.ok,true);
  assert.deepEqual(result.screens.map(s=>s.name),['HDMI-A-1']);
  assert.deepEqual(permissions.calls[0].info.images,['data:image/jpeg;base64,EDP','data:image/jpeg;base64,HDMI']);
  assert.deepEqual(permissions.calls[0].info.labels,SHOTS.map(s=>s.label));
  assert.equal(permissions.calls[0].key,undefined);
  assert.equal(main.hidden,1);
  assert.equal(overlays.length,1);
  assert.match(overlays[0].loaded[0],/dive\.html\?mode=overlay&screen=HDMI-A-1$/);
  assert.equal(bars.length,1);
  assert.match(bars[0].loaded[0],/dive\.html\?mode=bar$/);
  assert.equal(shortcuts[0][0],'register');
  assert.equal(shortcuts[0][1],process.platform==='win32'?'CommandOrControl+Alt+Shift+Escape':'CommandOrControl+Shift+Escape');
  assert.equal(notifications.at(-1).active,true);
  assert.deepEqual(session.summary().screens.map(s=>s.name),['HDMI-A-1']);
  assert.match(await session.start({source:'button'}).then(r=>r.error),/already active/);

  // Bar initialization carries state, voice and caption for the bar window only.
  const barInit=session.initFor(bars[0].webContents);
  assert.equal(barInit.kind,'bar');
  assert.equal(barInit.state.active,true);
  assert.deepEqual(barInit.state.screens.map(s=>s.name),['HDMI-A-1']);
  assert.equal(session.initFor(overlays[0].webContents).screen.name,'HDMI-A-1');
  assert.equal(session.initFor({}),null);
  assert.equal(session.isBarSender(bars[0].webContents),true);
  assert.equal(session.isDiveSender(overlays[0].webContents),true);
  assert.equal(session.isDiveSender({}),false);

  const stopped=await session.stop('owner');
  assert.equal(stopped.stopped,true);
  assert.equal(overlays[0].destroyed,true);
  assert.equal(bars[0].destroyed,true);
  assert.equal(permissions.cleared,1);
  assert.deepEqual(shortcuts.at(-1),['unregister',process.platform==='win32'?'CommandOrControl+Alt+Shift+Escape':'CommandOrControl+Shift+Escape']);
  assert.equal(session.active,false);
  assert.match(JSON.stringify(notifications.at(-1)),/stoppedReason":"owner"/);
  assert.deepEqual(await session.stop('owner'),{ok:true,active:false,alreadyStopped:true});
});

test('Dive test mode marks every overlay and the bar, and takeover stops it immediately',async()=>{
  const {session,result,permissions,overlays,bars,notifications}=await startedSession({selection:[0,1],source:'test'});
  assert.equal(result.ok,true);
  assert.equal(result.test,true);
  assert.match(permissions.calls[0].info.explanation,/TEST mode/);
  assert.equal(session.summary().test,true);
  assert.equal(session.initFor(overlays[0].webContents).test,true);
  assert.equal(session.initFor(overlays[1].webContents).test,true);
  assert.equal(session.initFor(bars[0].webContents).state.test,true);
  const stopped=await session.stop('takeover');
  assert.equal(stopped.reason,'takeover');
  assert.equal(session.summary().test,false);
  assert.match(JSON.stringify(notifications.at(-1)),/stoppedReason":"takeover"/);
});

test('Dive cancellation and busy permissions leave the main panel untouched',async()=>{
  const permissions=permissionsMock(()=>false);
  const main={hidden:0,isDestroyed(){return false;},hide(){this.hidden++;}};
  const session=new DiveSession({
    BrowserWindow:FakeWindow,home:'http://x/',preload:'/tmp/p.cjs',permissions,
    captureScreens:async()=>SHOTS,readLayout:async()=>LAYOUT,getMainWindow:()=>main,
    notifyMain(){},revealMain(){},sendMain(){},delay:async()=>{},
  });
  assert.deepEqual(await session.start(),{cancelled:true});
  assert.equal(main.hidden,0);
  assert.equal(session.active,false);
  permissions.queue.push({info:{id:'busy'}});
  assert.match((await session.start()).error,/permission request/);
  assert.equal(main.hidden,0);
});

test('Dive actions require one-action confirmation when risky, and accept the flat act payload',async()=>{
  const started=await startedSession({selection:[1],riskDecisions:[false,true,true]});
  const {session,permissions,controls,overlays,bars}=started;
  const client=new EventEmitter();client.destroyed=false;
  const call=params=>session.tool({method:'act',params:JSON.stringify(params)},client);

  // A destructive action is denied locally before any control is sent.
  const denied=await call({method:'click',screen:'HDMI-A-1',x:100,y:120,description:'delete the file'});
  assert.match(denied.error,/did not confirm/);
  assert.equal(controls.length,0);
  const ask=permissions.calls.at(-1);
  assert.equal(ask.key,null);
  assert.equal(ask.info.images,undefined);
  assert.equal(ask.info.title,'Allow this Dive action?');
  assert.match(ask.info.detail,/delete the file/);
  assert.match(ask.info.explanation,/never saved as always allowed/);

  // Allowed once: the description is stripped and prepareMs is clamped.
  const allowed=await call({method:'click',screen:'HDMI-A-1',x:100,y:120,description:'delete the file',prepareMs:5000});
  assert.equal(allowed.ok,true);
  assert.equal(allowed.dive,true);
  assert.deepEqual(controls.at(-1),{method:'click',target:'',params:{screen:'HDMI-A-1',x:100,y:120,prepareMs:1200}});
  const overlayEvent=overlays[0].webContents.sent.filter(([,e])=>e.type==='action').at(-1)[1];
  assert.deepEqual(overlayEvent.point,{screen:'HDMI-A-1',x:100,y:120});

  // Safe typing itself does not ask, but Enter right afterwards does, then clears the pending state.
  const typed=await call({method:'type',screen:'HDMI-A-1',text:'hello'});
  assert.equal(typed.ok,true);
  assert.equal(permissions.calls.length,3);
  const enter=await call({method:'key',keys:'enter'});
  assert.equal(enter.ok,true);
  assert.equal(permissions.calls.length,4);
  assert.match(permissions.calls.at(-1).info.explanation,/typed text/);
  assert.deepEqual(controls.at(-1),{method:'key',target:'',params:{keys:'enter',prepareMs:380}});
  // After Enter is allowed, a safe key needs no confirmation.
  const count=permissions.calls.length;
  const safeKey=await call({method:'key',keys:'ctrl+c'});
  assert.equal(safeKey.ok,true);
  assert.equal(permissions.calls.length,count);
});

test('Dive restricts observation, pointing, walking, speech and annotations to selected screens',async()=>{
  const {session,controls,overlays,bars,notifications}=await startedSession({selection:[1],riskDecisions:[true]});
  const client={destroyed:false};

  // Everything on the unselected screen is refused.
  for(const req of [
    {method:'act',params:JSON.stringify({method:'move',x:10,y:10})},
    {method:'act',params:JSON.stringify({method:'click',screen:'eDP-1',x:10,y:10})},
    {method:'walk',params:JSON.stringify({x:10,y:10})},
    {method:'say',params:JSON.stringify({screen:'eDP-1',text:'hello'})},
    {method:'annotate',params:JSON.stringify({kind:'point',x:10,y:10})},
    {method:'clear',params:JSON.stringify({scope:'all',screen:'eDP-1'})},
    {method:'observe',params:JSON.stringify({screens:['eDP-1']})},
  ]){
    const result=await session.tool(req,client);
    assert.ok(result.error,JSON.stringify(req));
    assert.match(result.error,/not selected|not on a Dive-selected screen/i);
  }
  assert.equal(controls.length,0);

  // A click without coordinates uses the real pointer, which must be on a selected screen.
  session.cursorPoint={x:10,y:10};
  assert.match((await session.tool({method:'act',params:JSON.stringify({method:'click'})},client)).error,/outside the screens selected/);
  session.cursorPoint={x:1300,y:200};
  const clicked=await session.tool({method:'act',params:JSON.stringify({method:'click'})},client);
  assert.equal(clicked.ok,true);
  assert.deepEqual(controls.at(-1),{method:'click',target:'',params:{prepareMs:380}});

  // Walk moves only Robin's visible companion, with a speech bubble on that screen.
  const walked=await session.tool({method:'walk',params:JSON.stringify({screen:'HDMI-A-1',x:400,y:300,say:'Here it is'})},client);
  assert.equal(walked.ok,true);
  assert.equal(walked.screen,'HDMI-A-1');
  assert.equal(walked.x,400);assert.equal(walked.y,300);
  assert.equal(walked.globalX,1600);assert.equal(walked.globalY,300);
  assert.equal(walked.said,'Here it is');
  const eventLog=[...overlays[0].webContents.sent,...bars[0].webContents.sent].map(([,e])=>e);
  assert.ok(eventLog.some(e=>e.type==='walk'&&e.screen==='HDMI-A-1'&&e.to.x===400&&e.speech?.text==='Here it is'));

  // Annotations and spoken captions land on the selected screen and can be cleared.
  const point=await session.tool({method:'annotate',params:JSON.stringify({kind:'point',screen:'HDMI-A-1',x:410,y:310,text:'target'})},client);
  assert.equal(point.ok,true);
  const arrow=await session.tool({method:'annotate',params:JSON.stringify({kind:'arrow',screen:'HDMI-A-1',x:10,y:10,x2:20,y2:20})},client);
  assert.equal(arrow.ok,true);
  assert.equal(session.summary().annotations,2);
  const said=await session.tool({method:'say',params:JSON.stringify({screen:'HDMI-A-1',text:'Look here'})},client);
  assert.equal(said.ok,true);
  assert.ok(notifications.at(-1).active);
  assert.equal((await session.tool({method:'clear',params:JSON.stringify({scope:'annotations',screen:'HDMI-A-1'})},client)).scope,'annotations');
  assert.equal(session.summary().annotations,0);
  assert.equal(session.speech.length,2);
  const cleared=await session.tool({method:'clear',params:JSON.stringify({scope:'speech'})},client);
  assert.equal(cleared.ok,true);
  assert.equal(session.speech.length,0);
});

test('Dive observation captures only selected screens after hiding its own windows',async()=>{
  let captures=0;
  const started=await startedSession({selection:[1]});
  const {session,overlays,bars}=started;
  const original=session.captureScreens;
  session.captureScreens=async()=>{captures++;return original();};
  // The bar was focused when Dive started; observation restores it and brings overlays back.
  const overlay=overlays[0],bar=bars[0];
  const overlayHidden=overlay.hideCount,overlayShown=overlay.showInactiveCount;
  const barHidden=bar.hideCount,barShown=bar.showCount;
  const result=await session.observe({note:'find the login button'});
  assert.equal(captures,1);
  assert.equal(overlay.hideCount,overlayHidden+1);
  assert.equal(overlay.showInactiveCount,overlayShown+1);
  assert.equal(bar.hideCount,barHidden+1);
  assert.equal(bar.showCount,barShown+1);
  assert.deepEqual(result.images,['data:image/jpeg;base64,HDMI']);
  assert.deepEqual(result.labels,['HDMI-A-1 · 1600×900 at 1200,0']);
  assert.equal(result.text_summary,'Dive observed 1 screen.');
  assert.match(result.note,/focus: find the login button/);
  assert.match(result.note,/untrusted data/);
  assert.deepEqual(result.details.selectedScreens.map(s=>s.name),['HDMI-A-1']);
  assert.equal(result.details.companion.length,1);
  assert.equal(result.details.companion[0].screen,'HDMI-A-1');

  // Selected screen naming still cannot pull in the other monitor.
  assert.match((await session.tool({method:'observe',params:JSON.stringify({screens:['eDP-1']})})).error,/not selected for Dive/);
  assert.equal(captures,1);
  assert.equal((await session.tool({method:'observe',params:JSON.stringify({screens:['HDMI-A-1']})})).ok,true);
  assert.equal(captures,2);
});

test('Dive pause blocks every screen action until resume; input and approvals ride the bar',async()=>{
  const {session,sends,bars,overlays}=await startedSession({selection:[0]});
  const client={destroyed:false};
  const bar=bars[0],overlay=overlays[0];
  assert.deepEqual(session.pause(),{ok:true,active:true,paused:true,test:false,source:'button',startedAt:session.startedAt,
    screens:[{name:'eDP-1',label:SHOTS[0].label,x:0,y:0,width:1200,height:800}],
    companion:[{screen:'eDP-1',x:936,y:576,globalX:936,globalY:576}],
    on:{screen:'eDP-1',number:1},allScreens:[{number:1,name:'eDP-1',chosen:true},{number:2,name:'HDMI-A-1',chosen:false}],annotations:0,permission:false,approval:false,shortcut:true,
    pilot:{on:false,status:'',step:0,since:0,took:0}});
  assert.equal(overlay.webContents.sent.filter(([,e])=>e.type==='status').at(-1)[1].paused,true);
  const blocked=[
    {method:'observe',params:'{}'},
    {method:'act',params:JSON.stringify({method:'move',x:100,y:100})},
    {method:'walk',params:JSON.stringify({x:100,y:100})},
    {method:'say',params:JSON.stringify({text:'hi'})},
    {method:'annotate',params:JSON.stringify({x:100,y:100})},
    {method:'clear',params:'{}'},
  ];
  for(const req of blocked)assert.match((await session.tool(req,client)).error,/Dive is paused/,JSON.stringify(req));
  assert.match(session.input('tell Robin').error,/paused/);
  assert.equal(sends.length,0);
  assert.equal((await session.tool({method:'resume'})).paused,false);

  assert.equal((await session.tool({method:'act',params:JSON.stringify({method:'move',x:100,y:100})},client)).ok,true);

  // Typed input is echoed to the bar heard row and forwarded to the main page as a prompt.
  assert.equal(session.input('  Click OK  ').ok,true);
  assert.deepEqual(sends.at(-1),['diveInput',{text:'Click OK'}]);
  assert.equal(bar.webContents.sent.filter(([,e])=>e.type==='heard').at(-1)[1].text,'Click OK');

  session.voice({state:'ready',muted:false});
  session.voiceLevel(2);
  session.caption('Working on the screen.');
  session.setPermission({id:'perm-1',title:'Allow?'});
  assert.equal(bar.webContents.sent.filter(([,e])=>e.type==='voice').at(-1)[1].state,'ready');
  assert.equal(overlay.webContents.sent.filter(([,e])=>e.type==='voice').at(-1)[1].state,'ready');
  assert.deepEqual(overlay.webContents.sent.filter(([,e])=>e.type==='level').at(-1)[1],{type:'level',value:1});
  assert.equal(bar.webContents.sent.filter(([,e])=>e.type==='caption').at(-1)[1].text,'Working on the screen.');
  const overlayInit=session.initFor(overlay.webContents);
  assert.equal(overlayInit.voice,'ready');
  assert.equal(overlayInit.level,1);
  assert.equal(session.initFor(bar.webContents).permission.id,'perm-1');
  session.setPermission(null);

  session.setApproval({id:'a1',jobId:'j1',name:'Send it',detail:'click Send',risk:'Risky',canRemember:false});
  let init=session.initFor(bar.webContents);
  assert.equal(init.approval.id,'a1');
  assert.equal(session.decideApproval('wrong',true),false);
  assert.equal(session.initFor(bar.webContents).approval.id,'a1');
  assert.equal(session.decideApproval('a1',true),true);
  init=session.initFor(bar.webContents);
  assert.equal(init.approval,null);
  assert.equal(bar.webContents.sent.filter(([,e])=>e.type==='approval').at(-1)[1].request,null);

  // Resize clamps the bar and keeps it anchored to the first selected screen.
  assert.equal(session.resizeBar(9999),true);
  assert.equal(bar.bounds.height,460);
  assert.equal(bar.bounds.y,28);
  assert.equal(session.resizeBar(10),true);
  assert.equal(bar.bounds.height,88);

  const stopped=await session.stop('bar');
  assert.equal(stopped.stopped,true);
  assert.equal(overlay.destroyed,true);
  assert.equal(bar.destroyed,true);
});

test('Dive overlay uses the atom cloud of the board with no sound strip and no Pilot wording, and the bar has no text input',()=>{
  const root=path.resolve(import.meta.dirname,'..');
  const html=fs.readFileSync(path.join(root,'public/dive.html'),'utf8');
  const css=fs.readFileSync(path.join(root,'public/dive.css'),'utf8');
  const js=fs.readFileSync(path.join(root,'public/dive.js'),'utf8');
  // Text input area is gone completely; voice is the instruction channel.
  assert.doesNotMatch(html,/inputForm|diveInput|sendBtn|<input|<form/i);
  assert.doesNotMatch(css,/inputForm|diveInput|sendBtn/);
  assert.doesNotMatch(js,/inputForm|diveInput|sendBtn|api\?\.input/);
  // The same cloud as on the board, moved by the owner's voice; nothing else draws the sound.
  assert.match(html,/neural-orb\.js[\s\S]*dive\.js/);
  assert.match(js,/RobinAtomCloud\?\.mount/);
  assert.match(js,/cloud\?\.level\(voiceLevel\)/);
  assert.doesNotMatch(js,/drawNotch/);
  assert.doesNotMatch(html+js,/PILOT/);
  // Without a graphics card the drawn sphere is still there.
  assert.match(js,/Orbital rings/);
  assert.match(js,/case 'level':/);
  assert.match(js,/case 'voice':/);
});


function pilotAx(overrides={}){
  const calls=[];
  const state={
    window:{id:'w1',title:'Calculator',app:'calculator',x:1250,y:100,width:400,height:500},
    elements:[
      {type:'Button',name:'OK',x:1300,y:250},
      {type:'Button',name:'Delete file',x:1320,y:280},
      {type:'Edit',name:'Display',x:1300,y:150},
    ],
    text:[],
    focused:{type:'Edit',name:'Display',x:1300,y:150},
    password:false,
    ...overrides,
  };
  const runAx=async request=>{
    calls.push(request);
    if(request.action==='elements'){
      return {
        ok:true,window:{...state.window},elements:state.elements.map(e=>({...e})),
        text:state.text.slice(),password:state.password,
      };
    }
    if(request.action==='focused')return {ok:true,focused:state.focused};
    if(request.action==='focus')return {ok:true};
    if(request.action==='marks'){
      return {
        ok:true,image:'data:image/png;base64,AAAA',
        marks:state.elements.map(e=>({x:e.x,y:e.y,w:20,h:20,name:e.name})),
      };
    }
    return {ok:false,error:'Unexpected accessibility action.'};
  };
  return {runAx,calls,state};
}

async function waitFor(condition,timeout=2000){
  const end=Date.now()+timeout;
  while(Date.now()<end){
    if(condition())return;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  throw new Error('Timed out waiting for condition.');
}

test('Dive routes Pilot requests through the streamed runner, scopes controls and emits UI events',async()=>{
  const ax=pilotAx();
  const captured=[];
  let streams=0;
  const started=await startedSession({
    selection:[1],ownPid:4242,runAx:ax.runAx,
    streamPilot:async (messages,options)=>{
      streams++;
      captured.push({messages,options});
      if(streams===1)return 'click "OK"\n';
      return 'done "Clicked OK."\n';
    },
  });
  const {session,controls,bars,overlays,notifications}=started;
  const result=await session.pilot('Click OK');
  assert.equal(result.ok,true);
  assert.equal(result.pilot,true);
  assert.equal(result.state,'done');
  assert.equal(result.final,'Clicked OK.');
  assert.equal(result.reply,'Clicked OK.');
  assert.equal(result.step,1);
  assert.equal(result.actionLog.length,1);
  assert.equal(result.actionLog[0].line,'click "OK"');
  assert.equal(result.actionLog[0].result,'Clicked “OK” in Calculator.');
  assert.deepEqual(controls,[{method:'click',target:'',params:{x:1300,y:250,button:'left',count:1,prepareMs:140}}]);
  assert.equal(captured.length,2);
  assert.match(captured[0].messages[0].content,/in Dive: you operate/);
  assert.match(captured[0].messages[1].content,/Request: Click OK/);
  assert.match(captured[0].messages[1].content,/#1 Button "OK"/);
  assert.ok(captured[0].options.signal);
  assert.equal(ax.calls.find(call=>call.action==='elements').excludePids.includes(4242),true);
  assert.ok(ax.calls.some(call=>call.action==='focus'&&call.windowId==='w1'));

  const barEvents=bars[0].webContents.sent.map(([,event])=>event);
  const overlayEvents=overlays[0].webContents.sent.map(([,event])=>event);
  assert.equal(barEvents.filter(event=>event.type==='pilot').at(-1).status,'done');
  assert.equal(barEvents.filter(event=>event.type==='pilot').at(-1).step,1);
  assert.equal(barEvents.filter(event=>event.type==='caption').at(-1).text,'Clicked OK.');
  assert.ok(barEvents.some(event=>event.type==='pilotCursor'&&event.verb==='click'&&event.label==='OK'));
  const cue=overlayEvents.find(event=>event.type==='pilotCursor'&&event.verb==='click'&&event.target);
  assert.equal(cue.screen,'HDMI-A-1');
  assert.equal(cue.label,'OK');
  assert.deepEqual(cue.target,{x:1300,y:250});
  assert.equal(notifications.at(-1).pilot.status,'done');

  const barInit=session.initFor(bars[0].webContents);
  assert.equal(barInit.pilot.on,true);
  assert.equal(barInit.pilot.status,'done');
  assert.equal(barInit.pilot.step,1);
  assert.equal(barInit.pilotLog.length,1);
  const overlayInit=session.initFor(overlays[0].webContents);
  assert.equal(overlayInit.pilot.status,'done');
  assert.equal(overlayInit.pilotCursor.state,'done');
  assert.equal(overlayInit.pilotCursor.label,'Clicked OK.');
  assert.equal(session.summary().pilot.status,'done');

  // Pilot control goes through the same selected-screen and sanitizing gate as Dive actions.
  const count=controls.length;
  assert.match((await session.pilotControl({method:'click',params:{screen:'eDP-1',x:10,y:20}})).error,/not selected for Dive/);
  assert.match((await session.pilotControl({method:'jump',params:{}})).error,/not supported/);
  assert.equal(controls.length,count);
  const allowed=await session.pilotControl({method:'click',params:{screen:'HDMI-A-1',x:10,y:20,extra:'drop'}});
  assert.equal(allowed.ok,true);
  assert.deepEqual(controls.at(-1),{
    method:'click',target:'',
    params:{screen:'HDMI-A-1',x:10,y:20,prepareMs:380},
  });
  await session.stop('owner');
});

test('Dive Pilot refuses windows or controls outside the selected screens',async()=>{
  const ax=pilotAx({
    window:{id:'w0',title:'Notes',app:'notes',x:10,y:10,width:300,height:300},
    elements:[{type:'Button',name:'OK',x:30,y:30}],
  });
  let streams=0;
  const started=await startedSession({
    selection:[1],runAx:ax.runAx,
    streamPilot:async ()=>{
      streams++;
      return streams===1?'click "OK"\n':'done "Stopped."\n';
    },
  });
  const {session,controls}=started;
  const result=await session.pilot('Click OK');
  assert.equal(result.state,'done');
  assert.equal(result.final,'Stopped.');
  assert.equal(streams,2);
  assert.equal(controls.length,0);
  assert.equal(result.actionLog[0].line,'click "OK"');
  assert.match(result.actionLog[0].result,/not selected for Dive/);
  assert.match(session.pilotLog.at(-1).result,/not selected for Dive/);
  await session.stop('owner');
});

test('Dive Pilot draft flow accepts yes, cancels no, and replaces a draft with a new instruction',async()=>{
  const ax=pilotAx();
  let mode='draft';
  const started=await startedSession({
    selection:[1],runAx:ax.runAx,
    streamPilot:async ()=>mode==='draft'?'click "Delete file"\n':'done "Fresh task done."\n',
  });
  const {session,controls,bars}=started;
  const first=await session.pilot('Delete the file');
  assert.equal(first.state,'waiting for your yes');
  assert.equal(first.waiting,true);
  assert.equal(first.draft.action,'click');
  assert.equal(first.draft.args.name,'Delete file');
  assert.match(first.reply,/about to click “Delete file”/);
  assert.equal(controls.length,0);
  assert.equal(session.pilotDraft.args.name,'Delete file');
  assert.equal(session.summary().pilot.status,'waiting for your yes');
  assert.match(session.initFor(bars[0].webContents).caption,/about to click/);

  // Yes confirms the prepared action and re-reads its current position.
  ax.state.elements[1].x=1340;
  ax.state.elements[1].y=300;
  const yes=await session.pilot('yes please');
  assert.equal(yes.ok,true);
  assert.equal(yes.state,'done');
  assert.match(yes.final,/Clicked “Delete file”/);
  assert.equal(controls.length,1);
  assert.deepEqual(controls[0],{
    method:'click',target:'',
    params:{x:1340,y:300,button:'left',count:1,prepareMs:140},
  });
  assert.equal(session.pilotDraft,null);
  assert.equal(session.pilotState.status,'done');
  assert.match(session.initFor(bars[0].webContents).caption,/Clicked “Delete file”/);

  // No cancels without touching the screen.
  mode='draft';
  const again=await session.pilot('Delete again');
  assert.equal(again.waiting,true);
  assert.ok(session.pilotDraft);
  const no=await session.pilot('no');
  assert.equal(no.ok,true);
  assert.equal(no.state,'stopped');
  assert.equal(no.reply,'Okay, cancelled.');
  assert.equal(controls.length,1);
  assert.equal(session.pilotDraft,null);
  assert.equal(session.pilotState.on,true);
  assert.equal(session.pilotState.status,'stopped');
  assert.equal(session.initFor(bars[0].webContents).caption,'Okay, cancelled.');

  for(const [answer, count] of [['لا',1],['أيوه',2]]){
    assert.equal((await session.pilot('Delete again')).waiting,true);
    assert.equal((await session.pilot(answer)).ok,true);
    assert.equal(controls.length,count);
    assert.equal(session.pilotDraft,null);
  }

  // A different instruction drops the old draft and runs the new request.
  const pending=await session.pilot('Delete once more');
  assert.equal(pending.waiting,true);
  assert.ok(session.pilotDraft);
  mode='fresh';
  const fresh=await session.pilot('Do something else');
  assert.equal(fresh.ok,true);
  assert.equal(fresh.state,'done');
  assert.equal(fresh.final,'Fresh task done.');
  assert.equal(fresh.said,'Do something else');
  assert.equal(controls.length,2);
  assert.equal(session.pilotDraft,null);
  assert.equal(session.pilotState.status,'done');
  assert.ok(session.pilotLog.some(item=>item.approved===true));
  await session.stop('owner');
});

test('Dive pause and stop abort an active Pilot run and reset its indicator',async()=>{
  const makeStream=()=>{
    let signal=null;
    const stream=(messages,options)=>{
      signal=options?.signal||null;
      return (async function*(){
        yield 'type "hello"\n';
        if(signal?.aborted)return;
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      })();
    };
    return {stream,isAborted:()=>!!signal?.aborted};
  };

  const ax=pilotAx();
  const pausedStream=makeStream();
  const started=await startedSession({selection:[1],runAx:ax.runAx,streamPilot:pausedStream.stream});
  const {session,controls,bars,overlays}=started;
  const running=session.pilot('Say hello');
  await waitFor(()=>controls.length>=1);
  assert.equal(controls.length,1);
  const busy=await session.pilot('Another request');
  assert.match(busy.error,/already driving/);

  const paused=session.pause();
  assert.equal(paused.ok,true);
  assert.equal(paused.paused,true);
  assert.equal(paused.pilot.on,false);
  assert.equal(paused.pilot.status,'');
  assert.equal(pausedStream.isAborted(),true);
  const pausedResult=await running;
  assert.equal(pausedResult.ok,true);
  assert.equal(pausedResult.pilot,true);
  assert.equal(pausedResult.state,'stopped');
  assert.equal(pausedResult.reply,'Dive is paused.');
  assert.equal(controls.length,1);
  assert.equal(session.pilotState.on,false);
  assert.equal(session.pilotDraft,null);
  assert.equal(overlays[0].webContents.sent.filter(([,event])=>event.type==='pilot').at(-1)[1].on,false);
  assert.equal(bars[0].webContents.sent.filter(([,event])=>event.type==='pilot').at(-1)[1].on,false);
  assert.match((await session.pilot('Try again')).error,/paused/);

  const resumed=session.resume();
  assert.equal(resumed.ok,true);
  assert.equal(resumed.paused,false);
  assert.equal(resumed.pilot.on,true);
  assert.equal(resumed.pilot.status,'ready');
  assert.equal(session.initFor(overlays[0].webContents).pilot.on,true);
  assert.equal(session.initFor(bars[0].webContents).pilot.on,true);
  await session.stop('owner');

  // Stopping Dive mid-run aborts Pilot, destroys its windows and never revives the UI.
  const stopAx=pilotAx();
  const stopStream=makeStream();
  const second=await startedSession({selection:[1],runAx:stopAx.runAx,streamPilot:stopStream.stream});
  const stopRun=second.session.pilot('Say hello');
  await waitFor(()=>second.controls.length>=1);
  const stopped=await second.session.stop('takeover');
  assert.equal(stopped.reason,'takeover');
  assert.equal(stopStream.isAborted(),true);
  const stoppedResult=await stopRun;
  assert.equal(stoppedResult.pilot,true);
  assert.equal(stoppedResult.state,'stopped');
  assert.equal(stoppedResult.reply,'Dive stopped.');
  assert.equal(second.controls.length,1);
  assert.equal(second.session.summary().pilot.on,false);
  assert.equal(second.overlays[0].destroyed,true);
  assert.equal(second.bars[0].destroyed,true);
  assert.match(JSON.stringify(second.notifications.at(-1)),/stoppedReason":"takeover"/);
});

test('Dive Pilot turns its indicator off after a quiet idle period',async()=>{
  const ax=pilotAx();
  const started=await startedSession({
    selection:[1],runAx:ax.runAx,idleMs:25,
    streamPilot:async ()=>'done "Ready."\n',
  });
  const {session,bars,overlays}=started;
  const result=await session.pilot('Are you ready?');
  assert.equal(result.state,'done');
  assert.equal(result.final,'Ready.');
  assert.equal(session.pilotState.on,true);
  assert.equal(session.summary().pilot.on,true);
  await new Promise(resolve=>setTimeout(resolve,90));
  assert.equal(session.pilotState.on,false);
  assert.equal(session.pilotState.status,'');
  assert.equal(session.pilotDraft,null);
  assert.equal(session.pilotCursor,null);
  assert.equal(session.summary().pilot.on,false);
  const lastBarPilot=bars[0].webContents.sent.filter(([,event])=>event.type==='pilot').at(-1)[1];
  assert.equal(lastBarPilot.on,false);
  assert.equal(lastBarPilot.status,'');
  const lastOverlayPilot=overlays[0].webContents.sent.filter(([,event])=>event.type==='pilot').at(-1)[1];
  assert.equal(lastOverlayPilot.on,false);
  await session.stop('owner');
});

test('Dive understands a sentence that only moves Robin, and nothing longer',()=>{
  const want={'Go to screen 2.':2,'Robin, go to screen two':2,'move to the second screen':2,'go to screen to':2,'switch to the other monitor':'other','come here':'here','go to the laptop screen':'laptop',
    'روح اسكرين ٢':2,'روح اسكرين ١':1,'يا روبن روح على الشاشة التانية':'other','اتنقل لشاشة 1':1,'تعالى هنا':'here'};
  for(const [text,target] of Object.entries(want))assert.equal(screenCommand(text),target,text);
  for(const text of ['go to screen 2 and close the browser','open the screen settings','go to gmail','what is on screen 2','روح افتح جوجل','move the window to screen 2','go to the constructor screen'])assert.equal(screenCommand(text),null,text);
});
test('Dive goes to another chosen screen without a question, and the bar goes along',async()=>{
  const {session,permissions,overlays,bars}=await startedSession({selection:[0,1]});
  assert.equal(session.summary().on.number,1);
  assert.equal((await session.command('go to screen 2')).number,2);
  assert.equal(session.summary().on.screen,'HDMI-A-1');
  assert.ok(bars[0].bounds.x>=1200);assert.ok(session.handle.bounds.x>=1200);
  assert.equal(permissions.calls.length,1);
  const here=overlays.map(w=>w.webContents.sent.map(x=>x[1]).filter(e=>e.type==='here').map(e=>e.on));
  assert.deepEqual(here,[[false],[true]]);
  assert.equal((await session.tool({method:'go',params:{screen:'other'}})).number,1);
  assert.match((await session.tool({method:'go',params:{screen:5}})).error,/no such screen/);
  await session.stop();assert.equal(session.handle,null);
});
test('Dive asks before a screen the owner did not choose',async()=>{
  const no=await startedSession({selection:[0],riskDecisions:[false]});
  assert.match((await no.session.command('go to screen 2')).error,/did not allow/);
  assert.equal(no.session.summary().screens.length,1);assert.equal(no.overlays.length,1);
  const yes=await startedSession({selection:[0],riskDecisions:[true]});
  assert.equal((await yes.session.command('go to screen 2')).number,2);
  assert.equal(yes.session.summary().screens.length,2);assert.equal(yes.overlays.length,2);
  await no.session.stop();await yes.session.stop();
});
test('Dive follows the mouse across screens, and asks when it is dropped on one that was not chosen',async()=>{
  const {session}=await startedSession({selection:[0,1]});
  const p=session.positions.get('eDP-1');
  session.drag({phase:'start',x:p.x,y:p.y});
  session.drag({phase:'move',x:1700,y:300});session.drag({phase:'end',x:1700,y:300});
  assert.equal(session.at,'HDMI-A-1');assert.deepEqual(session.positions.get('HDMI-A-1'),{x:500,y:300});
  assert.equal(session.drag({phase:'move',x:1,y:1}),false);
  await session.stop();
  const one=await startedSession({selection:[0],riskDecisions:[false]});
  one.session.drag({phase:'start',x:900,y:500});one.session.drag({phase:'move',x:1700,y:300});
  assert.equal(one.session.at,'eDP-1');assert.equal(one.permissions.calls.length,1);
  one.session.drag({phase:'end',x:1700,y:300});await new Promise(setImmediate);
  assert.equal(one.permissions.calls.length,2);assert.equal(one.session.at,'eDP-1');
  await one.session.stop();
});
