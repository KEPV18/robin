// The pairing link that Robin shows, and the check that the other side is really that Robin.
const {createHash,timingSafeEqual,X509Certificate}=require('node:crypto');
function parse(text){
  let url;try{url=new URL(String(text||'').trim());}catch{return null;}
  if(url.protocol!=='robin:')return null;
  const q=url.searchParams,port=Number(q.get('p')),hosts=String(q.get('h')||'').split(',').filter(h=>/^[a-z0-9][a-z0-9.-]{0,80}$/i.test(h)).slice(0,8),key=q.get('k')||'',print=q.get('f')||'';
  return hosts.length&&port>0&&port<65536&&/^[\w-]{20,100}$/.test(key)&&/^[\w-]{43}$/.test(print)?{hosts,port,key,print}:null;
}
// The certificate is known by its fingerprint. No authority is asked, and no other certificate is taken.
function same(pem,print){
  try{const a=createHash('sha256').update(new X509Certificate(pem).raw).digest(),b=Buffer.from(print,'base64url');return a.length===b.length&&timingSafeEqual(a,b);}catch{return false;}
}
module.exports={parse,same};
