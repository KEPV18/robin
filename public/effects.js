// Short event-driven optical and audio cues. No media files or network calls.
(() => {
  const themes={
    reveal: ['#d8dbe0',[164.81,329.63,493.88,739.99],1450],
    wake:['#d8dbe0',[523.25,783.99],570],
    work:['#d4d6dc',[246.94,369.99],780],
    approval:['#fcd34d',[440,554.37],880],
    done:['#6ee7b7',[392,587.33,783.99],880],
    error:['#fca5a5',[293.66,220],680],
    update:['#e4e7ed',[659.26,493.88],620],
    switch:['#e2e4ea',[622.25],375]
  };
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const pulses=[];
  const last=new Map();
  let visible=false, sound=localStorage.getItem('robin.cues')!=='off', audio;
  function chord(notes,opening){
    if(!sound || !visible) return;
    try{
      audio ||= new AudioContext();
      if(audio.state==='suspended') audio.resume().catch(()=>{});
      const now=audio.currentTime;
      notes.forEach((hz,i)=>{
        const t=now+i*(opening?.115:.065);
        const duration=opening?.55:.18;
        const oscillator=audio.createOscillator(),volume=audio.createGain();
        oscillator.type='sine';
        oscillator.frequency.setValueAtTime(hz*.985,t);
        oscillator.frequency.exponentialRampToValueAtTime(hz,t+.035);
        volume.gain.setValueAtTime(.0001,t);
        volume.gain.exponentialRampToValueAtTime(opening?.033:.022,t+.016);
        volume.gain.exponentialRampToValueAtTime(.0001,t+duration);
        oscillator.connect(volume).connect(audio.destination);
        oscillator.start(t);oscillator.stop(t+duration+.01);
      });
    }catch{}
  }
  function cue(name){
    if(!visible || !themes[name]) return;
    const time=performance.now();
    if(time-(last.get(name)??-Infinity)<(name==='work'?1500:360)) return;
    last.set(name,time);
    const [color,notes,duration]=themes[name];
    if(!reduced.matches){
      pulses.push({name,time,duration,color});
      if(pulses.length>4) pulses.shift();
      window.robinCanvasWake?.();
    }
    if(name!=='wake' || !pulses.some(p=>p.name==='reveal')) chord(notes,name==='reveal');
  }
  function active(){
    return visible && !reduced.matches && pulses.length>0;
  }
  function draw(ctx,x,y,r,now){
    if(!visible || reduced.matches || !pulses.length) return false;
    ctx.save();ctx.translate(x,y);
    ctx.globalCompositeOperation='lighter';
    for(let i=pulses.length-1;i>=0;i--){
      const p=pulses[i],u=Math.max(0,(now-p.time)/p.duration);
      if(u>=1){pulses.splice(i,1);continue;}
      const opening=p.name==='reveal',e=1-(1-u)**3;
      ctx.strokeStyle=ctx.fillStyle=ctx.shadowColor=p.color;
      ctx.shadowBlur=6;
      ctx.lineWidth=1.2;
      ctx.globalAlpha=.66*Math.sin(Math.PI*u);
      const radius=r*(opening?2.2-1.12*e:1.05+.67*e);
      const n=opening?12:6;
      for(let j=0;j<n;j++){
        const a=j*Math.PI*2/n+(opening?-1:1)*e;
        ctx.beginPath();ctx.arc(0,0,radius,a,a+Math.PI/n*(.2+e));ctx.stroke();
      }
      if(opening || p.name==='work'){
        ctx.shadowBlur=0;
        for(let j=0;j<60;j++){
          const a=j*2.4+e*.58;
          const rho=r*(1.04+(1-e)*(1.6+(j%8)*.18));
          ctx.beginPath();ctx.arc(Math.cos(a)*rho,Math.sin(a)*rho,.7+j%3*.4,0,2*Math.PI);ctx.fill();
        }
      }
    }
    ctx.restore();
    return pulses.length>0;
  }
  window.robinEffects={cue,draw,active,sound:()=>sound,toggle(){
    sound=!sound;localStorage.setItem('robin.cues',sound?'on':'off');
    if(sound) cue('switch');
  }};
  let first=true;
  window.robinEffects.preview=()=>window.robinIntro?.start(notes=>chord(notes,true));
  if(window.robinDesktop?.present){
    window.robinDesktop.present(value=>{
      if(visible===value)return;
      visible=value;
      pulses.length=0;
      if(!visible){window.robinIntro?.stop();return;}
      if(first && window.robinIntro && !reduced.matches)window.robinEffects.preview();
      else cue('reveal');
      first=false;
    });
  }
})();
