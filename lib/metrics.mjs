import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
const read=async p=>(await fs.readFile(p,'utf8').catch(()=> '')).trim();
const dirs=p=>fs.readdir(p).catch(()=>[]);
const number=s=>s!=null&&String(s).trim()!==''&&Number.isFinite(Number(s))?Number(s):null;
async function command(name,args){
  try{return (await exec(name,args,{timeout:1300,env:{...process.env,LC_ALL:'C'}})).stdout.trim();}catch{return '';}
}
async function cpu(){
  const sample=async()=>{
    const raw=(await read('/proc/stat')).split('\n')[0];
    if(!/^cpu\s/.test(raw))return null;
    const ticks=raw.trim().split(/\s+/).slice(1,9).map(Number);
    return {total:ticks.reduce((a,b)=>a+b,0),idle:ticks[3]+ticks[4]};
  };
  const a=await sample();await new Promise(r=>setTimeout(r,200));const b=await sample();
  return a&&b&&b.total>a.total?Math.round(100*(1-(b.idle-a.idle)/(b.total-a.total))):null;
}
async function temperature(dir,label){
  const readings=[];
  for(const f of await dirs(dir)){
    if(!/^temp\d+_input$/.test(f))continue;
    if(label&&!label.test(await read(dir+'/'+f.replace('input','label'))))continue;
    const v=number(await read(dir+'/'+f));if(v!==null&&v>0&&v<150000)readings.push(v);
  }
  return readings.length?Math.round(Math.max(...readings)/1000):null;
}
async function cpuTemp(){
  for(const h of await dirs('/sys/class/hwmon')){
    const dir='/sys/class/hwmon/'+h,name=await read(dir+'/name');
    if(['coretemp','k10temp','zenpower'].includes(name)){
      const temp=await temperature(dir,/Package|Tctl|Tdie/i)??await temperature(dir);
      if(temp!==null)return temp;
    }
  }
  for(const z of await dirs('/sys/class/thermal')){
    const dir='/sys/class/thermal/'+z;
    if(/x86_pkg_temp|cpu.thermal/i.test(await read(dir+'/type'))){
      const v=number(await read(dir+'/temp'));if(v!==null)return Math.round(v/1000);
    }
  }
  return null;
}
async function wireless(){
  for(const line of (await read('/proc/net/wireless')).split('\n')){
    const m=line.match(/^\s*[^:]+:\s*\w+\s+([\d.]+)/);
    if(m&&number(m[1])!==null)return {pct:Math.min(100,Math.round(Number(m[1])*100/70))};
  }
  const rows=await command('nmcli',['-t','-f','IN-USE,SIGNAL','device','wifi','list','--rescan','no']);
  const signal=rows.match(/^\*:(\d+)$/m);
  if(signal)return {pct:Number(signal[1])};
  for(const iface of await dirs('/sys/class/net')){
    if(!await fs.stat('/sys/class/net/'+iface+'/phy80211').catch(()=>null))continue;
    const link=await command('iw',['dev',iface,'link']);
    const dbm=link.match(/signal:\s*(-?\d+)\s*dBm/i);
    if(dbm)return {pct:Math.max(0,Math.min(100,2*(Number(dbm[1])+100))),dbm:Number(dbm[1])};
  }
  return null;
}
async function graphics(){
  let gpu=null,igpu=null;
  for(const card of (await dirs('/sys/class/drm')).filter(c=>/^card\d+$/.test(c))){
    const d='/sys/class/drm/'+card+'/device', vendor=await read(d+'/vendor');
    let util=number(await read(d+'/gpu_busy_percent'));
    let temp=null;
    for(const h of await dirs(d+'/hwmon'))temp??=await temperature(d+'/hwmon/'+h);
    if(vendor==='0x10de'&&await read(d+'/power/runtime_status')==='suspended'){
      // Asking would wake a card that is switched off.
      gpu={util:0,temp:null,usedMb:null,totalMb:null};
    }else if(vendor==='0x10de'){
      const line=(await command('nvidia-smi',['--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu','--format=csv,noheader,nounits','-i', (await fs.realpath(d)).split('/').pop()])).split('\n')[0];
      const [usage,usedMb,totalMb,thermal]=line.split(',').map(number);
      gpu={util:usage??util,temp:thermal??temp,usedMb:usedMb??null,totalMb:totalMb??null};
    }else if(vendor){
      if(vendor==='0x8086'&&util===null){
        const counter='/sys/bus/event_source/devices/i915';
        util=number(await command('python3',['-I','-B',fileURLToPath(new URL('./intel-render-busy.py',import.meta.url)),counter]));
      }
      igpu={util,temp,vendor};
    }
  }
  return {gpu,igpu};
}
// The UI polls sensors every few seconds; share one in-flight sample and reuse a fresh
// reading so overlapping requests never spawn duplicate nvidia-smi/df processes.
export function cachedMetrics(sample=sampleMetrics,ttl=1500){
  let value=null,at=0,pending=null;
  return async()=>{
    if(value&&Date.now()-at<ttl)return value;
    if(pending)return pending;
    pending=Promise.resolve().then(sample).then(next=>{
      value=next;at=Date.now();return next;
    }).finally(()=>{pending=null;});
    return pending;
  };
}

// Windows exposes processor times per core, in milliseconds. Keep unavailable sensors unknown.
export async function windowsMetrics(){
  const ticks=()=>os.cpus().reduce((sum,{times})=>({
    idle:sum.idle+times.idle,total:sum.total+Object.values(times).reduce((a,b)=>a+b,0)
  }),{idle:0,total:0});
  const a=ticks();
  const [disk]=await Promise.all([fs.statfs(os.homedir()).catch(()=>null),new Promise(r=>setTimeout(r,200))]);
  const b=ticks();
  return {sampledAt:Date.now(),cpuPct:b.total>a.total?Math.round(100*(1-(b.idle-a.idle)/(b.total-a.total))):null,
    memPct:Math.round(100*(1-os.freemem()/os.totalmem())),diskPct:disk?.blocks?Math.round(100*(1-disk.bavail/disk.blocks)):null,
    cores:os.cpus().length,uptime:os.uptime(),cpuTemp:null,wifi:null,gpu:null,igpu:null,battery:null,
    thermalLimit:{gpu:Number(process.env.ROBIN_GPU_TEMP_MAX||82),cpu:Number(process.env.ROBIN_CPU_TEMP_MAX||85)}};
}

export async function sampleMetrics(){
  if(process.platform==='win32')return windowsMetrics();
  const [cpuPct,thermal,wifi,cards,mem,disk]=await Promise.all([cpu(),cpuTemp(),wireless(),graphics(),read('/proc/meminfo'),command('df',['-P','/'])]);
  const total=Number(mem.match(/^MemTotal:\s+(\d+)/m)?.[1]),available=Number(mem.match(/^MemAvailable:\s+(\d+)/m)?.[1]);
  let battery=null;
  for(const d of await dirs('/sys/class/power_supply')){
    const dir='/sys/class/power_supply/'+d;
    if(await read(dir+'/type')==='Battery')battery??=number(await read(dir+'/capacity'));
  }
  return {sampledAt:Date.now(),cpuPct,cpuTemp:thermal,wifi,...cards,memPct:total&&Number.isFinite(available)?Math.round(100*(1-available/total)):null,
    diskPct:number(disk.split('\n').at(-1)?.trim().split(/\s+/)[4]?.replace('%','')),battery,
    cores:os.cpus().length,uptime:os.uptime(),thermalLimit:{gpu:Number(process.env.ROBIN_GPU_TEMP_MAX||82),cpu:Number(process.env.ROBIN_CPU_TEMP_MAX||85)}};
}
