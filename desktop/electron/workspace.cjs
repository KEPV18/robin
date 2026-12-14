const {randomUUID}=require('node:crypto');

function bounds(width,height) {
  const x=Math.round(width*.46);
  return {x,y:96,width:width-x-12,height:height-108};
}

function describe(req,tab,origin) {
  const titles={
    read:'Read the visible page text?', click:'Click this page control?', scroll:'Scroll the page?',
    select:'Show this tab?', close:'Close this tab?', open:'Open a website?', list:'List open tabs?',
    back:'Go back?',forward:'Go forward?',reload:'Reload this page?',
    device:'Check laptop status?',screen:'Prepare a screenshot preview?',google:'Use a Google service?',github:'Use GitHub?',
  };
  if(!Object.hasOwn(titles,req.action)) return null;
  const account=['google','github'].includes(req.action);
  const page=!account && !['open','list','screen','device'].includes(req.action);
  const details=[];
  if(page) details.push('Tab '+tab+' · '+origin);
  if(req.target) details.push(String(req.target));
  if(account) details.push(req.method || '',req.params || '');
  return {
    title:titles[req.action],detail:details.join('\n'),
    explanation:req.action==='screen'?'Choose a screen or window if prompted. A local preview will appear before anything is shared.':
      req.action==='device'?'Share operating system, processor, memory, available disk space and battery status with the selected model.':
      req.action==='read'?'Up to 8,000 characters from this page will be shared with your selected model.':
      'Robin will share the result of this one action with your selected model.',
  };
}

class Permissions {
  constructor(send) {this.send=send;this.queue=[];}
  ask(info,client) {
    if(!info || client.destroyed || this.queue.length>=8) return Promise.resolve(false);
    return new Promise(resolve=>{
      const id=randomUUID();
      const cancel=()=>this.finish(id,false);
      const timer=setTimeout(cancel,85000);
      client.once('close',cancel);
      this.queue.push({info:{...info,id},resolve:(allow,choice)=>{
        clearTimeout(timer);
        client.removeListener('close',cancel);
        if(!allow || client.destroyed) return resolve(false);
        if(!info.images) return resolve(true);
        resolve(Number.isInteger(choice) && info.images[choice] ? {choice} : false);
      }});
      if(this.queue.length===1) this.send(this.queue[0].info);
    });
  }
  finish(id,allow,choice){
    const index=this.queue.findIndex(item=>item.info.id===id);
    if(index<0 || (allow && index!==0)) return false;
    this.queue.splice(index,1)[0].resolve(allow===true,choice);
    if(index===0) this.send(this.queue[0]?.info || null);
    return true;
  }
  clear(){
    for(const item of this.queue.splice(0)) item.resolve(false);
    this.send(null);
  }
}

function navigation(text) {
  const value=text.trim().toLowerCase()
    .replace(/^(?:(?:yes|okay|ok)[, ]+)?(?:(?:can|would|could|will) you |ممكن )?(?:please )?/,'')
    .replace(/ لل(متصفح|تاب|تبويب|واجهة|شاشة)/g,' لال$1')
    .replace(/(?:,? please)?[.!?؟،]*$/,'').trim();
  const actions={
    home:/^(?:(?:go |switch |take me |come )?(?:back )?to robin|show robin|hide (?:the )?browser|(?:ارجع|ارجعي|رجعني|رجعيني|روح|روحي) (?:ل|إلى |الى )?(?:روبن|روبين|الواجهة|الشاشة الرئيسية)|اخفي المتصفح)$/,
    browser:/^(?:(?:go |switch )?(?:back )?to (?:the )?(?:browser|chrome|google chrome|last tab)|show (?:the )?browser|(?:ارجعي?|رجعيني|روحي?|اعرضي?) (?:ل|إلى |الى )?(?:المتصفح|كروم|التاب))$/,
    next:/^(?:(?:(?:go|switch) to (?:the )?)?next tab|(?:روحي? ل?)?(?:التاب|التبويب) (?:اللي بعده|التالي|التالية|التاني))$/,
    previous:/^(?:(?:(?:go|switch) to (?:the )?)?previous tab|(?:ارجعي? ل?)?(?:التاب|التبويب) (?:اللي قبله|السابق|السابقة))$/,
    close:/^(?:close (?:(?:the|this|current) )?tab|(?:اقفل|اقفلي) (?:التاب|التبويب)(?: ده| الحالي)?)$/,
    back:/^(?:go back|back one page|ارجعي? (?:ورا|صفحة|للصفحة السابقة))$/,
    forward:/^(?:go forward|forward one page|روحي? قدام)$/,
    reload:/^(?:(?:refresh|reload)(?: (?:the |this )?page)?|حدثي? الصفحة)$/,
    up:/^(?:scroll up|اطلعي? فوق)$/,
    down:/^(?:scroll down|انزلي? تحت)$/,
  };
  for(const [action,pattern] of Object.entries(actions)) if(pattern.test(value)) return {action};
  const number=value.match(/^(?:(?:go|switch|move) to |روحي? ل?|افتحي? )?(?:tab|التاب|التبويب) (?:number |رقم )?([0-9٠-٩]+|one|two|three|four|five|واحد|اتنين|تلاتة)$/);
  if(number){
    const n=number[1].replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632));
    return {action:'select',id:Number(n)||({one:1,two:2,three:3,four:4,five:5,واحد:1,اتنين:2,تلاتة:3})[n]||-1};
  }
  const named=value.match(/^(?:(?:switch to|go back to|show) (?:the )?|روحي? ل|ارجعي? ل)(google|youtube|github|gmail|جوجل|يوتيوب|جيت هاب)(?: tab)?$/);
  if(named) return {action:'site',site:({'جوجل':'google','يوتيوب':'youtube','جيت هاب':'github'})[named[1]]||named[1]};
  return null;
}
module.exports={bounds,describe,Permissions,navigation};
