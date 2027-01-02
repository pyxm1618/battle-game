import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import type {Principal} from '../auth.ts';
import {tx,log,type Right,type Scope} from '../ops/review.ts';
import type {Request,Response,Router} from 'express';
import {expect} from '../ops/content.ts';
import {isDeepStrictEqual} from 'node:util';
const scope=(p:Principal):Scope=>[p.environment,p.appId];
const tokenSchema=z.string().uuid();
const bodySchema=z.object({enabled:z.boolean(),unit:z.string().regex(/^[A-Za-z0-9_-]{0,100}$/),minIntervalMs:z.number().int().min(60000).max(86400000),authorizationRef:z.string().trim().max(180)}).strict();
type Policy=z.infer<typeof bodySchema>;
export interface AdDecision{allowed:boolean;environment:string;appId:string;unit:string;reference:string;validUntil:number;simulation:boolean}
export interface VerifiedIncomeReport{appId:string;environment:string;reference:string;kind:'official'|'synthetic';periodStart:string;periodEnd:string;timezone:string;currency:string;metric:string;amountMinor:number}
type AdScope=Pick<Principal,'environment'|'appId'>;
export interface AdsConfig{
 // Explicit authorization-bound server adapter. It must not derive permission from a client assertion.
 // No actual provider is configured by default, including the WeChat experience entry point.
 // Explicit application/placement authorization, separate from the player's audience decision.
 // An adapter that can only decide audience eligibility cannot authorize operations to enable a unit.
 authorizePolicy?:(s:AdScope,policy:Policy,signal:AbortSignal)=>Promise<AdDecision>;
 check:(p:Principal,policy:Policy,signal:AbortSignal)=>Promise<AdDecision>;
 reports?:readonly VerifiedIncomeReport[];
}
async function policy(c:Pick<PoolClient,'query'>,s:Scope,lock=false){
 await c.query('insert into bg_ad_policy(environment,app_id,revision) values($1,$2,1) on conflict do nothing',s);
 const r=(await c.query('select * from bg_ad_policy where environment=$1 and app_id=$2'+(lock?' for update':''),s)).rows[0];
 return {revision:r.revision,enabled:r.enabled,unit:r.unit,minIntervalMs:r.min_interval_ms,authorizationRef:r.authorization_ref};
}
function matchedDecision(d:AdDecision|undefined,s:AdScope,v:Policy){
 return d?.allowed===true&&d.environment===s.environment&&d.appId===s.appId&&d.unit===v.unit&&d.reference===v.authorizationRef&&Number.isFinite(d.validUntil)&&d.validUntil>Date.now()&&d.simulation===(s.environment==='local-test');
}
async function boundedDecision(s:AdScope,v:Policy,check:(signal:AbortSignal)=>Promise<AdDecision>){
 if(!v.enabled||!v.unit||!v.authorizationRef)return null;
 const ctl=new AbortController();const timer=setTimeout(()=>ctl.abort(),1800);
 try{const d=await Promise.race([check(ctl.signal),new Promise<never>((_,reject)=>ctl.signal.addEventListener('abort',()=>reject(Error('ad permission timeout')),{once:true}))]);
  return matchedDecision(d,s,v)?d:null;
 }catch{return null;}finally{clearTimeout(timer);}
}
function policyPermission(provider:AdsConfig|undefined,s:AdScope,v:Policy){
 return provider?.authorizePolicy?boundedDecision(s,v,signal=>provider.authorizePolicy!({environment:s.environment,appId:s.appId},v,signal)):Promise.resolve(null);
}
async function permission(provider:AdsConfig|undefined,p:Principal,v:Policy){
 if(!provider?.authorizePolicy)return null;
 const [unit,audience]=await Promise.all([policyPermission(provider,p,v),boundedDecision(p,v,signal=>provider.check(p,v,signal))]);
 if(!unit||!audience||!matchedDecision(unit,p,v)||!matchedDecision(audience,p,v))return null;
 return {...audience,validUntil:Math.min(unit.validUntil,audience.validUntil)};
}
type SceneCheck=(p:Principal,matchId:string)=>boolean|Promise<boolean>;
export function createAdService(pool:Pool,config:AdsConfig|undefined,eligible:(p:Principal)=>Promise<boolean>,scene:SceneCheck){
 const validScene=async(c:Pick<PoolClient,'query'>,p:Principal,id:string)=>{
  if(!tokenSchema.safeParse(id).success||!(await scene(p,id))||!(await eligible(p)))return false;
  return (await c.query("select 1 from bg_match m join bg_result r on r.match_id=m.id where m.environment=$1 and m.app_id=$2 and m.id=$3 and m.participants ? $4 and m.phase='finished'",[...scope(p),id,p.playerId])).rowCount===1;
 };
 const preflight=async(p:Principal,id:string)=>{
  if(!config||!(await validScene(pool,p,id)))return {available:false};
  const v=await policy(pool,scope(p)),d=await permission(config,p,v);
  if(!d||!(await scene(p,id)))return {available:false};
  return {available:true,simulation:d.simulation,revision:v.revision};
 };
 const issue=async(p:Principal,id:string)=>tx(pool,async c=>{
  const s=scope(p);await c.query('select pg_advisory_xact_lock(hashtext($1))',[JSON.stringify(['ad-player',...s,p.playerId])]);
  if(!config||!(await validScene(c,p,id)))return null;
  const v=await policy(c,s,true),d=await permission(config,p,v);
  if(!d||!(await scene(p,id)))return null;
  const now=Date.now(),old=await c.query("select id from bg_ad_opportunity where environment=$1 and app_id=$2 and player_id=$3 and (match_id=$4 or issued_ms>$5)",[...s,p.playerId,id,now-v.minIntervalMs]);
  if(old.rowCount)return null;const key=randomUUID(),expires=Math.min(now+10000,d.validUntil);
  await c.query("insert into bg_ad_opportunity(id,environment,app_id,player_id,match_id,revision,unit,simulation,issued_ms,expires_ms,state) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'issued')",[key,...s,p.playerId,id,v.revision,v.unit,d.simulation,now,expires]);
  return {id:key,environment:p.environment,appId:p.appId,matchId:id,revision:v.revision,unit:v.unit,expiresMs:expires,simulation:d.simulation};
 });
 const validate=async(p:Principal,key:string)=>tx(pool,async c=>{
  if(!tokenSchema.safeParse(key).success)return false;
  const s=scope(p),v=await policy(c,s,true);
  const o=(await c.query('select * from bg_ad_opportunity where environment=$1 and app_id=$2 and player_id=$3 and id=$4 for update',[...s,p.playerId,key])).rows[0];
  if(!o||o.state!=='issued'||Number(o.expires_ms)<=Date.now()||o.revision!==v.revision||o.unit!==v.unit||!(await validScene(c,p,o.match_id)))return false;
  const d=await permission(config,p,v);if(!d||d.simulation!==o.simulation||Number(o.expires_ms)<=Date.now()||!(await scene(p,o.match_id)))return false;
  await c.query("update bg_ad_opportunity set state='validated' where id=$1",[key]);return true;
 });
 const event=async(p:Principal,key:string,name:string)=>{
  if(!tokenSchema.safeParse(key).success||!['load','show','close','error','cancel'].includes(name))return false;
  return tx(pool,async c=>{
   const o=(await c.query('select state from bg_ad_opportunity where environment=$1 and app_id=$2 and player_id=$3 and id=$4 for update',[...scope(p),p.playerId,key])).rows[0];if(!o)return false;
   if(['show','close'].includes(name)&&o.state!=='validated')return false;
   if(['closed','failed','cancelled'].includes(o.state))return false;
   await c.query('insert into bg_ad_event(opportunity_id,event,at_ms) values($1,$2,$3) on conflict do nothing',[key,name,Date.now()]);
   const state=({close:'closed',error:'failed',cancel:'cancelled'} as Record<string,string>)[name];if(state)await c.query('update bg_ad_opportunity set state=$2 where id=$1',[key,state]);return true;
  });
 };
 let inFlight=0;
 const limited=async<T>(work:()=>Promise<T>,fallback:T)=>{if(inFlight>=2)return fallback;inFlight++;try{return await work();}catch{return fallback;}finally{inFlight--;}};
 return {preflight:(p:Principal,id:string)=>limited(()=>preflight(p,id),{available:false}),issue:(p:Principal,id:string)=>limited(()=>issue(p,id),null),validate:(p:Principal,id:string)=>limited(()=>validate(p,id),false),event};
}
const incomeShape=z.object({appId:z.string().min(1).max(120),environment:z.string(),reference:z.string().min(1).max(180),kind:z.enum(['official','synthetic']),periodStart:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),periodEnd:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),timezone:z.string().min(1).max(80),currency:z.string().regex(/^[A-Z]{3}$/),metric:z.string().min(1).max(180),amountMinor:z.number().int().nonnegative().max(1000000000000)}).strict();
function validDate(value:string){const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;}
// All operations use the existing authenticated staff router. No external account or ad API call is made.
export function registerAdOps(api:Router,pool:Pool,s:Scope,has:(id:string,p:Right)=>boolean,config?:AdsConfig){
 const actor=(r:Response)=>String(r.locals.actor);
 const need=(r:Response,p:Right)=>expect(has(actor(r),p),403,'无广告管理权限');
 api.get('/ads',async(_q,r)=>{need(r,'ad.read');const v=await policy(pool,s);const policyAuthorized=v.enabled?!!(await policyPermission(config,{environment:s[0] as AdScope['environment'],appId:s[1]},v)):null;const requests=(await pool.query('select id,actor,expected_rev,policy,reason,evidence,status,decision_by,decision_note from bg_ad_proposal where environment=$1 and app_id=$2 order by created_ms desc limit 50',s)).rows;const diagnostic=(await pool.query(`select o.simulation,e.event,count(*)::int n from bg_ad_event e join bg_ad_opportunity o on o.id=e.opportunity_id where o.environment=$1 and o.app_id=$2 group by o.simulation,e.event order by 1,2`,s)).rows;const reports=(await pool.query('select reference,kind,period_start,period_end,timezone,currency,metric,amount_minor from bg_ad_income where environment=$1 and app_id=$2 order by period_end desc limit 50',s)).rows;r.json({appId:s[1],environment:s[0],policy:v,policyAuthorized,requests,diagnostic,reports,incomeState:reports.length?'records':'unknown',platformConfigured:!!config?.authorizePolicy});});
 api.post('/ads/proposals',async(q,r)=>{need(r,'ad.edit');const b=z.object({expectedRev:z.number().int().positive(),policy:bodySchema,reason:z.string().trim().min(1).max(400),evidence:z.string().trim().min(1).max(500),clientRef:z.string().uuid()}).strict().safeParse(q.body);expect(b.success,422,'策略或版本无效');const dto=b.data;expect(!dto.policy.enabled||(dto.policy.unit&&dto.policy.authorizationRef),422,'启用必须有明确广告单元和授权引用');
  const result=await tx(pool,async c=>{const current=await policy(c,s,true);const old=(await c.query('select id,expected_rev,policy,reason,evidence,status from bg_ad_proposal where environment=$1 and app_id=$2 and actor=$3 and client_ref=$4',[...s,actor(r),dto.clientRef])).rows[0];if(old){expect(old.expected_rev===dto.expectedRev&&isDeepStrictEqual(old.policy,dto.policy)&&old.reason===dto.reason&&old.evidence===dto.evidence,409,'提交编号已用于不同策略');return {id:old.id,status:old.status};}
   expect(current.revision===dto.expectedRev,409,'当前广告策略已刷新');const id=randomUUID();await c.query('insert into bg_ad_proposal(id,environment,app_id,actor,client_ref,expected_rev,policy,reason,evidence,created_ms) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,...s,actor(r),dto.clientRef,dto.expectedRev,JSON.stringify(dto.policy),dto.reason,dto.evidence,Date.now()]);await log(c,s,actor(r),'ad-policy-proposal',id,'pending',dto.reason,id);return {id,status:'pending'};});r.status(201).json(result);});
 api.post('/ads/proposals/:id/decision',async(q,r)=>{need(r,'ad.review');const b=z.object({expectedRev:z.number().int().positive(),decision:z.enum(['approve','reject']),note:z.string().trim().min(1).max(400)}).strict().safeParse(q.body);expect(b.success&&tokenSchema.safeParse(q.params.id).success,422,'复核请求无效');const dto=b.data;
  const result=await tx(pool,async c=>{const now=await policy(c,s,true);const target=(await c.query('select * from bg_ad_proposal where environment=$1 and app_id=$2 and id=$3 for update',[...s,q.params.id])).rows[0];expect(target,404,'未找到广告策略申请');expect(dto.expectedRev===target.expected_rev,409,'申请版本不符');if(target.status!=='pending'){expect(target.decision_by===actor(r)&&target.decision_note===dto.note&&target.status===(dto.decision==='approve'?'approved':'rejected'),409,'审核已关闭');return {status:target.status};}
   const status=dto.decision==='reject'?'rejected':now.revision!==target.expected_rev||!has(target.actor,'ad.edit')?'stale':'approved';
   if(status==='approved'){
    const p=target.policy as Policy;
    if(p.enabled&&!(await policyPermission(config,{environment:s[0] as AdScope['environment'],appId:s[1]},p))){
     // Keep the proposal pending for explicit later review; log the blocked decision.
     // No caller-provided evidence string alone can activate the policy.
     const error='当前平台授权缺失、已失效或与本应用/环境/单元/引用不符；申请未生效';
     await log(c,s,actor(r),'ad-policy-review',target.id,'blocked',error+'；复核意见：'+dto.note,target.id);
     return {status:'pending',error};
    }
    await c.query('update bg_ad_policy set revision=revision+1,enabled=$3,unit=$4,min_interval_ms=$5,authorization_ref=$6 where environment=$1 and app_id=$2',[...s,p.enabled,p.unit,p.minIntervalMs,p.authorizationRef]);}
   await c.query('update bg_ad_proposal set status=$4,decision_by=$5,decision_note=$6 where environment=$1 and app_id=$2 and id=$3',[...s,target.id,status,actor(r),dto.note]);await log(c,s,actor(r),'ad-policy-review',target.id,status,dto.note,target.id);return {status};});r.status(result.status==='stale'||result.error?409:200).json(result);});
 api.post('/ads/disable',async(q,r)=>{need(r,'ad.edit');const b=z.object({reason:z.string().trim().min(1).max(400)}).strict().safeParse(q.body);expect(b.success,422,'紧急关闭需原因');await tx(pool,async c=>{const v=await policy(c,s,true);if(v.enabled)await c.query('update bg_ad_policy set enabled=false,revision=revision+1 where environment=$1 and app_id=$2',s);await log(c,s,actor(r),'ad-emergency-disable',s[1],'disabled',b.data.reason);});r.json({disabled:true});});
 api.post('/ads/income',async(q,r)=>{need(r,'ad.edit');const b=incomeShape.safeParse(q.body);expect(b.success,422,'收入原件字段无效');const v=b.data;const authorized=config?.reports?.find(x=>isDeepStrictEqual(x,v));expect(v.appId===s[1]&&v.environment===s[0]&&validDate(v.periodStart)&&validDate(v.periodEnd)&&v.periodStart<=v.periodEnd&&authorized&&(v.kind==='synthetic')===(s[0]==='local-test'),422,'没有匹配本应用、期间和口径的授权原件');
  await tx(pool,async c=>{await c.query('insert into bg_ad_income(environment,app_id,reference,kind,period_start,period_end,timezone,currency,metric,amount_minor,created_ms,actor) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict do nothing',[...s,v.reference,v.kind,v.periodStart,v.periodEnd,v.timezone,v.currency,v.metric,v.amountMinor,Date.now(),actor(r)]);const prior=(await c.query("select kind,period_start,period_end,timezone,currency,metric,amount_minor from bg_ad_income where environment=$1 and app_id=$2 and reference=$3",[...s,v.reference])).rows[0];expect(prior.kind===v.kind&&prior.period_start===v.periodStart&&prior.period_end===v.periodEnd&&prior.timezone===v.timezone&&prior.currency===v.currency&&prior.metric===v.metric&&Number(prior.amount_minor)===v.amountMinor,409,'不可覆盖收入原件');await log(c,s,actor(r),'ad-income-record',v.reference,'recorded',v.kind);});r.status(201).json({recorded:true});});
}
