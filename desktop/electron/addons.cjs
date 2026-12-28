// Private add-ons: abilities that belong to one owner and not to Robin. Each is a folder in <data>/addons with addon.json
// (its actions and the texts that explain them to the model) and index.cjs, which gets the few things below from Robin.
// Robin works the same without any. An add-on that fails is said in the log and in its own actions, and stops nothing else.
const fs=require('node:fs');
const path=require('node:path');
const {privateFiles}=require('../../lib/private-files.cjs');

function addons({data,host={},say=line=>console.error('[Robin Agent] '+line)}){
  const root=path.join(data,'addons'),list=[],why=error=>String(error?.message||error).slice(0,200);
  let names=[];try{names=fs.readdirSync(root).sort();}catch{}
  for(const name of names){
    const folder=path.join(root,name);
    let card;try{card=JSON.parse(fs.readFileSync(path.join(folder,'addon.json'),'utf8'));}catch{continue;}
    const own={name,actions:Array.isArray(card.actions)?card.actions.map(String):[]};
    try{
      // It runs with Robin's own rights, so nobody but the owner may be able to change it.
      const files=[root,folder,path.join(folder,'addon.json'),path.join(folder,'index.cjs')];
      if(!privateFiles(files,{writeOnly:true}))throw Error('its folder can be changed by others');
      Object.assign(own,{made:require(path.join(folder,'index.cjs')).create(host)});
    }catch(error){own.failed=why(error);say(`add-on ${name}: ${own.failed}`);}
    list.push(own);
  }
  const each=(what,...args)=>list.map(own=>{try{return own.made?.[what]?.(...args);}catch(error){say(`add-on ${own.name}: ${why(error)}`);}}).filter(Boolean);
  return {
    // null: no add-on has this action.
    run(req,client){
      const own=list.find(a=>a.actions.includes(req.action));
      if(!own)return null;
      return own.made?own.made.run(req,client):{error:`The add-on ${own.name} did not start: ${own.failed}.`};
    },
    // Why an address must not be opened in a tab, or undefined.
    refuse:target=>each('refuse',target)[0],
    facts:()=>Object.assign({},...each('facts')),
    start:()=>void each('start'),
  };
}
module.exports={addons};
