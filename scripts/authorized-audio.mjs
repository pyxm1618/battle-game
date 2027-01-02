// The build accepts a caller's explicit, separately approved reference list.
// It does not fetch, produce or inspect media. Runtime loading is user's future
// authorized WeChat integration; the default is silent.
export function authorizedAudio(raw,variant){
 if(raw===undefined||raw==='')return {};
 if(variant!=='product')throw Error('Authorized audio configuration only supports product builds');
 let manifest;try{manifest=JSON.parse(raw);}catch{throw Error('Invalid authorized audio manifest JSON');}
 if(!manifest||typeof manifest!=='object'||Array.isArray(manifest)||manifest.version!==1||Object.keys(manifest).some(k=>!['version','assets'].includes(k))||!manifest.assets||typeof manifest.assets!=='object'||Array.isArray(manifest.assets))throw Error('Invalid authorized audio manifest');
 const out={};
 for(const [key,entry] of Object.entries(manifest.assets)){
  if(!['music','tap','reveal'].includes(key)||!entry||typeof entry!=='object'||Array.isArray(entry)||Object.keys(entry).some(k=>!['url','authorizationRef'].includes(k))||typeof entry.authorizationRef!=='string'||!entry.authorizationRef.trim()||entry.authorizationRef.length>240||typeof entry.url!=='string'||entry.url.length>1024)throw Error('Invalid or unapproved audio reference');
  let u;try{u=new URL(entry.url);}catch{throw Error('Invalid approved audio URL');}
  if(u.protocol!=='https:'||u.username||u.password||u.hash||u.search||!u.hostname||!u.pathname.match(/\.(mp3|aac|m4a|wav|ogg)$/i)||/\s/.test(entry.url))throw Error('Approved audio references must be HTTPS media URLs');
  out[key]=u.href;
 }
 return out;
}
