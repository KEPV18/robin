// Owner controls. No HTML from a model, file, project, calendar or remote service is interpreted.
(() => {
  'use strict';
  const pages = new Map();
  function node(tag, value, name) {
    const out = document.createElement(tag);
    if (value != null) out.textContent = value;
    if (name) out.className = name;
    return out;
  }
  function row(parent, ...children) {
    const r = node('div', null, 'wb-row');
    r.append(...children);
    parent.append(r);
    return r;
  }
  function heading(parent, text) { parent.append(node('h3', text)); }
  function message(parent, text) { parent.append(node('p', text)); }
  function field(parent, caption, value='', options={}) {
    const label = node('label');
    const input = node(options.choices?'select':options.lines?'textarea':'input');
    if (options.lines) input.rows = options.lines;
    if (options.type) input.type = options.type;
    if (options.placeholder) input.placeholder=options.placeholder;
    if (options.choices) for (const entry of options.choices) {
      const [key,title] = Array.isArray(entry)?entry:[entry,entry];
      const option=node('option',title);
      option.value=key;
      input.append(option);
    }
    if (options.max) input.maxLength=options.max;
    input.autocomplete='off';
    input.spellcheck=options.spell===true;
    if (options.type==='checkbox') {
      input.checked=!!value;
      label.className='wb-choice';
      label.append(input,node('span',caption));
    } else {
      input.value=value;
      label.append(node('span',caption),input);
    }
    parent.append(label);
    return input;
  }
  async function api(route, body) {
    const result=await fetch('/api/projects'+route,body?{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    }:{cache:'no-store'});
    const out=await result.json();
    if(!result.ok)throw Error(out.error||'Could not read the project.');
    return out;
  }

  async function show(key, ctx) {
    const root=node('div',null,'wb');
    ctx.panel.replaceChildren(root);
    const alert=node('p',null,'wb-alert');
    alert.setAttribute('role','status');
    const body=node('div');
    root.append(alert,body);
    const status=text=>{ alert.textContent=text||''; };
    const guard=fn=>async(...args)=>{
      try { await fn(...args); }
      catch (e) { status(e.message||'Something went wrong. Please retry.'); }
    };
    const button=(parent,caption,fn,style='')=>{
      const b=node('button',caption,style);
      b.type='button';
      b.onclick=guard(async()=>{
        if(b.disabled)return;
        b.disabled=true;
        status('');
        try { await fn(b); } finally { b.disabled=false; }
      });
      parent.append(b);
      return b;
    };
    const invoke=async(method,...args)=>{
      if(!ctx.desktop?.[method])throw Error('This feature needs the Robin desktop app.');
      const response=await ctx.desktop[method](...args);
      if(response?.error)throw Error(response.error);
      return response;
    };
    const render=pages.get(key);
    if(!render){status('This panel is unavailable.');return;}
    await guard(()=>render({...ctx,body,button,status,guard,invoke,alive:()=>root.isConnected}))();
  }

  async function projectPage({body,button,status,guard,open}) {
    let view=await api(''), filter='', kind='';
    const titles={project:'Project',person:'Person',task:'Task',decision:'Decision',file:'File',note:'Note'};
    const names=Object.entries(titles);
    const change=async params=>{
      view=await api('',{revision:view.revision,...params});
      list();
      status(params.action==='undo'?'Undone.':params.action==='forget'?'Forgotten. Undo is available here for five minutes.':'Saved on this device.');
    };
    const editor=(current={},attach='')=>{
      body.replaceChildren();
      heading(body,current.id?'Edit record':'New record');
      const type=field(body,'Type',current.kind||'project',{choices:names});
      type.disabled=!!current.id;
      const name=field(body,'Name',current.name,{max:140,placeholder:'e.g. Northwind launch'});
      const detail=field(body,'Details',current.detail,{lines:3,max:1800,spell:true});
      const source=field(body,'Source',current.source,{max:260,placeholder:'File, meeting or conversation'});
      const alias=field(body,'Other names, separated by commas',current.aliases?.join(', '),{max:400});
      const task=node('div',null,'wb-row');
      body.append(task);
      const state=field(task,'Status',current.state||'open',{choices:[['open','Open'],['blocked','Blocked'],['done','Done']]});
      const due=field(task,'Due date',current.due||'',{type:'date'});
      type.onchange=()=>{task.hidden=!['project','task'].includes(type.value);};
      type.onchange();
      const others=view.cards.filter(c=>c.id!==current.id);
      const selected=new Set(current.links||[attach].filter(Boolean));
      if (others.length) {
        heading(body,'Link to other records');
        const choices=node('div',null,'wb-links');
        body.append(choices);
        for (const c of others) {
          const check=field(choices,titles[c.kind]+' · '+c.name,selected.has(c.id),{type:'checkbox'});
          check.onchange=()=>check.checked?selected.add(c.id):selected.delete(c.id);
        }
      }
      const share=field(body,'Share this record with my model when relevant',current.share,{type:'checkbox'});
      message(body,'Sharing includes the source and details. Linked records stay private until you share them separately.');
      const actions=row(body);
      button(actions,'Save',async()=>change({action:'save',id:current.id,card:{kind:type.value,
        name:name.value,detail:detail.value,aliases:alias.value.split(','),source:source.value,
        links:[...selected],state:state.value,due:due.value,share:share.checked}}),'primary');
      button(actions,'Cancel',list);
      name.focus();
    };
    const detail=async id=>{
      const report=await api('?id='+encodeURIComponent(id));
      const c=report.current;
      body.replaceChildren();
      button(body,'‹ All records',list,'wb-plain');
      heading(body,titles[c.kind]+(c.share?' · Shared when relevant':' · Private'));
      body.append(node('h2',c.name));
      if(c.detail)message(body,c.detail);
      if(c.source)message(body,'Source · '+c.source);
      if(c.state)message(body,c.state+(c.due?' · Due '+c.due:''));
      const actions=row(body);
      button(actions,'Edit',()=>editor(c));
      button(actions,'Link new record',()=>editor({kind:c.kind==='project'?'task':'note'},id));
      if(c.kind==='project'){
        heading(body,'Progress');
        if(pages.has('agenda'))button(body,'Set up a progress check',()=>open('agenda'));
        message(body,report.done+' complete · '+report.open.length+' remaining · '+report.blocked+' blocked');
      }
      if(report.related.length)heading(body,'Linked records');
      for (const item of report.related) card(body,item);
      if(report.evidence.length){
        heading(body,'Related work by name');
        for(const job of report.evidence) {
          const details=node('details');
          details.append(node('summary',job.title+' · '+job.status));
          message(details,[job.at,job.summary,job.proof?.join(' · ')].filter(Boolean).join('\n'));
          body.append(details);
        }
      }
      button(body,'Forget this record',b=>{
        b.remove();
        const ask=row(body);
        button(ask,'Remove and unlink',()=>change({action:'forget',id}),'danger');
        button(ask,'Keep',()=>detail(id));
      },'wb-plain');
    };
    const card=(parent,c)=>{
      const b=button(parent,c.name,()=>detail(c.id),'wb-card');
      b.append(node('small',[titles[c.kind],c.state,c.due,c.share?'Shared':'Private'].filter(Boolean).join(' · ')));
    };
    function list(){
      body.replaceChildren();
      const actions=row(body);
      button(actions,'New record',()=>editor(),'primary');
      if(view.undo)button(actions,'Undo last change',()=>change({action:'undo'}));
      if(pages.has('library')&&/^Win/i.test(navigator.platform))button(actions,'Files',()=>open('library'));
      if(!view.cards.length)message(body,'Start with a project. Link people, tasks, files and decisions to keep their sources together.');
      const search=field(body,'Find a record',filter,{type:'search',placeholder:'Name, topic or source'});
      const choose=field(body,'Show',kind,{choices:[['','All types'],...names]});
      const results=node('div');
      body.append(results);
      let n=0;
      const refresh=guard(async()=>{
        const turn=++n;
        filter=search.value;
        kind=choose.value;
        const resultsView=filter.trim()?await api('?q='+encodeURIComponent(filter.trim())):view;
        if(n!==turn)return;
        results.replaceChildren();
        const found=resultsView.cards.filter(c=>!kind||kind===c.kind);
        if(!found.length&&view.cards.length)message(results,'No matching records.');
        for(const c of found)card(results,c);
      });
      search.oninput=choose.onchange=refresh;
      refresh();
      if(view.audit.length){
        const history=node('details');
        history.append(node('summary','Recent changes'));
        for(const e of view.audit)message(history,new Date(e.at).toLocaleString()+' · '+[e.action,e.kind].filter(Boolean).join(' '));
        body.append(history);
      }
    }
    list();
  }
  pages.set('projects',projectPage);
  window.robinWorkbench={show,register:(name,fn)=>pages.set(name,fn),node,row,field,heading,message,api};
})();
