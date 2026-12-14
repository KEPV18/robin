// Opening sequence for the desktop window. The live orb keeps rendering beneath it.
(()=>{
  const TAU=Math.PI*2;
  const clamp=x=>Math.min(1,Math.max(0,x));
  const smooth=x=>{const u=clamp(x);return u*u*(3-2*u);};
  const ease=x=>1-(1-clamp(x))**3;
  const ignition=1750, duration=3650;
  let current=null;
  function stop(){
    if(!current)return;
    cancelAnimationFrame(current.frame);
    current.canvas.remove();
    current=null;
  }
  function start(audio){
    if(current || matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const canvas=document.createElement('canvas');
    canvas.setAttribute('aria-hidden','true');
    canvas.style.cssText='position:fixed;inset:0;display:block;width:100%;height:100%;pointer-events:none;z-index:2147483600';
    const c=canvas.getContext('2d');
    if(!c)return;
    const fx={canvas,frame:0};
    const sparks=Array.from({length:520},(_,i)=>({
      angle:Math.random()*TAU,delay:Math.random()*560,flight:550+Math.random()*370,
      distance:1+Math.random()*.75,spin:.9+Math.random()*2.6,
      size:.52+Math.random()*1.3,width:(Math.random()-.5)*.11,
      hue:['#dbafff','#9856ff','#72dfff','#e6b5ff','#fff3ff'][i%5]
    }));
    const startTime=performance.now();
    const sounds=[[0,[82.41,164.81]],[570,[493.88,659.25]],[ignition,[123.47,246.94,493.88,739.99]],[2500,[659.25,987.77]]];
    function ring(r,from,to,width,color,alpha){
      c.beginPath();c.arc(0,0,r,from,to);c.lineWidth=width;c.strokeStyle=color;c.globalAlpha=clamp(alpha);c.stroke();
    }
    function glow(r,rgb,alpha){
      const fill=c.createRadialGradient(0,0,0,0,0,r);
      fill.addColorStop(0,'rgba('+rgb+',1)');fill.addColorStop(.42,'rgba('+rgb+',.32)');fill.addColorStop(1,'rgba('+rgb+',0)');
      c.globalAlpha=clamp(alpha);c.fillStyle=fill;c.fillRect(-r,-r,2*r,2*r);
    }
    function mark(t,r){
      c.save();
      const s=r*(.76+.24*ease((t-180)/450))/100;
      c.scale(s,s);
      c.globalAlpha=smooth((t-185)/310)*(1-.38*Math.exp(-(((t-515)/46)**2)))*(1-smooth((t-1160)/350));
      const ink=c.createLinearGradient(-38,-49,27,55);
      ink.addColorStop(0,'#fcddff');ink.addColorStop(.29,'#ae5bff');ink.addColorStop(.52,'#ffe3ff');ink.addColorStop(1,'#9643ff');
      c.shadowColor='#c05aff';c.shadowBlur=12;
      c.fillStyle=ink;
      c.beginPath();c.moveTo(-37,45);c.lineTo(-37,-35);
      c.quadraticCurveTo(-37,-50,-22,-50);c.lineTo(7,-50);
      c.bezierCurveTo(56,-50,54,0,20,8);c.lineTo(48,45);c.lineTo(22,45);
      c.lineTo(-5,10);c.lineTo(-17,10);c.lineTo(-17,45);c.closePath();
      c.moveTo(-17,-32);c.lineTo(-17,-7);c.lineTo(4,-7);
      c.bezierCurveTo(28,-7,28,-32,5,-32);c.closePath();c.fill('evenodd');
      c.strokeStyle='#f7caff';c.lineWidth=1.1;c.beginPath();
      c.ellipse(0,4,75,18,-.43,-.9,3.45);c.stroke();
      c.translate(44,-49);
      c.fillStyle='#fff';c.beginPath();c.moveTo(0,-10);c.quadraticCurveTo(0,0,9,0);
      c.quadraticCurveTo(0,0,0,10);c.quadraticCurveTo(0,0,-9,0);c.quadraticCurveTo(0,0,0,-10);c.fill();
      c.restore();
    }
    function paint(now){
      if(current!==fx)return;
      const elapsed=Math.max(0,now-startTime),t=elapsed-ignition;
      if(elapsed>=duration){stop();return;}
      const w=innerWidth,h=innerHeight,d=Math.min(1.5,devicePixelRatio||1);
      const x=w/2,y=h*.46,r=Math.max(36,Math.min(h*.218,w*(w<640?.155:.215),(h-110)*.29));
      const edge=Math.hypot(x,h-y),gather=smooth((elapsed-200)/1510);
      if(canvas.width!==Math.round(w*d)||canvas.height!==Math.round(h*d)){
        canvas.width=Math.round(w*d);canvas.height=Math.round(h*d);
      }
      c.setTransform(d,0,0,d,0,0);
      canvas.style.opacity=String(1-smooth((elapsed-3100)/550));
      c.globalAlpha=1;c.fillStyle='#06030e';c.fillRect(0,0,w,h);
      c.translate(x,y);
      glow(r*3.4,'95,29,181',.14+.45*gather);
      if(t>0){
        c.save();c.beginPath();c.arc(0,0,edge*ease(t/960),0,TAU);c.clip();
        c.strokeStyle='#b187ff';c.lineWidth=.7;c.globalAlpha=.125;c.beginPath();
        for(let i=0;i<=edge;i+=46)for(const sign of [-1,1]){
          c.moveTo(i*sign,-h);c.lineTo(i*sign,h);c.moveTo(-w,i*sign);c.lineTo(w,i*sign);
        }
        c.stroke();c.restore();
        for(const delay of [0,155]){
          const v=clamp((t-delay)/940);
          if(v>0&&v<1)ring(r*.78+edge*ease(v),0,TAU,1.2+4*(1-v),'#d8b7ff',.68*(1-v)**2);
        }
      }
      c.save();c.globalCompositeOperation='lighter';
      for(const p of sparks){
        const u=clamp((elapsed-210-p.delay)/p.flight);
        if(!u||t>950)continue;
        const flight=1-ease(u),burst=clamp(t/950);
        const a=p.angle+p.spin*flight+elapsed*.00055;
        const rad=r*(.78+p.width)+edge*p.distance*(flight+burst*burst*.95);
        const tail=(3*flight+.05+burst)*.039;
        c.globalAlpha=clamp(u*6)*(1-burst)**2*.82;
        c.lineWidth=p.size;c.strokeStyle=p.hue;
        c.beginPath();c.moveTo(rad*Math.cos(a),rad*Math.sin(a));
        c.lineTo((rad+tail*r)*Math.cos(a+tail),(rad+tail*r)*Math.sin(a+tail));c.stroke();
      }
      c.restore();
      ring(r*.78,0,TAU,1.4,'#d7b1ff',gather*.7);
      if(t>=0){
        const assembled=ease(t/880);
        for(let layer=0;layer<4;layer++){
          const k=ease((t-layer*95)/595),count=[3,8,4,12][layer];
          const radius=r*(.61+layer*.155)*(.42+.58*k);
          for(let j=0;j<count;j++){
            const a=(j/count)*TAU+(layer%2?-1:1)*(1.9*(1-k)+t*.00024);
            ring(radius,a,a+TAU/count*.87*k,layer===1?3:1.25,layer%2?'#bd78ff':'#87dcff',.85*k);
          }
        }
        for(let i=0;i<120*assembled;i++){
          const a=i*TAU/120;
          ring(r*1.135,a,a+.007,i%5?4:11,'#dfcaff',i%5?.42:.95);
        }
        glow(r*1.2,'157,58,255',.43);
        mark(t,r);
        c.textAlign='center';c.fillStyle='#efdfff';c.globalAlpha=smooth((t-310)/285);
        c.font='600 '+Math.round(Math.min(22,r*.13))+'px system-ui';
        c.fillText('R  O  B  I  N',0,r*1.51);
        c.font='12px monospace';c.fillStyle='#d1aaff';
        c.fillText('CORE  '+String(Math.floor(100*smooth(t/930))).padStart(3,'0')+'%',0,r*1.51+24);
        if(w>820 && x>r*1.3+230){
          c.textAlign='left';c.font='12px monospace';
          ['PARTICLE FIELD','ORBITAL RINGS','VOICE CORE','R.O.B.I.N.'].forEach((line,i)=>{
            const v=smooth((t-140-i*195)/220);
            c.globalAlpha=v*(i===3?1:.65);c.fillStyle=i===3?'#e8bbff':'#b0a4d9';
            c.fillText('◇  '+line.slice(0,Math.ceil(line.length*v)),36-x,h-y-112+i*22);
          });
        }
        glow(edge*.85,'224,194,255',.88*(1-clamp(t/325))**2);
      }
    }
    function tick(now){
      if(current!==fx)return;
      try{
        paint(now);
        if(!current)return;
        if(sounds.length && now-startTime>=sounds[0][0]){
          const [at,notes]=sounds.shift();
          if(now-startTime-at<160)audio(notes);
        }
        fx.frame=requestAnimationFrame(tick);
      }catch{stop();}
    }
    document.body.append(canvas);current=fx;tick(startTime);
  }
  for(const name of ['pointerdown','keydown','robin:panel'])window.addEventListener(name,stop,true);
  window.robinIntro={start,stop};
})();
