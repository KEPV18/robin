// Robin on the desktop itself: the board's window has no background, floats above the other programs, and every
// click that is not on Robin or on one of its cards goes to the program underneath. The terminal is its own window.
// `Board view` in the menu gives the full board with its background back.
const fs=require('node:fs'),path=require('node:path');
const {screenCommand}=require('./dive.cjs');

const inside=d=>d.internal===true||/^(?:edp|lvds|dsi)/i.test(String(d.label||''));
// Screen 1 is the laptop, as in Dive, then the others from left to right.
const ordered=list=>[...list].sort((a,b)=>Number(inside(b))-Number(inside(a))||a.bounds.x-b.bounds.x||a.bounds.y-b.bounds.y);
const within=(r,x,y)=>x>=r.x&&x<r.x+r.width&&y>=r.y&&y<r.y+r.height;

// What the page wants to keep visible and clickable, cut to the window. Anything odd is dropped.
function shapeOf(rects,width,height){
  const out=[];
  for(const r of Array.isArray(rects)?rects.slice(0,200):[]){
    if(!Array.isArray(r)||r.length!==4||!r.every(Number.isFinite))continue;
    const x=Math.max(0,Math.floor(r[0])),y=Math.max(0,Math.floor(r[1]));
    const right=Math.min(width,Math.ceil(r[0]+r[2])),bottom=Math.min(height,Math.ceil(r[1]+r[3]));
    if(right>x&&bottom>y)out.push({x,y,width:right-x,height:bottom-y});
  }
  return out;
}

function free({BrowserWindow,screen,win,data,home,icon,visible=()=>win().isVisible()}){
  const file=path.join(data,'desktop-view.json');
  let kept={};
  try{kept=JSON.parse(fs.readFileSync(file,'utf8'))||{};}catch{}
  const keep=patch=>{kept={...kept,...patch};try{fs.writeFileSync(file,JSON.stringify(kept),{mode:0o600});}catch{}};
  let on=kept.board!==true,solid=false,terminal=null,html='',closing=false;
  const displays=()=>ordered(screen.getAllDisplays());
  const here=()=>{
    const all=displays();
    return all.find(d=>d.id===kept.screen)||all.find(d=>!inside(d))||all[0];
  };
  // An empty list hides the window on X11 instead of clearing its shape, so the whole is one rectangle larger than any screen.
  const whole=()=>{try{win().setShape([{x:0,y:0,width:16000,height:16000}]);}catch{}};
  function place(){
    const w=win();
    if(!on||w.isDestroyed())return;
    if(w.isFullScreen())w.setFullScreen(false);
    w.setBounds(here().workArea);
    // A page, the mail or the sky fills the window like any other program, and may be covered like one.
    w.setAlwaysOnTop(!solid,'floating');
  }
  function move(display,point){
    if(!display)return null;
    const from=here();
    keep({screen:display.id});
    place();
    const area=display.workArea,number=displays().findIndex(d=>d.id===display.id)+1;
    return {ok:true,number,already:from.id===display.id,...(point&&{x:point.x-area.x,y:point.y-area.y})};
  }
  function which(target){
    const all=displays(),at=here();
    if(target==='here'){const p=screen.getCursorScreenPoint();return all.find(d=>within(d.bounds,p.x,p.y));}
    if(target==='other')return all.length>1?all[(all.findIndex(d=>d.id===at.id)+1)%all.length]:null;
    if(target==='laptop')return all.find(inside);
    if(target==='external')return all.find(d=>!inside(d));
    return all[Number(target)-1];
  }
  // “Go to screen 2”: done at once, without a model. Null for any other sentence.
  function say(text){
    if(!on)return null;
    const target=screenCommand(text);
    if(target===null)return null;
    const display=which(target);
    if(!display)return {error:`I can only see ${displays().length===1?'one screen':displays().length+' screens'}.`};
    return move(display);
  }
  function paintTerminal(){
    if(!terminal||terminal.isDestroyed())return;
    terminal.webContents.send('terminalLines',html);
  }
  function openTerminal(){
    if(terminal&&!terminal.isDestroyed()){terminal.show();return;}
    const area=here().workArea,b=kept.terminal;
    const seen=b&&displays().some(d=>within(d.bounds,b.x+40,b.y+20));
    terminal=new BrowserWindow({
      ...(seen?b:{x:area.x+24,y:area.y+area.height-484,width:760,height:460}),minWidth:360,minHeight:200,show:false,
      title:'Robin Terminal',backgroundColor:'#131417',icon,autoHideMenuBar:true,
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,'terminal-preload.cjs')},
    });
    const own=terminal,wc=own.webContents;
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    wc.on('will-navigate',e=>e.preventDefault());
    wc.on('did-finish-load',paintTerminal);
    // Beside the program the owner is typing in, never instead of it.
    own.once('ready-to-show',()=>{if(!own.isDestroyed()&&visible())own.showInactive();});
    own.on('close',()=>{const {x,y,width,height}=own.getBounds();keep({terminal:{x,y,width,height},...(!closing&&{terminalOff:true})});});
    own.on('closed',()=>{if(terminal===own)terminal=null;});
    void own.loadURL(home+'terminal.html').catch(()=>{});
  }
  const closeTerminal=()=>{closing=true;try{terminal?.close();}catch{}closing=false;};
  let away=0,last=[];
  const cut=()=>{const w=win();if(w.isDestroyed())return;const [width,height]=w.getContentSize();
    if(away)w.setShape([{x:width-1,y:height-1,width:1,height:1}]);
    else if(!on||solid||last==='all')whole();
    else{const shape=shapeOf(last,width,height);w.setShape(shape.length?shape:[{x:width-1,y:height-1,width:1,height:1}]);}};
  // Robin steps out of the way while it uses the mouse or looks at the screen. It comes back by the function returned.
  async function aside(){
    if(!visible())return ()=>{};
    away++;cut();
    await new Promise(resolve=>setTimeout(resolve,60));
    let done=false;
    return ()=>{if(done)return;done=true;away--;cut();};
  }
  const byName=s=>displays().find(d=>String(d.label||'')===s.name)||displays().find(d=>within(d.bounds,s.x+s.width/2,s.y+s.height/2));
  const actions={
    state:()=>({on,solid,terminal:!!terminal}),
    shape(rects){
      last=rects;cut();
      return true;
    },
    solid(value){if(solid!==!!value){solid=!!value;cut();place();}return true;},
    carry(p){
      if(!on||!Number.isFinite(p?.x)||!Number.isFinite(p?.y))return null;
      const display=displays().find(d=>within(d.bounds,p.x,p.y));
      return display&&display.id!==here().id?move(display,p):null;
    },
    say,
    mode(value){
      on=value!=='board';keep({board:!on});
      const w=win();
      if(on){place();if(kept.terminalOff!==true)openTerminal();}
      else{cut();w.setAlwaysOnTop(false);closeTerminal();w.setFullScreen(true);}
      return actions.state();
    },
    terminal(){if(terminal&&!terminal.isDestroyed()){terminal.close();return false;}keep({terminalOff:false});openTerminal();return true;},
    lines(text){html=String(text||'').slice(0,400000);paintTerminal();return true;},
  };
  return {
    get on(){return on;},place,actions,aside,
    // Moves Robin to a point of a screen Dive knows. The page walks the last part.
    to(s,p={}){
      const d=byName(s);
      if(!d)return {error:'There is no such screen.'};
      const at=Number.isFinite(p.x)&&Number.isFinite(p.y)?{x:s.x+p.x,y:s.y+p.y}:null;
      const r=move(d,at);
      if(at)win().webContents.send('freeWalk',{x:r.x,y:r.y});
      return {ok:true,screen:s.name,number:r.number,already:r.already&&!at};
    },
    go(target){const d=which(/^\d+$/.test(String(target))?Number(target):String(target||'').toLowerCase());return d?move(d):{error:'There is no such screen.'};},
    say:text=>win().webContents.send('freeSay',String(text)),
    shown(){if(on){place();if(kept.terminalOff!==true)openTerminal();}},
    hidden(){closeTerminal();},
  };
}
module.exports={free,shapeOf,ordered};
