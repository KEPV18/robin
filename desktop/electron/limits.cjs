// Warn before a model's plan runs out, and say when it is back.
const clock=at=>at?new Date(at*1000).toLocaleString('en-US',{...(at*1000-Date.now()>72000000?{weekday:'long'}:{}),hour:'numeric',minute:'2-digit'}):'';
function limitWatch(tell){
  const seen={};
  return report=>{
    for(const model of report?.models||[]){
      const was=seen[model.id]||={level:0,state:''};
      // Robin does not use Claude now; its plan belongs to the owner's own work, so it is not announced.
      if(model.state==='unknown'||model.id==='claude-cli')continue;
      const level=model.state==='finished'?3:model.left<=5?2:model.left<=20?1:0;
      const back=clock(model.resetsAt);
      const next=model.id==='codex-cli'?' I will continue with OpenCode.':'';
      if(level===3&&was.level<3&&was.state)tell(`${model.label}'s limit is finished, Boss.${back?` It comes back at ${back}.`:''}${next}`,model);
      else if(level>was.level&&level<3)tell(`${model.label} has ${model.left} percent left, Boss.${back?` It refills at ${back}.`:''}`,model);
      else if(was.level===3&&level<3)tell(`${model.label} is available again, Boss.`,model);
      was.level=level;was.state=model.state;
    }
  };
}
module.exports={limitWatch};
