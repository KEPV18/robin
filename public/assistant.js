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
    if(/^(?:thank you(?: so much)?|thanks(?: a lot)?|شكرا|متشكر|تسلم[ي]?)$/.test(t))
      return arabic?'العفو.':"You're welcome.";
    if(/^(?:are you there|can you hear me|are you listening|سامعاني|انتي معايا|انت معايا)$/.test(t))
      return arabic?'أنا معاك.':"I'm here.";
    if(/^(?:what(?:'s| is) the time(?: now)?|what time is it(?: now)?|tell me the time|check the time|الساعة كام(?: دلوقتي)?|الساعه كام)$/.test(t))
      return now.toLocaleTimeString(arabic?'ar-EG':'en-US',{hour:'numeric',minute:'2-digit'});
    if(/^(?:what(?:'s| is) (?:today's date|the date today)|what day is it(?: today)?|النهارده كام|النهاردة كام|النهارده يوم ايه|تاريخ النهارده)$/.test(t))
      return now.toLocaleDateString(arabic?'ar-EG':'en-US',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
    return null;
  }
  root.robinAssistant={instant,chatIntent,accountIntent,googleSetup,duration,requestKind,greeting,followup,checklist};
})(globalThis);
