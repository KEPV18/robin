// While the iPhone is open, everything Robin plays goes into a silent speaker and from there to the phone.
// The laptop's own speaker and every other program stay as they are.
const {spawn,execFile}=require('node:child_process'),fs=require('node:fs');
const SINK='robin_phone';
const pactl=(...args)=>new Promise(resolve=>execFile('pactl',args,{timeout:4000,maxBuffer:4e6},(error,out)=>resolve(error?null:String(out))));
function ours(pid,root=process.pid){
  for(let i=0;pid>1&&i<12;i++){
    if(pid===root)return true;
    try{pid=Number(fs.readFileSync(`/proc/${pid}/stat`,'utf8').replace(/^.*\) /s,'').split(' ')[1]);}catch{return false;}
  }
  return false;
}
class PhoneSound{
  constructor(){this.listeners=new Set();this.turn=Promise.resolve();}
  // Left over from a Robin that did not end well, it would swallow the sound of the next one.
  async clear(){for(const line of String(await pactl('list','short','modules')||'').split('\n'))if(line.includes('sink_name='+SINK))await pactl('unload-module',line.split('\t')[0]);}
  set(on){this.wanted=on;return this.turn=this.turn.then(()=>this.wanted===this.on?null:this.wanted?this.start():this.stop()).catch(()=>{});}
  async start(){
    await this.clear();
    if(await pactl('load-module','module-null-sink','sink_name='+SINK,'rate=44100','channels=2','sink_properties=device.description=Robin-iPhone priority.session=1 priority.driver=1')===null)return;
    this.on=true;
    await pactl('set-sink-volume',SINK,'100%');
    const events=this.events=spawn('pactl',['subscribe'],{stdio:['ignore','pipe','ignore']});
    events.on('error',()=>{});
    events.stdout.on('data',text=>{if(/'new' on sink-input/.test(text))void this.route();});
    this.record();await this.route();
  }
  record(){
    const child=this.child=spawn('parec',['-d',SINK+'.monitor','--format=s16le','--rate=44100','--channels=2','--latency-msec=40','--raw'],{stdio:['ignore','pipe','ignore']});
    child.on('error',()=>{});
    child.stdout.on('data',part=>{for(const tell of this.listeners)tell(part);});
    child.on('close',()=>{if(this.child===child&&this.on)setTimeout(()=>{if(this.child===child&&this.on)this.record();},500);});
  }
  async route(){
    let inputs=[];
    try{inputs=JSON.parse(await pactl('-f','json','list','sink-inputs'));}catch{return;}
    const sink=String(await pactl('list','short','sinks')).split('\n').find(l=>l.split('\t')[1]===SINK)?.split('\t')[0];
    if(this.on&&sink)for(const item of inputs)
      if(String(item.sink)!==sink&&ours(Number(item.properties?.['application.process.id'])))await pactl('move-sink-input',String(item.index),SINK);
  }
  // Without its silent speaker the sound falls back to the laptop's own by itself.
  async stop(){
    this.on=false;this.events?.kill();const child=this.child;this.child=null;child?.kill();
    await this.clear();
  }
  stopNow(){this.wanted=this.on=false;this.events?.kill();this.child?.kill();try{require('node:child_process').execFileSync('bash',['-c',`pactl list short modules | grep sink_name=${SINK} | cut -f1 | xargs -r -n1 pactl unload-module`],{timeout:2000});}catch{}}
}
module.exports={PhoneSound,ours};
