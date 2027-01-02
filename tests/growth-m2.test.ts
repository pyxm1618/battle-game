import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import {createBattleServer} from '../apps/server/src/server.ts';
import {M0TestScope} from '../apps/server/src/isolated-db.ts';
import {bankTopicKey} from '../apps/server/src/domain/keys.ts';
import {fixtureQuestions} from '../apps/server/src/fixtures.ts';
import {ranking,weekStart} from '../apps/server/src/domain/growth.ts';
const scope=await M0TestScope.open();after(()=>scope.close());
test('M2 actual product endpoints: authoritative growth, scope, history, public result and reviewed privacy',async t=>{
 const appId='growth-ui',fixtureKey='growth-fixture-only';
 const secret=randomBytes(24).toString('hex');
 const server=await createBattleServer({connectionString:scope.connectionString,testScope:scope,auth:{mode:'local-test',appId,fixtureKey},ops:{staff:[{id:'auditor',secretDigest:createHash('sha256').update(secret).digest('hex'),permissions:['privacy.read','privacy.edit','privacy.review','audit.read','player.edit','player.review','player.read']}]},seed:true});
 const db=server.store,pool=db.pool;
 async function call(path:string,token?:string,body?:unknown,expected=200){const r=await fetch(server.url+path,{method:body===undefined?'GET':'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});const v=await r.json().catch(()=>null);assert.equal(r.status,expected,path+' '+JSON.stringify(v));return v;}
 const login=(id:string)=>call('/auth/test',undefined,{id,fixtureKey});
 const a=await login('a'),b=await login('b'),foreign=await login('foreign'),bot=await db.botIdentity('local-test',appId,'normal');
 const p={...a,environment:'local-test' as const,appId};const rule={version:'growth-sample',questionCount:1,questionMs:10000,revealMs:0,correctPoints:1};
 async function play(mode:'random'|'friend'|'bot',players:string[],win:boolean|null,when?:number,topic='general'){
  const start=await db.startMatch('growth-'+randomUUID(),bankTopicKey('local-test',appId,topic),players,rule,Date.now(),()=>true,{mode,topic,environment:'local-test',appId});assert.ok(start.ok);
  const m=start.match;const q=m.pack[0]!;const wrong=q.options.find(o=>o.id!==q.correctOptionId)!.id;
  await db.answer(m.id,0,players[0]!,win===false?wrong:q.correctOptionId,m.openedAt+1);
  await db.answer(m.id,0,players[1]!,win===true?wrong:q.correctOptionId,m.openedAt+2);
  await db.closeRound(m.id,m.deadline);const ready=(await db.getMatch(m.id))!.revealUntil!;await db.next(m.id,ready);await db.next(m.id,ready+1);
  if(when!==undefined){await pool.query('update bg_result set settled_ms=$2 where match_id=$1',[m.id,when]);await pool.query('update bg_rating_event set settled_ms=$2 where match_id=$1',[m.id,when]);}
  return m.id;
 }
 try{
 await t.test('empty history and self rank are honest; official friend sync unavailable',async()=>{const g=await call('/me/growth',a.token);assert.equal(g.matches,0);assert.equal(g.practice,0);assert.equal((await call('/me/matches',a.token)).entries.length,0);assert.equal((await call('/rankings',a.token)).self,null);assert.equal((await call('/me/friends/sync',a.token,{})).state,'unavailable');await call('/me/growth',undefined,undefined,401);const initial=await call('/me/settings',a.token);assert.deepEqual(initial,{music:true,effects:true,revision:0});const saved=await call('/me/settings',a.token,{music:false,effects:true,revision:0});assert.equal(saved.revision,1);const again=await login('a');assert.deepEqual(await call('/me/settings',again.token),saved);assert.equal((await call('/me/settings',b.token)).music,true);await call('/me/settings',a.token,{music:true,effects:false,revision:0},409);});
 const f=await play('random',[a.playerId,b.playerId],true,weekStart(Date.now())-1);
 const second=await play('friend',[a.playerId,b.playerId],null,weekStart(Date.now())+1);
 // Practice is not human rating; aborted room is recorded without result or points.
 await play('bot',[a.playerId,bot],true,Date.now());
 const pending=await db.startMatch('abort-growth',bankTopicKey('local-test',appId,'general'),[a.playerId,b.playerId],rule,Date.now(),()=>true,{mode:'friend',topic:'general',environment:'local-test',appId});assert.ok(pending.ok);await db.abort(pending.match.id);
 await t.test('actual results only, score events idempotent, week/all are different and scoped',async()=>{
  const g=await call('/me/growth',a.token);assert.deepEqual([g.matches,g.wins,g.draws,g.points,g.practice],[2,1,1,13,1]);const other=await call('/me/growth',b.token);assert.deepEqual([other.matches,other.losses,other.points],[2,1,4]);
  const all=await call('/rankings?period=all',a.token);assert.equal(all.self.points,13);assert.equal(all.self.rank,1);assert.equal(all.entries.length,2);assert.ok(!JSON.stringify(all).includes(a.playerId));
  const week=await ranking(pool,p,'week',weekStart(Date.now())+5000);assert.equal(week.self.points,3);assert.equal(week.entries.length,2);assert.ok(week.entries.every((x:any)=>x.rank===1));
  const h=await call('/me/matches',a.token);assert.equal(h.entries.length,4);assert.ok(h.entries.some((x:any)=>x.phase==='aborted'&&x.mine===undefined));await call('/me/matches/'+f,foreign.token,undefined,404);
  assert.equal((await pool.query("select count(*)::int n from bg_rating_event")).rows[0].n,4);
  await db.migrate();assert.equal((await pool.query("select count(*)::int n from bg_rating_event")).rows[0].n,4);
 });
 await t.test('owner creates actual settled score sharing; outsider cannot create; public read leaks no player identity or answers',async()=>{
  await call('/shares',foreign.token,{matchId:f},404);await call('/shares',a.token,{matchId:pending.match.id},404);
  const [x,y]=await Promise.all([call('/shares',a.token,{matchId:f}),call('/shares',a.token,{matchId:f})]);assert.equal(x.token,y.token);
  const v=await call('/shares/'+x.token);assert.equal(v.summary.mine,1);assert.equal(v.summary.opponent,0);assert.deepEqual(Object.keys(v.summary).sort(),['mine','mode','opponent','outcome','settledMs','topic'].sort());
  await pool.query('update bg_public_share set expires_ms=0 where token=$1',[x.token]);await call('/shares/'+x.token,undefined,undefined,404);
 });
 await t.test('actual feedback and reviewed privacy read/delete paths, session and shares revoke',async()=>{
  const token=(await call('/ops/login',undefined,{id:'auditor',secret})).token;
  const ref=randomUUID(),access=await call('/me/privacy',a.token,{kind:'access',reason:'自己的记录',clientRef:ref},201);assert.equal((await call('/me/privacy',a.token,{kind:'access',reason:'自己的记录',clientRef:ref},201)).id,access.id);
  assert.equal((await call('/me/privacy',foreign.token)).length,0);
  const op=(kind:string,target:string,expectedRev=1)=>({kind,target,expectedRev,versionRef:null,clientRef:randomUUID(),reason:'复核请求',evidence:'隔离用例原件',reply:'已核对'});
  const check=async(o:any)=>{const r=await call('/ops/requests',token,o,201);return call('/ops/requests/'+r.id+'/decisions',token,{decision:'approve',expectedRev:o.expectedRev,versionRef:null,note:'批准隔离验证'});};
  await check(op('privacy-complete',access.id));const own=(await call('/me/privacy',a.token)).find((x:any)=>x.id===access.id);assert.equal(own.status,'completed');assert.equal(own.result.matchesCount,4);assert.ok(!JSON.stringify(own.result).includes(b.playerId));
  const feedback=await call('/me/feedback',a.token,{kind:'feedback',text:'改进可读性',clientRef:randomUUID()},201);assert.equal((await call('/me/feedback',a.token))[0].id,feedback.id);
  const sh=await call('/shares',a.token,{matchId:second});
  const del=await call('/me/privacy',a.token,{kind:'delete',reason:'合成账号的删除请求',clientRef:randomUUID()},201);
  await check(op('privacy-complete',del.id));await call('/me/growth',a.token,undefined,401);await call('/shares/'+sh.token,undefined,undefined,404);
  const stored=(await pool.query('select subject,disabled,display_name from bg_player where id=$1',[a.playerId])).rows[0];assert.ok(stored.disabled&&stored.subject.startsWith('__deleted__:'));assert.equal(stored.display_name,'已删除账号');const gone=(await call('/ops/players?q='+a.playerId,token))[0];assert.equal(gone.deleted,true);const enable=op('enable',a.playerId,gone.profile_revision);await call('/ops/requests',token,{...enable,reply:null},409);
  assert.equal((await call('/rankings',b.token)).entries.length,1);
  const newA=await login('a');assert.notEqual(newA.playerId,a.playerId);assert.equal((await call('/me/growth',newA.token)).matches,0);
 });
 }finally{await server.stop();}
});
