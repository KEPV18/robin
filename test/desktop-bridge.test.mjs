import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

test('desktop starts voice, respects coach toggle, routes tabs, and waits for done before speaking', async () => {
  const store=new Map(), controls=[], callbacks={}, events={}, jobs=[], audio=[], urls=[];
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const element=()=>({style:{},dataset:{},classList:{toggle(){}},append(...items){controls.push(...items);},
    replaceChildren(...items){this.children=items;},addEventListener(key,fn){this[key]=fn;},setAttribute(){},after(){},
    querySelector(selector){if(selector==='ol')return this.ol??=(element());if(selector==='.model-name')return this.modelName??=(element());return {};}});
  const nodes=new Map();
  const document={readyState:'complete',getElementById:id=>{
    if(!nodes.has(id))nodes.set(id,element());
    return nodes.get(id);
  },querySelector(){return null;},createElement:element};
  let receive,changeState;
  const accounts=[],panels=[],edits=[],captions=[],modes=[],quietMsgs=[],quietDone=[];
  const diveCalls=[],divePrompts=[],diveCaptions=[],approvals=[];
  let active='restored-chat',configured=true,allowChoose=false,pilotResult=null;
  let policy={mode:'saved',rules:['Google · calendar · events.list']};
  const grants={gmail:false,drive:false,calendar:'calendar',docs:false,github:false,gmail_alerts:false};
  const ctx=vm.createContext({
    document,crypto,CustomEvent,dispatchEvent(){},setInterval(){},clearTimeout(){},setTimeout(fn,ms){if(ms===1500)callbacks.ack=fn;},
    localStorage:{getItem:key=>store.get(key),setItem:(key,value)=>store.set(key,value),removeItem:key=>store.delete(key)},
    addEventListener:(key,fn)=>callbacks[key]=fn,
    robinOpenPanel:key=>panels.push(key),
    robinSetTranscript:t=>captions.push(t),
    robinSetMode:m=>modes.push(m),
    robinDesktop:{
      async manageChat(action,id,value){
        edits.push([action,id,value]);
        if(['select','new'].includes(action))active=id;
        return {active,title:action==='new'?'':(action==='select'?'Past session':'My project'),last:'Saved caption'};
      },
      async accessRules(action,value){
        if(action==='mode')policy.mode=value;
        if(action==='revoke')policy.rules=policy.rules.filter(rule=>rule!==value);
        return policy;
      },
      googleSignIn(fn){callbacks.googleSignIn=fn;},
      async account(action,target){
        if(action==='status')return {...grants};
        if(action==='client')return configured;
        if(action==='createClient')return {opened:true};
        if(action==='choose'){
          if(!allowChoose)return undefined;
          configured=true;
        }
        if(['connect','choose'].includes(action) && configured)for(const id of target)grants[id]=true;
        accounts.push([action,...(Array.isArray(target)?target:[target])]);return {message:'ok'};
      },
      async history(id){return id?[{role:'user',at:1,text:'Earlier prompt'}]:[{id:'old-session',at:1,title:'Past session'}];},
      subscribe(state,command){changeState=state;receive=command;},
      async audio(cmd){audio.push(cmd); return {state:'ready'};},
      plan(fn){callbacks.plan=fn;},
      watch(update,permission){callbacks.watchEvent=update;callbacks.permissionState=permission;},
      async activity(){return {unread:0,items:[],jobs:[]};},
      async open(site){urls.push(site);return {tab:1};},
      async dive(action,value){
        diveCalls.push(value===undefined?[action]:[action,value]);
        if(action==='start')return {ok:true,active:true,test:value?.source==='test',screens:[{name:'eDP-1',label:'eDP-1 · 2048×1280 at 0,0'}]};
        if(action==='stop')return {ok:true,active:false,stopped:true};
        if(action==='pause')return {ok:true,active:true,paused:true};
        if(action==='resume')return {ok:true,active:true,paused:false};
        if(action==='pilot')return pilotResult??{fallback:true};
        return {active:true};
      },
      divePrompt(request){divePrompts.push(request);return true;},
      diveCaption(text){diveCaptions.push(text);return true;},
      diveState(fn){callbacks.diveState=fn;},
      diveInput(fn){callbacks.diveInput=fn;},
      diveApprovalDecision(fn){callbacks.diveApprovalDecision=fn;},
    },
    EventSource:class {addEventListener(key,fn){const previous=events[key];events[key]=e=>{previous?.(e);fn(e);};} close(){}},
    async fetch(url,opts){
      if(url==='/api/jobs') jobs.push(JSON.parse(opts.body));
      if(url.endsWith('/approve')){
        approvals.push(JSON.parse(opts.body));
        return {ok:true,json:async()=>({resolved:true})};
      }
      if(url==='/api/settings') return {ok:true,json:async()=>({provider:'opencode-cli',model:'opencode/deepseek-v4.1-flash-free',providers:[{id:'opencode-cli',label:'OpenCode · free model'}]})};
      if(url==='/api/agent') return {ok:true,json:async()=>({up:true})};
      return {ok:true,json:async()=>({ok:true,up:true,job:{id:'id'}})};
    },
  });
  ctx.window=ctx;
  for (const name of ['coach','assistant','bridge']) vm.runInContext(fs.readFileSync(new URL('../public/'+name+'.js',import.meta.url),'utf8'),ctx);
  await tick();
  assert.equal(nodes.get('modelBadge').querySelector('.model-name').textContent,'OpenCode · deepseek-v4.1-flash-free');
  assert.match(nodes.get('modelBadge').title,/Active model: opencode\/deepseek-v4\.1-flash-free/);
  assert.equal(nodes.get('modelBadge').dataset.state,'online');
  assert.equal(captions[0],'Saved caption');
  assert.equal(nodes.get('currentChatName').textContent,'My project');
  assert.equal(store.get('robin.conversation'),'restored-chat');
  assert.ok(audio.includes('init'));
  assert.equal(audio.find(item=>item.language).interruptions,true);
  changeState({state:'speaking'});
  ctx.robinBridge.listen();
  assert.equal(audio.at(-1),'listen');
  changeState({state:'ready'});
  // "Speaking" ends with the voice: listening again right after a short sentence must not still read "Speaking".
  changeState({state:'speaking'});
  assert.equal(modes.at(-1),'speaking');
  changeState({state:'listening',followUp:true});
  assert.equal(modes.at(-1),'listening');
  changeState({state:'ready'});
  receive({text:'Timer 3 minutes'});
  await tick();
  assert.match(audio.at(-1).say,/180/);
  assert.equal(JSON.parse(store.get('robin.localBoard')).length,1);
  receive({text:'Connect my Google account'});
  await tick();
  assert.equal(panels.at(-1),'security');
  callbacks['robin:panel']({detail:{key:'security'}});
  await tick();
  assert.equal(accounts.length,0);
  await controls.find(item=>item.textContent==='Allow all desktop actions').click();
  assert.match(nodes.get('googleButton').textContent,/ALL ON/);
  await controls.findLast(item=>item.textContent==='Saved permissions only').click();
  assert.doesNotMatch(nodes.get('googleButton').textContent,/ALL ON/);
  await controls.findLast(item=>item.textContent==='Revoke · Google · calendar · events.list').click();
  assert.equal(policy.rules.length,0);
  callbacks.googleSignIn();
  assert.match(audio.at(-1).say,/another screen/);
  const connect=controls.find(item=>item.textContent==='Connect Google');
  assert.equal(connect.disabled,true);
  await connect.click();
  assert.equal(accounts.length,0);
  const boxes=controls.filter(item=>item.type==='checkbox');
  const [all,gmail,drive,docs]=boxes.slice(-4);
  all.checked=true;all.onchange();
  assert.ok(gmail.checked && drive.checked && docs.checked && !connect.disabled);
  docs.checked=false;docs.onchange();
  assert.ok(all.indeterminate && !all.checked);
  all.checked=false;all.onchange();
  assert.ok(connect.disabled && !gmail.checked && !drive.checked);
  all.checked=true;all.onchange();
  await connect.click();
  assert.deepEqual(accounts,[['connect','gmail','drive','docs']]);
  assert.equal(audio.at(-1).say,'Google connected.');
  grants.gmail=false;
  configured=false;
  receive({text:'Connect my Gmail please'});
  await tick();
  assert.equal(accounts.length,1);
  assert.match(audio.at(-1).say,/Connect Google/);
  callbacks['robin:panel']({detail:{key:'security'}});
  await tick();
  const single=controls.findLast(item=>item.textContent==='Connect Google');
  assert.equal(single.disabled,false);
  await single.click();
  assert.equal(accounts.length,1);
  await controls.find(item=>item.textContent==='Choose setup file').click();
  assert.equal(accounts.length,1);
  await controls.findLast(item=>item.textContent==='Create new client in Google Cloud').click();
  assert.match(audio.at(-1).say,/Google Cloud/);
  allowChoose=true;
  await controls.findLast(item=>item.textContent==='Choose setup file').click();
  assert.deepEqual(accounts.at(-1),['choose','gmail']);
  assert.equal(audio.at(-1).say,'Google connected.');
  assert.equal(jobs.length,0);
  const quiet=nodes.get('quietNow');
  changeState({state:'speaking'});
  assert.equal(quiet.hidden,false);
  assert.equal(quiet.textContent,'■ SILENCE');
  quiet.onclick();
  assert.equal(audio.at(-1),'cancel');
  changeState({state:'ready'});
  assert.equal(quiet.hidden,true);
  receive({text:'Open Google.'});
  await tick();
  assert.deepEqual(urls,['https://www.google.com/']);
  for(const [command,query] of [
    ["Could you open Google Chrome and search for product news, okay?", "product news"],
    ['Could you open Google Chrome and search for weather forecast?', 'weather forecast'],
    ['Open Google and search for product latest news.', 'product latest news'],
    ['Search Google for C++ & Java', 'C++ & Java'],
    ['افتح جوجل وابحث عن حالة الطقس','حالة الطقس'],
    ['دوري على جوجل عن حالة الطقس','حالة الطقس'],
  ]){
    receive({text:command});
    await tick();
    const url=new URL(urls.at(-1));
    assert.equal(url.origin,'https://www.google.com');
    assert.equal(url.pathname,'/search');
    assert.equal(url.searchParams.get('q'),query);
    assert.ok(audio.at(-1).followUp);
  }
  assert.equal(jobs.length,0);
  callbacks['robin:panel']({detail:{key:'voice'}});
  controls.find(item=>item.textContent==='Voice interruption · ON').click();
  assert.equal(audio.at(-1).interruptions,false);
  assert.equal(store.get('robin.interrupt.v2'),'off');
  const toggle=controls.find(item=>item.textContent==='English Coach · OFF');
  toggle.click();
  assert.equal(store.get('robin.coach'),'on');
  receive({text:'Yesterday I go home.',uncertain:['home','invalid-word!!!']});
  await tick();
  callbacks.ack();
  assert.equal(audio.at(-1).say,"I'm on it.");
  assert.equal(audio.at(-1).followUp,false);
  // The owner's case: "I'm on it" is spoken, the voice stops, the request keeps running.
  // The status must show the work, not a voice that already stopped.
  changeState({state:'speaking'});
  assert.equal(modes.at(-1),'speaking');
  changeState({state:'listening'});
  assert.equal(modes.at(-1),'thinking');
  changeState({state:'ready'});
  assert.equal(modes.at(-1),'thinking');
  assert.match(jobs[0].prompt,/Yesterday I go home/);
  assert.match(jobs[0].prompt,/Reply entirely in English/);
  assert.match(jobs[0].prompt,/unsure about home/);
  assert.doesNotMatch(jobs[0].prompt,/invalid-word/);
  const toolCount=audio.length;
  callbacks.plan({items:[{id:'step-1',name:'Inspect folder',status:'in_progress'},{id:'step-2',name:'Report',status:'pending'}],session:''});
  events.tool_start({data:JSON.stringify({name:'terminal',args:{preview:'ls'}})});
  events.tool_result({data:JSON.stringify({name:'terminal',error:true})});
  const planRows=nodes.get('taskList').querySelector('ol').children;
  assert.equal(planRows.length,2);
  assert.equal(nodes.get('taskList').hidden,false);
  assert.equal(nodes.get('planHead').hidden,false);
  assert.equal(nodes.get('planCount').textContent,'0 of 2 done');
  assert.equal(nodes.get('planNow').textContent,'Now: Inspect folder');
  assert.equal(nodes.get('planTrack').dataset.state,'running');
  assert.equal(planRows[0].dataset.evidence,'terminal ✗');
  assert.match(store.get('robin.checklists'),/terminal ✗/);
  assert.equal(audio.length,toolCount,'tools are never narrated');
  events.answer({data:JSON.stringify({text:'I went home.'})});
  assert.equal(audio.some(x=>x.say==='I went home.'),false);
  events.done({data:'{}'});
  assert.ok(audio.some(x=>x.say==='I went home.' && x.followUp===true));
  events.job_end();
  toggle.click();
  receive({text:'Hello'});
  await tick();
  assert.equal(jobs.length,1);
  assert.equal(audio.at(-1).say,'Hey, Boss!');
  receive({text:'Tell me about the moon'});
  await tick();
  assert.equal(jobs[1].prompt,'Tell me about the moon\n[Reply in English]');
  assert.equal(jobs[0].sessionId,jobs[1].sessionId);
  events.done({data:'{"aborted":true}'});
  events.job_end();
  changeState({state:'muted',muted:true});
  const beforeMute=jobs.length;
  receive({text:'Should never be accepted'});
  await tick();
  assert.equal(jobs.length,beforeMute);
  await ctx.robinBridge.run('Typed request');
  events.answer({data:'{"text":"Typed response"}'});
  events.done({data:'{}'});
  assert.ok(audio.some(x=>x.say==='Typed response' && !x.followUp));
  events.job_end();
  changeState({state:'ready',muted:false});
  const beforeGreeting=audio.length;
  let release;
  ctx.robinDesktop.morning=()=>new Promise(resolve=>{release=resolve;});
  delete callbacks.ack;
  receive({text:'Good morning, Robin!'});
  assert.equal(audio.at(-1).say,'Good morning, Boss!');
  assert.equal(audio.at(-1).followUp,false);
  release({yesterday:[]});
  await tick();
  assert.equal(captions.at(-1),'Good morning, Boss!');
  assert.match(jobs.at(-1).prompt,/Skip greetings and acknowledgements/);
  assert.notEqual(jobs.at(-1).sessionId,jobs.at(-2).sessionId,'the first good morning of a day starts a new chat');
  assert.equal(store.get('robin.morning'),new Date().toDateString());
  assert.equal(callbacks.ack,undefined);
  assert.equal(audio.length,beforeGreeting+1);
  events.answer({data:'{"text":"Yesterday you finished your review."}'});
  events.done({data:'{}'});
  assert.equal(audio.at(-1).say,'Yesterday you finished your review.');
  assert.equal(audio.at(-1).followUp,true);
  events.job_end();
  controls.find(item=>item.textContent==='Continuous conversation · ON').click();
  receive({text:'A single turn'});
  await tick();
  events.answer({data:'{"text":"Single reply"}'});
  events.done({data:'{}'});
  assert.ok(audio.some(x=>x.say==='Single reply' && !x.followUp));
  events.job_end();
  receive({text:'Find the latest news about product'});
  await tick();
  assert.match(audio.at(-1).say,/latest news about product/,'work gets a conversation of its own, and Robin says what he took on');
  assert.equal(audio.at(-1).followUp,false);
  events.job_end();
  controls.find(item=>item.textContent==='Spoken acknowledgements · ON').click();
  const count=audio.length;
  receive({text:'Check the time'});
  await tick();
  assert.equal(audio.length,count+1);
  assert.match(audio.at(-1).say,/\d+:\d+/);
  receive({text:'Review the project'});
  await tick();
  assert.equal(audio.length,count+1);
  events.job_end();
  assert.equal(nodes.get('sessionDock').hidden,false);
  nodes.get('sessionsButton').onclick();
  assert.equal(panels.at(-1),'sessions');
  callbacks['robin:panel']({detail:{key:'sessions'}});
  await tick();
  const more=controls.find(item=>item.textContent==='⋯');
  more.click();
  await controls.find(item=>item.textContent==='Pin').click();
  assert.deepEqual(edits.at(-1),['pin','old-session',true]);
  controls.find(item=>item.textContent==='Delete').click();
  assert.equal(edits.at(-1)[0],'pin');
  assert.ok(controls.find(item=>item.textContent==='Delete permanently'));
  await controls.find(item=>item.textContent?.endsWith('Past session')).click();
  assert.equal(nodes.get('currentChatName').textContent,'Past session');
  await ctx.robinBridge.run('Resume');
  assert.equal(jobs.at(-1).sessionId,'old-session');
  events.job_end();
  await nodes.get('newChatButton').onclick();
  assert.equal(panels.at(-1),'sessions');
  assert.equal(nodes.get('currentChatName').textContent,'New chat');
  await ctx.robinBridge.run('Fresh');
  assert.notEqual(jobs.at(-1).sessionId,'old-session');
  assert.equal(store.get('robin.conversation'),jobs.at(-1).sessionId);
  events.job_end();
  const beforeSheet=jobs.length;
  const sheet='https://docs.google.com/spreadsheets/d/sample-file-id/edit#gid=24';
  ctx.robinDesktop.open=async()=>({error:'No access to spreadsheet.'});
  await ctx.robinBridge.run('Review '+sheet);
  assert.equal(captions.at(-1),'No access to spreadsheet.');
  assert.equal(jobs.length,beforeSheet);
  ctx.robinDesktop.open=async()=>({tab:5,sheet:true,hasRows:true});
  await ctx.robinBridge.run('Open '+sheet);
  assert.match(captions.at(-1),/preview/);
  await ctx.robinBridge.run('Review '+sheet);
  assert.match(jobs.at(-1).prompt,/tab 5.*read/);
  assert.ok(!jobs.at(-1).prompt.includes('sample-file-id'));
  events.job_end();
  ctx.robinDesktop.tokenUsage=async()=>({hasSession:true,
    counts:{input_tokens:100,output_tokens:10,reasoning_tokens:8,cache_read_tokens:40,cache_write_tokens:0,total:150,api_call_count:2},
    models:[{task:'vision',total:4},{task:'',total:150}],tools:[{name:'calendar',calls:1}],turns:[]});
  callbacks['robin:panel']({detail:{key:'usage'}});
  await tick();
  assert.ok(controls.some(item=>item.textContent==='154 tokens'));
  assert.equal(nodes.get('capabilitiesButton').hidden,false);
  nodes.get('capabilitiesButton').onclick();
  assert.equal(panels.at(-1),'capabilities');
  callbacks['robin:panel']({detail:{key:'capabilities'}});
  await tick();
  assert.ok(controls.some(item=>item.textContent==='WHAT ROBIN CAN DO'));
  assert.ok(controls.some(item=>item.textContent==='Limits · No silent sending, deleting, destructive shell commands or system administration. External actions need approval or saved permissions. Robin says plainly when something is unavailable instead of inventing a result.'));
  const previousJobs=jobs.length,previousTabs=urls.length;
  const heard='I am talking about 9 p.m. today and I want you to open a tab to give you e-mail use if an Emmy';
  receive({text:heard});
  await tick();
  assert.equal(nodes.get('answerBox').hidden,false);
  assert.match(nodes.get('answerQuestion').textContent,/email addresses/i);
  assert.equal(urls.length,previousTabs);
  ctx.robinBridge.compose();
  const field=nodes.get('answerValue'),submit=()=>nodes.get('answerBox').onsubmit({preventDefault(){}});
  field.value='missing@';submit();await tick();
  assert.equal(nodes.get('answerBox').hidden,false);
  assert.equal(jobs.length,previousJobs);
  field.value='one@example.org، two@example.org';submit();await tick();
  assert.match(jobs.at(-1).prompt,/9 p.m. today/);
  assert.match(jobs.at(-1).prompt,/one@example.org, two@example.org/);
  events.done({data:'{}'});events.job_end();
  ctx.robinBridge.compose();
  field.value='A typed message from the orb';submit();await tick();
  assert.ok(jobs.at(-1).prompt.startsWith('A typed message from the orb'));
  events.job_end();
  const audioBeforeQuiet=audio.length,captionBeforeQuiet=captions.length;
  ctx.robinCompanion={messages:list=>quietMsgs.push(list),messagesDone:name=>quietDone.push(name),answered(){},voice(){},focusInput(){},level(){},menu(){},mode(){},place(){},wake(){}};
  callbacks.watchEvent({type:'whatsapp',count:1,ask:['Omar'],body:'Omar: Hello',items:[{name:'Omar',count:1,say:'Omar',last:'Hello'}]});
  assert.equal(quietMsgs.at(-1)[0].name,'Omar');
  assert.equal(audio.length,audioBeforeQuiet,'a quiet WhatsApp notice is not spoken');
  assert.equal(captions.length,captionBeforeQuiet,'a quiet WhatsApp notice does not replace the active transcript');
  callbacks.watchEvent({type:'whatsapp-done',name:'Omar'});
  assert.equal(quietDone.at(-1),'Omar');
  receive({text:'Something else entirely'});
  await tick();
  assert.doesNotMatch(jobs.at(-1).prompt,/Omar|Hello|WhatsApp/);
  events.job_end();

  // Dive: only an explicit owner command or the Dive button starts it; prompts stay on the
  // selected screens, answers caption the Dive bar, and engine approvals forward to that bar.
  assert.equal(typeof callbacks.diveState,'function');
  assert.equal(typeof callbacks.diveInput,'function');
  assert.equal(typeof callbacks.diveApprovalDecision,'function');
  assert.equal(nodes.get('diveButton').hidden,false);
  const jobsBeforeDive=jobs.length;
  receive({text:'Start Dive'});
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(diveCalls.at(-1))),['start',{source:'voice'}]);
  assert.equal(nodes.get('diveButton').textContent,'Exit Dive');
  assert.equal(jobs.length,jobsBeforeDive,'starting Dive is not sent to the model');
  const jobsBeforeDiveInstruction=jobs.length;
  callbacks.diveInput({text:'Click the blue button'});
  await tick();
  assert.equal(jobs.length,jobsBeforeDiveInstruction+1);
  assert.match(jobs.at(-1).prompt,/Click the blue button/);
  assert.match(jobs.at(-1).prompt,/\[Dive mode is active\. Robin is on the owner's real screen \(eDP-1\)/);
  assert.ok(diveCaptions.includes(''));
  events.answer({data:JSON.stringify({text:'I see the screen.'})});
  assert.equal(diveCaptions.at(-1),'I see the screen.');
  events.approval_required({data:JSON.stringify({id:'approval-1',name:'robin_workspace',args:{action:'control',method:'click',params:'{"x":10,"y":20}'},risk:'Approval required for control',canRemember:false})});
  assert.equal(divePrompts.at(-1).id,'approval-1');
  assert.match(divePrompts.at(-1).detail,/control/);
  callbacks.diveApprovalDecision({id:'approval-1',allow:true,always:false});
  await tick();
  assert.deepEqual(approvals.at(-1),{id:'approval-1',approved:true,always:false});
  assert.equal(divePrompts.at(-1),null);
  events.approval_resolved({data:JSON.stringify({approved:true})});
  events.done({data:'{}'});
  events.job_end();
  // Pilot drives Dive instructions directly: no model job, answer captioned and spoken.
  pilotResult={ok:true,pilot:true,reply:'Opened Calculator.',final:'Opened Calculator.',state:'done'};
  const jobsBeforePilot=jobs.length;
  receive({text:'Open Calculator'});
  await tick();
  assert.equal(jobs.length,jobsBeforePilot,'Pilot instructions do not start a model job');
  assert.deepEqual(JSON.parse(JSON.stringify(diveCalls.at(-1))),['pilot','Open Calculator']);
  assert.equal(diveCaptions.at(-1),'Opened Calculator.');
  assert.equal(audio.at(-1).say,'Opened Calculator.');
  // When Pilot reports fallback, the existing model-driven Dive flow takes over again.
  pilotResult=null;
  // A clear stop command exits Dive and returns to the panel through the bridge state event.
  callbacks.diveState({active:true,paused:false,screens:[{name:'eDP-1'}]});
  assert.equal(nodes.get('diveButton').textContent,'Exit Dive');
  receive({text:'Stop Dive'});
  await tick();
  assert.deepEqual(diveCalls.at(-1),['stop']);
  assert.equal(nodes.get('diveButton').textContent,'Dive');
  assert.equal(divePrompts.at(-1),null);
  assert.equal(captions.at(-1),'Back in the panel.');
  // A clear test command starts Dive in test mode, which marks every selected screen TEST.
  receive({text:'Test Dive'});
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(diveCalls.at(-1))),['start',{source:'test'}]);
  assert.match(audio.at(-1).say,/Test Dive started/);
  assert.equal(nodes.get('diveButton').textContent,'Exit Dive');
  callbacks.diveState({active:false});
  await tick();
  // The button is the other explicit entry point and toggles out again.
  await nodes.get('diveButton').onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(diveCalls.at(-1))),['start',{source:'button'}]);
  assert.equal(nodes.get('diveButton').textContent,'Exit Dive');
  const jobsBeforeStop=jobs.length;
  callbacks.diveInput({text:'Stop the current work'});
  await tick();
  assert.equal(jobs.length,jobsBeforeStop+1);
  callbacks.diveState({active:false});
  await tick();
  assert.equal(nodes.get('diveButton').textContent,'Dive');
  callbacks.diveInput({text:'ignored'});
  await tick();
  assert.equal(jobs.length,jobsBeforeStop+1,'input after Dive stops is ignored');
});
