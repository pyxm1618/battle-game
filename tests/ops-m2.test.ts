import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import express from 'express';
import {BattleStore} from '../apps/server/src/db.ts';
import {M0TestScope} from '../apps/server/src/isolated-db.ts';
import {createAuthService} from '../apps/server/src/auth.ts';
import {registerOpsRoutes,migrateOps,type OpsConfig} from '../apps/server/src/ops/index.ts';
import {columns,opsBankTopicKey} from '../apps/server/src/ops/content.ts';
import {rights} from '../apps/server/src/ops/review.ts';
const scope=await M0TestScope.open();after(()=>scope.close());
test('M2 content, operations, player moderation and feedback through real HTTP/PG',async ctx=>{
 const pool=await scope.pool();const db=new BattleStore(pool);await db.migrate();
 await migrateOps(pool);await migrateOps(pool);
 const [appId,other]=['app-one','app-two'];const auth=createAuthService(db,{mode:'local-test',appId,fixtureKey:'fixture-ops-unique'});
 const a=await auth.loginTest('a','fixture-ops-unique'),b=await auth.loginTest('b','fixture-ops-unique'),c=await auth.loginTest('c','fixture-ops-unique');
 const keys=Object.fromEntries(['editor','checker','observer','all'].map(k=>[k,randomBytes(24).toString('hex')]));
 const foot=(k:string)=>createHash('sha256').update(keys[k]!).digest('hex');
 const staff:OpsConfig['staff']=[{id:'editor',secretDigest:foot('editor'),permissions:['content.read','content.edit','ticket.read','ticket.edit','player.read','player.edit']},{id:'checker',secretDigest:foot('checker'),permissions:['content.read','content.review','player.read','player.review','ticket.read','ticket.review','audit.read']},{id:'observer',secretDigest:foot('observer'),permissions:['stats.read','match.read']},{id:'all',secretDigest:foot('all'),permissions:[...rights]}];
 async function serve(id:string){const app=express();registerOpsRoutes(app,pool,{environment:'local-test',appId:id,ops:{staff},authenticatePlayer:auth.authenticate});const srv=app.listen(0,'127.0.0.1');await new Promise<void>(res=>srv.once('listening',res));return {srv,url:'http://127.0.0.1:'+(srv.address() as any).port};}
 const main=await serve(appId),otherApp=await serve(other);
 async function call(path:string,token?:string,body?:unknown,expected=200,base=main.url){const res=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});const dto=await res.json().catch(()=>({}));assert.equal(res.status,expected,JSON.stringify({path,status:res.status,dto}).slice(0,300));return dto;}
 const ops='/ops';const login=(id:string,base?:string)=>call(ops+'/login',undefined,{id,secret:keys[id]},200,base).then(v=>v.token as string);
 const [ed,ck,ob,foreign]=await Promise.all([login('editor'),login('checker'),login('observer'),login('all',otherApp.url)]);
 const act=(kind:string,target:string,expectedRev:number,versionRef:string|null=null,rest={})=>({kind,target,expectedRev,versionRef,reason:'本轮内容/账号处理原因',evidence:'测试专库操作依据与对照记录-01',clientRef:randomUUID(),...rest});
 const sub=(op:any,as=ed,status=201)=>call(ops+'/requests',as,op,status);
 const decision=(req:any,op:any,decision='approve',as=ck,status=200)=>call(ops+'/requests/'+req.id+'/decisions',as,{decision,expectedRev:op.expectedRev,versionRef:op.versionRef,note:'逐项核对了固定的内容与证据'},status);
 const taxa=()=>call(ops+'/taxa',ed);
 const topic=async(id='general')=>(await taxa()).find((t:any)=>t.kind==='topic'&&t.id===id);
 let matchId='',reportId='',feedbackId='',questions:any[],release:string;const bank=opsBankTopicKey('local-test',appId,'general');
 const rule={version:'operator-test',questionCount:5,questionMs:10000,revealMs:120,correctPoints:1};const start=(room:string)=>db.startMatch(room,bank,[a.playerId,b.playerId],rule,Date.now(),()=>true,{environment:'local-test',appId,mode:'friend',topic:'general'});
 try{
 await ctx.test('Scoped staff identities, player tokens cannot enter admin, immutable approved access, explicit taxonomy',async()=>{
  await call(ops+'/players',a.token,undefined,401);await call(ops+'/players',ob,undefined,403);await call(ops+'/stats',foreign,undefined,401);await call('/me/feedback',a.token,undefined,401,otherApp.url);
  for(const [kind,id,label] of [['category','science','科学'],['category','folk','年俗'],['topic','general','通识'],['topic','spring','春节']])await call(ops+'/taxa',ed,{kind,id,label},201);
  assert.equal((await call(ops+'/taxa',foreign,undefined,200,otherApp.url)).length,0);await call(ops+'/taxa',ck,{kind:'topic',id:'denied',label:'不可写'},403);
 });
 await ctx.test('CSV and JSON preview every row; incomplete draft cannot publish, no auto publish; proper sources',async()=>{
  questions=await call(ops+'/examples/general',ed);assert.equal(questions.length,5);assert.equal((await call(ops+'/examples/spring',ed)).length,5);
  const bad=[{...questions[0],source:''},{...questions[0],A:questions[0].B},null];const broken=await call(ops+'/imports/preview',ed,{format:'json',data:bad});assert.equal(broken.valid,false);assert.equal(broken.rows.length,3);assert.ok(broken.rows.every((r:any)=>r.errors.length));
  const refs=await call(ops+'/imports/preview',ed,{format:'json',data:[{...questions[0],source:'不详'},{...questions[1],source:'书目：某馆｜合成示例参考书｜第二卷第16页'}]});assert.ok(refs.rows[0].errors.some((x:string)=>x.includes('来源')));assert.deepEqual(refs.rows[1].errors,[]);
  const csvRow=(row:any)=>columns.map(k=>'"'+row[k].replaceAll('"','""')+'"').join(',');const row={...questions[0],stem:'看图，想一想：\n哪个 "位置" 正确？'};const csv=columns.join(',')+'\r\n'+csvRow(row)+'\r\n';
  const v=await call(ops+'/imports/preview',ed,{format:'csv',data:csv});assert.equal(v.valid,true);assert.equal(v.rows[0].value.stem,row.stem);await call(ops+'/imports/preview',ed,{format:'csv',data:columns.join(',')+'\n"unfinished'},422);
  const d=await call(ops+'/drafts',ed,{topic:'general',expectedRev:1,format:'json',data:bad},201);assert.equal(d.check.valid,false);await sub(act('publish','general',2,d.id),ed,409);assert.equal((await topic()).active_release_id,null);assert.equal((await start('no-draft')).ok,false);
 });
 await ctx.test('Exact request-target binding, rejection and stale request do not publish; retry intent and review concurrency idempotent',async()=>{
  const good=async(rev:number)=>call(ops+'/drafts',ed,{topic:'general',expectedRev:rev,format:'json',data:questions},201);let d=await good(2);
  const old=act('publish','general',3,d.id);const request=await sub(old);await decision(request,old,'approve',ed,403);await decision(request,{...old,versionRef:'wrong'},'approve',ck,409);assert.equal((await topic()).active_release_id,null);
  d=await good(3);assert.equal((await decision(request,old,'approve',ck,409)).status,'stale');assert.equal((await topic()).active_release_id,null);
  const rejected=act('publish','general',4,d.id),rr=await sub(rejected);assert.equal((await decision(rr,rejected,'reject')).status,'rejected');assert.equal((await topic()).active_release_id,null);
  const publish=act('publish','general',4,d.id);const [one,two]=await Promise.all([sub(publish),sub(publish)]);assert.equal(one.id,two.id);await sub({...publish,reason:'改变意图'},ed,409);
  await Promise.all([decision(one,publish),decision(two,publish)]);release=(await topic()).active_release_id;assert.ok(release);assert.equal((await pool.query('select count(*)::int n from bg_release where topic=$1',[bank])).rows[0].n,1);
  const x=await start('real-start');assert.ok(x.ok);matchId=x.match.id;assert.equal(x.match.releaseId,release);

 });
 await ctx.test('Withdrawal orders with starts, frozen match survives, insufficient replacement fails, corrections require new question version',async()=>{
  const m=await db.getMatch(matchId);const withdrawal=act('withdraw','general',5,release);const rr=await sub(withdrawal);assert.equal((await topic()).active_release_id,release);await decision(rr,withdrawal);
  assert.equal((await topic()).active_release_id,null);const immutable=await call(ops+'/releases/'+release,ck);assert.equal(immutable.questions[0].correctOptionId,questions[0].correct);assert.equal(immutable.topic,'general');await call(ops+'/releases/'+release,foreign,undefined,404,otherApp.url);assert.equal((await start('after-revoke')).ok,false);assert.deepEqual((await db.getMatch(matchId))!.pack,m!.pack);
  const d=await call(ops+'/drafts',ed,{topic:'general',expectedRev:6,format:'json',data:[{...questions[0],stem:'改成另一道题'}]},201);await sub(act('publish','general',7,d.id),ed,409);
  const d2=await call(ops+'/drafts',ed,{topic:'general',expectedRev:7,format:'json',data:[{...questions[0],version:'v2',stem:'改成另一道题'}]},201);const rel2=act('publish','general',8,d2.id);await decision(await sub(rel2),rel2);
  const again=await start('insufficient');assert.deepEqual(again,{ok:false,reason:'INSUFFICIENT_QUESTIONS'});assert.deepEqual((await db.getMatch(matchId))!.pack,m!.pack);assert.equal((await pool.query("select count(*)::int n from bg_match where room_id in('after-revoke','insufficient')")).rows[0].n,0);
  const draft=await call(ops+'/drafts/'+d2.id,ck);assert.equal(draft.rows[0].version,'v2');await call(ops+'/drafts/'+d2.id,foreign,undefined,404,otherApp.url);
 });
 await ctx.test('Player tickets: own feedback, co-participant report, only revealed questions; status and response read back',async()=>{
  const f={clientRef:randomUUID(),kind:'feedback',text:'字体希望大一点。'};const x=await call('/me/feedback',a.token,f,201);feedbackId=x.id;assert.equal((await call('/me/feedback',a.token,f,201)).id,x.id);await call('/me/feedback',a.token,{...f,text:'不同行为'},409);
  const report={clientRef:randomUUID(),kind:'report',text:'请查看同局行为',matchId,subjectId:b.playerId};reportId=(await call('/me/feedback',a.token,report,201)).id;await call('/me/feedback',c.token,{...report,clientRef:randomUUID()},422);
  const corr={clientRef:randomUUID(),kind:'correction',text:'题目想核对一下',matchId,roundNo:0};await call('/me/feedback',a.token,corr,422);
  const before=await db.getMatch(matchId);assert.ok(before);await db.closeRound(matchId,before.deadline);const ct=await call('/me/feedback',a.token,corr,201);const original=await call(ops+'/tickets/'+ct.id,ed);assert.equal(original.context.release_id,release);assert.equal(original.context.question.id,questions[0].id);assert.equal(original.context.question.version,'v1');await call(ops+'/tickets/'+ct.id,foreign,undefined,404,otherApp.url);
  assert.equal((await call('/me/feedback',b.token)).length,0);const r=act('resolve',reportId,1,null,{reply:'已核对，单独登记。'}),rr=await sub(r);
  assert.equal((await call('/me/feedback',a.token)).find((z:any)=>z.id===reportId).status,'open');await decision(rr,r);let done=(await call('/me/feedback',a.token)).find((z:any)=>z.id===reportId);assert.equal(done.reply,'已核对，单独登记。');assert.equal(done.status,'resolved');assert.equal((await call(ops+'/players?q='+b.playerId,ed))[0].disabled,false);
 });
 await ctx.test('Disable/restore are separate reviewed actions; old sessions stay void, stats/audit and scopes reflect real records',async()=>{
  const p=act('disable',b.playerId,1);await sub(p,ob,403);const rr=await sub(p);await decision(rr,p,'reject');
  await call('/me/feedback',b.token);const next={...p,clientRef:randomUUID()};await decision(await sub(next),next);
  assert.equal(await auth.authenticate(b.token),null);const retry=await auth.loginTest('b','fixture-ops-unique').catch(()=>null);if(retry)await call('/me/feedback',retry.token,undefined,403);
  const pp=(await call(ops+'/players?q='+b.playerId,ed))[0],enable=act('enable',b.playerId,pp.profile_revision);await decision(await sub(enable),enable);
  assert.equal(await auth.authenticate(b.token),null);if(retry)assert.equal(await auth.authenticate(retry.token),null);const newLogin=await auth.loginTest('b','fixture-ops-unique');await call('/me/feedback',newLogin.token);
  const state=await call(ops+'/stats',ob);assert.equal(state.players,3);assert.equal(state.matches,1);assert.equal(state.open_tickets,2);assert.equal(state.closed_tickets,1);assert.equal((await call(ops+'/stats',foreign,undefined,200,otherApp.url)).players,0);
  const audit=await call(ops+'/audit',ck);for(const outcome of ['approved','rejected','pending','stale','denied'])assert.ok(audit.some((x:any)=>x.outcome===outcome));
  assert.equal((await call(ops+'/tickets?q='+feedbackId,ed))[0].id,feedbackId);assert.equal((await call(ops+'/matches',ob))[0].id,matchId);
 });
 await ctx.test('Real PG row-lock ordering: withdraw-first cancels pending start, start-first freezes old release',async()=>{
  const init=await topic(),d=await call(ops+'/drafts',ed,{topic:'general',expectedRev:init.rev,format:'json',data:questions},201);
  const publish=async()=>{const t=await topic(),p=act('publish','general',t.rev,d.id);await decision(await sub(p),p);return await topic();};
  for(const order of ['withdraw-first','start-first']){
   const t=await publish(),w=act('withdraw','general',t.rev,t.active_release_id),req=await sub(w);const holder=await pool.connect();
   let sp:ReturnType<typeof start>|undefined,wp:ReturnType<typeof decision>|undefined;
   try{await holder.query('begin');await holder.query('select topic from bg_bank where topic=$1 for update',[bank]);
    const onlyFirst=order==='withdraw-first'?(wp=decision(req,w)):(sp=start('race-'+order));
    void onlyFirst.catch(()=>{}); // observed and awaited explicitly below
    let n=0;for(let tries=0;tries<150;tries++){n=(await pool.query("select count(*)::int n from pg_stat_activity where datname=current_database() and usename=current_user and wait_event_type='Lock' and query ilike '%from bg_bank%for update%'")).rows[0].n;if(n)break;await new Promise(r=>setTimeout(r,10));}
    assert.ok(n,'first operation must actually be waiting on the publication lock');
    if(order==='withdraw-first')sp=start('race-'+order);else wp=decision(req,w);
    await holder.query('commit');
   }finally{await holder.query('rollback');holder.release();}
   const [m]=await Promise.all([sp!,wp!]);assert.equal(m.ok,order==='start-first');if(m.ok)assert.equal(m.match.releaseId,t.active_release_id);
   assert.equal((await topic()).active_release_id,null);
  }
 });
 // Optional explicit local browser integration. Normal test:db has no browser dependency.
 if(process.env.OPS_BROWSER_MODULE){const {checkBrowser}=await import('../apps/admin/check-browser.mjs' as string);await ctx.test('Chromium compiled React admin: login, preview, draft, authorize publication, issued topic, tickets, metrics and logout',async()=>{await checkBrowser(main.url,keys.all);});}
 }finally{await Promise.all([main,otherApp].map(({srv})=>new Promise<void>((resolve,reject)=>srv.close(err=>err?reject(err):resolve()))));await pool.end();}
});
