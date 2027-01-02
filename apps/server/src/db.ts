import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {Pool,PoolClient,QueryResultRow} from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {sql} from 'drizzle-orm';
import {points} from '../../../packages/rules/scoring.ts';
import {recordRating,backfillRating} from './domain/growth.ts';
import {bankTopicPrefix,validTopic,topicTitle} from './domain/keys.ts';
export type MatchMode='random'|'friend'|'bot';
export interface MatchContext{mode:MatchMode;topic:string;environment:string;appId:string}
export interface Profile{playerId:string;displayName:string;avatar:string;revision:number}
const legacyContext:MatchContext={mode:'random',topic:'m0',environment:'legacy',appId:'legacy'};

export interface Rule {version:string;questionCount:number;questionMs:number;revealMs:number;correctPoints:number}
export interface Question {id:string;version:string;stem:string;options:{id:string;text:string}[];correctOptionId:string;explanation:string;source:string}
export interface Match {id:string;roomId:string;releaseId:string;packId:string;participants:string[];rule:Rule;pack:Question[];phase:'open'|'reveal'|'finished'|'aborted';round:number;openedAt:number;deadline:number;revealUntil:number|null;revision:number;revealedCount:number;mode:MatchMode;topic:string;environment:string;appId:string}
export type StartResult={ok:true;match:Match}|{ok:false;reason:'NO_RELEASE'|'INSUFFICIENT_QUESTIONS'|'SEAT_NOT_READY'};
class SeatNotReady extends Error {}
function fromRow(r:QueryResultRow):Match{return {
 id:r.id,roomId:r.room_id,releaseId:r.release_id,packId:r.pack_id,participants:r.participants,
 rule:r.rule,pack:r.pack,phase:r.phase,round:r.round_no,openedAt:Number(r.opened_ms),
 deadline:Number(r.deadline_ms),revealUntil:r.reveal_until_ms===null?null:Number(r.reveal_until_ms),revision:r.revision,revealedCount:r.revealed_count,mode:r.mode,topic:r.topic,environment:r.environment,appId:r.app_id
}}
function validQuestion(q:Question):boolean{
 return !!q.id&&!!q.version&&!!q.stem&&!!q.explanation&&!!q.source&&q.options?.length===4 &&
   new Set(q.options.map(o=>o.id)).size===4&&new Set(q.options.map(o=>o.text)).size===4&&
   q.options.every(o=>!!o.id&&!!o.text)&&q.options.some(o=>o.id===q.correctOptionId);
}
export class BattleStore{
 readonly orm;
 readonly pool:Pool;
 constructor(pool:Pool){this.pool=pool;this.orm=drizzle(pool);}
 async migrate(){
  for(const migration of ['001_m0.sql','002_m0_revealed.sql','003_m1.sql','004_ops.sql','005_growth.sql','006_privacy.sql','007_ads.sql','008_settings.sql']){
   const source=await readFile(new URL('../../../db/migrations/'+migration,import.meta.url),'utf8');await this.pool.query(source);
  }
  await this.tx(backfillRating);
  await this.orm.execute(sql`select 1`);
 }
 private async tx<T>(fn:(c:PoolClient)=>Promise<T>):Promise<T>{
  const c=await this.pool.connect();
  try {await c.query('BEGIN');const val=await fn(c);await c.query('COMMIT');return val;}
  catch(e){await c.query('ROLLBACK');throw e;} finally{c.release();}
 }
 async loginIdentity(environment:string,appId:string,subject:string):Promise<string>{
  const r=await this.pool.query("insert into bg_player(id,environment,app_id,subject) values($1,$2,$3,$4) on conflict(environment,app_id,subject) do update set subject=excluded.subject where bg_player.kind='human' and not bg_player.disabled returning id",[randomUUID(),environment,appId,subject]);if(!r.rowCount)throw new Error('Account unavailable');return r.rows[0].id;
 }
 async botIdentity(environment:string,appId:string,difficulty:string):Promise<string>{
  // Reserved subjects cannot be supplied through auth; random nonce makes collisions impossible in practice.
  const r=await this.pool.query("insert into bg_player(id,environment,app_id,subject,kind,display_name,avatar) values($1,$2,$3,$4,'bot','电脑','bot') returning id",[randomUUID(),environment,appId,'__bg_bot__:'+difficulty+':'+randomUUID()]);return r.rows[0].id;
 }
 async profile(playerId:string,environment:string,appId:string):Promise<Profile|null>{
  const r=await this.pool.query("select id,display_name,avatar,profile_revision from bg_player where id=$1 and environment=$2 and app_id=$3 and kind='human' and not disabled",[playerId,environment,appId]);const v=r.rows[0];return v?{playerId:v.id,displayName:v.display_name,avatar:v.avatar??'blue',revision:v.profile_revision}:null;
 }
 async saveProfile(playerId:string,environment:string,appId:string,displayName:string,avatar:string,revision:number):Promise<Profile|null>{
  const r=await this.pool.query("update bg_player set display_name=$4,avatar=$5,profile_revision=profile_revision+1 where id=$1 and environment=$2 and app_id=$3 and profile_revision=$6 and kind='human' and not disabled returning id,display_name,avatar,profile_revision",[playerId,environment,appId,displayName,avatar,revision]);const v=r.rows[0];return v?{playerId:v.id,displayName:v.display_name,avatar:v.avatar??'blue',revision:v.profile_revision}:null;
 }
 async catalog(environment:string,appId:string){
  const prefix=bankTopicPrefix(environment,appId);
  const r=await this.pool.query("select b.topic,r.id,t.label,coalesce(jsonb_array_length(r.questions),0)::int n from bg_bank b left join bg_release r on r.id=b.active_release_id left join bg_ops_taxon t on t.kind='topic' and b.topic=('['||to_json(t.environment)::text||','||to_json(t.app_id)::text||','||to_json(t.id)::text||']') where left(b.topic,length($1))=$1 order by b.topic",[prefix]);
  return r.rows.flatMap(v=>{try{const [e,a,t]=JSON.parse(v.topic);return e===environment&&a===appId&&validTopic(t)?[{topic:t,title:v.label??topicTitle(t),questionCount:v.n,available:!!v.id}]:[];}catch{return [];}});
 }
 async abortOrphaned(environment:string,appId:string){await this.pool.query("update bg_match set phase='aborted',revision=revision+1 where environment=$1 and app_id=$2 and phase in ('open','reveal')",[environment,appId]);}
 async saveSession(digest:string,playerId:string,environment:string,appId:string,expires:number){
  await this.pool.query('insert into bg_session values($1,$2,$3,$4,$5)',[digest,playerId,environment,appId,expires]);
 }
 async revokeSession(digest:string,environment:string,appId:string){await this.pool.query('delete from bg_session where digest=$1 and environment=$2 and app_id=$3',[digest,environment,appId]);}
 async session(digest:string,environment:string,appId:string,now:number){
  const r=await this.pool.query("select s.player_id from bg_session s join bg_player p on p.id=s.player_id and p.environment=s.environment and p.app_id=s.app_id where s.digest=$1 and s.environment=$2 and s.app_id=$3 and s.expires_ms>$4 and p.kind='human' and not p.disabled",[digest,environment,appId,now]);
  return r.rows[0]?.player_id as string|undefined;
 }
 // No public endpoint: these are M0 fixture/admin-test primitives. Future approval workflow is M2.
 async publish(topic:string,releaseId:string,questions:Question[]){
  if(!topic||!releaseId||!questions.every(validQuestion)||new Set(questions.map(q=>q.id)).size!==questions.length)throw new Error('Invalid isolated release fixture');
  await this.tx(async c=>{
   await c.query('insert into bg_bank(topic) values($1) on conflict do nothing',[topic]);
   await c.query('select topic from bg_bank where topic=$1 for update',[topic]);
   await c.query('insert into bg_release(id,topic,questions) values($1,$2,$3)',[releaseId,topic,JSON.stringify(questions)]);
   await c.query('update bg_bank set active_release_id=$2 where topic=$1',[topic,releaseId]);
  });
 }
 async withdraw(topic:string){await this.tx(async c=>{await c.query('select topic from bg_bank where topic=$1 for update',[topic]);await c.query('update bg_bank set active_release_id=null where topic=$1',[topic]);});}
 async startMatch(roomId:string,topic:string,participants:string[],rule:Rule,now:number,ready:()=>boolean=()=>true,context:MatchContext=legacyContext):Promise<StartResult>{
  if(participants.length!==2||new Set(participants).size!==2||!Number.isInteger(rule.questionCount)||rule.questionCount<1||rule.questionCount>100||
   !Number.isInteger(rule.questionMs)||rule.questionMs<100||!Number.isInteger(rule.revealMs)||rule.revealMs<0||!Number.isInteger(rule.correctPoints)||rule.correctPoints<0)throw new Error('Invalid rule/participants');
  try{return await this.tx(async c=>{
   // Serialize same-room starts even across processes; separate publication pointer lock gives the agreed linearization.
   await c.query('select pg_advisory_xact_lock(hashtext($1))',[roomId]);
   const existing=await c.query('select * from bg_match where room_id=$1',[roomId]);
   if(existing.rowCount){const m=fromRow(existing.rows[0]);if(JSON.stringify(m.participants)!==JSON.stringify(participants))throw new Error('Room participants differ');return {ok:true,match:m};}
   const bank=await c.query('select active_release_id from bg_bank where topic=$1 for update',[topic]);const releaseId=bank.rows[0]?.active_release_id;
   if(!releaseId)return {ok:false,reason:'NO_RELEASE'};
   const r=await c.query('select questions from bg_release where id=$1 and topic=$2',[releaseId,topic]);const qs=(r.rows[0]?.questions??[]) as Question[];
   if(qs.length<rule.questionCount || !qs.every(validQuestion))return {ok:false,reason:'INSUFFICIENT_QUESTIONS'};
   if(!ready())throw new SeatNotReady();
   const pack=qs.slice(0,rule.questionCount); // stable fixture order; future selection policy not frozen
   const openedAt=Math.max(now,Date.now());
   const res=await c.query('insert into bg_match (id,room_id,release_id,pack_id,participants,rule,pack,phase,round_no,opened_ms,deadline_ms,reveal_until_ms,revision,mode,topic,environment,app_id) values($1,$2,$3,$4,$5,$6,$7,\'open\',0,$8,$9,null,1,$10,$11,$12,$13) returning *',
     [randomUUID(),roomId,releaseId,randomUUID(),JSON.stringify(participants),JSON.stringify(rule),JSON.stringify(pack),openedAt,openedAt+rule.questionMs,context.mode,context.topic,context.environment,context.appId]);
   if(!ready())throw new SeatNotReady();
   return {ok:true,match:fromRow(res.rows[0])};
  });}catch(e){if(e instanceof SeatNotReady)return {ok:false,reason:'SEAT_NOT_READY'};throw e;}
 }
 async getMatch(id:string){const r=await this.pool.query('select * from bg_match where id=$1',[id]);return r.rowCount?fromRow(r.rows[0]):null;}
 async answer(matchId:string,round:number,playerId:string,optionId:string,receivedAt:number):Promise<{status:string;selectedOptionId?:string}>{
  return this.tx(async c=>{
   const r=await c.query('select * from bg_match where id=$1 for update',[matchId]);if(!r.rowCount)return {status:'unknown'};
   const m=fromRow(r.rows[0]);if(!m.participants.includes(playerId))return {status:'denied'};
   const prior=await c.query('select option_id from bg_answer where match_id=$1 and round_no=$2 and player_id=$3',[matchId,round,playerId]);
   if(prior.rowCount)return {status:'duplicate',selectedOptionId:prior.rows[0].option_id};
   if(m.round!==round)return {status:'stale'};
   if(receivedAt>=m.deadline)return {status:'timeout'};
   if(m.phase!=='open'||receivedAt<m.openedAt)return {status:'stale'};
   const q=m.pack[round];if(!q?.options.some(o=>o.id===optionId))return {status:'invalid'};
   const score=points(receivedAt,m.openedAt,m.deadline,optionId===q.correctOptionId,m.rule.correctPoints);
   await c.query('insert into bg_answer values($1,$2,$3,$4,$5,$6)',[matchId,round,playerId,optionId,receivedAt,score]);
   await c.query('update bg_match set revision=revision+1 where id=$1',[matchId]);
   return {status:'accepted',selectedOptionId:optionId};
  });
 }
 async closeRound(id:string,now:number,drained:()=>boolean=()=>true):Promise<Match|null>{
  return this.tx(async c=>{
   const r=await c.query('select * from bg_match where id=$1 for update',[id]);if(!r.rowCount)return null;
   const m=fromRow(r.rows[0]);if(m.phase!=='open')return m;
   const a=await c.query('select count(*)::int n from bg_answer where match_id=$1 and round_no=$2',[id,m.round]);
   // Recheck admitted timely input under the match row lock, just before reveal.
   if(!drained()||(a.rows[0].n<m.participants.length&&now<m.deadline))return m;
   const u=await c.query("update bg_match set phase='reveal',revealed_count=round_no+1,reveal_until_ms=$2,revision=revision+1 where id=$1 returning *",[id,Math.max(now,Date.now())+m.rule.revealMs]);return fromRow(u.rows[0]);
  });
 }
 async next(id:string,now:number):Promise<Match|null>{
  return this.tx(async c=>{
   const r=await c.query('select * from bg_match where id=$1 for update',[id]);if(!r.rowCount)return null;
   const m=fromRow(r.rows[0]);if(m.phase!=='reveal'||m.revealUntil===null||now<m.revealUntil)return m;
   if(m.round+1>=m.pack.length){
    const rows=await c.query('select player_id, sum(score)::int n from bg_answer where match_id=$1 group by player_id',[id]);
    const scores=Object.fromEntries(m.participants.map(p=>[p,0]));for(const row of rows.rows)scores[row.player_id]=row.n;
    await c.query('insert into bg_result values($1,$2,$3) on conflict do nothing',[id,JSON.stringify(scores),now]);
    await recordRating(c,m,scores,now);
    const done=await c.query("update bg_match set phase='finished',revision=revision+1 where id=$1 returning *",[id]);return fromRow(done.rows[0]);
   }
   const openedAt=Math.max(now,Date.now());
   const u=await c.query("update bg_match set phase='open',round_no=round_no+1,opened_ms=$2,deadline_ms=$3,reveal_until_ms=null,revision=revision+1 where id=$1 returning *",[id,openedAt,openedAt+m.rule.questionMs]);return fromRow(u.rows[0]);
  });
 }
 async abort(id:string){await this.pool.query("update bg_match set phase='aborted',revision=revision+1 where id=$1 and phase in ('open','reveal')",[id]);}
 async view(id:string,playerId:string){
  // One statement obtains a consistent projection revision and its committed answers.
  const r=await this.pool.query(`select m.*,coalesce((select jsonb_agg(jsonb_build_object('round',a.round_no,'player',a.player_id,'option',a.option_id,'score',a.score)) from bg_answer a where a.match_id=m.id),'[]') as answers,(select scores from bg_result where match_id=m.id) as result from bg_match m where m.id=$1`,[id]);
  if(!r.rowCount)return null;const row=r.rows[0],m=fromRow(row);
  if(!m.participants.includes(playerId))return null;
  const answers=row.answers as {round:number;player:string;option:string;score:number}[];
  const reveal=m.phase==='reveal'||m.phase==='finished';
  const safeScores=Object.fromEntries(m.participants.map(p=>[p,answers.filter(a=>a.player===p&&(a.round<m.revealedCount)).reduce((sum,a)=>sum+a.score,0)]));
  const q=m.pack[m.round];const visibleRound=m.phase==='open'||reveal;
  const history=m.pack.slice(0,m.revealedCount).map((closed,roundNo)=>({
   roundNo,question:{stem:closed.stem,options:closed.options.map(o=>({id:o.id,text:o.text}))},
   reveal:{correctOptionId:closed.correctOptionId,explanation:closed.explanation,source:closed.source},
   ownChoice:answers.find(a=>a.player===playerId&&a.round===roundNo)?.option??null,
   points:Object.fromEntries(m.participants.map(p=>[p,answers.find(a=>a.player===p&&a.round===roundNo)?.score??0]))
  }));
  return {matchId:m.id,mode:m.mode,topic:m.topic,packVersionId:m.packId,ruleVersion:m.rule.version,rule:{...m.rule},questionCount:m.pack.length,roundNo:m.round,revision:m.revision,phase:m.phase,deadline:m.deadline,serverTime:Date.now(),
   participants:m.participants.map(p=>({id:p,answered:answers.some(a=>a.player===p&&a.round===m.round),score:safeScores[p]})),
   ownChoice:answers.find(a=>a.player===playerId&&a.round===m.round)?.option??null,
   history,
   ...(visibleRound&&q?{question:{stem:q.stem,options:q.options.map(o=>({id:o.id,text:o.text}))}}:{}),
   ...(reveal&&q?{reveal:{correctOptionId:q.correctOptionId,explanation:q.explanation,source:q.source}}:{}),
   ...(m.phase==='finished'?{result:row.result}:{}),
  };
 }
}
