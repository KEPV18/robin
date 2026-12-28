const {localWorker}=require('./local-worker.cjs');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const vault=require('../../lib/vault.cjs');
const roles=Object.freeze({engineering:'Engineering',research:'Research',finance:'Finance',operations:'Operations'});
const supported=new Set(['opencode-cli','codex-cli','claude-cli','nvidia','openrouter','deepseek','ollama-cloud',
  'openai-api','custom','ollama']);

async function selected(){
  const runtime=await import('../../lib/agent-runtime.mjs');
  const {provider,model,base_url}=await runtime.providerSettings();
  const base=provider==='custom'?base_url:runtime.PROVIDERS[provider]?.base;
  const secrets=vault.get(path.join(runtime.AGENT_HOME,'providers.json'));
  const key=provider==='custom'&&base!==secrets[provider]?.base?'':secrets[provider]?.key;
  const local=provider==='ollama'||provider==='custom'&&/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(base+'/');
  const safe=provider!=='custom'||(local||/^https:\/\//i.test(base))&&!/:8788(?:\/|$)/.test(base);
  return {provider,model,base,key,local,available:!!(safe&&supported.has(provider)&&model&&
    (provider.endsWith('-cli')||provider==='custom'||local||key))};
}

class Review {
  constructor({data,journal,confirm,locked,run,settings=selected}){
    Object.assign(this,{data,journal,confirm,locked,settings});
    this.run=run||((args,opts)=>localWorker(data,'specialists.py',args,{...opts,engine:true,timeout:330000}));
  }
  stop(){this.active?.abort();}
  async ui(action,args={}){
    if(this.locked())throw Error('Unlock Robin first.');
    if(action==='cancel'){
      this.stop();
      return {cancelled:true};
    }
    const route=await this.settings();
    const {provider,model,available,local}=route;
    if(action==='status')return {provider,model,available,local,busy:!!this.active,roles};
    if(action!=='start'||!available)throw Error('Choose a supported model in Settings.');
    if(this.active)throw Error('A review is already running.');
    const {objective,roles:chosen,sources=[]}=args;
    if(typeof objective!=='string'||!objective.trim()||objective.length>3000||
      !Array.isArray(chosen)||chosen.length<1||chosen.length>4||new Set(chosen).size!==chosen.length||
      !chosen.every(role=>typeof role==='string'&&Object.hasOwn(roles,role))||
      !Array.isArray(sources)||sources.length>20||sources.some(x=>typeof x!=='string'||!x.trim()||x.length>1800)||
      sources.join('').length>12000)throw Error('Check the objective, team and size of the evidence.');
    if(args.provider!==provider||args.model!==model)throw Error('The model changed. Reopen the review first.');
    const token=this.active=new AbortController();
    const current=()=>{
      if(this.locked()||token.signal.aborted)throw Error('Review cancelled.');
    };
    try{
      current();
      if(!await this.confirm({title:'Request specialist reviews?',detail:chosen.map(k=>roles[k]).join(', ')+
        '\n'+provider+' · '+model+'\n'+objective.slice(0,240),
        explanation:'Share this objective and '+sources.length+' source(s) with the selected model. '+
          'Includes a final synthesis. Provider usage and charges may apply.'}))return {cancelled:true};
      current();
      const fresh=await this.settings();
      current();
      if(fresh.provider!==provider||fresh.model!==model||fresh.base!==route.base||fresh.key!==route.key||!fresh.available)
        throw Error('Model access changed.');
      this.journal.record('review','Specialist review · '+chosen.join(', '),'approved');
      const value=await this.run({objective,roles:chosen,sources,route},{signal:token.signal});
      current();
      this.journal.record('review','Specialist responses · '+Object.keys(value.reviews).length+' of '+chosen.length,
        value.complete?'reported':'incomplete');
      return {id:randomUUID(),...value};
    }finally{this.active=null;}
  }
}
module.exports={Review};
