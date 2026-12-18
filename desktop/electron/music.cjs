// Music from YouTube Music. One hidden page plays the sound; Robin keeps the list and gives the orders.
// The page is YouTube's own player, so nothing is downloaded and no song is copied.
const HOME='https://music.youtube.com/';
const SONGS='EgWKAQIIAWoKEAoQCRADEAQQBQ==';   // "Songs" filter of the search box
const clean=(v,n=120)=>String(v||'').replace(/\s+/g,' ').trim().slice(0,n);
const song=s=>/^[\w-]{11}$/.test(s?.id||'')?{id:s.id,title:clean(s.title)||'Song',artist:clean(s.artist).replace(/ - Topic$/,'')}:null;
// Runs in the page. Only the player and the search of YouTube Music are used.
const FIND=(query,filter)=>`(async()=>{
  const r=await fetch('/youtubei/v1/search?prettyPrint=false',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({context:ytcfg.get('INNERTUBE_CONTEXT'),query:${JSON.stringify(query)},params:${JSON.stringify(filter)}})});
  const out=[],walk=o=>{
    if(!o||typeof o!=='object'||out.length>=25)return;
    const item=o.musicResponsiveListItemRenderer;
    if(item){
      const text=i=>(item.flexColumns?.[i]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs||[]).map(x=>x.text);
      const id=item.playlistItemData?.videoId;
      if(id)out.push({id,title:text(0).join(''),artist:text(1)[0]||''});
      return;
    }
    for(const v of Object.values(o))walk(v);
  };
  walk(await r.json());
  return out;
})()`;
const STATE=`(()=>{const p=document.getElementById('movie_player'),v=document.querySelector('video');
  if(!p?.getPlayerState)return null;
  const volume=p.getVolume?.();
  return {id:p.getVideoData?.().video_id||'',state:p.getPlayerState(),time:p.getCurrentTime?.()||0,duration:p.getDuration?.()||0,ad:p.classList.contains('ad-showing'),blocked:!!p.querySelector('.ytp-error'),muted:!!p.isMuted?.(),volume:typeof volume==='number'?volume:null};})()`;

// The cover, the words with their times, and songs of the same kind: what YouTube Music shows next to its own player.
const ABOUT=id=>`(async()=>{
  const own=ytcfg.get('INNERTUBE_CONTEXT');
  const post=async(p,body,context=own)=>(await fetch('/youtubei/v1/'+p+'?prettyPrint=false',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({context,...body})})).json();
  const next=await post('next',{videoId:${JSON.stringify(id)},playlistId:'RDAMVM'+${JSON.stringify(id)},isAudioOnly:true});
  const similar=[];let page='';
  const walk=o=>{
    if(!o||typeof o!=='object')return;
    const x=o.playlistPanelVideoRenderer;
    if(x){similar.push({id:x.videoId,title:x.title?.runs?.[0]?.text,artist:x.longBylineText?.runs?.[0]?.text,length:x.lengthText?.runs?.[0]?.text,cover:x.thumbnail?.thumbnails?.at(-1)?.url});return;}
    if(typeof o.browseId==='string'&&o.browseId.startsWith('MPLYt'))page=o.browseId;
    Object.values(o).forEach(walk);
  };
  walk(next);
  const words=[];
  if(page){
    const timed=await post('browse',{browseId:page},{...own,client:{clientName:'ANDROID_MUSIC',clientVersion:'7.21.50',hl:'en',gl:own.client.gl}}).catch(()=>null);
    const find=o=>{if(!o||typeof o!=='object'||words.length)return;if(Array.isArray(o.timedLyricsData)){for(const l of o.timedLyricsData)words.push({at:Number(l.cueRange?.startTimeMilliseconds)/1000,text:l.lyricLine});return;}Object.values(o).forEach(find);};
    find(timed);
    if(!words.length){
      const plain=await post('browse',{browseId:page}).catch(()=>null);
      const text=o=>{if(!o||typeof o!=='object')return '';if(o.musicDescriptionShelfRenderer)return (o.musicDescriptionShelfRenderer.description?.runs||[]).map(r=>r.text).join('');for(const v of Object.values(o)){const t=text(v);if(t)return t;}return '';};
      for(const line of text(plain).split(/\\r?\\n/))words.push({at:null,text:line});
    }
  }
  return {similar,words};
})()`;
// YouTube Music has the words of some songs without their times. LRCLIB is a free lyrics library with times;
// it gets the title and the singer, nothing about the owner. Only the same recording, by its length, is taken.
const plainTitle=t=>String(t||'').replace(/\([^)]*(?:official|video|audio|lyric|prod|music)[^)]*\)|\[[^\]]*\]/gi,' ').replace(/\b(?:prod\.|official (?:music |lyric )?(?:video|audio)).*$/i,'').replace(/\s+/g,' ').trim();
const parseLrc=text=>String(text||'').split(/\r?\n/).flatMap(row=>{
  const marks=[...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)],words=row.replace(/\[[^\]]*\]/g,'').trim();
  return marks.map(m=>({at:+m[1]*60+ +m[2],text:words||'♪'}));
}).sort((a,b)=>a.at-b.at);
async function timedWords({title,artist,seconds},get=fetch){
  const name=plainTitle(title),singer=String(artist||'').split(/ - |,|&/)[0].trim();
  if(!name||!seconds)return [];
  for(const query of [{track_name:name,artist_name:singer},{q:name.split('|')[0].trim()+' '+singer}]){
    const rows=await get('https://lrclib.net/api/search?'+new URLSearchParams(query),{headers:{'user-agent':'music-panel/1.0'},signal:AbortSignal.timeout(12000)}).then(r=>r.ok?r.json():[]).catch(()=>[]);
    const hit=(Array.isArray(rows)?rows:[]).filter(r=>r?.syncedLyrics&&Math.abs(r.duration-seconds)<=3).sort((a,b)=>Math.abs(a.duration-seconds)-Math.abs(b.duration-seconds))[0];
    const words=hit?parseLrc(hit.syncedLyrics):[];
    if(words.length>3)return words;
  }
  return [];
}
const picture=url=>{try{const u=new URL(url);return u.protocol==='https:'&&/(?:^|\.)(?:googleusercontent|ytimg|ggpht)\.com$/.test(u.hostname)?u.href:'';}catch{return '';}};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// A hidden page that stopped answering must not hold an order or the watcher for ever.
const RUN_TIMEOUT=4000, OPEN_TIMEOUT=15000;
const within=(promise,ms=RUN_TIMEOUT,message='YouTube Music did not answer.')=>{
  let timer;
  const late=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Object.assign(new Error(message),{code:'ROBIN_TIMEOUT'})),ms);
    timer.unref?.();
  });
  return Promise.race([Promise.resolve(promise),late]).finally(()=>clearTimeout(timer));
};

// The sound itself, as 24 loudness values from low to high notes. Only listening: the song is not changed or kept.
const LEVELS=`(()=>{
  const v=document.querySelector('video');if(!v||v.paused)return null;
  let a=window.__robinWave;
  if(!a||a.ctx.state==='closed'){const ctx=new AudioContext();a=window.__robinWave={ctx,node:ctx.createAnalyser(),id:''};a.node.fftSize=2048;a.node.smoothingTimeConstant=.55;a.data=new Uint8Array(1024);}
  if(a.ctx.state==='suspended')a.ctx.resume();
  const live=a.stream?.getAudioTracks().some(t=>t.readyState==='live');
  if(a.video!==v||!live||a.silent>15){a.silent=0;a.source?.disconnect();a.stream=v.captureStream();if(!a.stream.getAudioTracks().length)return null;a.source=a.ctx.createMediaStreamSource(a.stream);a.source.connect(a.node);a.video=v;}
  a.node.getByteFrequencyData(a.data);
  // A new song can leave the old connection silent: connect again.
  a.silent=a.data.some(Boolean)?0:(a.silent||0)+1;
  const out=[];
  for(let i=0;i<24;i++){const from=Math.floor(2*Math.pow(300,i/24)),to=Math.max(from+1,Math.floor(2*Math.pow(300,(i+1)/24)));let sum=0;for(let k=from;k<to;k++)sum+=a.data[k];out.push(Math.round(Math.pow(sum/(to-from)/255,1.6)*1000)/1000);}
  return out;})()`;

function music({view,likes,changed=()=>{},levels,now=Date.now}){
  let about={id:'',cover:'',words:[],similar:[]},reading='',mine=null;
  let page=null,ready=null,list=[],at=-1,source='',volume=60,quiet=false,wanted=false,live=false,error='',fix='',time=0,duration=0,timer=null,asked=0,misses=0,stuck=0,moves=Promise.resolve();
  let watching=false,watchFaults=0,stalls=0,pos=-1,posId='',movedAt=now();
  const current=()=>list[at];
  const state=()=>({on:!!current(),playing:wanted&&live,index:at,songs:list,source,volume,time,duration,error,fix,cover:about.id===current()?.id?about.cover:'',words:about.id===current()?.id?about.words:[],reading:!!current()&&about.id!==current().id});
  const tell=()=>changed(state());
  const run=code=>{
    try{
      if(!page||page.webContents.isDestroyed())return Promise.reject(Error('The music page is closed.'));
      return within(page.webContents.executeJavaScript(code,true),RUN_TIMEOUT);
    }catch(e){return Promise.reject(e);}
  };
  const player=code=>run(`(()=>{const p=document.getElementById('movie_player');if(p)${code}})()`);
  const targetVolume=()=>quiet?Math.round(volume*.2):volume;
  const loud=()=>page&&!page.webContents.isDestroyed()?player(`{p.unMute();p.setVolume(${targetVolume()})}`).catch(()=>{}):Promise.resolve();
  const load=(wc,url)=>within(Promise.resolve().then(()=>wc.loadURL(url)),OPEN_TIMEOUT).catch(e=>{if(e?.code!=='ERR_ABORTED')throw e;});
  async function open(){
    if(page&&!page.webContents.isDestroyed()&&ready)return ready;
    if(page){try{page.webContents.close();}catch{}}
    page=ready=null;
    const p=page=view();
    const task=ready=(async()=>{
      await load(p.webContents,HOME);
      const until=Date.now()+OPEN_TIMEOUT;
      while(Date.now()<until){
        if(await run(`!!(window.ytcfg?.get('INNERTUBE_CONTEXT'))`).catch(()=>false))return;
        await sleep(250);
      }
      throw Error('YouTube Music did not open.');
    })();
    task.catch(()=>{if(page===p){page=null;ready=null;try{p.webContents.close();}catch{}}});
    return task;
  }
  // Twenty times a second, and only while somebody can see it.
  let measuring=false;
  const meter=levels&&setInterval(async()=>{
    if(!wanted||!page||page.webContents.isDestroyed()||measuring||!levels())return;
    measuring=true;
    try{const row=await run(LEVELS);if(row)levels(row);}catch{}finally{measuring=false;}
  },50);
  meter?.unref?.();
  function discard(){
    clearInterval(timer);timer=null;
    const p=page;page=null;ready=null;
    try{p?.webContents.close();}catch{}
  }
  function close(){
    discard();wanted=false;live=false;
  }
  async function start(index,tries=0){
    at=index;time=duration=stuck=0;error=fix='';wanted=true;live=false;asked=now();
    stalls=0;pos=-1;posId='';movedAt=now();
    tell();
    let id='';
    try{
      await open();
      id=current().id;
      // The player exists only on a watch page; after the first song it is reused, which is quicker.
      const reused=await run(`(()=>{const p=document.getElementById('movie_player');if(!location.pathname.startsWith('/watch')||!p?.loadVideoById)return false;p.loadVideoById(${JSON.stringify(id)});return true;})()`).catch(()=>false);
      if(!reused)await load(page.webContents,HOME+'watch?v='+id);
      timer||=setInterval(()=>{void watch();},1000);
      let faults=0;
      for(let i=0;i<40;i++){
        if(!wanted||!page||page.webContents.isDestroyed()||current()?.id!==id)return false;
        let s=null;
        try{s=await run(STATE);faults=0;}catch(e){if(++faults>=3)break;}
        if(s&&(s.ad||s.id===id&&s.state===1)){live=true;misses=0;await loud();void learn(id);tell();return true;}
        if(s&&s.id===id&&(s.state===2||s.state===5||s.state===-1)&&i%6===5)await player('p.playVideo()').catch(()=>{});
        if(s?.blocked)break;
        await sleep(250);
      }
      if(faults>=3){
        wanted=false;live=false;error='YouTube Music did not answer.';discard();tell();
        return false;
      }
      // A song can be blocked in this country. Go on, but not for ever.
      if(++misses<4&&list.length>1&&tries<4)return start((at+1)%list.length,tries+1);
      wanted=false;live=false;error='YouTube Music did not play this song.';tell();
      return false;
    }catch(e){
      console.error('[Robin Agent] music:',e?.message||e);
      if(wanted&&(!id||current()?.id===id)){
        wanted=false;live=false;error='YouTube Music did not answer.';discard();tell();
      }
      return false;
    }
  }
  // Read once for each song, while it already plays.
  async function learn(id){
    if(about.id===id||reading===id)return;
    reading=id;
    const got=await run(ABOUT(id)).catch(()=>null);
    const own=got?.similar?.find(s=>s.id===id);
    if(got&&!got.words.some(l=>Number.isFinite(l.at)&&l.text)){
      const seconds=String(own?.length||'').split(':').reduce((sum,n)=>sum*60+Number(n),0);
      const timed=await timedWords({title:own?.title||current()?.title,artist:own?.artist||current()?.artist,seconds});
      if(timed.length)got.words=timed;
    }
    if(reading===id)reading='';
    if(current()?.id!==id)return;
    about={id,cover:picture(own?.cover)||'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg',
      words:(got?.words||[]).slice(0,400).map(l=>({at:Number.isFinite(l.at)?l.at:null,text:clean(l.text,300)})),similar:(got?.similar||[]).map(song).filter(Boolean)};
    if(!about.words.some(l=>l.text&&l.text!=='♪'))about.words=[];
    tell();
  }
  const go=index=>{const mine=moves.then(()=>start(index));moves=mine.catch(()=>{});return mine;};
  async function watch(){
    if(watching||!page||page.webContents.isDestroyed()||!current()||now()-asked<4000)return;
    watching=true;
    try{
      const s=await run(STATE);
      if(!s)return;
      watchFaults=0;
      {const k=[wanted,live,s.state,s.muted,s.volume,s.ad,s.blocked].join();if(k!==globalThis.__mk){globalThis.__mk=k;const v=await run(`(()=>{const v=document.querySelector('video');return v&&{paused:v.paused,muted:v.muted,vol:v.volume,ready:v.readyState,net:v.networkState,err:v.error&&v.error.code,t:v.currentTime}})()`).catch(()=>null);console.log('[music]',k,Math.round(s.time),JSON.stringify(v));}}
      if(s.ad)return;
      const other=s.id&&s.id!==current().id;
      const atNow=now();
      if(s.id!==posId||Math.abs((s.time||0)-pos)>.01){posId=s.id||posId;pos=s.time||0;movedAt=atNow;stalls=0;}
      // Playing, but the clock stands still: ask the player to resume, then reload the page if it stays frozen.
      if(wanted&&s.state===1&&s.id===current()?.id&&atNow-movedAt>=8000){
        movedAt=atNow;
        if(stalls++===0){await loud();await player('p.playVideo()').catch(()=>{});}
        else{stalls=0;discard();await go(at);return;}
      }
      const target=targetVolume();
      if(wanted&&(s.muted||typeof s.volume==='number'&&Math.abs(s.volume-target)>1))await loud();
      // YouTube would go on with songs of its own choice; Robin's list decides instead.
      // Loading that never ends counts as the end of the song.
      stuck=wanted&&s.state===3&&s.time===time?stuck+1:0;
      if(wanted&&(s.state===0||other||stuck>20)){if(list.length>1||other)await go(list.length>1?(at+1)%list.length:at);else{wanted=false;live=false;tell();}return;}
      // YouTube stops by itself now and then ("Video paused. Continue watching?"). Robin did not ask for that: go on.
      if(wanted&&s.state===2&&atNow-asked>4000){
        await run(`(()=>{for(const b of document.querySelectorAll('ytmusic-you-there-renderer button, yt-confirm-dialog-renderer #confirm-button button, tp-yt-paper-dialog #confirm-button'))b.click();})()`).catch(()=>{});
        await loud();await player('p.playVideo()').catch(()=>{});
        console.log('[music] YouTube paused by itself, playing on');
        return;
      }
      const playing=s.state===1||s.state===3;
      if(Math.abs(s.time-time)>=1||s.duration!==duration||playing!==wanted||playing!==live){time=s.time;duration=s.duration;wanted=playing;live=playing;tell();}
    }catch(e){
      watchFaults++;
      if(watchFaults>=3&&wanted){watchFaults=0;wanted=false;live=false;error='YouTube Music did not answer.';discard();tell();}
    }finally{watching=false;}
  }
  const shuffled=rows=>{const a=[...rows];for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;};
  const name=()=>current()&&current().title+(current().artist?' by '+current().artist:'');
  async function control(method,target,params={}){
    try{
      method=String(method||'status').toLowerCase();
      if(method==='status')return {playing:wanted&&live,...(current()?{song:name(),number:at+1,of:list.length}:{}),volume,source,...(error?{error}:{})};
      if(method==='liked'||method==='songs'){
        const got=await likes();
        if(got.error){error=got.error;fix=got.fix||'';tell();return {error:got.error,...(fix?{ownerMustEnable:true}:{})};}
        const rows=(got.songs||[]).map(song).filter(Boolean);
        if(!rows.length){error='No liked songs were found.';tell();return {error};}
        if(method==='songs'&&wanted)return {songs:rows.length};
        list=params.shuffle===false?rows:shuffled(rows);source='Songs you liked';error=fix='';
        if(method==='songs'){at=-1;tell();return {songs:rows.length};}
        return await go(0)?{playing:name(),songs:rows.length}:{error:error||'It did not start.'};
      }
      if(method==='surprise'){
        // Something new of the same taste: start from one liked song, and leave out every liked one.
        mine||=await likes().catch(()=>null);
        const liked=(mine?.songs||[]).map(song).filter(Boolean);
        if(!liked.length)mine=null;
        const known=new Set([...liked.map(s=>s.id),...list.map(s=>s.id)]),names=new Set(liked.map(s=>s.title.toLowerCase()));
        await open();
        for(const seed of shuffled(liked.length?liked:list).slice(0,3)){
          const got=await run(ABOUT(seed.id)).catch(()=>null);
          const rows=(got?.similar||[]).map(song).filter(s=>s&&!known.has(s.id)&&!names.has(s.title.toLowerCase()));
          if(rows.length<5)continue;
          list=shuffled(rows);source='New songs like “'+seed.title+'”';
          return await go(0)?{playing:name(),because:'It is similar to '+seed.title+', and not in the likes.'}:{error:error||'It did not start.'};
        }
        return {error:'YouTube Music had no new songs to offer. Try again.'};
      }
      if(method==='play'&&clean(target)){
        await open();
        const rows=(await run(FIND(clean(target,200),SONGS))).map(song).filter(Boolean);
        if(!rows.length)return {error:'YouTube Music found no song for that.'};
        list=rows;source='Search: '+clean(target,60);
        return await go(0)?{playing:name()}:{error:error||'It did not start.'};
      }
      if(method==='pick'){const i=Number(target);if(!list[i])return {error:'No such song.'};return await go(i)?{playing:name()}:{error};}
      if(method==='seek'){
        const t=Number(target);
        if(!current()||!(t>=0)||duration&&t>duration)return {error:'Seek to a second inside the song.'};
        await player(`p.seekTo(${t},true)`);time=t;pos=t;movedAt=now();stalls=0;tell();return {time:t};
      }
      if(method==='volume'){
        const v=Math.round(Number(target));
        if(!(v>=0&&v<=100))return {error:'Volume is a number from 0 to 100.'};
        volume=v;loud();tell();return {volume};
      }
      if(!current())return list.length&&/^(?:play|resume|toggle)$/.test(method)?(await go(0)?{playing:name()}:{error}):{error:'No music is playing.'};
      if(method==='toggle')method=wanted?'pause':'resume';
      if(method==='pause'){await player('p.pauseVideo()');wanted=false;live=false;stalls=0;tell();return {paused:true};}
      if(method==='play'||method==='resume'){
        if(!page||page.webContents.isDestroyed())return await go(at)?{playing:name()}:{error};
        await player('p.playVideo()');await loud();wanted=true;live=true;asked=now();stalls=0;movedAt=now();tell();return {playing:name()};
      }
      if(method==='next'||method==='previous'){await go((at+(method==='next'?1:list.length-1))%list.length);return wanted&&live?{playing:name()}:{error};}
      if(method==='stop'){close();at=-1;time=duration=0;tell();return {stopped:true};}
      return {error:'Methods: liked, surprise, play, pause, resume, next, previous, volume, status, stop.'};
    }catch(e){
      console.error('[Robin Agent] music:',e?.message||e);
      wanted=false;live=false;error='YouTube Music did not answer.';tell();
      return {error};
    }
  }
  // Robin's own voice and the owner's words come first: the music goes down meanwhile.
  const duck=on=>{if(on!==quiet){quiet=on;if(wanted)loud();}};
  // After the laptop sleeps, Chromium's sound line can stay silent while the song's clock runs on.
  // The song opens again where it was, as changing it by hand would do.
  async function revive(){
    if(!wanted||!current())return;
    const index=at,from=Math.max(0,(time||0)-1);
    discard();await go(index);
    if(at===index&&from>2)await player(`p.seekTo(${from},true)`).catch(()=>{});
  }
  return {control,state,duck,close,revive};
}
module.exports={music,timedWords,parseLrc};
