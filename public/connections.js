// Only the trusted desktop renderer can configure connections. Use text nodes for all remote data.
(() => {
  'use strict';
  const {register,node,row,field,heading,message}=window.robinWorkbench;
  register('workplace',async({body,button,invoke,alive,status,open})=>{
    const windows=/^Win/i.test(navigator.platform);
    const ms=(action,args)=>invoke('connections','microsoft',action,args);
    const home=(action,args)=>invoke('connections','home',action,args);
    const office=node('div'),house=node('div');
    if(windows)body.append(office);
    body.append(house);
    if(windows)button(body,'Open file library & activity log',()=>open('library'));
    async function microsoft(){
      const {connected,options,clientId,busy}=await ms('status');
      if(!alive())return;
      office.replaceChildren();
      heading(office,'Outlook & Teams');
      if(busy){
        message(office,'A Microsoft request is still running.');
        button(office,'Refresh',microsoft);
        button(office,'Cancel request',async()=>{await ms('cancel');await microsoft();});
        return;
      }
      if(!connected){
        message(office,'Use an application ID from Microsoft Entra with public client flows enabled. Never enter your password or a client secret here.');
        const app=field(office,'Public client ID',clientId||'',{max:36});
        const choices=[
          ['mail','Unread Outlook subjects and senders'],
          ['calendar','Today’s remaining calendar events'],
          ['teams','Read Teams chats · work or school account'],
          ['drafts','Create unsent drafts · requires Mail.ReadWrite'],
          ['brief','Include selected mail and calendar in my daily brief']
        ].map(([k,label])=>[k,field(office,label,false,{type:'checkbox'})]);
        const sign=node('div');
        button(office,'Get sign-in code',async()=>{
          const settings=Object.fromEntries(choices.map(([k,input])=>[k,input.checked]));
          const info=await ms('begin',{clientId:app.value.trim(),options:settings});
          if(!alive()){await ms('cancel');return;}
          sign.replaceChildren();
          heading(sign,'Microsoft sign-in');
          message(sign,'Use this code only on the Microsoft page you open below. It expires at '+new Date(info.expires*1000).toLocaleTimeString()+'.');
          const code=field(sign,'Your sign-in code',info.code);
          code.readOnly=true;
          code.onclick=()=>code.select();
          const actions=row(sign);
          button(actions,'Open Microsoft',()=>ms('loginPage'),'primary');
          button(actions,'Check sign-in',async()=>{
            status('Waiting for Microsoft…');
            const result=await ms('complete');
            if(result.connected){status('Microsoft connected.');await microsoft();}
          });
          button(actions,'Cancel',async()=>{await ms('cancel');sign.replaceChildren();status('Sign-in cancelled.');});
        },'primary');
        office.append(sign);
        return;
      }
      message(office,'Connected to Microsoft'+(options.brief?' · daily brief enabled':'')+'. Disconnect to change access.');
      const actions=row(office),view=node('div');
      office.append(view);
      const read=async(action,chat)=>{
        view.replaceChildren();
        status('Loading from Microsoft…');
        const result=await ms(action,{chat});
        if(!alive())return;
        status('');
        const list=result.mail||result.events||result.chats||result.messages||[];
        if(!list.length)message(view,'No matching items in this view.');
        if(action==='messages')button(view,'Back to chats',()=>read('chats'));
        for(const item of list){
          const box=node('article');
          view.append(box);
          if(action==='chats')button(box,item.title,()=>read('messages',item.id));
          else{
            box.append(node('strong',item.title||item.sender||'Untitled'));
            if(item.text)message(box,item.text);
            const meta=[item.important?'Important':'',item.title?item.sender:'',item.body,item.at?new Date(item.at).toLocaleString():''];
            message(box,meta.filter(Boolean).join(' · '));
          }
        }
      };
      if(options.mail)button(actions,'Unread mail',()=>read('inbox'));
      if(options.calendar)button(actions,'Today',()=>read('calendar'));
      if(options.teams)button(actions,'Teams chats',()=>read('chats'));
      if(options.drafts)button(actions,'New draft',()=>{
        view.replaceChildren();
        const subject=field(view,'Subject','',{max:180});
        const text=field(view,'Message · no recipients','',{lines:6,max:6000,spell:true});
        button(view,'Save to Outlook Drafts',async()=>{
          const saved=await ms('draft',{subject:subject.value,text:text.value});
          if(saved.verified){view.replaceChildren();status('Verified in Outlook Drafts. Nothing was sent.');}
        },'primary');
      });
      button(actions,'Disconnect',async()=>{await ms('disconnect');await microsoft();});
    }
    async function devices(){
      const info=await home('status');
      if(!alive())return;
      house.replaceChildren();
      heading(house,'Home Assistant');
      if(!info.connected){
        message(house,'Use HTTPS or a local server on this computer. Device access starts empty. Every physical change needs a separate confirmation.');
        const url=field(house,'Server address','',{placeholder:'https://home.example.org',type:'url',max:500});
        const token=field(house,'Long-lived access token','',{type:'password',max:4096});
        button(house,'Connect Home Assistant',async()=>{
          const value=token.value;
          token.value='';
          await home('connect',{base:url.value.trim(),token:value});
          await devices();
        },'primary');
        return;
      }
      message(house,info.base+' · '+info.allowed.length+' approved devices');
      const actions=row(house),list=node('div');
      house.append(list);
      button(actions,'Review devices',async()=>{
        list.replaceChildren();
        const {entities}=await home('entities');
        if(!alive())return;
        if(!entities.length){message(list,'No supported lights, switches, fans or input booleans.');return;}
        const selection=[];
        const save=async()=>{
          await home('grant',{ids:selection.filter(item=>item.input.checked).map(item=>item.id)});
          await devices();
          status('Approved device list updated.');
        };
        button(list,'Save approved devices',save,'primary');
        for(const entity of entities){
          const box=node('article');
          list.append(box);
          const input=field(box,entity.name+' · '+entity.state,entity.allowed,{type:'checkbox'});
          selection.push({id:entity.id,input});
          message(box,entity.id);
          if(entity.allowed&&entity.state!=='unavailable'){
            const target=entity.state==='on'?'off':'on';
            button(box,'Turn '+target,async()=>{
              const result=await home('set',{id:entity.id,state:target});
              if(result.verified){await devices();status(entity.name+' · verified '+result.state);}
            });
          }
        }
      });
      button(actions,'Disconnect',async()=>{await home('disconnect');await devices();});
    }
    await devices();
    if(windows)await microsoft();
  });
})();
