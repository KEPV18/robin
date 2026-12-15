(function(root){
  function quota(message,retryAt,english=true,now=Date.now()){
    if(!/\b429\b|usage limit (?:has been )?reached|rate limit exceeded|insufficient_quota/i.test(message))return '';
    let time=Number(retryAt);
    if(!time){
      const compound=String(message).match(/resets? in\s*~?\s*(\d+)\s*h(?:ours?)?\s*(\d+)\s*m/i);
      const absolute=String(message).match(/["']?(?:resets_at|reset_at)["']?\s*[:=]\s*["']?(\d{10,13}|\d{4}-\d\d-\d\dT[\d:.+-]+Z?)/i);
      const delay=String(message).match(/(?:retry[-_ ]after|retry in|try again in|resets? in|resets_in_seconds)["']?\s*[:=]?\s*["']?(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|s\b|minutes?|m\b|hours?|h\b)?/i);
      if(absolute)time=/^\d+$/.test(absolute[1])?Number(absolute[1])*(absolute[1].length===10?1000:1):Date.parse(absolute[1]);
      else if(compound)time=now+(Number(compound[1])*60+Number(compound[2]))*60000;
      else if(delay)time=now+Number(delay[1])*(/^ms|mill/i.test(delay[2])?1:/^m/i.test(delay[2])?60000:/^h/i.test(delay[2])?3600000:1000);
    }
    const intro=english?'The provider’s usage limit has been reached. ':'وصلنا لحد الاستخدام عند المزود. ';
    if(!Number.isFinite(time)||time<=0)return intro+(english?'The provider gave no retry time.':'المزود محددش ميعاد للمحاولة الجاية.');
    const minutes=Math.max(0,Math.ceil((time-now)/60000));
    if(minutes===0)return intro+(english?'You can try again now.':'تقدر تجرب دلوقتي.');
    const clock=new Date(time).toLocaleString(english?'en-US':'ar-EG',{hour:'numeric',minute:'2-digit',...(minutes>=1440?{month:'short',day:'numeric'}:{})});
    return intro+(english?'Try again at '+clock+', in about '+minutes+' minutes.':'تقدر تجرب الساعة '+clock+'، بعد حوالي '+minutes+' دقيقة.');
  }
  root.robinQuota=quota;
})(globalThis);
