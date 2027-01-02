import {resolvePrivacy} from '../domain/privacy.ts';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {Pool,PoolClient} from 'pg';
import {bounded,code,expect,opsBankTopicKey,preview,toQuestion,type ContentRow} from './content.ts';
export const rights=['content.read','content.edit','content.review','player.read','player.edit','player.review','ticket.read','ticket.edit','ticket.review','match.read','stats.read','audit.read','privacy.read','privacy.edit','privacy.review','ad.read','ad.edit','ad.review'] as const;
export type Right=typeof rights[number];
export type Scope=[string,string];
type DB=Pick<PoolClient,'query'>;
export async function tx<T>(pool:Pool,work:(c:PoolClient)=>Promise<T>):Promise<T>{const c=await pool.connect();try{await c.query('BEGIN');const v=await work(c);await c.query('COMMIT');return v;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
export async function log(db:DB,s:Scope,actor:string,action:string,target:string|null,outcome:string,reason:string,requestId:string|null=null){
 await db.query('insert into bg_ops_audit(environment,app_id,actor,action,target,outcome,reason,request_id) values($1,$2,$3,$4,$5,$6,$7,$8)',[...s,actor,action,target,outcome,reason,requestId]);
}
export async function categories(db:DB,s:Scope){return new Set<string>((await db.query("select id from bg_ops_taxon where environment=$1 and app_id=$2 and kind='category'",s)).rows.map(r=>r.id));}
export const kinds=['publish','withdraw','disable','enable','resolve','dismiss','privacy-complete','privacy-deny'] as const;
export type Kind=typeof kinds[number];
export const group=(k:Kind)=>k==='publish'||k==='withdraw'?'content':k==='disable'||k==='enable'?'player':k.startsWith('privacy-')?'privacy':'ticket';
type Action={kind:Kind;target:string;expectedRev:number;versionRef:string|null;reason:string;evidence:string;clientRef:string;reply:string|null};
export function requestData(b:Record<string,unknown>):Action{
 expect(kinds.includes(b.kind as Kind)&&code(b.target)&&code(b.clientRef)&&Number.isSafeInteger(b.expectedRev)&&Number(b.expectedRev)>0&&bounded(b.reason,400)&&bounded(b.evidence,800),422,'操作、对象/版本、依据、理由及请求标识均为必填');
 const k=b.kind as Kind;const content=group(k)==='content',ticket=group(k)==='ticket'||group(k)==='privacy';if(content)expect(code(b.versionRef),422,'须绑定确切草稿或活动发布版');else expect(b.versionRef==null,422,'此操作不接受指定发布版');
 if(ticket)expect(bounded(b.reply,600),422,'须提交给玩家的处理回复');else expect(b.reply==null,422,'非工单操作不能携带回复');
 return {kind:k,target:b.target,expectedRev:Number(b.expectedRev),versionRef:content?String(b.versionRef):null,reason:b.reason.trim(),evidence:b.evidence.trim(),clientRef:b.clientRef,reply:ticket?String(b.reply).trim():null};
}
async function checkTarget(c:PoolClient,s:Scope,a:Action):Promise<{ok:false;reason:string}|{ok:true;rows?:ContentRow[]}>{
 if(group(a.kind)==='content'){
  const topic=(await c.query("select rev,draft_id from bg_ops_taxon where environment=$1 and app_id=$2 and kind='topic' and id=$3 for update",[...s,a.target])).rows[0];
  if(!topic||topic.rev!==a.expectedRev)return {ok:false,reason:'专题已变化或不存在'};
  if(a.kind==='publish'){
   if(topic.draft_id!==a.versionRef)return {ok:false,reason:'当前草稿已替换'};
   const r=(await c.query('select rows from bg_ops_draft where environment=$1 and app_id=$2 and topic=$3 and id=$4',[...s,a.target,a.versionRef])).rows[0];
   if(!r)return {ok:false,reason:'草稿不存在'};const v=preview(r.rows,await categories(c,s));if(!v.valid)return {ok:false,reason:'草稿含无效题或缺少来源'};
   const values=v.rows.map(x=>x.value);const old=await c.query('select id,version,contents from bg_ops_question where environment=$1 and app_id=$2 and topic=$3 and id=any($4::text[])',[...s,a.target,values.map(q=>q.id)]);
   for(const q of values){const past=old.rows.find(r=>r.id===q.id&&r.version===q.version);if(past&&!isDeepStrictEqual(past.contents,q))return {ok:false,reason:'题目内容已变更：请使用新题目版本'};}
   return {ok:true,rows:values};
  }
  const bank=(await c.query('select active_release_id from bg_bank where topic=$1 for update',[opsBankTopicKey(...s,a.target)])).rows[0];
  if(bank?.active_release_id!==a.versionRef)return {ok:false,reason:'已撤回或活动发布版不同'};return {ok:true};
 }
 if(group(a.kind)==='player'){
  const p=(await c.query("select profile_revision,disabled,subject from bg_player where environment=$1 and app_id=$2 and id=$3 and kind='human' for update",[...s,a.target])).rows[0];
  if(!p||String(p.subject).startsWith('__deleted__:')||p.profile_revision!==a.expectedRev||p.disabled===(a.kind==='disable'))return {ok:false,reason:'玩家版本或当前状态不符'};return {ok:true};
 }
 if(group(a.kind)==='privacy'){
  const p=(await c.query('select revision,status from bg_privacy_request where environment=$1 and app_id=$2 and id=$3 for update',[...s,a.target])).rows[0];
  return p?.status==='pending'&&p.revision===a.expectedRev?{ok:true}:{ok:false,reason:'隐私请求已变化或不存在'};
 }
 const f=(await c.query('select revision,status from bg_ops_ticket where environment=$1 and app_id=$2 and id=$3 for update',[...s,a.target])).rows[0];
 if(!f||f.revision!==a.expectedRev||f.status!=='open')return {ok:false,reason:'工单已变化或不存在'};return {ok:true};
}
export async function submitReview(pool:Pool,s:Scope,actor:string,a:Action){
 return tx(pool,async c=>{
  // Serialize same operator's intent; a retry must never create another proposal.
  await c.query('select pg_advisory_xact_lock(hashtext($1))',[JSON.stringify([...s,actor,a.clientRef])]);
  const old=(await c.query('select * from bg_ops_request where environment=$1 and app_id=$2 and actor=$3 and client_ref=$4',[...s,actor,a.clientRef])).rows[0];
  if(old){expect(isDeepStrictEqual(old.facts,a),409,'同一请求标识不得变更内容');return {id:old.id,status:old.status};}
  const check=await checkTarget(c,s,a);expect(check.ok,409,check.ok?'':check.reason);
  const id=randomUUID();await c.query('insert into bg_ops_request(id,environment,app_id,actor,client_ref,kind,target,expected_rev,facts,version_ref,reason,evidence) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[id,...s,actor,a.clientRef,a.kind,a.target,a.expectedRev,JSON.stringify(a),a.versionRef,a.reason,a.evidence]);
  await log(c,s,actor,a.kind,a.target,'pending',a.reason,id);return {id,status:'pending'};
 });
}
export async function decideReview(pool:Pool,s:Scope,actor:string,id:string,b:Record<string,unknown>,has:(actor:string,permission:Right)=>boolean){
 expect(code(id)&&(b.decision==='approve'||b.decision==='reject')&&bounded(b.note,500)&&Number.isSafeInteger(b.expectedRev)&&((b.versionRef??null)===null||code(b.versionRef)),422,'复核决定、说明、对象版本不能为空');
 const decision=b.decision,note=b.note.trim();
 return tx(pool,async c=>{
  const r=(await c.query('select * from bg_ops_request where environment=$1 and app_id=$2 and id=$3 for update',[...s,id])).rows[0];
  expect(r,404,'未找到审核单');const a=r.facts as Action;
  expect(has(actor,(group(a.kind)+'.review') as Right),403,'无此复核权限');
  expect(b.expectedRev===a.expectedRev&&(b.versionRef??null)===a.versionRef,409,'须复核相同目标版本');
  if(r.status!=='pending'){expect(r.decision_by===actor&&r.decision_note===note&&((r.status==='rejected'&&decision==='reject')||(r.status==='approved'&&decision==='approve')),409,'审核单已关闭');return {id,status:r.status};}
  let state='rejected',detail=note;
  if(decision==='approve'){
   const check=await checkTarget(c,s,a);
   if(!has(r.actor,(group(a.kind)+'.edit') as Right)){state='stale';detail='发起权限已失效';}
   else if(!check.ok){state='stale';detail=check.reason;}
   else{
    state='approved';
    if(group(a.kind)==='content'){
     const key=opsBankTopicKey(...s,a.target);await c.query('insert into bg_bank(topic) values($1) on conflict do nothing',[key]);await c.query('select topic from bg_bank where topic=$1 for update',[key]);
     if(a.kind==='publish'){
      const release=randomUUID();const rows=check.rows!;
      await c.query('insert into bg_release(id,topic,questions) values($1,$2,$3)',[release,key,JSON.stringify(rows.map(toQuestion))]);
      await c.query('update bg_bank set active_release_id=$2 where topic=$1',[key,release]);
      await c.query('insert into bg_ops_question(environment,app_id,topic,id,version,contents) select $1,$2,$3,x->>\'id\',x->>\'version\',x from jsonb_array_elements($4::jsonb) as x on conflict do nothing',[...s,a.target,JSON.stringify(rows)]);
     }else await c.query('update bg_bank set active_release_id=null where topic=$1',[key]);
     await c.query("update bg_ops_taxon set rev=rev+1 where environment=$1 and app_id=$2 and kind='topic' and id=$3",[...s,a.target]);
    }else if(group(a.kind)==='player'){
     await c.query('update bg_player set disabled=$4,profile_revision=profile_revision+1 where environment=$1 and app_id=$2 and id=$3',[...s,a.target,a.kind==='disable']);
     await c.query('delete from bg_session where environment=$1 and app_id=$2 and player_id=$3',[...s,a.target]);
    }else if(group(a.kind)==='privacy'){await resolvePrivacy(c,s,a.target,a.kind==='privacy-complete',a.reply!);}
    else{
     await c.query('update bg_ops_ticket set status=$4,reply=$5,revision=revision+1 where environment=$1 and app_id=$2 and id=$3',[...s,a.target,a.kind==='resolve'?'resolved':'dismissed',a.reply]);
    }
   }
  }
  await c.query('update bg_ops_request set status=$4,decision_by=$5,decision_note=$6,decided_at=now() where environment=$1 and app_id=$2 and id=$3',[...s,id,state,actor,detail]);
  await log(c,s,actor,a.kind,a.target,state,detail,id);return {id,status:state,detail};
 });
}
