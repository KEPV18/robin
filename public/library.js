(() => {
  const {node,row,heading,message,field,api,register}=window.robinWorkbench;
  register('library',async({body,button,invoke,status,guard,open,alive})=>{
    const call=(action,args)=>invoke('library',action,args);
    if(!/^Win/i.test(navigator.platform)){message(body,'The document library is available in Robin for Windows.');return;}
    const state=await call('status');
    const manager=node('div'),results=node('div'),activity=node('div');
    const top=row(body);
    button(top,'Create a document',()=>compose(),'primary');
    button(top,'Projects',()=>open('projects'));
    const query=field(body,'Search selected folders','',{type:'search',max:250,placeholder:'Try a phrase or question'});
    const search=button(body,'Find sources',async()=>{
      results.replaceChildren();
      status('Searching on this computer…');
      const data=await call('search',{query:query.value});
      if(!alive())return;
      status(data.matches.length?'':'No matching passages. Try refreshing the folder.');
      for(const h of data.matches){
        const detail=node('details');
        detail.open=results.childElementCount<2;
        detail.append(node('summary',h.name+' · '+h.location));
        message(detail,h.excerpt);
        const actions=row(detail);
        button(actions,'Show in Explorer',()=>call('reveal',h));
        button(actions,'Link to project',async b=>{
          const view=await api('');
          const options=view.cards.filter(c=>c.kind==='project');
          if(!options.length)return status('Create a project first.');
          b.disabled=true;
          const form=node('div');
          const pick=field(form,'Project',options[0].id,{choices:options.map(c=>[c.id,c.name])});
          button(form,'Save private reference',async()=>{
            await api('',{revision:view.revision,action:'save',card:{kind:'file',name:h.name.split(/[\\/]/).pop(),
              links:[pick.value],source:h.name+' · '+h.location,detail:'',share:false}});
            form.remove();
            status('Linked as a private reference. No excerpt was copied.');
          });
          detail.append(form);
        });
        if(/\.(?:xlsx|csv|tsv)$/i.test(h.name)){
          const column=field(detail,'Compare the last two numeric values','',{placeholder:'Column heading',max:120});
          const sheet=field(detail,'Sheet (optional)','',{max:100});
          const summary=node('div');
          button(detail,'Compare rows',async()=>{
            summary.replaceChildren();
            const result=await call('compare',{root:h.root,ref:h.ref,column:column.value,sheet:sheet.value});
            message(summary,result.sheet+' · '+result.column+' · rows '+result.rows.join(' and '));
            message(summary,result.old+' → '+result.new+'   ·   Δ '+result.difference+
              (result.percent===null?' (no percentage from zero)':' ('+result.percent+'%)'));
            message(summary,'Uses saved values in the first 4,000 rows.');
            if(window.robinWatch)button(summary,'Watch this column',()=>window.robinWatch(h,result,open));
          });
          detail.append(summary);
        }
        results.append(detail);
      }
    });
    query.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();search.click();}};
    body.append(results,manager,activity);
    async function render(){
      const next=await call('status');
      if(!alive())return;
      manager.replaceChildren();
      heading(manager,'Approved folders');
      if(!next.roots.length)message(manager,'Choose a project folder. Robin reads local Word, Excel, PowerPoint, PDF, Markdown, CSV and text files in this folder and its subfolders.');
      for(const root of next.roots){
        const group=node('details');
        group.open=!!root.busy;
        group.append(node('summary',root.path.split(/[\\/]/).pop()+' · '+(root.busy?'Indexing…':root.semantic?'Semantic':'Keywords')));
        message(group,root.path);
        if(root.stats){
          const {files,passages,skipped,limited}=root.stats;
          message(group,files+' documents · '+passages+' excerpts · '+skipped+' skipped\n'+new Date(root.updated).toLocaleString());
          if(limited)message(group,'Folder limit reached. A smaller folder gives better coverage.');
        }
        const actions=row(group);
        if(root.busy)button(actions,'Cancel indexing',()=>call('cancel',{id:root.id}));
        else button(actions,'Refresh',()=>index('refresh',{id:root.id}));
        button(actions,'Remove',()=>{
          const confirm=row(group);
          button(confirm,'Revoke access and clear index',async()=>{
            await call('forget',{id:root.id});
            results.replaceChildren();
            await render();
            status('Access revoked. The original files are unchanged.');
          },'danger');
          button(confirm,'Keep',()=>confirm.remove());
        });
        manager.append(group);
      }
      const semantic=field(manager,'Enable local semantic search for the next folder',true,{type:'checkbox'});
      message(manager,'Semantic search downloads a 135 MB model once. Index entries are encrypted. Sharing excerpts with your model requires a separate approval.');
      button(manager,'Choose a folder…',()=>index('add',{semantic:semantic.checked}));
      message(manager,'Up to 1,500 files of 12 MB each, 256 MB total per folder. Large files use the first 60 passages. Password-protected and image-only files are skipped.');
      activity.replaceChildren();
      heading(activity,'Activity on this device');
      if(!next.history.length)message(activity,'Changes and verification results will appear here.');
      for(const entry of next.history){
        const line=node('details');
        line.append(node('summary',entry.summary));
        message(line,new Date(entry.at).toLocaleString()+' · '+entry.status);
        if(entry.undo)button(line,'Undo…',async()=>{
          const change=await call('undo',{id:entry.id});
          if(change.undone){status('Undone.');await render();}
        });
        activity.append(line);
      }
    }
    async function index(action,args){
      status('Preparing the local index…');
      const progress=setTimeout(guard(render),1800);
      try{
        const result=await call(action,args);
        status(result.cancelled?'':result.files+' files indexed · '+result.unchanged+' unchanged.');
      }finally{
        clearTimeout(progress);
        results.replaceChildren();
        await render();
      }
    }
    function compose(){
      body.replaceChildren();
      heading(body,'Create a new file');
      const type=field(body,'Format','docx',{choices:[['docx','Word'],['xlsx','Excel'],['pptx','PowerPoint']]});
      const name=field(body,'Title','',{max:95});
      const copy=node('p');
      body.append(copy);
      const content=field(body,'Content','',{lines:8,max:45000,spell:true});
      type.onchange=()=>{
        copy.textContent=({docx:'Use a new line for each paragraph. Start a heading with # or a list item with -.',
          xlsx:'Paste a table with tab-separated columns. Use the first row for headings. Formulas are saved as plain text.',
          pptx:'Separate slides with a blank line. The first line becomes a heading. Robin adds a title slide.'})[type.value];
      };
      type.onchange();
      const actions=row(body);
      button(actions,'Save a new copy…',async()=>{
        const title=name.value.trim(),text=content.value.trim();
        if(!title||!text)throw Error('Add a title and content.');
        const payload={title};
        if(type.value==='docx')payload.paragraphs=text.split('\n');
        if(type.value==='xlsx')payload.rows=text.split('\n').map(line=>line.split('\t').map(v=>
          /^-?(0|[1-9]\d{0,10})(\.\d{1,6})?$/.test(v)?Number(v):v));
        if(type.value==='pptx')payload.slides=text.split(/\n\s*\n/).map(block=>{
          const [first,...rest]=block.split('\n');
          return {title:first,body:rest.join('\n')};
        });
        const result=await call('create',{format:type.value,payload});
        if(result.verified){
          status('Saved and checked '+result.name);
          body.replaceChildren();
          heading(body,'Document verified');
          message(body,result.name+' · '+result.size.toLocaleString()+' bytes');
          button(body,'Back to files',()=>open('library'));
        }
      },'primary');
      button(actions,'Cancel',()=>open('library'));
    }
    await render();
  });
})();
