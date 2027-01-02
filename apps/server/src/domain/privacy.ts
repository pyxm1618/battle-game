import type {Pool,PoolClient} from 'pg';
import {randomUUID} from 'node:crypto';
import type {Principal} from '../auth.ts';
import {tx} from '../ops/review.ts';
const scope=(p:Principal)=>[p.environment,p.appId,p.playerId];
export async function privacyList(pool:Pool,p:Principal,offset=0,limit=20){
 return (await pool.query('select id,kind,status,revision,created_ms,completed_ms,result from bg_privacy_request where environment=$1 and app_id=$2 and player_id=$3 order by created_ms desc,id limit $5 offset $4',[...scope(p),offset,limit])).rows;
}
export async function ownPrivacyRequest(pool:Pool,p:Principal,id:string){
 return (await pool.query('select id,kind,status,revision,created_ms,completed_ms,result from bg_privacy_request where environment=$1 and app_id=$2 and player_id=$3 and id=$4',[...scope(p),id])).rows[0]??null;
}
export async function newPrivacyRequest(pool:Pool,p:Principal,b:{kind:'access'|'delete';reason:string;clientRef:string}){
 return tx(pool,async c=>{
  const valid=(await c.query("select id from bg_player where environment=$1 and app_id=$2 and id=$3 and not disabled and kind='human' for update",scope(p))).rowCount;if(!valid)return null;
  const existing=(await c.query('select id,kind,reason,status from bg_privacy_request where environment=$1 and app_id=$2 and player_id=$3 and client_ref=$4',[...scope(p),b.clientRef])).rows[0];
  if(existing)return existing.kind===b.kind&&existing.reason===b.reason?{id:existing.id,status:existing.status}:null;
  const old=(await c.query("select id,status from bg_privacy_request where environment=$1 and app_id=$2 and player_id=$3 and kind=$4 and status='pending'",[...scope(p),b.kind])).rows[0];
  if(old)return old;
  const id=randomUUID();await c.query('insert into bg_privacy_request(id,environment,app_id,player_id,kind,reason,client_ref,created_ms) values($1,$2,$3,$4,$5,$6,$7,$8)',[id,...scope(p),b.kind,b.reason,b.clientRef,Date.now()]);return {id,status:'pending'};
 });
}
export async function resolvePrivacy(c:PoolClient,s:[string,string],id:string,approve:boolean,note:string){
 const r=(await c.query("select * from bg_privacy_request where environment=$1 and app_id=$2 and id=$3 and status='pending' for update",[...s,id])).rows[0];
 if(!r)throw Error('Privacy request already changed');
 const keys=[...s,r.player_id];const own=(await c.query("select id,display_name,avatar,disabled from bg_player where environment=$1 and app_id=$2 and id=$3 and kind='human' for update",keys)).rows[0];
 if(!own)throw Error('Player missing');let result:unknown={note};
 if(approve&&r.kind==='access'){
  const myMatches=(await c.query("select m.id,m.mode,m.topic,m.phase,m.opened_ms,r.scores->>$3 as own_score,r.settled_ms from bg_match m left join bg_result r on r.match_id=m.id where m.environment=$1 and m.app_id=$2 and m.participants ? $3 and m.phase in('finished','aborted') order by m.opened_ms desc limit 500",keys)).rows;
  const matchesCount=(await c.query("select count(*)::int n from bg_match where environment=$1 and app_id=$2 and participants ? $3 and phase in('finished','aborted')",keys)).rows[0].n;
  const tickets=(await c.query('select id,kind,text,status,reply,created_at from bg_ops_ticket where environment=$1 and app_id=$2 and player_id=$3 order by created_at desc limit 100',keys)).rows;
  result={note,profile:own,matches:myMatches,matchesCount,feedback:tickets,notice:'仅本人的资料、成绩和反馈；较长记录分批由运营处理，不含对手身份或平台凭据。'};
 }else if(approve&&r.kind==='delete'){
  // Preserve only game integrity and non-identifying ledger references. Erase the login mapping, contact-free profile, shares, sessions and owned free text.
  await c.query("update bg_match set phase='aborted',revision=revision+1 where environment=$1 and app_id=$2 and participants ? $3 and phase in('open','reveal')",keys);
  await c.query('delete from bg_session where environment=$1 and app_id=$2 and player_id=$3',keys);
  await c.query('delete from bg_public_share where environment=$1 and app_id=$2 and owner_id=$3',keys);
  await c.query('delete from bg_player_settings where environment=$1 and app_id=$2 and player_id=$3',keys);
  await c.query('delete from bg_friend_sync where environment=$1 and app_id=$2 and player_id=$3',keys);
  await c.query("update bg_ops_ticket set text='[已删除本人说明]',reply=null where environment=$1 and app_id=$2 and player_id=$3",keys);
  await c.query("update bg_privacy_request set reason='[已删除本人说明]',result=null,status=case when status='pending' and id<>$4 then 'rejected' else status end,revision=revision+1 where environment=$1 and app_id=$2 and player_id=$3", [...keys,id]);
  await c.query("update bg_player set subject=$4,display_name='已删除账号',avatar=null,disabled=true,profile_revision=profile_revision+1 where environment=$1 and app_id=$2 and id=$3",[...keys,'__deleted__:'+randomUUID()]);
  result={notice:'隔离在线数据处理已完成；去除登录映射后的局内ID及结算账本保留，正式数据保留与彻底删除范围、备份和外部平台仍需独立验收。'};
 }
 await c.query('update bg_privacy_request set status=$4,result=$5,completed_ms=$6,revision=revision+1 where environment=$1 and app_id=$2 and id=$3',[...s,id,approve?'completed':'rejected',JSON.stringify(result),Date.now()]);
}
