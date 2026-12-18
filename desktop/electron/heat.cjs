// Tell the owner when the machine stays too hot, also while the window is closed.
function heatWatch(tell,{repeat=600000,rise=5}={}){
  const state={};
  return (metrics,busiest='',now=Date.now())=>{
    const limits=metrics?.thermalLimit||{};
    for(const [key,name,temp,limit] of [['gpu','GPU 1',metrics?.gpu?.temp,limits.gpu||82],
      // A laptop processor touches its limit in normal bursts, so it gets more room.
      ['cpu','The processor',metrics?.cpuTemp,Math.max(limits.cpu||85,92)]]){
      const was=state[key]||={hot:0,told:0,at:-Infinity};
      if(!Number.isFinite(temp)||temp<limit){
        was.hot=0;
        if(Number.isFinite(temp)&&temp<limit-8)was.told=0;
        continue;
      }
      // Two readings in a row, then again only if it climbs or stays hot.
      if(++was.hot<2||was.told&&temp<was.told+rise&&now-was.at<repeat)continue;
      was.told=temp;was.at=now;
      tell({key,temp:Math.round(temp),text:`${name} is at ${Math.round(temp)} degrees, Boss.`+(busiest?` ${busiest} is using the most power right now.`:' Close heavy programs and check the fans.')});
    }
  };
}
module.exports={heatWatch};
