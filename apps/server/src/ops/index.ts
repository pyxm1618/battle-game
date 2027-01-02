import express,{type Application,type Request,type Response,type NextFunction} from 'express';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import type {Pool} from 'pg';
import type {Principal} from '../auth.ts';
import {registerAdOps,type AdsConfig} from '../domain/ads.ts';
import {example} from './examples.ts';
import {bounded,code,expect,parseImport,preview,Problem} from './content.ts';
import {tx,log,categories,rights,group,requestData,submitReview,decideReview,type Right,type Scope} from './review.ts';
export type OpsConfig={staff:{id:string;secretDigest:string;permissions:Right[]}[];sessionTtlMs?:number};
export type OpsOptions={environment:string;appId:string;ops?:OpsConfig;ads?:AdsConfig;authenticatePlayer:(token:unknown)=>Promise<Pick<Principal,'playerId'|'environment'|'appId'>|null>};
export const migrateOps=async(pool:Pool)=>{await pool.query(await readFile(new URL('../../../../db/migrations/004_ops.sql',import.meta.url),'utf8'));};
const hash=(t:string)=>createHash('sha256').update(t).digest('hex');
const bearer=(q:Request)=>/^Bearer ([A-Za-z0-9_-]{43})$/.exec(q.get('authorization')??'')?.[1]??'';
function paging(q:Request){const n=Number(q.query.offset??0);expect(Number.isSafeInteger(n)&&n>=0&&n<=100000,422,'分页无效');return n;}
function term(q:Request){const t=q.query.q??'';expect(typeof t==='string'&&t.length<=96,422,'搜索条件过长');return t;}
export function registerOpsRoutes(app:Application,pool:Pool,options:OpsOptions){
 const {environment,appId}=options,s:Scope=[environment,appId],staff=options.ops?.staff??[];
 const ttl=options.ops?.sessionTtlMs??30*60_000;expect(Number.isSafeInteger(ttl)&&ttl>=1000&&ttl<=8*3600_000,500,'无效运营会话期限');
 expect(staff.length<=100&&new Set(staff.map(x=>x.id)).size===staff.length&&new Set(staff.map(x=>x.secretDigest)).size===staff.length&&staff.every(x=>code(x.id)&&/^[a-f\d]{64}$/.test(x.secretDigest)&&Array.isArray(x.permissions)&&x.permissions.every(p=>rights.includes(p))),500,'无效后台身份配置');
 const has=(id:string,p:Right)=>staff.some(a=>a.id===id&&a.permissions.includes(p));
 const api=express.Router();api.use((_q,r,n)=>{r.set('Cache-Control','no-store');r.set('X-Content-Type-Options','nosniff');n();});api.use(express.json({limit:'256kb'}));
 let windowStart=0,count=0;
 api.post('/login',async(q,r)=>{expect(staff.length,503,'未配置独立后台，请联系项目负责人');if(Date.now()-windowStart>=60_000){windowStart=Date.now();count=0;}
  expect(count<45,429,'暂时无法登录，请稍后再试');const {id,secret}=q.body??{};
  const a=staff.find(x=>x.id===id);const ok=typeof secret==='string'&&secret.length>=24&&secret.length<=256&&timingSafeEqual(Buffer.from(hash(secret),'hex'),Buffer.from(a?.secretDigest??'0'.repeat(64),'hex'));
  if(!ok||!a){count++;throw new Problem(401,'后台账号或凭据无效');}
  const token=randomBytes(32).toString('base64url');await tx(pool,async c=>{await c.query('delete from bg_ops_session where environment=$1 and app_id=$2 and expires_ms<=$3',[...s,Date.now()]);await c.query('insert into bg_ops_session(digest,environment,app_id,staff,credential_fingerprint,expires_ms) values($1,$2,$3,$4,$5,$6)',[hash(token),...s,a.id,a.secretDigest,Date.now()+ttl]);});
  r.json({token,staff:a.id,permissions:a.permissions});
 });
 api.use(async(q,r,n)=>{const token=bearer(q);expect(token,401,'需独立后台登录');
  const v=(await pool.query('select staff,credential_fingerprint from bg_ops_session where digest=$1 and environment=$2 and app_id=$3 and expires_ms>$4',[hash(token),...s,Date.now()])).rows[0];const a=staff.find(x=>x.id===v?.staff&&x.secretDigest===v?.credential_fingerprint);expect(a,401,'运营会话已失效');r.locals.actor=a.id;n();});
 registerAdOps(api,pool,s,has,options.ads);
 const need=(a:string,p:Right)=>expect(has(a,p),403,'当前账号无此权限');
 api.post('/logout',async(q,r)=>{await pool.query('delete from bg_ops_session where digest=$1 and environment=$2 and app_id=$3',[hash(bearer(q)),...s]);r.sendStatus(204);});
 api.get('/taxa',async(_q,r)=>{need(r.locals.actor,'content.read');r.json((await pool.query(`select t.kind,t.id,t.label,t.rev,t.draft_id,b.active_release_id from bg_ops_taxon t left join bg_bank b on t.kind='topic' and b.topic=('['||to_json(t.environment)::text||','||to_json(t.app_id)::text||','||to_json(t.id)::text||']') where t.environment=$1 and t.app_id=$2 order by t.kind,t.id`,s)).rows);});
 api.post('/taxa',async(q,r)=>{const a=r.locals.actor;need(a,'content.edit');const {kind,id,label}=q.body??{};expect(['topic','category'].includes(kind)&&code(id)&&(kind!=='topic'||/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id))&&bounded(label,80),422,'请提供分类/专题标识与名称');
  const row=await tx(pool,async c=>{const v=await c.query('insert into bg_ops_taxon(environment,app_id,kind,id,label) values($1,$2,$3,$4,$5) on conflict do nothing returning id,rev',[...s,kind,id,label.trim()]);expect(v.rowCount,409,'标识已存在');await log(c,s,a,'create-'+kind,id,'saved',label.trim());return v.rows[0];});r.status(201).json(row);
 });
 api.get('/examples/:topic',async(q,r)=>{need(r.locals.actor,'content.read');const rows=example(String(q.params.topic));expect(rows,404,'未找到示例');r.json(rows);});
 api.post('/imports/preview',async(q,r)=>{need(r.locals.actor,'content.edit');const b=q.body??{};r.json(preview(parseImport(b.format,b.data),await categories(pool,s)));});
 api.post('/drafts',async(q,r)=>{const a=r.locals.actor;need(a,'content.edit');const b=q.body??{};expect(code(b.topic)&&Number.isSafeInteger(b.expectedRev),422,'须指定专题和当前版本');const rows=parseImport(b.format,b.data);
  const result=await tx(pool,async c=>{const found=(await c.query("select rev from bg_ops_taxon where environment=$1 and app_id=$2 and kind='topic' and id=$3 for update",[...s,b.topic])).rows[0];expect(found&&found.rev===b.expectedRev,409,'专题已变化');
   const check=preview(rows,await categories(c,s));const id=randomUUID();
   await c.query('insert into bg_ops_draft(id,environment,app_id,topic,rows,created_by) values($1,$2,$3,$4,$5,$6)',[id,...s,b.topic,JSON.stringify(rows),a]);
   await c.query("update bg_ops_taxon set draft_id=$4,rev=rev+1 where environment=$1 and app_id=$2 and kind='topic' and id=$3",[...s,b.topic,id]);await log(c,s,a,'save-draft',b.topic,'saved',id);return {id,revision:found.rev+1,check};});r.status(201).json(result);
 });
 api.get('/drafts/:id',async(q,r)=>{expect(has(r.locals.actor,'content.read')||has(r.locals.actor,'content.review'),403,'无此权限');const row=(await pool.query('select id,topic,rows,created_at from bg_ops_draft where environment=$1 and app_id=$2 and id=$3',[...s,q.params.id])).rows[0];expect(row,404,'未找到草稿');r.json({...row,check:preview(row.rows,await categories(pool,s))});});
 api.get('/releases/:id',async(q,r)=>{expect(has(r.locals.actor,'content.read')||has(r.locals.actor,'content.review'),403,'无此权限');
  const v=(await pool.query(`select r.id,r.questions,t.id as topic from bg_release r join bg_ops_taxon t on t.kind='topic' and r.topic=('['||to_json(t.environment)::text||','||to_json(t.app_id)::text||','||to_json(t.id)::text||']') where t.environment=$1 and t.app_id=$2 and r.id=$3`,[...s,q.params.id])).rows[0];expect(v,404,'未找到发布版');r.json(v);});
 api.post('/requests',async(q,r)=>{const a=r.locals.actor;const data=requestData(q.body??{});need(a,(group(data.kind)+'.edit') as Right);r.status(201).json(await submitReview(pool,s,a,data));});
 api.post('/requests/:id/decisions',async(q,r)=>{const d=await decideReview(pool,s,r.locals.actor,String(q.params.id),q.body??{},has);r.status(d.status==='stale'?409:200).json(d);});
 api.get('/requests',async(q,r)=>{const a=r.locals.actor;const groups=[['content',['publish','withdraw']],['player',['disable','enable']],['ticket',['resolve','dismiss']],['privacy',['privacy-complete','privacy-deny']]] as const;
  const allowed=groups.filter(([g])=>has(a,(g+'.review') as Right)||has(a,(g+'.edit') as Right)).flatMap(([,k])=>[...k]);expect(allowed.length,403,'无审核单权限');
  r.json((await pool.query('select id,kind,target,actor,expected_rev,version_ref,reason,evidence,facts,status,decision_by,decision_note,created_at from bg_ops_request where environment=$1 and app_id=$2 and kind=any($3::text[]) order by created_at desc,id limit 50 offset $4',[...s,allowed,paging(q)])).rows);
 });
 api.get('/privacy',async(q,r)=>{need(r.locals.actor,'privacy.read');r.json((await pool.query("select id,kind,status,reason,revision,created_ms,completed_ms from bg_privacy_request where environment=$1 and app_id=$2 and ($3='' or id=$3 or status=$3) order by created_ms desc,id limit 50 offset $4",[...s,term(q),paging(q)])).rows);});
 api.get('/players',async(q,r)=>{need(r.locals.actor,'player.read');r.json((await pool.query("select id,display_name,disabled,profile_revision,starts_with(subject,'__deleted__:') as deleted from bg_player where environment=$1 and app_id=$2 and kind='human' and ($3='' or id=$3 or position(lower($3) in lower(display_name))>0) order by id limit 50 offset $4",[...s,term(q),paging(q)])).rows);});
 api.get('/matches',async(q,r)=>{need(r.locals.actor,'match.read');r.json((await pool.query("select id,mode,topic,phase,round_no,opened_ms from bg_match where environment=$1 and app_id=$2 and ($3='' or id=$3 or phase=$3) order by opened_ms desc,id limit 50 offset $4",[...s,term(q),paging(q)])).rows);});
 api.get('/tickets',async(q,r)=>{need(r.locals.actor,'ticket.read');r.json((await pool.query("select id,player_id,kind,text,match_id,subject_id,round_no,status,reply,revision,created_at from bg_ops_ticket where environment=$1 and app_id=$2 and ($3='' or id=$3 or status=$3 or kind=$3) order by created_at desc,id limit 50 offset $4",[...s,term(q),paging(q)])).rows);});
 api.get('/tickets/:id',async(q,r)=>{need(r.locals.actor,'ticket.read');const f=(await pool.query('select id,player_id,kind,text,match_id,subject_id,round_no,status,reply,revision,created_at from bg_ops_ticket where environment=$1 and app_id=$2 and id=$3',[...s,q.params.id])).rows[0];expect(f,404,'未找到反馈');
  if(f.match_id){const m=(await pool.query('select id,topic,phase,release_id,case when $4::int>=0 and $4::int<revealed_count then pack->$4::int else null end as question from bg_match where environment=$1 and app_id=$2 and id=$3 and participants ? $5',[...s,f.match_id,f.kind==='correction'?f.round_no:-1,f.player_id])).rows[0];if(m)f.context=m;}
  r.json(f);});
 api.get('/stats',async(_q,r)=>{need(r.locals.actor,'stats.read');r.json((await pool.query(`select
  (select count(*)::int from bg_player where environment=$1 and app_id=$2 and kind='human') as players,
  (select count(*)::int from bg_match where environment=$1 and app_id=$2) as matches,
  (select count(*)::int from bg_match where environment=$1 and app_id=$2 and phase='aborted') as aborted,
  (select count(*)::int from bg_result s inner join bg_match m on m.id=s.match_id where m.environment=$1 and m.app_id=$2) as settlements,
  (select count(*)::int from bg_answer a inner join bg_match m on m.id=a.match_id where m.environment=$1 and m.app_id=$2) as answers,
  (select count(*)::int from bg_ops_ticket where environment=$1 and app_id=$2 and status='open') as open_tickets,
  (select count(*)::int from bg_ops_ticket where environment=$1 and app_id=$2 and status<>'open') as closed_tickets`,s)).rows[0]);});
 api.get('/audit',async(q,r)=>{need(r.locals.actor,'audit.read');r.json((await pool.query("select seq,actor,action,target,request_id,outcome,reason,created_at from bg_ops_audit where environment=$1 and app_id=$2 and ($3='' or actor=$3 or target=$3 or outcome=$3) order by seq desc limit 50 offset $4",[...s,term(q),paging(q)])).rows);});
 api.use(async(e:Error,q:Request,r:Response,_n:NextFunction)=>{const failure=e instanceof Problem?e:new Problem((e as any)?.status===413?413:(e as any)?.type==='entity.parse.failed'?400:500,'后台请求未完成');
  if(r.locals.actor&&q.method==='POST'){try{await log(pool,s,r.locals.actor,requestPath(q),code(q.body?.target)?q.body.target:null,'denied',failure.message,code(q.params?.id)?q.params.id:null);}catch{r.status(503).json({error:'审计存储暂不可用'});return;}}
  r.status(failure.status).json({error:failure.message});});
 app.use('/ops',api);
 // Only compiled public shell/assets. Secrets and question samples never enter this directory.
 app.use('/admin',express.static(fileURLToPath(new URL('../../../admin/dist/',import.meta.url)),{dotfiles:'deny',index:'index.html',redirect:true}));
 const me=express.Router();me.use(express.json({limit:'8kb'}));me.use(async(q,r,n)=>{r.set('Cache-Control','no-store');const p=await options.authenticatePlayer(bearer(q));expect(p&&p.environment===environment&&p.appId===appId,401,'请重新登录');r.locals.id=p.playerId;n();});
 me.get('/',async(q,r)=>{const p=r.locals.id;const ok=await pool.query("select 1 from bg_player where environment=$1 and app_id=$2 and id=$3 and not disabled and kind='human'",[...s,p]);expect(ok.rowCount,403,'账号不能提交/读取工单');
  const limit=Number(q.query.limit??50);expect(Number.isSafeInteger(limit)&&limit>=1&&limit<=50,422,'分页无效');
  r.json((await pool.query('select id,kind,text,status,reply,created_at,revision from bg_ops_ticket where environment=$1 and app_id=$2 and player_id=$3 order by created_at desc,id limit $5 offset $4',[...s,p,paging(q),limit])).rows);});
 me.get('/:id',async(q,r)=>{const p=r.locals.id;const valid=await pool.query("select 1 from bg_player where environment=$1 and app_id=$2 and id=$3 and not disabled and kind='human'",[...s,p]);expect(valid.rowCount,403,'账号不能读取工单');expect(code(q.params.id),404,'记录不存在');const record=(await pool.query('select id,kind,text,status,reply,created_at,revision from bg_ops_ticket where environment=$1 and app_id=$2 and player_id=$3 and id=$4',[...s,p,q.params.id])).rows[0];expect(record,404,'记录不存在');r.json(record);});
 me.post('/',async(q,r)=>{const {kind,text,matchId=null,subjectId=null,roundNo=null,clientRef}=q.body??{};const p=r.locals.id;
  expect(['feedback','report','correction'].includes(kind)&&bounded(text,800)&&code(clientRef),422,'请选择类型、填写说明并提供提交编号');
  expect(kind==='feedback'?matchId===null&&subjectId===null&&roundNo===null:kind==='report'?code(matchId)&&code(subjectId)&&subjectId!==p&&roundNo===null:code(matchId)&&subjectId===null&&Number.isSafeInteger(roundNo)&&roundNo>=0,422,'关联对象无效');
  const ret=await tx(pool,async c=>{const player=await c.query("select id from bg_player where environment=$1 and app_id=$2 and id=$3 and not disabled and kind='human' for update",[...s,p]);expect(player.rowCount,403,'当前账号不能提交');
   const old=(await c.query('select id,kind,text,match_id,subject_id,round_no,status from bg_ops_ticket where environment=$1 and app_id=$2 and player_id=$3 and client_ref=$4',[...s,p,clientRef])).rows[0];if(old){expect(isDeepStrictEqual([old.kind,old.text,old.match_id,old.subject_id,old.round_no],[kind,text.trim(),matchId,subjectId,roundNo]),409,'请勿复用提交编号');return {id:old.id,status:old.status};}
   const count=(await c.query("select count(*)::int as n from bg_ops_ticket where environment=$1 and app_id=$2 and player_id=$3 and created_at>now()-interval '10 minutes'",[...s,p])).rows[0].n;expect(count<10,429,'近期反馈较多，请稍后提交');
   if(kind!=='feedback'){const m=(await c.query('select participants,revealed_count from bg_match where environment=$1 and app_id=$2 and id=$3',[...s,matchId])).rows[0];
    expect(m&&m.participants.includes(p)&&(kind==='report'?m.participants.includes(subjectId):roundNo<m.revealed_count),422,'仅可举报同局对手或反馈本人已揭晓的题目');}
   const id=randomUUID();await c.query('insert into bg_ops_ticket(id,environment,app_id,player_id,kind,text,match_id,subject_id,round_no,client_ref) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,...s,p,kind,text.trim(),matchId,subjectId,roundNo,clientRef]);return {id,status:'open'};});r.status(201).json(ret);
 });
 me.use((e:Error,_q:Request,r:Response,_n:NextFunction)=>{r.status(e instanceof Problem?e.status:((e as any)?.status===413?413:500)).json({error:e instanceof Problem?e.message:'工单服务暂不可用'});});
 app.use('/me/feedback',me);
}
function requestPath(q:Request){return String(q.route?.path??'/').slice(0,100);}
