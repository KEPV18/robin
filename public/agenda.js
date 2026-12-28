(() => {
  const {register,heading,row,message,node,field}=window.robinWorkbench;
  let chosen=null;
  window.robinWatch=(hit,comparison,open)=>{
    chosen={root:hit.root,ref:hit.ref,column:comparison.column,sheet:comparison.sheet,name:comparison.name};
    open('agenda');
  };
  register('agenda',async({body,button,invoke,open,alive,status,desktop})=>{
    const request=(action,args)=>invoke('agenda',action,args);
    const options=[[15,'15 minutes'],[30,'30 minutes'],[60,'Hourly'],[180,'3 hours'],[360,'6 hours'],[720,'12 hours'],[1440,'24 hours']];
    async function draw(){
      const prefs=await request('status');
      if(!alive())return;
      body.replaceChildren();
      const view=node('div');
      const actions=row(body);
      button(actions,'Prepare my brief',async()=>{
        view.replaceChildren();
        status('Checking connected sources…');
        const report=await request('summary');
        if(!alive())return;
        status('');
        heading(view,report.date);
        message(view,report.line);
        const sources=[report.coverage.mail?'Gmail notifications':'',report.coverage.calendar?'Calendar':'',
          report.coverage.tasks?'Google Tasks':'',report.coverage.microsoft?'Microsoft':'','Local projects'].filter(Boolean);
        message(view,'Sources · '+sources.join(' · '));
        if(report.problems.length)message(view,'Could not refresh '+report.problems.join(', ')+'. Some entries may be out of date.');
        button(view,'Read counts aloud',()=>desktop.audio({say:report.line}));
        if(report.priority.length)heading(view,'Messages to review');
        for(const entry of report.priority){
          const article=node('details');
          article.append(node('summary',entry.subject||'No subject'));
          message(article,entry.sender+' · '+entry.source+' · '+new Date(entry.at).toLocaleString());
          if(entry.old)message(article,'Over 24 hours old. Check for a reply in the original thread.');
          if(entry.draft){
            const draft=field(article,'Suggested reply · unsent',entry.draft,{lines:5,spell:true});
            button(article,'Select draft',()=>{draft.focus();draft.select();});
          }
          view.append(article);
        }
        if(report.events.length)heading(view,'Coming up today');
        for(const event of report.events)message(view,[event.when,event.title,event.source].join(' · '));
        if(report.tasks.length)heading(view,'Tasks to review');
        for(const task of report.tasks)message(view,[task.name,task.state,task.due].filter(Boolean).join(' · '));
        if(report.pending.length)heading(view,'Yesterday’s unfinished work');
        for(const task of report.pending)message(view,task.request+' · '+task.status);
        message(view,'Priority is estimated from recent notifications. Check the original thread before replying.');
      },'primary');
      button(actions,'Projects',()=>open('projects'));
      body.append(view);
      heading(body,'Routine');
      const enabled=field(body,'Run checks while Robin is open',prefs.enabled,{type:'checkbox'});
      const daily=field(body,'Prepare a daily brief from connected sources',prefs.daily,{type:'checkbox'});
      const time=field(body,'First check after',prefs.time,{type:'time'});
      const hours=row(body);
      const quietFrom=field(hours,'Quiet from',prefs.quietFrom,{type:'time'});
      const quietUntil=field(hours,'Until',prefs.quietUntil,{type:'time'});
      message(body,'Uses this computer’s clock. Local checks pause during quiet hours and while locked. No messages are sent.');
      button(body,'Save routine',async()=>{
        await request('save',{enabled:enabled.checked,daily:daily.checked,time:time.value,quietFrom:quietFrom.value,quietUntil:quietUntil.value});
        await draw();
        status(enabled.checked?'Routine enabled.':'Routine paused.');
      });
      heading(body,'Your checks');
      if(!prefs.enabled)message(body,'Paused. You can still run a check manually.');
      if(!prefs.watches.length)message(body,'Add a project, a column from an indexed spreadsheet or a device threshold.');
      for(const watch of prefs.watches){
        const detail=node('details');
        detail.append(node('summary',watch.label+' · '+(watch.enabled?watch.alert?'Review':'Every '+watch.interval+' min':'Off')));
        if(watch.checked)message(detail,new Date(watch.checked).toLocaleString()+' · '+(watch.verified?'Checked':'Unavailable'));
        message(detail,watch.body||'No checks yet.');
        const controls=row(detail);
        button(controls,'Check now',async()=>{
          status('Checking the selected source…');
          const result=await request('check',{id:watch.id});
          await draw();
          status(result.checked?'Checked. Expand the source to review the result.':'Another check is running.');
        });
        button(controls,watch.enabled?'Pause':'Resume',async()=>{await request('toggle',{id:watch.id});await draw();});
        button(controls,'Remove',async()=>{await request('forget',{id:watch.id});await draw();});
        body.append(detail);
      }
      heading(body,'Add a check');
      const choices=[...(chosen?[['column','Selected spreadsheet']]:[]),
        ...(prefs.projects.length?[['project','Project progress']]:[]),['device','Storage and memory']];
      const kind=field(body,'Source',choices[0][0],{choices});
      const area=node('div');
      body.append(area);
      const period=field(body,'Frequency','60',{choices:options});
      let readArgs;
      kind.onchange=()=>{
        area.replaceChildren();
        if(kind.value==='project'){
          const project=field(area,'Project',prefs.projects[0].id,{choices:prefs.projects.map(c=>[c.id,c.name])});
          readArgs=()=>({project:project.value});
        }else if(kind.value==='column'){
          const selected=chosen;
          message(area,[selected.name,selected.sheet,selected.column].join(' · '));
          const percent=field(area,'Alert if the absolute change reaches (%)','10',{type:'number'});
          message(area,'Compares the last two numeric values in the first 4,000 rows. Checks the approved file again each time.');
          readArgs=()=>({...selected,threshold:Number(percent.value)});
        }else{
          const percent=field(area,'Alert when memory or disk use reaches (%)','90',{type:'number'});
          readArgs=()=>({threshold:Number(percent.value)});
        }
      };
      kind.onchange();
      button(body,'Add this check',async()=>{
        await request('add',{type:kind.value,interval:Number(period.value),...readArgs()});
        chosen=null;
        await draw();
        status(prefs.enabled?'Check added.':'Check saved. Enable the routine for automatic checks.');
      },'primary');
      if(/^Win/i.test(navigator.platform))button(body,'Choose a spreadsheet in Files',()=>open('library'));
    }
    await draw();
  });
})();
