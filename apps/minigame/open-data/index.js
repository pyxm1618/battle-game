/* Official WeChat open data context. It never returns relationship records to the main context.
 * Only invoked after server-side confirmed synchronization; provider configuration/real account
 * entitlement is external to this isolated build. No client-side writes to cloud score storage.
 */
import {friendOwnerBinding,isFriendBinding} from '../../../packages/platform/friend-owner.ts';
const canvas=wx.getSharedCanvas();
const ctx=canvas.getContext('2d');
const key='battle_rating_v1';
let sequence=0,scope=null,expected=null;
// Ephemeral high-water records for this authenticated app/account generation,
// kept only in the authorized open data context. Hide preserves the checks;
// a new account/generation/app or explicit logout clears the former scope.
const observed=new Map();
function validScore(d){return Number.isSafeInteger(d?.points)&&d.points>=0&&Number.isSafeInteger(d?.revision)&&d.revision>=0;}
function readScore(list){
 if(!Array.isArray(list))return null;
 const kv=list.filter(x=>x?.key===key);
 if(kv.length!==1||typeof kv[0].value!=='string')return null;
 try{const d=JSON.parse(kv[0].value);return validScore(d)?d:null;}catch{return null;}
}
function matchesReceipt(d,m){return !!d&&d.revision===m.revision&&d.points===m.points&&d.binding===m.binding;}
function reset(){scope=null;expected=null;observed.clear();}
function verifiedRows(data,m){
 if(!Array.isArray(data))return null;
 const next=new Map(),rows=[];
 for(const v of data){
  if(typeof v?.openid!=='string'||!v.openid||v.openid.length>256||next.has(v.openid))return null;
  const d=readScore(v.KVDataList);if(!d)return null;
  // Derive identity from the actual platform-provided openid, NOT a nickname,
  // shared score, array index or owner label embedded by an arbitrary row.
  const own=friendOwnerBinding(m.environment,m.appId,m.period,m.generation,v.openid)===m.binding;
  if(own&&!matchesReceipt(d,m))return null;
  // The same binding on another identity is contradictory. Do not treat it
  // as the current account or apply this account's revision to other friends.
  if(!own&&d.binding===m.binding)return null;
  const old=observed.get(v.openid);
  if(old&&(d.revision<old.revision||(d.revision===old.revision&&d.points!==old.points)))return null;
  next.set(v.openid,{revision:d.revision,points:d.points});rows.push({openid:v.openid,nickname:v.nickname,points:d.points});
 }
 // Only after verifying ALL rows and current owner's own storage may the
 // response advance observation high-water; failed/empty reads never regress it.
 for(const [id,value] of next)observed.set(id,value);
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
 if(m?.type==='reset-ranking'){reset();ctx.clearRect(0,0,canvas.width,canvas.height);return;}
 if(m?.type==='hide-ranking'){ctx.clearRect(0,0,canvas.width,canvas.height);return;}
 if(m?.type!=='show-confirmed-ranking'||m.key!==key||!validScore(m)||m.environment!=='wx-experience'||typeof m.appId!=='string'||!m.appId||m.period!=='all'||!isFriendBinding(m.generation)||!isFriendBinding(m.binding)){draw('好友榜未同步 / 不可核验');return;}
 const nextScope=JSON.stringify([m.environment,m.appId,m.period,m.generation,m.binding]);
 if(scope!==nextScope){reset();scope=nextScope;}
 // A newer confirmed server write immediately sets the owner's lower bound,
 // even when the provider's read is stale, missing or fails. Do not regress on
 // an older or conflicting write receipt subsequently returned to this scope.
 if(expected&&(m.revision<expected.revision||(m.revision===expected.revision&&m.points!==expected.points))){draw('好友榜未同步 / 不可核验');return;}
 expected={revision:m.revision,points:m.points};
 let stage='friends';
 const fail=(message='好友榜未同步 / 不可核验')=>{if(request!==sequence||stage==='done')return;stage='done';draw(message);};
 draw('正在读取授权好友榜…');
 try{wx.getFriendCloudStorage({keyList:[key],success:r=>{
  if(request!==sequence||stage!=='friends')return;
  stage='self';
  // The provider can omit the current player from the friend population.
  // Independently read *this platform account's* cloud storage, late enough
  // to confirm both identity/generation binding and exact value for this read.
  // This also makes a truly empty friend population distinguishable from
  // missing/stale own read-back. Never synthesize a row or infer self by score.
  try{if(typeof wx.getUserCloudStorage!=='function'){fail();return;}
   wx.getUserCloudStorage({keyList:[key],success:self=>{
    if(request!==sequence||stage!=='self')return;
    if(!matchesReceipt(readScore(self?.KVDataList),m)){fail();return;}
    const rows=verifiedRows(r?.data,m);if(!rows){fail();return;}
    stage='done';draw(rows.length?'同玩好友':'暂无授权同玩好友成绩',rows);
   },fail:()=>{if(stage==='self')fail();}});
  }catch{fail();}
 },fail:()=>{if(stage==='friends')fail('好友榜读取失败');}});}catch{fail('好友榜读取失败');}
});
