import type {Pool,PoolClient} from 'pg';
import {randomBytes} from 'node:crypto';
import type {Principal} from '../auth.ts';
import {weekStart} from '../../../../packages/rules/weekly.ts';
export {weekStart};
import {friendGeneration,friendOwnerBinding} from '../../../../packages/platform/friend-owner.ts';
type DB=Pick<PoolClient,'query'>;
export type ShareSummary={mode:string;topic:string;mine:number;opponent:number;outcome:string;settledMs:number};
const scope=(p:Principal)=>[p.environment,p.appId,p.playerId];
const rankTier=(p:number)=>p>=300?'博识':p>=100?'进阶':'新秀';
export const outcome=(mine:number,other:number)=>mine>other?'win':mine<other?'loss':'draw';
const policy='sample-rating-v1'; // Test growth rules; historic event retains its version.
export async function recordRating(db:DB,m:{id:string;environment:string;appId:string;mode:string;participants:string[]},scores:Record<string,number>,now:number){
 if(m.environment==='legacy'||m.mode==='bot'||m.participants.length!==2)return;
 const p=await db.query("select id from bg_player where environment=$1 and app_id=$2 and kind='human' and id=any($3::text[])",[m.environment,m.appId,m.participants]);
 if(p.rowCount!==2)return;
 for(const id of m.participants){const o=outcome(scores[id]??0,scores[m.participants.find(x=>x!==id)!]??0),delta=o==='win'?10:o==='draw'?3:1;
  await db.query('insert into bg_rating_event(match_id,player_id,environment,app_id,settled_ms,outcome,delta,policy) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing',[m.id,id,m.environment,m.appId,now,o,delta,policy]);
 }
}
export async function backfillRating(db:DB){
 const rows=await db.query("select m.id,m.environment,m.app_id,m.mode,m.participants,r.scores,r.settled_ms from bg_match m join bg_result r on r.match_id=m.id where m.phase='finished' and m.environment<>'legacy' and m.mode in ('friend','random') and not exists(select 1 from bg_rating_event e where e.match_id=m.id)");
 for(const v of rows.rows)await recordRating(db,{id:v.id,environment:v.environment,appId:v.app_id,mode:v.mode,participants:v.participants},v.scores,Number(v.settled_ms));
}
export async function myGrowth(db:DB,p:Principal){
 const r=(await db.query(`select count(*)::int matches,count(*) filter(where outcome='win')::int wins,count(*) filter(where outcome='draw')::int draws,count(*) filter(where outcome='loss')::int losses,coalesce(sum(delta),0)::bigint points from bg_rating_event where environment=$1 and app_id=$2 and player_id=$3`,scope(p))).rows[0];
 const practice=(await db.query("select count(*)::int n from bg_match m join bg_result r on r.match_id=m.id where m.environment=$1 and m.app_id=$2 and m.mode='bot' and m.participants ? $3 and m.phase='finished'",scope(p))).rows[0].n;
 return {...r,points:Number(r.points),tier:rankTier(Number(r.points)),winRate:r.matches?r.wins/r.matches:0,practice,policy,isolated:true};
}
export async function ranking(db:DB,p:Principal,period:'all'|'week',now=Date.now()){
 const start=period==='week'?weekStart(now):0;
 const result=(await db.query(`with totals as(
 select e.player_id,sum(e.delta)::bigint points,count(*)::int matches,count(*) filter(where e.outcome='win')::int wins
 from bg_rating_event e join bg_player p on p.id=e.player_id and p.environment=e.environment and p.app_id=e.app_id and p.kind='human' and not p.disabled
 where e.environment=$1 and e.app_id=$2 and e.settled_ms>=$4 and e.settled_ms<=$5 group by e.player_id
 ),ranked as(select t.*,rank() over(order by points desc) as rank from totals t),
 top_rows as(select r.rank,r.points,r.matches,r.wins,r.player_id=$3 as self,p.display_name,p.avatar from ranked r join bg_player p on p.id=r.player_id order by r.rank,r.player_id limit 20)
 select (select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from top_rows t) as entries,(select to_jsonb(r)-'player_id' from ranked r where player_id=$3) as self`,[...scope(p),start,now])).rows[0];
 const rows=result.entries,self=result.self;
 const item=(v:any)=>({...v,points:Number(v.points),rank:Number(v.rank),tier:rankTier(Number(v.points))});
 return {period,startMs:start,endMs:now,entries:rows.filter((v:any)=>Number(v.rank)<=20).slice(0,20).map(item),self:self?item(self):null,isolated:true};
}
export async function history(db:DB,p:Principal,offset:number){
 const rows=(await db.query(`select m.id,m.mode,m.topic,m.phase,m.opened_ms,r.scores,r.settled_ms,m.participants
 from bg_match m left join bg_result r on r.match_id=m.id where m.environment=$1 and m.app_id=$2 and m.participants ? $3 and m.phase in('finished','aborted')
 order by m.opened_ms desc,m.id limit 11 offset $4`,[...scope(p),offset])).rows;
 return {entries:rows.slice(0,10).map(v=>{const other=v.participants.find((id:string)=>id!==p.playerId);const mine=v.scores?.[p.playerId],theirs=v.scores?.[other];return {id:v.id,mode:v.mode,topic:v.topic,phase:v.phase,openedMs:Number(v.opened_ms),...(v.phase==='finished'?{mine,opponent:theirs,outcome:outcome(mine,theirs),settledMs:Number(v.settled_ms)}:{})};}),offset,hasMore:rows.length>10};
}
export async function createShare(pool:Pool,p:Principal,matchId:string){
 const c=await pool.connect();try{await c.query('begin');const live=(await c.query("select id from bg_player where environment=$1 and app_id=$2 and id=$3 and not disabled and kind='human' for update",scope(p))).rowCount;if(!live){await c.query('rollback');return null;}const db=c;
 const v=(await db.query(`select r.scores,r.settled_ms,m.mode,m.topic,m.participants FROM bg_result r join bg_match m on m.id=r.match_id
 where m.environment=$1 and m.app_id=$2 and m.participants ? $3 and m.id=$4 and m.phase='finished'`,[...scope(p),matchId])).rows[0];
 if(!v){await c.query('rollback');return null;}const mine=v.scores[p.playerId],other=v.scores[v.participants.find((id:string)=>id!==p.playerId)];
 const summary:ShareSummary={mode:v.mode,topic:v.topic,mine,opponent:other,outcome:outcome(mine,other),settledMs:Number(v.settled_ms)};
 const token=randomBytes(18).toString('base64url'),expires=Date.now()+7*86400000;
 const row=(await db.query(`insert into bg_public_share(token,environment,app_id,owner_id,match_id,summary,expires_ms) values($1,$2,$3,$4,$5,$6,$7)
 on conflict(environment,app_id,owner_id,match_id) do update set token=case when bg_public_share.expires_ms<=$8 then excluded.token else bg_public_share.token end,expires_ms=greatest(bg_public_share.expires_ms,excluded.expires_ms) returning token,summary,expires_ms`,[token,...scope(p),matchId,JSON.stringify(summary),expires,Date.now()])).rows[0];
 await c.query('commit');return {token:row.token,summary:row.summary,expiresMs:Number(row.expires_ms)};
 }catch(e){await c.query('rollback');throw e;}finally{c.release();}
}
export async function getShare(db:DB,environment:string,appId:string,token:string){
 const r=(await db.query("select s.summary,s.expires_ms from bg_public_share s join bg_player p on p.id=s.owner_id and not p.disabled where s.environment=$1 and s.app_id=$2 and s.token=$3 and s.expires_ms>$4",[environment,appId,token,Date.now()])).rows[0];
 return r?{summary:r.summary,expiresMs:Number(r.expires_ms)}:null;
}
// The authorized conditional writer must persist the binding together with
// points/revision in battle_rating_v1 and confirm that exact value. A legacy
// receipt without the binding cannot certify current-account read-back.
// A same-revision/same-points legacy value may be upgraded by the authorized
// provider to add this binding; if the provider cannot verify that atomic
// write, return a failed receipt, not a synthetic confirmation.
export type FriendSyncProvider={verifiedConditionalVersionWrite:true;publish:(subject:string,record:{appId:string;environment:string;revision:number;points:number;binding:string},signal:AbortSignal)=>Promise<{revision:number;points:number;binding:string;confirmed:boolean}>};
// Only provider-confirmed, monotone data can be declared synchronized. Never download the relation graph.
export async function friendSync(pool:Pool,p:Principal,provider?:FriendSyncProvider){
 const c=await pool.connect();try{
  await c.query('begin');await c.query('select pg_advisory_xact_lock(hashtext($1))',[JSON.stringify(['friend-sync',...scope(p)])]);
  const r=(await c.query("select count(*)::bigint revision,coalesce(sum(delta),0)::bigint points from bg_rating_event where environment=$1 and app_id=$2 and player_id=$3",scope(p))).rows[0];
  const revision=Number(r.revision),points=Number(r.points);
  let state='unavailable',confirmed=false,binding:string|undefined,generation:string|undefined;
  const period='all';
  if(provider?.verifiedConditionalVersionWrite===true&&p.environment==='wx-experience'){
   const row=(await c.query("select subject from bg_player where environment=$1 and app_id=$2 and id=$3 and kind='human' and not disabled",scope(p))).rows[0];
   if(row&&typeof row.subject==='string'&&row.subject){generation=friendGeneration(p.environment,p.appId,p.playerId);binding=friendOwnerBinding(p.environment,p.appId,period,generation,row.subject);try{const control=new AbortController();const timeout=setTimeout(()=>control.abort(),4000);let ack;try{ack=await Promise.race([provider.publish(row.subject,{appId:p.appId,environment:p.environment,revision,points,binding},control.signal),new Promise<never>((_,reject)=>control.signal.addEventListener('abort',()=>reject(Error('sync timeout')),{once:true}))]);}finally{clearTimeout(timeout);} confirmed=ack.confirmed===true&&ack.revision===revision&&ack.points===points&&ack.binding===binding;state=confirmed?'synced':'failed';}catch{state='failed';}}
  }
  await c.query(`insert into bg_friend_sync(environment,app_id,player_id,revision,points,state,confirmed_ms) values($1,$2,$3,$4,$5,$6,$7)
  on conflict(environment,app_id,player_id) do update set revision=excluded.revision,points=excluded.points,state=excluded.state,confirmed_ms=excluded.confirmed_ms where bg_friend_sync.revision<=excluded.revision`,[...scope(p),revision,points,state,confirmed?Date.now():null]);
  await c.query('commit');return {state,revision,points,isolated:true,...(confirmed?{appId:p.appId,environment:p.environment,ownerId:p.playerId,period,generation,binding}:{})};
 }catch(e){await c.query('rollback');throw e;}finally{c.release();}
}
