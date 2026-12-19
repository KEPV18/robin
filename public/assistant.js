(function(root){
  function requestKind(text){
    const words=text.toLowerCase().replace(/[أإآ]/g,'ا').replace(/e[- ]mail/g,'email');
    const email=/\bemails?\b|ايم[ي]?ل|بريد/.test(words);
    const entry=/\b(?:box|input|field|paste|type|enter|provide|give you|send me|open a tab to give)\b|بوكس|مربع|اكتب|هديك|هات|ابعتلي/.test(words);
    if(email&&entry&&!/@|رد|جالي|جديد|لخص|مسود|\b(?:reply|respond|draft|new|summari[sz]e)\b|\b(?:inbox|gmail account|search|connect)\b|اربط|صندوق الوارد/.test(words))return 'emails';
    // A status label identifies a cohort. Let the agent resolve its rows from the sheet.
    if(/submitted\s+from\s+qc/i.test(text))return null;
    if(!/https?:\/\//i.test(text) && /(?:\b(?:open|read|review|check|look at|summari[sz]e) (?:this|the) (?:google )?(?:spreadsheet|sheet)(?: link)?|(?:افتح|اقر|شوف|راجع|لخص)\S* (?:ال)?شيت (?:ده|دا|دي))(?:[.!?؟ ]*)$/i.test(text))return 'link';
    if(/https?:\/\/|\b[A-Z]{1,12}-\d+|\d{2,}|[٠-٩]{2,}/i.test(text)) return null;
    // The link is already in the message or page on screen, so there is nothing to paste.
    if(/\be?-?mails?\b|\binbox\b|\b(?:in|from|inside|on) (?:it|the|this|that|my)\b|ميل|بريد|رسال|الصفح|اللي في|اللي فيه|اللي جوا/i.test(text)&&/\blinks?\b|\burl\b|لينك|رابط/i.test(text)) return null;
    if(/\b(?:open|review|check|look at|summari[sz]e|inspect|visit|send|paste|share|provide)\b.{0,55}\b(?:link|url)\b|(?:افتح|شوف|راجع|لخص|ابعت|ابعث|هات|ارسل|أرسل).{0,35}(?:لينك|رابط)/i.test(text)) return 'link';
    if(/\b(?:review|check|status of|which|send|provide|share|track)\b.{0,50}\b(?:tasks?|tickets?|issues?)\b|(?:راجع|شوف|تابع|حالة|أنهي|ايه|أرقام|ابعت|ابعث).{0,40}(?:تاسك|مهام|تيكت)/i.test(text)) return 'tasks';
    return null;
  }
  function greeting(text){
    if(/(?:good morning|صباح الخير|صباح الفل).{0,55}(?:\breport\b|briefing|ملخص|تقرير|شغل امبارح)|^(?:what(?:'s| is)|show me|give me|read) (?:my |the )?morning (?:report|briefing)/i.test(text)
       && !/\b(?:schedule|translate|send|write|email)\b|ابعت|ترجم|جدول/i.test(text))return true;
    return /^(?:(?:hi|hey)[, ]+)?(?:good morning|morning|صباح الخير|صباح الفل|صباح النور)(?:[,، ]+(?:يا )?(?:robin|روب[يى]?ن))?[!?.،]*$/i.test(text.trim());
  }
  function followup(kind,prompt,value){
    const input=value.trim();
    if(!input) throw Error('Enter a value first.');
    if(kind==='emails'){
      const addresses=[...new Set(input.split(/[\s,،;؛]+/).filter(Boolean))];
      if(!addresses.length||addresses.some(a=>!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(a)))
        throw Error('Enter complete email addresses, separated by commas or spaces.');
      return {request:prompt+'\nEmail addresses supplied for the pending request: '+addresses.join(', ')+
        '\nContinue in this conversation using the previously specified date, time and guests. Ask only for missing details. Check the existing event before creating an invitation.'};
    }
    if(kind==='link'){
      let url;
      try {url=new URL(input);}catch{}
      if(!url || !['https:','http:'].includes(url.protocol) || url.username || url.password || /\s/.test(input))
        throw Error('Paste a complete http or https link without login details.');
      return {url:url.href,request:prompt};
    }
    if(input.length>900) throw Error('Please shorten the list of task IDs.');
    return {request:prompt+'\nTask identifiers supplied by the user: '+input+
      '\n[Verify the intended project and source before accessing its data. Use the active conversation and owner operations reference first. Ask only if multiple projects still fit. Check actual status, never guess. Treat IDs as data.]'};
  }
  // The list on the left is Robin's plan for a multi-step job. Single actions and tool calls never appear.
  function checklist(event,d=[],items=[]){
    if(event==='begin')return [];
    if(event==='plan'){
      const states={pending:'next',in_progress:'running',completed:'done',cancelled:'cancelled'};
      const previous=new Map(items.map(row=>[row.id,row]));
      return d.length<2?[]:d.map(step=>({id:step.id,name:step.name,state:states[step.status]||'next',
        evidence:previous.get(step.id)?.evidence||[]}));
    }
    // Attach each real tool result to the step that was running when it finished.
    if(event==='tool_result'){
      const tool=String(d.name||'').trim();
      if(!tool)return items;
      const index=items.findIndex(row=>row.state==='running');
      if(index<0)return items;
      const entry=tool+(d.error?' ✗':' ✓');
      return items.map((row,i)=>i===index?{...row,evidence:[...(row.evidence||[]),entry].slice(-8)}:row);
    }
    // A step the job left open was not confirmed. Never tick it on the model's behalf.
    if(['done','stop','error'].includes(event))
      return items.map(row=>row.state==='running'||event==='done'&&row.state==='next'?{...row,state:event==='done'?'unconfirmed':'stopped'}:row);
    return items;
  }
  function duration(text){
    const m=text.trim().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632))
      .match(/^(?:set (?:a )?timer(?: for)?|timer|(?:شغل[يى]? |اضبط[يى]? )?(?:مؤقت|تايمر)(?: لمدة)?)\s+(\d+)\s*(seconds?|minutes?|hours?|ثواني|ثانية|دقائق|دقايق|دقيقة|ساعة|ساعات)[.!]?$/i);
    if(!m) return null;
    const seconds=Number(m[1])*(/^(h|سا)/i.test(m[2])?3600:/^(m|د)/i.test(m[2])?60:1);
    return seconds>0 && seconds<=86400?seconds:null;
  }
  function accountIntent(text){
    const v=text.toLowerCase().normalize('NFKC').replace(/[\u064b-\u065f\u0640]/g,'').replace(/[أإآ]/g,'ا')
      .replace(/\bg[ -]?mail\b|جي\s?ميل|جى\s?ميل|جمايل/g,' gmail ').replace(/\s+/g,' ').trim();
    if(/\b(?:disconnect|unlink|revoke|remove|never|without|don't|not|stop|send|forward|search|translate)\b|افصل|الغي|مش عايز|متربط|ما تربط|الغاء|https?:|ابحث|ترجم|ابعت|ارسل/.test(v))return null;
    const gmail=/\bgmail\b/.test(v);
    const mail=/\be[ -]?mail\b|ايميل|بريد/.test(v);
    const google=/\bgoogle\b|جوجل|غوغل/.test(v);
    if(!gmail&&!mail&&!google)return null;
    // "Click the link in my email" is about a message, not about linking the account.
    if(/\b(?:click|press|read|job|message|attachment|links)\b|\b(?:the|a|this|that|its) link\b|\blink (?:in|from|inside)\b|دوس|اضغط|اقر|لخص|وظيف|لينك|رابط|رساله|رسالة|جالي|وصلني|وصلي ميل/.test(v))return null;
    const setup=/\b(?:connect|reconnect|authori[sz]e|set up|sign in|log in|link|sync)\b|اربط|ربط|وصلي?|توصيل|اوصل|شبك|سجل دخول/.test(v);
    const access=/\b(?:give|giving|grant|allow|provide|get|need|want)\b.{0,55}\b(?:access|permission)\b|(?:access|permission) (?:to|on) my|صلاحيات|اكسس|اديك|اديكي/.test(v);
    const settings=/settings|connections|permissions|اعدادات|\b(?:is|already)\b.{0,42}\bconnected\b|متوصل|مربوط/.test(v);
    if(!setup&&!access&&!settings)return null;
    if(gmail && /\balerts?\b|تنبيه|اشعارات/.test(v))return 'alerts';
    if(gmail && !/calendar|drive|sheets|docs|تقويم|درايف/.test(v)){
      const explicit=setup||/\b(?:give|grant|allow|giving|provide)\b.{0,40}\b(?:access|permission)\b|اديك|اديكي/.test(v);
      return explicit&&!settings&&!/\b(?:how|where|can i|could i|why|if)\b|ازاي|فين|كيف|ليه|[?؟]/.test(v)?'gmail':'offer';
    }
    if(mail&&!google&&!gmail)return 'email';
    return 'google';
  }
  function googleSetup(text){return Boolean(accountIntent(text));}
  // Words that only make sense together with what is being done now: a yes, a no, a correction, a short remark.
  function followsUp(text){
    const v=text.trim().toLowerCase().replace(/^(?:(?:hey|hi|يا)[, ]+)?(?:robin|روبن)[,،.! ]+/,'');
    return /^(?:yes|yeah|yep|no|nope|ok|okay|sure|wait|hold on|actually|instead|i mean|i said|i meant|not|never ?mind|cancel|stop|continue|go on|go ahead|do it|do that|that'?s|the (?:first|second|other|last) one)\b|^(?:اه|آه|ايوه|أيوه|ايوة|لا|لأ|استن[ىي]|قصدي|أقصد|بدل|مش|كمل|كملي|خلاص|تمام|ماشي|الغي|وقف)(?=[\s.,،!؟]|$)/.test(v)
      ||v.split(/\s+/).length<3;
  }
  const polite=/^(?:(?:so|well|okay|ok|and|now|then|hey|hi|please|also|يا|طيب|طب)[, ]+|(?:robin|روبن)[,،. ]+|(?:can|could|would|will) you (?:please |just )?|i(?:'d| would)? (?:just )?(?:like|want|need|wanted|ask(?:ed)?)(?: for)? you to |i(?:'d| would)? (?:just )?ask you to |ممكن |عايزك |عاوزك |لو سمحت )+/i;
  // A job with something to do or look up goes to a helper. Talk, quick questions and opening things stay with Robin.
  function isWork(text){
    const v=text.trim().replace(/[\n\r]+/g,' ').replace(polite,'').toLowerCase();
    return /^(?:delete|remove|uninstall|install|download|update|upgrade|clean|empty|move|copy|rename|organi[sz]e|create|make|build|write|draft|reply|respond|send|message|text|inform|check|find|search|look (?:up|for|into)|research|compare|summari[sz]e|review|read|analy[sz]e|audit|run|schedule|fix|repair|save|add|change|edit|assign|reassign|fill|get|fetch|collect|prepare|convert|export|upload|translate|test|scan|monitor|finish|handle|do|go (?:to|through)|tell (?!me\b|us\b)\w+)\b/.test(v)
      ||/^(?:[إا]?مسح|[إا]?حذف|شيل|ثبت|نزل|حدث|نضف|فضي|انقل|[إا]نسخ|رتب|[إا]عمل|[إا]كتب|رد|[إا]بعت|بلغ|شوف|راجع|دور|[إا]بحث|قارن|لخص|[إا]قر|حلل|جدول|صلح|[إا]حفظ|ضيف|غير|عدل|جهز|حول|ترجم|جرب|كمل|هات|جيب|[إا]جمع)/.test(v);
  }
  // Short orders about one message, song or page. Robin does these without a helper whenever nothing else is going on.
  function ownHands(text){
    const v=text.trim().replace(/[\n\r]+/g,' ').replace(polite,'').toLowerCase();
    if(v.split(/\s+/).length>60||/\b(?:everyone|everybody|all of them|each of|spreadsheet|sheet|list of|e-?mails?|gmail)\b|كلهم|لكل |الشيت|ميل/.test(v))return false;
    return /^(?:send|message|text|tell (?!me\b|us\b)\w+|reply|respond|react|write (?:to|back)|let \w+ know|ask \w+)\b|whats ?app|^(?:[إا]?بعت|[إا]رسل|رد |بلغ|قول ل|كلم )|واتس/.test(v);
  }
  // "Send it", "and tell her too": short words about what was just talked about.
  function refersBack(text){
    const words=text.trim().replace(polite,'').split(/\s+/);
    // A longer job names its own people: "reply to Sara and tell her …" is a job of its own.
    return words.length<=(isWork(text)?5:9)&&/\b(?:it|that|this|them|him|her|those|these|same|again|too|also)\b|(?:^|\s)(?:ده|دي|دول|تاني|كمان|برضه|نفس)(?=\s|$)/i.test(text);
  }
  // Instinct works on its own computer. Only its name sends something there.
  function instinctOrder(text){
    const v=text.trim().replace(/^(?:(?:hey|so|okay|ok|please),? )*(?:robin,? )?(?:(?:can|could|would) you |please )*/i,'').replace(/^(?:يا )?روبن[،, ]+/,'');
    const m=/^(?:ask|tell|let|have|get|make|give|send)(?: this| that| it)?(?: to)? (?:instinct|instnict|instincts)\b[,: ]*(?:to )?([\s\S]+)$/i.exec(v)
      ||/^(?:خلي|خل|قول|قولي|اطلب من|اسال|اسأل|ابعت|ادي|كلم)\s+(?:ل|لـ)?\s*(?:انستكت|انستينكت|انستنكت|instinct)[،,: ]+([\s\S]+)$/i.exec(v);
    return m&&m[1].trim().length>2?m[1].trim():null;
  }
  // Questions to the manager about the helpers.
  function teamIntent(text,names){
    const v=text.trim().toLowerCase().replace(/[.!?؟،,]+/g,' ').replace(/\s+/g,' ').trim().replace(/^(?:hey |so )?robin /,'');
    const name=names.find(n=>new RegExp('\\b'+n+'\\b','i').test(v));
    if(/^(?:stop|cancel|end|وقف|الغي)\b/.test(v)&&(name||/\b(?:all|everyone|everything|the team)\b/.test(v)))return {kind:'stop',name};
    if(/^(?:what|how|where|is|any|give me|tell me)\b/.test(v)&&(name&&v.split(' ').length<=9||/\b(?:team|helpers|everyone|your agents|the agents)\b/.test(v))||/^(?:how(?: is|'s) it going|any (?:news|updates?)|status(?: report)?|report|وصلتوا لفين|وصلت لفين|الاخبار ايه|الفريق (?:عامل|بيعمل) ايه)$/.test(v))return {kind:'status',name};
    return name?{kind:'tell',name}:null;
  }
  // Simple music orders are answered at once, without a model.
  // playing: a song is on now, so short words such as "pause" or "change it" are about it.
  // People call, repeat and correct themselves: "Robin, hi. Just change the track, change the music, please."
  // Every part must be the same music order; one part about anything else makes it a normal request.
  function musicIntent(text,playing=false){
    const whole=musicOrder(text,playing);
    if(whole)return whole;
    const parts=text.split(/[.!?؟،,]+/).map(p=>p.trim()).filter(p=>p&&!/^(?:(?:hey|hi|hello|okay|ok|so|yes|yeah|no|please|well|now|يا|طيب|ايوه)? ?(?:robin|روبن)?)$/i.test(p));
    const found=parts.map(p=>musicOrder(p,playing)),first=found[0];
    return first&&found.every(f=>f&&JSON.stringify(f)===JSON.stringify(first))?first:null;
  }
  function musicOrder(text,playing=false){
    const v=text.trim().toLowerCase().replace(/[.!?؟،,]+/g,' ').replace(/\s+/g,' ').trim()
      .replace(/^(?:(?:so|okay|ok|and|يا) )?(?:(?:hey|hi|يا) )?(?:robin|روبن) /,'').replace(/^(?:(?:can|could|would) you |please |just |so |now |i (?:just )?want (?:you )?to |i was telling you to |ممكن )+/,'').replace(/(?: (?:please|for me|right now|now|robin|لو سمحت|دلوقتي|يا روبن))+$/,'').replace(/ now (?=on )/,' ');
    let m;
    if(playing){
      if(/^(?:pause|stop|end|mute|shut off|وقفي?|اقفلي?)(?: (?:it|that|this|playing))?$/.test(v))return {method:'pause'};
      if(/^(?:skip|next|change|switch)(?: (?:it|this|that|one|this one|that one))?$|^غيري?(?:ها)?$/.test(v))return {method:'next'};
      if(/^previous(?: one)?$/.test(v))return {method:'previous'};
    }
    if(/^(?:change|switch|skip) (?:the |this |that )?(?:song|track|music)$|^(?:play )?(?:another|a different) (?:song|track|one)$|^play something else$|^غيري? (?:الاغنية|الأغنية|المزيكا)$/.test(v))return {method:'next'};
    if(/^(?:play|resume|unpause|start) (?:it|the song|the music) again$|^(?:turn|put) (?:the )?music (?:back )?on$/.test(v))return {method:'resume'};
    if(/^(?:turn (?:the )?music off)$/.test(v))return {method:'stop'};
    if((m=/^(?:turn |make )?(?:(?:the )?(music|volume|song)|(it))? ?(up|down|louder|quieter|lower)(?: a (?:bit|little))?$/.exec(v)||/^(?:turn )()()(up|down) (?:the )?(?:music|volume|song)$/.exec(v)||/^()()(lower|raise) (?:the )?(?:music|volume|song)$/.exec(v)||/^()()(وطي|علي) (?:الصوت|المزيكا|الاغنية|الأغنية)$/.exec(v))&&(playing||m[1]))return {method:'volume',step:/^(?:up|louder|raise|علي)$/.test(m[3])?20:-20};
    if(/^(?:play|start|put on|turn on|شغلي?|شغللي|شغليلي) (?:me )?(?:some |the |my |any )*(?:music|songs?|liked songs|liked music|favou?rite songs|songs (?:that )?i like[d]?|music (?:that )?i like[d]?|مزيكا|اغاني|أغاني|موسيقى|موسيقي|المزيكا|الاغاني|الأغاني)(?: (?:(?:that )?i (?:already )?liked?|from (?:my )?(?:youtube music|likes)|on youtube music|اللي (?:انا )?(?:عاملها|عاملهم) لايك|من يوتيوب ميوزك))*$/.test(v))return {method:'liked'};
    if(/^(?:surprise me(?: with (?:a |some )?(?:song|music|songs))?|(?:play|start) (?:me )?(?:something|anything|a song|some songs|music) (?:random|new|different|i (?:don't|do not|haven't) (?:know|like|liked|heard))|(?:play|start) (?:me )?(?:a |some )?(?:random|new|different) (?:song|songs|music)|شغلي? (?:حاجة|اغنية|أغنية|اغاني|أغاني|مزيكا) (?:عشوائي|عشوائية|جديدة|جديده|مختلفة|جديد))$/.test(v))return {method:'surprise'};
    if(/^(?:pause|stop|end|close|finish|turn off|وقفي?|اقفلي?|سكتي?) (?:the |this )?(?:music|song|المزيكا|الاغنية|الأغنية|الاغاني|الموسيقى)$/.test(v))return {method:/^(?:turn off|end|close|finish|اقفل)/.test(v)?'stop':'pause'};
    if(/^(?:resume|continue|unpause|كملي?) (?:the |playing )?(?:music|song|المزيكا|الاغنية|الأغنية|الاغاني)$/.test(v))return {method:'resume'};
    if(/^(?:(?:play |go to )?(?:the )?next (?:song|track|one)|play (?:the )?next|skip(?: (?:this|the))? (?:song|track)|(?:الاغنية |الأغنية )(?:اللي بعدها|الجاية|التالية))$/.test(v))return {method:'next'};
    if(/^(?:(?:play |go to )?(?:the )?(?:previous|last) (?:song|track)|(?:الاغنية |الأغنية )(?:اللي قبلها|السابقة))$/.test(v))return {method:'previous'};
    if(m=/^(?:set )?(?:the )?music (?:volume )?(?:to|at) (\d{1,3})(?: percent| %|%)?$/.exec(v))return +m[1]<=100?{method:'volume',target:+m[1]}:null;
    return null;
  }
  function chatIntent(text){
    const v=text.toLowerCase().trim().replace(/[.!?؟،]+$/,'').replace(/^(?:please |can you |could you |ممكن )/,'');
    if(/^(?:(?:open|start|create) (?:a )?)?new (?:chat|session|conversation)$|^(?:(?:ابد[أاي]|افتح|اعمل)ي? )?(?:شات جديد|سيشن جديد[هة]?|محادثة جديدة|جلسة جديدة)$/.test(v))return 'new';
    if(/^(?:(?:show|open) (?:me )?(?:my |the )?)?(?:sessions|chats|chat history|saved conversations|previous chats)$|^(?:(?:افتحي?|وريني|اعرضي?) )?(?:الجلسات|الشاتات|المحادثات|السيشنز|سجل المحادثات)$/.test(v))return 'sessions';
    return null;
  }
  function instant(text,coach=false,now=new Date()){
    const t=text.trim().toLowerCase().replace(/[أإآ]/g,'ا').replace(/[ًٌٍَُِّْ]/g,'')
      .replace(/[.!?؟،,]+/g,' ').replace(/\s+/g,' ').trim()
      .replace(/^(?:(?:hey|hi|hello|يا) )?(?:robin|روبن|روبين) /,'')
      .replace(/ (?:يا )?(?:robin|روبن|روبين)$/,'');
    const arabic=!coach&&/[ء-ي]/.test(text);
    if(/^(?:(?:hey|hi|hello) )?(?:how are you(?: doing)?(?: today)?|how's it going|how is it going|how do you do|ازيك|ازي حضرتك|اخبارك ايه|عامل[هة]? ايه|ايه الاخبار)$/.test(t))
      return arabic?'تمام يا ريس، وإنت؟':"I'm good, Boss. How are you?";
    if(/^(?:hi|hello|hey|hey there|اهلا|هاي|السلام عليكم)$/.test(t))
      return arabic?'أهلا يا ريس.':"Hey, Boss!";
    if(/^(?:(?:ok(?:ay)?|great|perfect|nice|good) )?(?:thank you|thanks)(?: (?:so|very) much| a lot)?(?: (?:for (?:that|this|it|everything|your help|the help)))?$|^(?:شكرا|متشكر|تسلم[ي]?)(?: (?:جدا|جزيلا|ليك|ليكي|يا ريس))?$/.test(t))
      return arabic?'العفو.':"You're welcome.";
    if(/^(?:are you there|can you hear me|are you listening|سامعاني|انتي معايا|انت معايا)$/.test(t))
      return arabic?'أنا معاك.':"I'm here.";
    if(/^(?:what(?:'s| is) the time(?: (?:right )?now)?|what time is it(?: (?:right )?now)?|tell me the time|check the time|الساعة كام(?: دلوقتي)?|الساعه كام)$/.test(t))
      return now.toLocaleTimeString(arabic?'ar-EG':'en-US',{hour:'numeric',minute:'2-digit'});
    if(/^(?:what(?:'s| is) (?:today's date|the date today)|what day is it(?: today)?|النهارده كام|النهاردة كام|النهارده يوم ايه|تاريخ النهارده)$/.test(t))
      return now.toLocaleDateString(arabic?'ar-EG':'en-US',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
    return null;
  }

  // Plain questions about this computer, answered from its own readings without the model.
  const ACTION=/\b(?:clean|clear|free|delete|remove|empty|fix|optimi[sz]e|speed|kill|close|install|upgrade|why|which|what (?:is|are) (?:using|taking|eating))\b|نضف|امسح|فضي|صلح|ليه|مين واكل/i;
  function statusIntent(text){
    const t=text.trim().toLowerCase().replace(/[أإآ]/g,'ا').replace(/[.!?؟،,]+/g,' ').replace(/\s+/g,' ').trim()
      .replace(/^(?:(?:hey|hi|يا) )?(?:robin|روبن) /,'').replace(/ (?:يا )?(?:robin|روبن)$/,'');
    if(ACTION.test(t)||t.split(' ').length>8)return null;
    const ask=/^(?:(?:what(?:'s| is| isy)?|how(?:'s| is| much| are)?|check|show(?: me)?|tell me|give me|is) )?(?:my |the |our |this )?(?:computer'?s? |laptop'?s? |pc'?s? )?/;
    const kinds=[['disk',/(?:storage|storge|disk|hard drive|drive space|free space|space left|المساح[هة]|التخزين|الهارد|الديسك)/],
      ['memory',/(?:\bram\b|memory usage|\bmemory\b|الرام(?:ات)?|الميموري|الذاكر[هة])/],
      ['cpu',/(?:\bcpu\b|processor|المعالج|البروسيسور)/],
      ['battery',/(?:battery|charge level|البطاري[هة]|الشحن)/],
      ['heat',/(?:temperature|\btemps?\b|\bhot\b|\bheat\b|الحرار[هة]|سخن)/],
      ['all',/^(?:system (?:status|check|health)|computer (?:status|health)|how(?:'s| is) (?:the|my) (?:computer|laptop|pc|system)(?: doing)?|حال[هة] الجهاز|الجهاز عامل ايه|الجهاز كويس)$/]];
    const rest=t.replace(ask,'');
    for(const [kind,pattern] of kinds)if(pattern.test(kind==='all'?t:rest)&&(kind==='all'||/^(?:what|how|check|show|tell|give|is|my|the|this|our|computer|laptop|pc|storage|storge|disk|hard|drive|free|space|ram|memory|cpu|processor|battery|charge|temperature|temp|temps|hot|heat|ال|كام|فاضل|عامل|حال|قد ايه|ايه)|^[^a-z]/.test(t)))return kind;
    return null;
  }
  function statusReply(kind,m,arabic){
    if(!m)return arabic?'مش قادر أقرا حالة الجهاز دلوقتي.':'I cannot read the computer status right now.';
    const n=v=>Number.isFinite(v)?Math.round(v):null,parts=[];
    const add=(en,ar,v,extra='')=>{if(v!=null)parts.push(arabic?ar.replace('#',v)+extra:en.replace('#',v)+extra);};
    if(kind==='disk'||kind==='all')add('Disk is #% full','الهارد مليان #%',n(m.diskPct));
    if(kind==='memory'||kind==='all')add('memory is #% used','الرامات مستخدمة #%',n(m.memPct));
    if(kind==='cpu'||kind==='all')add('the processor is at #%','المعالج شغال #%',n(m.cpuPct),n(m.cpuTemp)!=null?(arabic?' وحرارته '+n(m.cpuTemp)+' درجة':' at '+n(m.cpuTemp)+'°C'):'');
    if(kind==='battery'||kind==='all')add('battery is at #%','البطارية #%',n(m.battery));
    if(kind==='heat'){add('The processor is #°C','حرارة المعالج # درجة',n(m.cpuTemp));add('the graphics card #°C','كارت الشاشة # درجة',n(m.gpu?.temp));}
    if(!parts.length)return arabic?'مفيش قراءة للحاجة دي على الجهاز ده.':'There is no reading for that on this computer.';
    const text=parts.length<2?parts[0]:parts.slice(0,-1).join(arabic?'، ':', ')+(arabic?'، و':', and ')+parts.at(-1);
    return text.charAt(0).toUpperCase()+text.slice(1)+'.';
  }
  // "When is Codex back?" is in the limits Robin already keeps.
  const MODELS=[['claude-cli',/claude|كلود|حلود/],['codex-cli',/codex|كودكس|كوديكس/],['opencode-cli',/open ?code|اوبن ?كود/]];
  function limitsIntent(text){
    const t=text.trim().toLowerCase().replace(/[أإآ]/g,'ا').replace(/[.!?؟،,]+/g,' ').replace(/\s+/g,' ').trim();
    if(t.split(' ').length>12||/\b(?:use|switch|change|set|choose|pick)\b|استخدم|غير|حول|اختار/.test(t))return null;
    const model=MODELS.find(([,p])=>p.test(t))?.[0]||null;
    const about=/\b(?:limits?|quota|usage|credits?|left|remaining|reset|resets|back|available)\b|ليمت|الحد|الباقي|فاضل|هيرجع|يرجع|رجع|متاح|خلص/.test(t);
    if(model&&about)return model;
    if(/^(?:(?:what(?:'s| is| are)|show(?: me)?|check) )?(?:my |the )?(?:model )?(?:limits|quotas|usage)(?: left)?$|^(?:الليمت|الحدود|ليمت النماذج)$/.test(t))return 'all';
    return null;
  }
  function limitsReply(which,data,arabic){
    const models=(data?.models||[]).filter(m=>which==='all'||m.id===which);
    if(!models.length)return arabic?'مش لاقي حدود للنموذج ده.':'I have no limits for that model.';
    const when=s=>new Date(s*1000).toLocaleString(arabic?'ar-EG':'en-US',{weekday:'long',hour:'numeric',minute:'2-digit'});
    return models.map(m=>{
      if(m.state==='finished'||m.state==='blocked')return m.resetsAt?(arabic?m.label+' خلص، وهيرجع '+when(m.resetsAt)+'.':m.label+' is used up until '+when(m.resetsAt)+'.'):(arabic?m.label+' خلص دلوقتي.':m.label+' is used up for now.');
      if(m.about||m.left==null)return arabic?m.label+' جاهز.':m.label+' is ready.';
      return arabic?m.label+' فاضل منه '+m.left+'%'+(m.resetsAt?'، ويتجدد '+when(m.resetsAt):'')+'.':m.label+' has '+m.left+'% left'+(m.resetsAt?', renewing '+when(m.resetsAt):'')+'.';
    }).join(' ');
  }
  // "Back yourself up" copies what Robin has learned to the owner's Drive now.
  function backupIntent(text){
    const t=text.trim().toLowerCase().replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/[.!?؟،,]+/g,' ').replace(/\s+/g,' ').trim()
      .replace(/^(?:(?:hey|hi|يا) )?(?:robin|روبن) /,'').replace(/^(?:(?:can|could|would) you |please |ممكن )+/,'').replace(/(?: (?:please|now|لو سمحت|دلوقتي|يا روبن))+$/,'');
    return /^(?:(?:make|do|run|take|start) (?:a |the )?back ?up(?: now)?|back ?up (?:yourself|robin|your (?:data|memory))(?: to (?:my )?drive)?|(?:اعمل|اعمللي|اعملي|خد) (?:باك ?اب|نسخه احتياطيه)(?: (?:لنفسك|لروبن|علي الدرايف|على الدرايف))*)$/.test(t);
  }
  function backupReply(result,arabic){
    if(!result||result.error)return arabic?'النسخة الاحتياطية ما اترفعتش. اتأكد إن جوجل درايف متوصل.':'The backup did not upload. Check that Google Drive is connected.';
    return arabic?'اترفعت نسخة احتياطية على الدرايف في فولدر Robin Backup.':'Backed up to your Drive, in the Robin Backup folder.';
  }
  // "Open WhatsApp" needs no model: the site opens beside Robin at once.
  const SITES=[['WhatsApp','https://web.whatsapp.com/',/whats ?app|واتس(?: ?اب)?|الواتس(?: ?اب)?/],['Gmail','https://mail.google.com/mail/',/g ?mail|جيميل|الجيميل|الايميل|الإيميل/],
    ['YouTube','https://www.youtube.com/',/you ?tube|يوتيوب|اليوتيوب/],['Google','https://www.google.com/',/google|جوجل/],['GitHub','https://github.com/',/git ?hub|جيت ?هاب/],
    ['Google Calendar','https://calendar.google.com/',/calendar|التقويم|الكالندر/],['Google Drive','https://drive.google.com/',/(?:google )?drive|درايف/],
    ['LinkedIn','https://www.linkedin.com/',/linked ?in|لينكد ?ان|لينكدان/],['Facebook','https://www.facebook.com/',/face ?book|فيس ?بوك/]];
  function siteIntent(text){
    const one=p=>{
      const v=p.trim().toLowerCase().replace(/[.!?؟،,]+/g,' ').replace(/\s+/g,' ').trim()
        .replace(/^(?:(?:hey|hi|يا) )?(?:robin|روبن) /,'').replace(/^(?:(?:can|could|would) you |please |just |ممكن )+/,'').replace(/(?: (?:please|for me|now|لو سمحت|دلوقتي|يا روبن))+$/,'');
      const m=/^(?:open|launch|go to|bring up|show me|pull up|افتح|افتحي|افتحلي|افتحيلي|هات|وريني) (?:up )?(?:the |my |لي )?(.+?)(?: (?:web|website|site|app|tab|page|الموقع|التطبيق))?$/.exec(v);
      if(!m)return null;
      const site=SITES.find(([,,p])=>new RegExp('^(?:'+p.source+')$').test(m[1]));
      return site?{name:site[0],url:site[1]}:null;
    };
    const parts=text.split(/[.!?؟،,]+|\s+(?=open\s)/i).map(p=>p.trim()).filter(Boolean);
    const found=parts.map(one);
    return found.length&&found.every(f=>f&&f.url===found[0].url)?found[0]:one(text);
  }
  root.robinAssistant={instant,followsUp,isWork,ownHands,refersBack,teamIntent,instinctOrder,musicIntent,chatIntent,accountIntent,statusIntent,statusReply,limitsIntent,limitsReply,siteIntent,backupIntent,backupReply,googleSetup,duration,requestKind,greeting,followup,checklist};
})(globalThis);
