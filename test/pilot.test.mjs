import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {streamPilot,PILOT_MODEL,PILOT_MAX_TOKENS,PILOT_TEMPERATURE} from '../lib/pilot-model.mjs';

const require=createRequire(import.meta.url);
const {
  ROUNDS,MOVED_PX,IDLE_MS,PROMPT,parse,lines,openFirst,openedName,seenInScreen,
  riskyCombo,secretField,looksSecret,isSite,labelFor,windowMatchesApp,PilotRunner,
}=require('../desktop/electron/pilot.cjs');

const SELECTED=[{name:'HDMI-A-1',x:1200,y:0,width:1600,height:900}];
const WINDOW={id:'w1',title:'Calculator',app:'calculator',x:1250,y:100,width:400,height:500};
const ELEMENTS=[
  {type:'Button',name:'OK',x:1300,y:250},
  {type:'Button',name:'7',x:1320,y:300},
  {type:'Edit',name:'Display',x:1300,y:150},
];

function axMock(overrides={}){
  const calls=[];
  const state={
    window:{...WINDOW},
    elements:ELEMENTS.map(e=>({...e})),
    text:[],
    focused:{type:'Edit',name:'Display',x:1300,y:150},
    password:false,
    marks:null,
    ...overrides,
  };
  const ax=async request=>{
    calls.push(request);
    if(request.action==='elements'){
      return {
        ok:true,window:{...state.window},elements:state.elements.map(e=>({...e})),
        text:state.text.slice(),password:state.password,
      };
    }
    if(request.action==='focused')return {ok:true,focused:state.focused};
    if(request.action==='focus')return {ok:true};
    if(request.action==='marks'){
      if(state.marks)return state.marks;
      return {
        ok:true,image:'data:image/png;base64,AAAA',
        marks:state.elements.map(e=>({x:e.x,y:e.y,w:20,h:20,name:e.name})),
      };
    }
    return {ok:false,error:'Unexpected accessibility action.'};
  };
  return {ax,calls,state};
}

function runnerFor(ax,stream,extra={}){
  const controlCalls=[];
  const emitted=[];
  const delays=[];
  let cursor={x:1300,y:200};
  const runner=new PilotRunner({
    stream,
    ax:ax.ax||ax,
    control:async payload=>{
      controlCalls.push(payload);
      return {ok:true};
    },
    openTarget:async text=>`Opened ${text}.`,
    screens:()=>SELECTED,
    cursor:()=>cursor,
    delay:async ms=>{delays.push(ms);},
    emit:event=>emitted.push(event),
    ...extra,
  });
  return {
    runner,controlCalls,emitted,delays,axCalls:ax.calls,
    setCursor:point=>{cursor=point;},
  };
}

test('Pilot parser accepts one command per line and maps aliases, numbers and sites',()=>{
  assert.deepEqual(parse('open "Calculator"'),['open',{text:'Calculator'}]);
  assert.deepEqual(parse('click "Send email"'),['click',{id:null,name:'Send email',double:false,right:false}]);
  assert.deepEqual(parse('click "Send (button)" double'),['click',{id:null,name:'Send',double:true,right:false}]);
  assert.deepEqual(parse('click #3 right'),['click',{id:3,name:'',double:false,right:true}]);
  assert.deepEqual(parse('point "the blue gear icon"'),['point',{text:'the blue gear icon'}]);
  assert.deepEqual(parse('type "hello world"'),['type',{text:'hello world',id:null}]);
  assert.deepEqual(parse('type #2 "hello"'),['type',{text:'hello',id:2}]);
  assert.deepEqual(parse('press Ctrl + T'),['press',{keys:'ctrl+t'}]);
  assert.deepEqual(parse('scroll up'),['scroll',{keys:'pageup'}]);
  assert.deepEqual(parse('scroll'),['scroll',{keys:'pagedown'}]);
  assert.deepEqual(parse('wait 9999'),['wait',{ms:3000}]);
  assert.deepEqual(parse('wait'),['wait',{ms:500}]);
  assert.deepEqual(parse('say "one moment"'),['say',{text:'one moment'}]);
  assert.deepEqual(parse('done "finished"'),['done',{text:'finished'}]);
  for(const bad of ['','hello there','click','type','open ""','click ""','scroll sideways']){
    assert.equal(parse(bad),null,bad);
  }
  assert.equal(parse('  click "OK"  ')?.[1].name,'OK');

  assert.deepEqual(openFirst('open Calculator'),{target:'Calculator',rest:''});
  assert.deepEqual(openFirst('Please launch "Visual Studio Code".'),{target:'Visual Studio Code',rest:''});
  assert.deepEqual(openFirst('open Calculator and click 2'),{target:'Calculator',rest:'click 2'});
  assert.deepEqual(openFirst('go to example.com, then press enter'),{target:'example.com',rest:'press enter'});
  assert.equal(openFirst('click Calculator'),null);
  assert.equal(openedName('https://www.example.com/path'),'example');
  assert.equal(openedName('Calculator'),'Calculator');
  assert.equal(isSite('https://example.com'),true);
  assert.equal(isSite('example.com/path'),true);
  assert.equal(isSite('Calculator'),false);

  assert.equal(seenInScreen('2 plus 3 is 5','2+3=5'),true);
  assert.equal(seenInScreen('total 1,234','Total is 1234'),true);
  assert.equal(seenInScreen('total 9','Total is 5'),false);
  assert.equal(seenInScreen('no numbers','5'),false);

  assert.equal(riskyCombo('alt+f4'),true);
  assert.equal(riskyCombo('Alt + F4'),true);
  assert.equal(riskyCombo('shift+ctrl+w'),true);
  assert.equal(riskyCombo('del'),true);
  assert.equal(riskyCombo('shift+del'),true);
  assert.equal(riskyCombo('super+l'),true);
  assert.equal(riskyCombo('win+r'),true);
  assert.equal(secretField('كلمة المرور'),true);
  assert.equal(looksSecret('رمز التحقق ١٢٣٤'),true);
  assert.equal(looksSecret('٤١١١ ١١١١ ١١١١ ١١١١'),true);
  assert.equal(riskyCombo('ctrl+c'),false);
  assert.equal(secretField('Password'),true);
  assert.equal(secretField('Enter your PIN'),true);
  assert.equal(secretField('One-time OTP'),true);
  assert.equal(secretField('CVV'),true);
  assert.equal(secretField('Card number'),true);
  assert.equal(secretField('Search'),false);
  assert.equal(looksSecret('my password is hunter2'),true);
  assert.equal(looksSecret('PIN: 1234'),true);
  assert.equal(looksSecret('card 4111 1111 1111 1111'),true);
  assert.equal(looksSecret('hello world'),false);
  assert.equal(windowMatchesApp({title:'Calculator',app:'kcalc',class:'kcalc'},'calculator'),true);
  assert.ok(!windowMatchesApp({title:'Compose',app:'thunderbird'},'mail'));
  assert.equal(labelFor('click',{name:'OK',id:1}),'OK');
  assert.equal(labelFor('press',{keys:'ctrl+t'}),'ctrl+t');
  assert.equal(labelFor('wait',{ms:500}),'500 ms');
  assert.equal(ROUNDS,8);
  assert.equal(MOVED_PX,40);
  assert.equal(IDLE_MS,300000);
  assert.match(PROMPT,/Never type passwords/);
});

test('Pilot line streamer handles split chunks, CRLF and a final unterminated line',async()=>{
  async function* source(){
    yield 'first li';
    yield 'ne\r\nsecond line\n';
    yield 'third';
  }
  const got=[];
  for await (const line of lines(source()))got.push(line);
  assert.deepEqual(got,['first line','second line','third']);
  const single=[];
  for await (const line of lines('one\ntwo'))single.push(line);
  assert.deepEqual(single,['one','two']);
});

test('streamPilot forwards SSE deltas, JSON replies, options and errors',async()=>{
  const requests=[];
  const signal=new AbortController().signal;
  const sse=fetchImpl=>async (url,options)=>{
    requests.push({url,options});
    const enc=new TextEncoder();
    const chunks=[
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
      'data: {"model":"keepalive"}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\r\n',
      'data: not-json\n\ndata: {"choices":[{"delta":{"content":"!"}}]}\n\ndata: [DONE]\n\n',
    ];
    let index=0;
    return {
      ok:true,status:200,
      headers:{get:key=>key.toLowerCase()==='content-type'?'text/event-stream; charset=utf-8':null},
      body:{getReader(){return {
        async read(){
          if(index>=chunks.length)return {done:true};
          return {done:false,value:enc.encode(chunks[index++])};
        },
        releaseLock(){},
      };}},
      async text(){return chunks.join('');},
    };
  };
  let text='';
  for await (const piece of streamPilot([{role:'user',content:'hi'}],{
    fetchImpl:sse(),baseUrl:'http://example.test/',key:'secret',signal,
  }))text+=piece;
  assert.equal(text,'Hello!');
  assert.equal(requests[0].url,'http://example.test/v1/chat/completions');
  assert.equal(requests[0].options.method,'POST');
  assert.equal(requests[0].options.signal,signal);
  assert.equal(requests[0].options.headers.Authorization,'Bearer secret');
  assert.equal(requests[0].options.headers['Content-Type'],'application/json');
  assert.deepEqual(JSON.parse(requests[0].options.body),{
    model:PILOT_MODEL,messages:[{role:'user',content:'hi'}],
    max_tokens:PILOT_MAX_TOKENS,temperature:PILOT_TEMPERATURE,stream:true,
  });

  const jsonFetch=async()=>({
    ok:true,status:200,
    headers:{get:()=> 'application/json'},
    async json(){return {choices:[{message:{content:'Done.'}}]};},
    async text(){return '{}';},
  });
  let json='';
  for await (const piece of streamPilot([{role:'user',content:'hi'}],{fetchImpl:jsonFetch,key:'k'}))json+=piece;
  assert.equal(json,'Done.');

  const plainFetch=async()=>({
    ok:true,status:200,
    headers:{get:()=> 'text/event-stream'},
    body:null,
    async text(){
      return 'data: {"choices":[{"delta":{"content":"A"}}]}\n\n'+
        'data: {"choices":[{"delta":{"content":"B"}}]}\n\n'+
        'data: [DONE]\n';
    },
  });
  let plain='';
  for await (const piece of streamPilot([{role:'user',content:'hi'}],{fetchImpl:plainFetch,key:'k'}))plain+=piece;
  assert.equal(plain,'AB');

  const failed=streamPilot([{role:'user',content:'hi'}],{
    fetchImpl:async()=>({ok:false,status:503,async text(){return 'upstream down';}}),
    key:'k',
  });
  await assert.rejects(async()=>{
    for await (const _ of failed){/* consume */}
  },/The model failed \(503\): upstream down/);

  const tailFetch=async()=>({
    ok:true,status:200,
    headers:{get:()=> 'text/event-stream'},
    body:{getReader(){return {
      async read(){return {done:false,value:new TextEncoder().encode('data: {"choices":[{"delta":{"content":"tail"}}]}')};},
      releaseLock(){},
    };}},
  });
  // A final data line without a newline is still parsed before the stream closes.
  const tailReader=tailFetch;
  let first=true;
  const tailResponse=await tailReader();
  tailResponse.body={getReader(){return {
    async read(){
      if(first){first=false;return {done:false,value:new TextEncoder().encode('data: {"choices":[{"delta":{"content":"tail"}}]}')};}
      return {done:true};
    },
    releaseLock(){},
  };}};
  let tail='';
  for await (const piece of streamPilot([{role:'user',content:'hi'}],{fetchImpl:async()=>tailResponse,key:'k'}))tail+=piece;
  assert.equal(tail,'tail');
});

test('Pilot runs streamed commands, reads the screen each round and finishes on done',async()=>{
  const ax=axMock();
  let streams=0;
  const seen=[];
  const stream=async messages=>{
    streams++;
    seen.push(messages);
    if(streams===1)return 'type "2+3="\npress enter\n';
    return 'done "The result is 5."\n';
  };
  const {runner,controlCalls,emitted,delays,axCalls}=runnerFor(ax,stream);
  ax.state.window.title='Calculator';
  const result=await runner.run('Calculate 2+3');

  assert.equal(result.ok,true);
  assert.equal(result.state,'done');
  assert.equal(result.stopped,false);
  assert.equal(result.waiting,false);
  assert.equal(result.final,'The result is 5.');
  assert.equal(result.reply,'The result is 5.');
  assert.equal(result.step,2);
  assert.equal(streams,2);
  assert.deepEqual(controlCalls.map(call=>[call.method,call.params]),[
    ['type',{text:'2+3=',prepareMs:120}],
    ['key',{keys:'enter',prepareMs:120}],
  ]);
  assert.equal(result.doneLines.length,2);
  assert.match(result.doneLines[0],/^type "2\+3=" -> Typed into Calculator\./);
  assert.match(result.actionLog[1].line,/^press enter$/);
  assert.equal(result.actionLog[1].result,'Pressed enter.');
  assert.match(seen[0][0].content,/in Dive: you operate/);
  assert.match(seen[0][1].content,/Request: Calculate 2\+3/);
  assert.match(seen[0][1].content,/#1 Button "OK"/);
  assert.match(seen[1][1].content,/Done so far:\n.*type/);
  assert.match(seen[1][1].content,/#1 Button "OK"/);
  const cursorEvents=emitted.filter(event=>event.type==='pilotCursor');
  assert.ok(cursorEvents.some(event=>event.verb==='type'&&event.screen==='HDMI-A-1'));
  assert.ok(cursorEvents.some(event=>event.verb==='click'||event.state==='flying'));
  const finalState=emitted.filter(event=>event.type==='pilot').at(-1);
  assert.equal(finalState.on,true);
  assert.equal(finalState.status,'done');
  assert.equal(finalState.step,2);
  // readScreen sets the current window and updates the shown controls.
  assert.equal(runner.currentWindow.title,'Calculator');
  assert.ok(axCalls.filter(call=>call.action==='elements').length>=2);
  assert.deepEqual(delays,[]);
});

test('Pilot fast-path open skips the model, and open-and-do passes the new app into the screen loop',async()=>{
  const opened=[];
  let streams=0;
  const ax=axMock();
  const {runner}=runnerFor(ax,async()=>{
    streams++;
    return streams===1?'click "7"\n':'done "Clicked 7."\n';
  },{openTarget:async text=>{opened.push(text);return `Opened ${text}.`;}});
  const simple=await runner.run('open Calculator');
  assert.equal(simple.state,'done');
  assert.equal(simple.final,'Opened Calculator.');
  assert.equal(simple.reply,'Opened Calculator.');
  assert.deepEqual(opened,['Calculator']);
  assert.equal(streams,0);
  assert.equal(simple.actionLog.length,1);
  assert.equal(simple.actionLog[0].line,'open "Calculator"');

  const failed=runnerFor(ax,async()=>{throw new Error('model must not be called');},{
    openTarget:async()=>"I couldn't open Calculator.",
  }).runner;
  const denied=await failed.run('open Calculator');
  assert.equal(denied.state,'stopped');
  assert.equal(denied.stopped,true);
  assert.equal(denied.final,"I couldn't open Calculator.");

  const both=runnerFor(ax,async()=>{
    streams++;
    return streams===1?'click "7"\n':'done "Clicked 7."\n';
  },{openTarget:async text=>{opened.push(text);return `Opened ${text}.`;}}).runner;
  const combined=await both.run('open Calculator and click "7"');
  assert.equal(combined.state,'done');
  assert.equal(combined.final,'Clicked 7.');
  assert.deepEqual(opened,['Calculator','Calculator']);
  assert.equal(both.actionLog[0].line,'open "Calculator"');
  assert.equal(both.actionLog[1].line,'click "7"');
  assert.equal(ax.calls[0].app,'Calculator');
  assert.equal(ax.calls[1].action,'elements');
});

test('Pilot waits for a yes on risky drafts and re-reads controls before confirming',async()=>{
  const ax=axMock();
  ax.state.elements=[
    {type:'Button',name:'Delete file',x:1300,y:250},
    {type:'Button',name:'Cancel',x:1400,y:250},
  ];
  const {runner,controlCalls}=runnerFor(ax,async()=>'click "Delete file"\n');
  const waiting=await runner.run('Delete the file');
  assert.equal(waiting.state,'waiting for your yes');
  assert.equal(waiting.waiting,true);
  assert.equal(waiting.stopped,false);
  assert.match(waiting.reply,/about to click “Delete file”/);
  assert.deepEqual(waiting.draft,{
    action:'click',
    args:{
      name:'Delete file',app:'Calculator',at:[1300,250],
      windowId:'w1',double:false,right:false,
    },
    message:waiting.reply,
  });
  assert.equal(controlCalls.length,0);

  // The window moved; confirmation re-reads the button and uses the new place.
  ax.state.elements[0].x=1335;
  ax.state.elements[0].y=280;
  const done=await runner.executeDraft(waiting.draft);
  assert.equal(done.ok,true);
  assert.equal(done.x,1335);
  assert.equal(done.y,280);
  assert.deepEqual(controlCalls.at(-1),{
    method:'click',target:'',
    params:{x:1335,y:280,button:'left',count:1,prepareMs:140},
  });

  // A vanished element is refused instead of clicking its old coordinates.
  ax.state.elements=[{type:'Button',name:'Cancel',x:1400,y:250}];
  const stale=await runner.executeDraft(waiting.draft);
  assert.match(stale.error,/no longer there/);
  assert.equal(controlCalls.length,1);

  // A confirmation belongs to one specific button in one specific window.
  for (const name of ['', 'Delete file permanently']) {
    ax.state.elements=name?[{type:'Button',name,x:1300,y:250}]:[];
    assert.match((await runner.executeDraft(waiting.draft)).error,/no longer there/);
  }
  ax.state.window.id='w2';
  ax.state.elements=[{type:'Button',name:'Delete file',x:1300,y:250}];
  assert.match((await runner.executeDraft(waiting.draft)).error,/window you approved/);
  assert.equal(controlCalls.length,1);
  for(const name of ['إرسال','حذف','شراء','تثبيت']){
    ax.state.elements=[{type:'Button',name,x:1300,y:250}];
    assert.equal((await runner.click({name})).confirm,true);
  }
  assert.equal(controlCalls.length,1);

  // Dangerous shortcuts become drafts too.
  const keys=runnerFor(axMock(),async()=>'');
  keys.runner.currentWindow={id:'w1',title:'Calculator',app:'calculator'};
  const risky=await keys.runner.press({keys:'alt+f4',app:'Calculator'});
  assert.equal(risky.confirm,true);
  assert.equal(risky.draft.action,'keys');
  assert.equal(risky.draft.args.keys,'alt+f4');
  assert.equal(keys.controlCalls.length,0);
  const confirmed=await keys.runner.executeDraft(risky.draft);
  assert.equal(confirmed.ok,true);
  assert.deepEqual(keys.controlCalls.at(-1),{
    method:'key',target:'',params:{keys:'alt+f4',prepareMs:120},
  });
});

test('Pilot confirms Enter when it could send, but allows search and non-sending windows',async()=>{
  const ax=axMock();
  ax.state.window={id:'w2',title:'Compose',app:'thunderbird'};
  ax.state.elements=[{type:'Button',name:'Send',x:1300,y:350},{type:'Edit',name:'Message',x:1300,y:200}];
  ax.state.focused={type:'Edit',name:'Message',x:1300,y:200};
  const {runner,controlCalls}=runnerFor(ax,async()=>'');
  runner.currentWindow={id:'w2',title:'Compose',app:'thunderbird'};
  const send=await runner.press({keys:'enter'});
  assert.equal(send.confirm,true);
  assert.match(send.message,/the “Send” button/);
  assert.equal(controlCalls.length,0);

  // In a browser a search/address box is not treated as a message.
  const browser=axMock({
    window:{id:'w3',title:'Search results',app:'brave'},
    elements:[{type:'Edit',name:'Search',x:1300,y:120},{type:'Button',name:'Search',x:1400,y:120}],
    focused:{type:'Edit',name:'Search',x:1300,y:120},
  });
  const search=runnerFor(browser,async()=>'');
  search.runner.currentWindow={id:'w3',title:'Search results',app:'brave'};
  const allowed=await search.runner.press({keys:'enter'});
  assert.equal(allowed.text,'Pressed enter.');
  assert.deepEqual(search.controlCalls.at(-1),{
    method:'key',target:'',params:{keys:'enter',prepareMs:120},
  });

  // A browser message box does confirm.
  const message=axMock({
    window:{id:'w4',title:'Tweet composer',app:'firefox'},
    elements:[{type:'Edit',name:'Message',x:1300,y:120}],
    focused:{type:'Edit',name:'Message',x:1300,y:120},
  });
  const compose=runnerFor(message,async()=>'');
  compose.runner.currentWindow={id:'w4',title:'Tweet composer',app:'firefox'};
  const submit=await compose.runner.press({keys:'ctrl+enter'});
  assert.equal(submit.confirm,true);
});

test('Pilot refuses passwords, PINs, OTPs, card numbers and password fields everywhere',async()=>{
  const ax=axMock();
  const {runner,controlCalls,axCalls}=runnerFor(ax,async()=>'');
  for(const text of ['my password is hunter2','PIN 1234','card number 4111 1111 1111 1111']){
    const out=await runner.typeText({text});
    assert.match(out.error,/don't type passwords/i,text);
  }
  assert.equal(controlCalls.length,0);
  assert.equal(axCalls.length,0);

  // Password named element with a typed target.
  ax.state.elements=[{type:'Edit',name:'Password',password:true,x:1300,y:150}];
  runner.shown={windowId:'w1',elements:[{...ax.state.elements[0]}]};
  const named=await runner.typeText({text:'hello',id:1,app:'Calculator'});
  assert.match(named.error,/password field/);
  assert.equal(controlCalls.length,0);

  // Focused password field.
  ax.state.elements=[];
  ax.state.focused={type:'Edit',name:'PIN',x:1300,y:150};
  const focusedRunner=runnerFor(ax,async()=>'').runner;
  focusedRunner.shown={windowId:'w1',elements:[]};
  const focused=await focusedRunner.typeText({text:'hello',app:'Calculator'});
  assert.match(focused.error,/focused field is a password field/);

  // A password field on screen with unknown focus is enough to refuse.
  ax.state.focused=null;
  ax.state.password=true;
  const unknown=await focusedRunner.typeText({text:'hello',app:'Calculator'});
  assert.match(unknown.error,/can't tell which field has focus/);

  // Point refuses to send a screenshot when a password field is visible.
  ax.state.elements=[{type:'Edit',name:'Password',password:true,x:1300,y:150}];
  ax.state.password=true;
  const pointed=await runner.point({text:'Login button'});
  assert.match(pointed.error,/password field is on screen/);
  assert.equal(axCalls.filter(call=>call.action==='marks').length,0);
  assert.equal(controlCalls.length,0);
});

test('Pilot point marks controls, asks the vision model, and scopes or confirms risky targets',async()=>{
  const ax=axMock();
  const marksCall=[];
  const streamCalls=[];
  const stream=async messages=>{
    streamCalls.push(messages);
    if(String(messages[0]?.content||'').includes('numbered red tags')){
      return messages[1].content.some(part=>part.type==='image_url')?'2':'NONE';
    }
    return 'done "Clicked it."\n';
  };
  const {runner,controlCalls,emitted}=runnerFor(ax,stream,{
    ax:async request=>{
      if(request.action==='marks')marksCall.push(request);
      return ax.ax(request);
    },
  });
  ax.state.elements=[
    {type:'Button',name:'Settings',x:1300,y:200},
    {type:'Button',name:'Gear',x:1450,y:350},
  ];
  const result=await runner.point({text:'Gear icon',app:''});
  assert.match(result.text,/Clicked “Gear icon” in Calculator\./);
  assert.equal(result.x,1450);
  assert.equal(result.y,350);
  assert.equal(marksCall.length,1);
  assert.deepEqual(marksCall[0].screen,SELECTED[0]);
  assert.equal(marksCall[0].windowId,'w1');
  assert.deepEqual(controlCalls.at(-1),{
    method:'click',target:'',
    params:{x:1450,y:350,button:'left',count:1,prepareMs:140},
  });
  const locate=streamCalls.find(messages=>String(messages[0]?.content||'').includes('numbered red tags'));
  assert.ok(locate);
  assert.match(locate[0].content,/Which tag number is on: "Gear icon"\?/);
  assert.equal(locate[1].content[1].image_url.url,'data:image/png;base64,AAAA');
  assert.ok(emitted.some(event=>event.type==='pilotCursor'&&event.verb==='click'&&event.target?.x===1450));

  // A risky named target is drafted rather than clicked.
  ax.state.elements=[
    {type:'Button',name:'Settings',x:1300,y:200},
    {type:'Button',name:'Delete photo',x:1450,y:350},
  ];
  let calls=0;
  const riskyRunner=runnerFor(ax,async messages=>{
    if(String(messages[0]?.content||'').includes('numbered red tags'))return '2';
    calls++;
    return 'done "stale"';
  }).runner;
  const before=controlCalls.length;
  const risky=await riskyRunner.point({text:'Delete photo'});
  assert.equal(risky.confirm,true);
  assert.equal(risky.draft.action,'click');
  assert.deepEqual(risky.draft.args.at,[1450,350]);
  assert.equal(controlCalls.length,before);

  // A password appearing between reading and marking refuses the screenshot.
  ax.state.marks={ok:false,error:'password',message:'Password on screen'};
  const blocked=await riskyRunner.point({text:'Settings'});
  assert.match(blocked.error,/Password on screen/);
});

test('Pilot scopes windows, points and controls to selected Dive screens',async()=>{
  const ax=axMock();
  ax.state.window={id:'w0',title:'Notes',app:'notes',x:10,y:10,width:300,height:300};
  ax.state.elements=[{type:'Button',name:'OK',x:30,y:30}];
  const {runner,controlCalls,axCalls}=runnerFor(ax,async()=>'');
  const unselected=await runner.readElements('');
  assert.match(unselected.error,/not selected for Dive/);
  const click=await runner.click({name:'OK'});
  assert.match(click.error,/not selected for Dive/);
  assert.equal(controlCalls.length,0);
  assert.equal(runner.pointOnSelected(100,100),false);
  assert.equal(runner.pointOnSelected(1300,200),true);
  assert.equal(runner.screenAt(1300,200).name,'HDMI-A-1');
  assert.equal(runner.windowOnSelected(ax.state.window),false);
  assert.equal(runner.windowOnSelected(WINDOW),true);
  assert.equal(runner.screenForWindow(WINDOW).name,'HDMI-A-1');
  const outside=await runner.clickAt({x:100,y:100,name:'far away'});
  assert.match(outside.error,/outside the screens selected/);
  assert.equal(controlCalls.length,0);

  // A window straddling the selected screen still maps to it.
  ax.state.window={id:'w1',title:'Notes',x:1100,y:0,width:300,height:300};
  assert.equal(runner.windowOnSelected(ax.state.window),true);
  assert.equal(runner.screenForWindow(ax.state.window).name,'HDMI-A-1');
  assert.ok(axCalls.some(call=>call.action==='elements'));
});

test('Pilot stops on isStopped, abort signal, moved mouse and the round cap',async()=>{
  // Stops before starting when already wiped out.
  const ax=axMock();
  let streamCalls=0;
  const blocked=runnerFor(ax,async()=>{streamCalls++;return '';},{isStopped:()=> 'Dive stopped.'}).runner;
  const early=await blocked.run('Click OK');
  assert.equal(early.state,'stopped');
  assert.equal(early.final,'Dive stopped.');
  assert.equal(streamCalls,0);

  // Stops before the next command when paused mid-run.
  let paused=false;
  const pausedState=runnerFor(axMock(),async function*(){
    yield 'type "a"\n';
    paused=true;
    yield 'type "b"\n';
  },{isStopped:()=>paused?'Dive is paused.':''});
  const pausedResult=await pausedState.runner.run('Type');
  assert.equal(pausedResult.state,'stopped');
  assert.equal(pausedResult.final,'Dive is paused.');
  assert.equal(pausedState.controlCalls.length,1);

  // Abort signal before any round.
  const controller=new AbortController();
  controller.abort();
  const aborted=runnerFor(axMock(),async()=>'');aborted.runner.signal=controller.signal;
  const abortResult=await aborted.runner.run('Click OK');
  assert.equal(abortResult.state,'stopped');
  assert.equal(abortResult.final,'Stopped.');

  // Moving the human mouse more than 40px after the last action stops the run.
  const moving=runnerFor(axMock(),async function*(){
    yield 'type "a"\n';
    moving.setCursor({x:1400,y:200});
    yield 'type "b"\n';
  });
  const moved=await moving.runner.run('Type');
  assert.equal(moved.state,'stopped');
  assert.equal(moved.final,'You moved the mouse, so I stopped.');
  assert.deepEqual(moving.controlCalls.map(call=>call.params.text),['a']);

  // A small pointer move does not stop.
  const calm=runnerFor(axMock(),async function*(){
    yield 'type "a"\n';
    calm.setCursor({x:1310,y:200});
    yield 'type "b"\n';
  },{rounds:1});
  const calmResult=await calm.runner.run('Type');
  assert.notEqual(calmResult.state,'stopped');
  assert.equal(calm.controlCalls.length,2);

  // At most rounds screen/model cycles, then a clear stop message.
  const cappedAx=axMock();
  const cappedStreamCalls=[];
  const capped=runnerFor(cappedAx,async()=>{
    cappedStreamCalls.push(1);
    return 'click "OK"\n';
  },{rounds:2});
  const cappedResult=await capped.runner.run('Click forever');
  assert.equal(cappedResult.state,'done');
  assert.match(cappedResult.final,/stopped after several steps/);
  assert.equal(cappedStreamCalls.length,2);
  assert.equal(capped.controlCalls.length,2);

  // Waiting is capped at three seconds.
  const waitAx=axMock({text:['3']});
  const waiting=runnerFor(waitAx,async()=> 'wait 9999\ndone "waited 3"\n');
  const waited=await waiting.runner.run('Wait');
  assert.deepEqual(waiting.delays,[3000]);
  assert.equal(waited.state,'done');
  assert.equal(waited.final,'waited 3');
});

test('Pilot says, scrolls, reports model failures and ignores junk lines',async()=>{
  const ax=axMock();
  ax.state.text=['3'];
  const {runner,controlCalls,emitted}=runnerFor(ax,async()=>[
    'not a command\n',
    'say "Starting now."\n',
    'scroll up\n',
    'done "Scrolled 3."\n',
  ]);
  const result=await runner.run('Scroll up');
  assert.equal(result.state,'done');
  assert.equal(result.final,'Scrolled 3.');
  assert.equal(result.reply,'Starting now. Scrolled 3.');
  assert.ok(emitted.some(event=>event.type==='say'&&event.text==='Starting now.'));
  assert.deepEqual(controlCalls.at(-1),{
    method:'key',target:'',params:{keys:'pageup',prepareMs:120},
  });

  const erroring=runnerFor(axMock(),async()=>{throw new Error('engine offline');}).runner;
  const failed=await erroring.run('Click OK');
  assert.equal(failed.state,'error');
  assert.equal(failed.ok,true);
  assert.match(failed.final,/problem talking to my brain/);
  assert.equal(failed.errorDetail,'engine offline');
});

test('desktop accessibility helper passes its self-test',()=>{
  const script=path.resolve(import.meta.dirname,'../desktop/electron/desktop_ax.py');
  if(!fs.existsSync('/usr/bin/python3')||!fs.existsSync(script))return;
  const result=spawnSync('/usr/bin/python3',['-I',script,'--selftest'],{
    encoding:'utf8',timeout:45000,
  });
  assert.equal(result.status,0,result.stderr||result.stdout);
  const info=JSON.parse(result.stdout);
  assert.equal(info.ok,true);
  assert.equal(typeof info.kwin.ok,'boolean');
  assert.equal(typeof info.atspi.ok,'boolean');
  assert.ok(info.kwin.windows>=0);
});
