(() => {
  'use strict';
  const {register,node,row,field,heading,message,api}=window.robinWorkbench;
  register('review',async({body,button,invoke,status,alive,open,run})=>{
    const review=(action,args)=>invoke('review',action,args);
    const info=await review('status');
    if(!alive())return;
    const {provider,model,roles}=info;
    heading(body,'Ask for a second opinion');
    message(body,(info.local?'Local':'Connected model')+' · '+model);
    if(!info.available){
      message(body,'Choose a supported chat model first. OpenCode, Codex CLI, Claude CLI, Ollama, NVIDIA, OpenRouter, DeepSeek and compatible endpoints can review text.');
      button(body,'Choose a model',()=>open('models'));
      return;
    }
    if(info.busy){
      message(body,'A review is in progress. Results are only shown in the panel that requested them.');
      button(body,'Cancel review',async()=>{await review('cancel');open('review');});
      return;
    }
    message(body,'Select one or more reviewers. Each sees the objective and the sources below. Robin compares their answers. No tools are enabled for this review.');
    const form=node('div');
    body.append(form);
    const goal=field(form,'Objective','',{lines:3,max:3000,spell:true,placeholder:'e.g. Check the launch budget and list what could delay delivery.'});
    const choices=Object.entries(roles).map(([key,label])=>[key,field(form,label,false,{type:'checkbox'})]);
    const sources=field(form,'Optional evidence · one source per line','',{lines:5,max:12020,spell:true});
    const records=node('div');
    form.append(records);
    button(form,'Choose shared project records',async()=>{
      const {cards}=await api('');
      const shared=cards.filter(card=>card.share);
      records.replaceChildren();
      if(!shared.length)message(records,'No project records are marked for sharing.');
      for(const card of shared)button(records,'Add · '+card.name,()=>{
        const text=[card.name,card.detail,card.source].filter(Boolean).join(' · ').replace(/\s+/g,' ').slice(0,1800);
        sources.value=[sources.value.trim(),text].filter(Boolean).join('\n');
        sources.focus();
      });
    });
    const controls=row(body),output=node('div');
    body.append(output);
    const cancel=button(controls,'Cancel review',()=>review('cancel'));
    cancel.hidden=true;
    const launch=button(controls,'Start review',async()=>{
      const selected=choices.filter(([,item])=>item.checked).map(([key])=>key);
      const lines=sources.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      const objective=goal.value.trim();
      if(!objective||!selected.length)throw Error('Enter the objective and select at least one reviewer.');
      if(lines.length>20||lines.some(line=>line.length>1800)||lines.join('').length>12000)
        throw Error('Use up to 20 sources, 1,800 characters per source and 12,000 in total.');
      output.replaceChildren();
      cancel.hidden=false;
      form.inert=true;
      status('Preparing '+selected.length+' reviews and a final summary…');
      let result;
      try{result=await review('start',{objective,roles:selected,sources:lines,provider,model});}
      finally{form.inert=false;cancel.hidden=true;}
      if(!alive())return;
      if(result.cancelled){status('Review cancelled.');return;}
      status(result.complete?'Review ready.':'Missing reviews · '+result.missing.map(key=>roles[key]||'Robin’s summary').join(', '));
      if(result.summary){
        heading(output,'Robin’s assessment');
        message(output,result.summary);
      }
      for(const [key,answer] of Object.entries(result.reviews)){
        const section=node('details');
        section.append(node('summary',roles[key]));
        message(section,answer);
        output.append(section);
      }
      if(lines.length){
        heading(output,'Sources used in this review');
        lines.forEach((line,index)=>message(output,'['+(index+1)+'] '+line));
      }
      message(output,'Check the suggestions against your sources. Only the text you enter below will start a separate task with normal permissions.');
      const step=field(output,'Next task','',{lines:3,max:3000,spell:true});
      button(output,'Start this task',()=>{
        const request=step.value.trim();
        if(!request)throw Error('Write the next task in your own words first.');
        return run(request);
      });
    },'primary');
    controls.prepend(launch);
  });
})();
