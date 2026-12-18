// Opens Robin on the external screen. On Wayland only the window manager may place a window, so KWin is asked.
const {execFile}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const script=pid=>`const external=workspace.screens.find(s=>!/^(eDP|LVDS|DSI)/.test(s.name));
for(const w of workspace.windowList())if(external&&w.pid===${Number(pid)}&&w.normalWindow&&w.output!==external)workspace.sendClientToScreen(w,external);`;
const bus=(...args)=>new Promise(resolve=>execFile('busctl',['--user','call','org.kde.KWin',...args],{timeout:5000},(error,out)=>resolve(error?null:String(out).trim())));
async function toExternalScreen(pid=process.pid){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'robin-kwin-')),file=path.join(dir,'place.js'),name=path.basename(dir);
  try{
    fs.writeFileSync(file,script(pid));
    const id=/^i (\d+)$/.exec(await bus('/Scripting','org.kde.kwin.Scripting','loadScript','ss',file,name)||'')?.[1];
    if(!id)return false;
    const ran=await bus('/Scripting/Script'+id,'org.kde.kwin.Script','run');
    await new Promise(resolve=>setTimeout(resolve,300));
    await bus('/Scripting','org.kde.kwin.Scripting','unloadScript','s',name);
    return ran!==null;
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={toExternalScreen};
