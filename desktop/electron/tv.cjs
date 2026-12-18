// The owner's Sharp Android TV, over the home network. Only the fixed commands below, never a free shell.
// Key names and the reconnect steps come from the owner's android-tv-setup scripts.
const {execFile}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const KEYS={home:'HOME',back:'BACK',up:'DPAD_UP',down:'DPAD_DOWN',left:'DPAD_LEFT',right:'DPAD_RIGHT',ok:'DPAD_CENTER',select:'DPAD_CENTER',play:'MEDIA_PLAY',pause:'MEDIA_PAUSE',
  'play pause':'MEDIA_PLAY_PAUSE',stop:'MEDIA_STOP',next:'MEDIA_NEXT',previous:'MEDIA_PREVIOUS',rewind:'MEDIA_REWIND',forward:'MEDIA_FAST_FORWARD','volume up':'VOLUME_UP','volume down':'VOLUME_DOWN',mute:'VOLUME_MUTE',
  off:'SLEEP',on:'WAKEUP'};
const APPS={youtube:'com.google.android.youtube.tv','youtube music':'com.google.android.youtube.tvmusic',netflix:'com.netflix.ninja',plex:'com.plexapp.android',telegram:'com.hometv.tvgram',
  'top cinema':'com.hometv.topcinema','prime video':'com.amazon.amazonvideo.livingroom','live tv':'com.smartdevice.livetv'};
const word=value=>String(value||'').toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim();
function television({data,run,neighbours}){
  const file=path.join(data,'tv.json');
  const adb=[path.join(os.homedir(),'.local/bin/adb'),path.join(os.homedir(),'tools/platform-tools/adb')].find(p=>fs.existsSync(p))||'adb';
  run||=(args,timeout=9000)=>new Promise(resolve=>execFile(adb,args,{timeout,maxBuffer:1<<20},(error,out,err)=>resolve({ok:!error,text:String(out||'')+String(err||'')})));
  neighbours||=()=>new Promise(resolve=>execFile('ip',['-4','neigh'],{timeout:3000},(error,out)=>resolve([...String(out||'').matchAll(/^(\d+\.\d+\.\d+\.\d+) .*(?:REACHABLE|STALE|DELAY)/gm)].map(m=>m[1]))));
  let saved='192.168.1.7:5555';
  try{const host=JSON.parse(fs.readFileSync(file,'utf8')).host;if(/^\d+\.\d+\.\d+\.\d+:\d+$/.test(host))saved=host;}catch{}
  async function isTV(host){
    if(/connected to/i.test((await run(['connect',host],5000)).text)){
      const model=(await run(['-s',host,'shell','getprop ro.product.model; getprop ro.product.device'])).text;
      // A phone on the same network must never be driven as the television.
      if(/sharp|SW4H/i.test(model))return true;
    }
    await run(['disconnect',host]);
    return false;
  }
  async function connect(){
    // This television drops the link every few minutes.
    for(let i=0;i<2;i++)if(await isTV(saved))return saved;
    for(const ip of (await neighbours()).slice(0,12)){
      const host=ip+':5555';
      if(host!==saved&&await isTV(host)){
        saved=host;
        fs.writeFileSync(file,JSON.stringify({host}),{mode:0o600});
        return host;
      }
    }
    return null;
  }
  const shell=async(host,command)=>run(['-s',host,'shell',command]);
  return async({method,target,params})=>{
    const name=word(target);
    let presses=[],app,query='',volume;
    if(method==='key'){
      presses=String(target||'').split(',').map(word).map(k=>KEYS[k]);
      if(!presses.length||presses.length>15||presses.some(k=>!k))return {error:'Unknown key. Use: '+Object.keys(KEYS).join(', ')+'. Several may be separated by commas.'};
    }else if(method==='app'){
      app=APPS[name];
      if(!app)return {error:'Unknown app. Use: '+Object.keys(APPS).join(', ')};
    }else if(method==='youtube'){
      query=String(target||'').trim();
      if(!query||query.length>150)return {error:'Put the video link or the search words in target.'};
    }else if(method==='volume'){
      volume=Number(target);
      if(!/^\d{1,3}$/.test(String(target).trim())||volume>100)return {error:'Volume is a number from 0 to 100.'};
    }else if(method!=='status')return {error:'Use method status, key, app, youtube or volume.'};
    const host=await connect();
    if(!host)return {error:'The TV does not answer. It leaves the network in standby: turn it on with its remote, then try again.'};
    if(method==='status'){
      const text=(await shell(host,'dumpsys power | grep -m1 mWakefulness=; dumpsys activity activities | grep -m1 -E "topResumedActivity|mResumedActivity"; cmd media_session volume --stream 3 --get')).text;
      const top=text.match(/ ([\w.]+)\/[\w.$]+/)?.[1]||'';
      return {connected:true,awake:/mWakefulness=Awake/.test(text),app:Object.entries(APPS).find(([,id])=>id===top)?.[0]||top,volume:text.match(/volume is (\d+) in range \[\d+\.\.(\d+)\]/)?.slice(1).join(' of ')||'unknown'};
    }
    let result;
    if(presses.length)for(const key of presses){result=await shell(host,'input keyevent KEYCODE_'+key);if(!result.ok)break;}
    if(app)result=await shell(host,'monkey -p '+app+' -c android.intent.category.LEANBACK_LAUNCHER 1');
    if(query){
      const id=query.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/)([\w-]{11})/)?.[1];
      const url=id?'https://www.youtube.com/watch?v='+id:'https://www.youtube.com/results?search_query='+encodeURIComponent(query).replace(/'/g,'%27');
      result=await shell(host,"am start -a android.intent.action.VIEW -d '"+url+"' "+APPS.youtube);
    }
    if(volume!==undefined){
      const range=Number((await shell(host,'cmd media_session volume --stream 3 --get')).text.match(/\[\d+\.\.(\d+)\]/)?.[1]);
      if(!range)return {error:'The TV did not report its volume.'};
      result=await shell(host,'cmd media_session volume --stream 3 --set '+Math.round(volume/100*range));
    }
    if(!result.ok||/^(?:Error|\*\* No activities)/im.test(result.text))return {error:'The TV refused that command.'};
    return {done:true};
  };
}
module.exports={television};
