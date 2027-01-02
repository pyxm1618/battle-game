/* Official WeChat open data context. It never returns relationship records to the main context.
 * Only invoked after server-side confirmed synchronization; provider configuration/real account
 * entitlement is external to this isolated build. No client-side writes to cloud score storage.
 */
const canvas=wx.getSharedCanvas();
const ctx=canvas.getContext('2d');
let sequence=0;
// Ephemeral high-water records remain only inside this authorized open data context.
const observed=new Map();
function verifiedRows(data){
 if(!Array.isArray(data))return null;
 const next=new Map(),rows=[];
 for(const v of data){
  if(typeof v?.openid!=='string'||!v.openid||next.has(v.openid)||!Array.isArray(v.KVDataList))return null;
  const kv=v.KVDataList.filter(x=>x?.key==='battle_rating_v1');
  if(kv.length!==1||typeof kv[0].value!=='string')return null;
  let d;try{d=JSON.parse(kv[0].value);}catch{return null;}
  if(!Number.isSafeInteger(d?.points)||d.points<0||!Number.isSafeInteger(d?.revision)||d.revision<0)return null;
  const old=observed.get(v.openid);
  if(old&&(d.revision<old.revision||(d.revision===old.revision&&d.points!==old.points)))return null;
  next.set(v.openid,{revision:d.revision,points:d.points});rows.push({openid:v.openid,nickname:v.nickname,points:d.points});
 }
 // All rows must be verifiable before accepting any advance; never memorize an invalid response.
 for(const [id,value] of next)observed.set(id,value);
 // Same standard competition ranking as the server's SQL RANK() over
 // descending points, within this visible friend population. A private
 // open-domain identity only stabilizes display order within ties; it is
 // not a score tiebreaker and is stripped before rendering.
 rows.sort((a,b)=>b.points-a.points||(a.openid<b.openid?-1:a.openid>b.openid?1:0));
 let rank=0,priorPoints=null;
 return rows.map(({nickname,points},i)=>{
  if(i===0||points!==priorPoints)rank=i+1;
  priorPoints=points;return {nickname,points,rank};
 });
}
function draw(message,rows=[]){
 ctx.clearRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#17283f';ctx.fillRect(0,0,canvas.width,canvas.height);
 ctx.fillStyle='#edf3ff';ctx.font='14px sans-serif';ctx.fillText(message,10,20);
 rows.slice(0,7).forEach((r,i)=>ctx.fillText(r.rank+'. '+String(r.nickname||'好友').slice(0,13)+'  '+r.points,10,46+i*24));
}
wx.onMessage(m=>{
 const request=++sequence;
 if(m?.type==='hide-ranking'){ctx.clearRect(0,0,canvas.width,canvas.height);return;}
 if(m?.type!=='show-confirmed-ranking'||m.key!=='battle_rating_v1'||!Number.isSafeInteger(m.revision)||m.revision<0){draw('好友榜不可用');return;}
 draw('正在读取授权好友榜…');
 try{wx.getFriendCloudStorage({keyList:['battle_rating_v1'],success:r=>{
  if(request!==sequence)return;
  const rows=verifiedRows(r?.data);if(!rows){draw('好友榜未同步 / 不可核验');return;}
  // Read only; server sync is the source of points. Real official authorization and read-back not yet asserted.
  draw(rows.length?'同玩好友':'暂无授权同玩好友成绩',rows);
 },fail:()=>{if(request===sequence)draw('好友榜读取失败');}});}catch{if(request===sequence)draw('好友榜读取失败');}
});
