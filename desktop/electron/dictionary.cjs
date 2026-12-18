// The owner's names and terms. The speech recognizer reads the same file (dictionary.py).
const fs=require('node:fs');
// Replacing one of these everywhere would damage ordinary sentences.
const COMMON=new Set('a an the and or but for from with to of in on at by is are was be it this that you your me my we i he she they yes no ok okay not do does did can will open close send read show tell robin please what when where who how why all one two new now today tomorrow file sheet task tasks email message time day'.split(' '));
const clean=value=>String(value??'').replace(/[\u0000-\u001f<>"]/g,' ').replace(/\s+/g,' ').trim().slice(0,50);
function dictionary(file){
  const list=()=>{try{const rows=JSON.parse(fs.readFileSync(file,'utf8')).terms;return Array.isArray(rows)?rows.filter(r=>r&&typeof r.term==='string'):[];}catch{return [];}};
  const save=terms=>{fs.writeFileSync(file+'.tmp',JSON.stringify({terms:terms.slice(-200)},null,1),{mode:0o600});fs.renameSync(file+'.tmp',file);return terms.slice(-200);};
  const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
  return {list,
    add(term,heard=[]){
      term=clean(term);
      if(term.length<2||!/[\p{L}\p{N}]/u.test(term)||COMMON.has(term.toLowerCase()))return {error:'Give one name or term of 2 to 50 characters.'};
      const terms=list(),old=terms.find(r=>same(r.term,term));
      const wrong=[...(old?.heard||[]),...[heard].flat().map(clean)].filter((w,i,all)=>w.length>2&&!same(w,term)&&!COMMON.has(w.toLowerCase())&&
        !terms.some(r=>same(r.term,w))&&all.findIndex(x=>same(x,w))===i).slice(-8);
      save([...terms.filter(r=>r!==old),{term,heard:wrong}]);
      return {saved:term,heard:wrong};
    },
    remove(term){
      const terms=list(),left=terms.filter(r=>!same(r.term,clean(term)));
      if(left.length===terms.length)return {error:'That term is not in the dictionary.'};
      save(left);return {removed:clean(term)};
    }};
}
module.exports={dictionary};
