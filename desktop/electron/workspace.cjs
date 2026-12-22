const fs=require('node:fs');
const {randomUUID}=require('node:crypto');

// A site fills the right side under its toolbar. Robin, the caption and any panel stay visible on the left.
// These numbers match .split-view in workspace.css.
function bounds(width,height){
  const x=Math.round(width*.46)+2,y=96;
  return {x,y,width:width-x-12,height:height-y-12};
}

// A mail tracker names the page it leads to in its own address. Only a page on the same site counts.
function destination(value){
  try{
    const link=new URL(value),site=h=>h.split('.').slice(-2).join('.');
    for(const item of link.searchParams.values()){
      if(!item.startsWith('https://'))continue;
      const next=new URL(item);
      if(!next.username&&!next.password&&site(next.hostname)===site(link.hostname)&&next.hostname!==link.hostname)return next.href;
    }
  }catch{}
  return null;
}

// Gmail on the web needs the owner's sign-in. Without it Google answers with a Workspace advert, so
// these links go to Brave, with the account named and the message found wherever it is filed.
function gmailLink(value,address=''){
  try{
    const u=new URL(value);
    if(!['mail.google.com','gmail.com','www.gmail.com'].includes(u.hostname)||u.protocol!=='https:'||u.username||u.password)return null;
    const message=u.hash.match(/^#[^?]*\/([0-9a-f]{12,20})$/i);
    const hash=message?'#all/'+message[1]:u.hash;
    const seat=u.pathname.match(/^\/mail\/u\/\d+\//)?.[0]||'/mail/';
    return 'https://mail.google.com'+(address?'/mail/?authuser='+encodeURIComponent(address):seat)+hash;
  }catch{return null;}
}

function sheetLink(value){
  try{
    const u=new URL(value);
    if(u.origin!=='https://docs.google.com'||u.username||u.password)return null;
    const match=u.pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{10,180})(?:\/|$)/);
    if(!match)return null;
    const gid=new URLSearchParams(u.hash.slice(1)).get('gid')??u.searchParams.get('gid');
    return {key:match[1],gid};
  }catch{return null;}
}

// One file is one tab: the same spreadsheet is never opened twice, whichever worksheet a link names.
function sameSheet(open,wanted){return !!(open?.key&&wanted?.key&&open.key===wanted.key);}
// The same page, written two ways: "www." or not, a trailing slash or not, any #fragment.
function samePage(a,b){
  try{
    const x=new URL(a),y=new URL(b);
    const host=u=>u.hostname.replace(/^www\./,''),path=u=>u.pathname.replace(/\/+$/,'')||'/';
    return x.protocol===y.protocol&&host(x)===host(y)&&x.port===y.port&&path(x)===path(y)&&x.search===y.search;
  }catch{return false;}
}

function describe(req,tab,origin) {
  const titles={
    read:'Read the visible page text?', click:'Click this page control?', scroll:'Scroll the page?',
    select:'Show this tab?', close:'Close this tab?', open:'Open a website?', list:'List open tabs?',
    back:'Go back?',forward:'Go forward?',reload:'Reload this page?',
    device:'Check laptop status?',screen:'Prepare a screenshot preview?',google:'Use a Google service?',github:'Use GitHub?',
    control:'Control the mouse and keyboard?',
  };
  if(!Object.hasOwn(titles,req.action)) return null;
  const account=['google','github'].includes(req.action);
  const page=!account && !['open','list','screen','device','control'].includes(req.action);
  const details=[];
  if(page) details.push('Tab '+tab+' · '+origin);
  if(req.action==='control') details.push([req.method,req.target,req.params].filter(Boolean).join(' · ').slice(0,300));
  else if(req.target) details.push(String(req.target));
  if(account) details.push(req.method || '',req.params || '');
  return {
    title:titles[req.action],detail:details.filter(Boolean).join('\n'),
    explanation:req.action==='screen'?'Choose a screen or window if prompted. A local preview will appear before anything is shared.':
      req.action==='device'?'Share operating system, processor, memory, available disk space and battery status with the selected model.':
      req.action==='control'?'Robin will move the pointer, click, scroll, or type once on your desktop as described above. This is never saved as an always-allowed rule.':
      req.action==='read'?'Up to 8,000 characters from this page will be shared with your selected model.':
      'Robin will share the result of this one action with your selected model.',
  };
}

// Only persist the operation, never request arguments, message bodies or query strings.
function permissionKey(req,origin=''){
  const {action,method,target}=req;
  if(action==='google' && /^[a-z]+$/.test(target||'') && /^[a-zA-Z]\w*(\.\w+)*$/.test(method||''))
    return 'Google · '+target+' · '+method;
  if(action==='github' && ['GET','PUT','POST','DELETE','PATCH'].includes(method) &&
      /^\/[a-zA-Z0-9_./-]+$/.test(target) && !target.includes('..'))
    return 'GitHub · '+method+' '+target;
  if(action==='device')return 'Device · system status';
  if(action==='screen')return 'Screen · prepare local preview';
  if(action==='control')return null;
  if(action==='list')return 'Browser · list tab titles';
  if(action==='open'){
    try{origin=new URL(target).origin;}catch{return null;}
  }
  if(['read','click','scroll','select','close','open','back','forward','reload'].includes(action) &&
     /^https?:\/\//.test(origin))return 'Browser · '+action+' · '+origin;
  return null;
}

class AccessRules {
  constructor(profile){
    this.path=require('node:path').join(profile,'desktop-permissions.json');
    this.mode='saved';
    this.rules=[];
    try{
      const data=JSON.parse(fs.readFileSync(this.path,'utf8'));
      if(data.version===1 && ['ask','saved','all'].includes(data.mode) &&
         Array.isArray(data.rules) && data.rules.every(rule=>typeof rule==='string')){
        this.mode=data.mode;
        this.rules=data.rules;
      }
    }catch(error){
      if(error.code!=='ENOENT')this.mode='ask';
    }
  }
  snapshot(){return {mode:this.mode,rules:[...this.rules]};}
  save(mode,rules){
    if(!['ask','saved','all'].includes(mode))throw Error('Invalid permission mode');
    const tmp=this.path+'.'+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify({version:1,mode,rules}),{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,this.path);
    this.mode=mode;
    this.rules=rules;
    return this.snapshot();
  }
  allows(key){
    return !!key && (this.mode==='all'||this.mode==='saved'&&this.rules.includes(key));
  }
  remember(key){
    if(!key || this.mode!=='saved')return false;
    this.save('saved',[...new Set([...this.rules,key])]);
    return true;
  }
  revoke(key){return this.save(this.mode,this.rules.filter(rule=>rule!==key));}
  disconnect(targets){
    const prefixes=targets.map(s=>s==='github'?'GitHub · ':'Google · '+s+' · ');
    const next=this.rules.filter(key=>!prefixes.some(prefix=>key.startsWith(prefix)));
    if(next.length!==this.rules.length)this.save(this.mode,next);
  }
}

// How long a question waits. What Robin does with the owner's own screen must be answered while it still looks the same.
const PATIENCE=600000,BRIEF=85000;
class Permissions {
  constructor(send,access=null) {this.access=access;this.send=send;this.queue=[];}
  ask(info,client,key=null,patience=PATIENCE) {
    if(!info || client.destroyed || this.queue.length>=8) return Promise.resolve(false);
    if(key && !info.images && this.access?.allows(key))return Promise.resolve(true);
    // With the window closed and no phone looking, a question still waits (the owner is told), except one about the screen.
    if(this.canShow && !this.canShow() && !(patience>BRIEF && !info.images && this.call)){client.unseen=true;return Promise.resolve(false);}
    const remember=key && !info.images && this.access?.mode==='saved'?key:null;
    return new Promise(resolve=>{
      const id=randomUUID();
      const cancel=()=>this.finish(id,false);
      const timer=setTimeout(()=>{client.unanswered=true;cancel();},patience);
      client.once('close',cancel);
      this.queue.push({client,info:{...info,id,remember},resolve:(allow,choice,always)=>{
        clearTimeout(timer);
        client.removeListener('close',cancel);
        if(!allow || client.destroyed) return resolve(false);
        if(always){
          try{return resolve(!!remember && this.access.remember(remember));}
          catch{return resolve(false);}
        }
        if(!info.images) return resolve(true);
        if(Array.isArray(choice)){
          const choices=[...new Set(choice.filter(i=>Number.isInteger(i) && info.images[i]))];
          return resolve(choices.length ? {choices} : false);
        }
        resolve(Number.isInteger(choice) && info.images[choice] ? {choice} : false);
      }});
      if(this.queue.length===1) this.send(this.queue[0].info);
      this.call?.(info);
    });
  }
  finish(id,allow,choice,always=false){
    const index=this.queue.findIndex(item=>item.info.id===id);
    if(index<0 || (allow && index!==0)) return false;
    this.queue.splice(index,1)[0].resolve(allow===true,choice,always===true);
    if(index===0) this.send(this.queue[0]?.info || null);
    return true;
  }
  clear(){
    for(const item of this.queue.splice(0)){item.client.unanswered=true;item.resolve(false);}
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
// Status panels the model asks to show. Plain text, with fixed limits.
function statusBoard(params){
  const text=(value,size)=>['string','number'].includes(typeof value)?String(value).replace(/\s+/g,' ').trim().slice(0,size):'';
  let data=params;
  try{if(typeof params==='string')data=JSON.parse(params);}catch{return null;}
  if(!Array.isArray(data?.groups))return null;
  const groups=data.groups.slice(0,8).map(group=>({label:text(group?.label,60),note:text(group?.note,160),...(Number.isInteger(group?.count)?{count:group.count}:{}),
    tone:['done','active','waiting','problem'].includes(group?.tone)?group.tone:'neutral',
    items:(Array.isArray(group?.items)?group.items:[]).slice(0,60)
      .map(item=>item&&typeof item==='object'?{name:text(item.name,80),note:text(item.note,80)}:{name:text(item,80),note:''})
      .filter(item=>item.name)})).filter(group=>group.label);
  return groups.length?{title:text(data.title,80),groups}:null;
}
module.exports={BRIEF,statusBoard,destination,gmailLink,sheetLink,sameSheet,samePage,AccessRules,permissionKey,bounds,describe,Permissions,navigation};
