import {M0TestScope} from '../apps/server/src/isolated-db.ts';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {Client,type Room,type SeatReservation} from '@colyseus/sdk';
import {createBattleServer,type EligibilityDecision} from '../apps/server/src/server.ts';
import {bankTopicKey} from '../apps/server/src/domain/keys.ts';
import {botAction} from '../apps/server/src/domain/bot.ts';
const scope=await M0TestScope.open();after(()=>scope.close());
const rule={version:'m1-five-test',questionCount:5,questionMs:1300,revealMs:100,correctPoints:1};
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
function once<T=any>(r:Room,name:string,timeout=8000):Promise<T>{return new Promise((resolve,reject)=>{const off=r.onMessage(name,(v:any)=>{clearTimeout(timer);off();resolve(v)});const timer=setTimeout(()=>{off();reject(Error('timeout '+name))},timeout)});}
async function view(r:Room,predicate:(v:any)=>boolean){
 const deadline=Date.now()+9000;while(Date.now()<deadline){const q=once(r,'view',2500);r.send('view');const v=await q;if(predicate(v))return v;await pause(30);}throw Error('view timeout');
}
const cfg=(appId:string)=>({connectionString:scope.connectionString,testScope:scope,auth:{mode:'local-test' as const,appId,fixtureKey:'product-key'},rule,seed:true,botSeed:'m1-repeatable-test'});
type Running=Awaited<ReturnType<typeof createBattleServer>>;
async function request(s:Running,path:string,body?:any,token?:string){
 const res=await fetch(s.url+path,{method:body===undefined?'GET':'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:res.status,data:await res.json() as any};
}
async function login(s:Running,id:string){
 const r=await request(s,'/auth/test',{id,fixtureKey:'product-key'});assert.equal(r.status,200);const sdk=new Client(s.url);sdk.auth.token=r.data.token;
 return {sdk,playerId:r.data.playerId as string,token:r.data.token as string};
}
async function accept(r:Room,v:any,optionId:string){const p=once(r,'answerAck');r.send('answer',{matchId:v.matchId,roundNo:v.roundNo,optionId});return await p;}
async function complete(s:Running,ra:Room,rb?:Room){
 let matchId='',expected=0;
 for(let n=0;n<rule.questionCount;n++){
  const a=await view(ra,v=>v.phase==='open'&&v.roundNo===n);
  assert.ok(!a.reveal);const m=await s.store.getMatch(a.matchId);assert.ok(m);const correct=m.pack[n]!.correctOptionId;
  if(!matchId)matchId=a.matchId;assert.equal(a.matchId,matchId);
  for(const q of m.pack.slice(n+1))assert.ok(!JSON.stringify(a).includes(q.stem));
  if(rb){const b=await view(rb,v=>v.phase==='open'&&v.roundNo===n);assert.equal(a.matchId,b.matchId);assert.equal(a.deadline,b.deadline);assert.deepEqual(a.question,b.question);assert.equal((await accept(rb,b,correct)).status,'accepted');}
  assert.equal((await accept(ra,a,correct)).status,'accepted');expected++;
 }
 const end=await view(ra,v=>v.phase==='finished');if(rb)assert.deepEqual((await view(rb,v=>v.phase==='finished')).result,end.result);
 assert.equal(end.history.length,5);assert.equal((await s.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[matchId])).rows[0].n,1);
 return {end,matchId,expected};
}
async function cleanup(s:Running,rooms:Room[]){for(const r of rooms)await Promise.race([r.leave(),pause(350)]).catch(()=>{});await s.stop();}
test('M1 real identity/profile and explicit server bot, real five-round settlement and rematch', {timeout:35000},async()=>{
 const s=await createBattleServer(cfg('product-bot')),rooms:Room[]=[];
 try{
  const player=await login(s,'user-a');assert.equal((await login(s,'user-a')).playerId,player.playerId);
  const cat=await request(s,'/catalog',undefined,player.token);assert.equal(cat.status,200);assert.deepEqual(cat.data.topics.map((x:any)=>[x.topic,x.questionCount]),[['general',7],['spring',7]]);
  const profile=await request(s,'/me/profile',undefined,player.token);assert.equal(profile.data.displayName,'玩家');
  const updated=await request(s,'/me/profile',{displayName:'知识玩家',avatar:'gold',revision:profile.data.revision},player.token);assert.equal(updated.status,200);assert.equal(updated.data.displayName,'知识玩家');
  assert.equal((await request(s,'/me/profile',{displayName:'旧写入',avatar:'blue',revision:profile.data.revision},player.token)).status,409);
  assert.equal((await request(s,'/play/bot',{intentId:'bot-intent-1',topic:'general',difficulty:'normal'},'not-a-token')).status,403);
  const reserve=await request(s,'/play/bot',{intentId:'bot-intent-1',topic:'spring',difficulty:'normal'},player.token);assert.equal(reserve.status,200);
  assert.equal((await request(s,'/play/bot',{intentId:'bot-intent-2',topic:'general'},player.token)).status,409);
  const room=await player.sdk.consumeSeatReservation(reserve.data.seat);rooms.push(room);
  const first=await view(room,v=>v.phase==='open');assert.equal(first.mode,'bot');assert.equal(first.topic,'spring');assert.equal(first.participants.find((x:any)=>x.id!==player.playerId).isBot,true);
  assert.equal(first.participants.find((x:any)=>x.id===player.playerId).displayName,'知识玩家');
  const result=await complete(s,room);assert.equal(result.end.result[player.playerId],5);
  const m=await s.store.getMatch(result.matchId);assert.ok(m);const botId=m.participants.find(id=>id!==player.playerId)!;
  const botRows=(await s.store.pool.query("select kind from bg_player where id=$1",[botId])).rows[0];assert.equal(botRows.kind,'bot');
  const decisions=m.pack.map((q,i)=>botAction('m1-repeatable-test',i,rule.questionMs,q.correctOptionId,q.options.map(o=>o.id),'normal'));
  assert.equal(result.end.result[botId],decisions.filter((v,i)=>v?.optionId===m.pack[i]!.correctOptionId).length);
  const published=await request(s,'/me/matches/'+result.matchId,undefined,player.token);assert.equal(published.status,200);assert.deepEqual(published.data.result,result.end.result);
  const other=await login(s,'stranger');assert.equal((await request(s,'/me/matches/'+result.matchId,undefined,other.token)).status,404);
  const next=once(room,'rematchSeat');room.send('rematch',{ready:true});const rematch=await next;
  const newer=await player.sdk.consumeSeatReservation(rematch.seat);rooms.push(newer);await room.leave();const start=await view(newer,v=>v.phase==='open');assert.notEqual(start.matchId,result.matchId);assert.equal(start.topic,'spring');assert.deepEqual(start.participants.map((p:any)=>p.score),[0,0]);
 }finally{await cleanup(s,rooms);}
});
test('M1 random QueueRoom separates topics, cancellation no ghost, two genuine clients settle tie', {timeout:35000},async()=>{
 const s=await createBattleServer(cfg('product-random')),rooms:Room[]=[];
 try{
  const [a,b,c]=await Promise.all(['game-a','game-b','game-c'].map(id=>login(s,id)));
  const qa=await a!.sdk.joinOrCreate('m0queue',{topic:'spring'});rooms.push(qa);let gotA=false;const observe=qa.onMessage('seat',()=>{gotA=true;});
  const qb=await b!.sdk.joinOrCreate('m0queue',{topic:'general'});rooms.push(qb);let gotB=false;const off=qb.onMessage('seat',()=>{gotB=true;});
  await pause(650);assert.equal(gotA,false);assert.equal(gotB,false);off();await qb.leave();
  assert.equal((await s.store.pool.query("select count(*)::int n from bg_match where app_id='product-random'")).rows[0].n,0);
  const seatA=once<SeatReservation>(qa,'seat');const qc=await c!.sdk.joinOrCreate('m0queue',{topic:'spring'});rooms.push(qc);const seatC=once<SeatReservation>(qc,'seat');
  const [sa,sc]=await Promise.all([seatA,seatC]);observe();assert.equal(sa.roomId,sc.roomId);
  const [ra,rc]=await Promise.all([a!.sdk.consumeSeatReservation(sa),c!.sdk.consumeSeatReservation(sc)]);rooms.push(ra,rc);qa.send('confirm');qc.send('confirm');
  const result=await complete(s,ra,rc);assert.deepEqual(Object.values(result.end.result).sort(),[5,5]);assert.equal(result.end.mode,'random');assert.equal(result.end.topic,'spring');
  assert.equal((await s.store.pool.query("select count(*)::int n from bg_match where app_id='product-random'")).rows[0].n,1);
 }finally{await cleanup(s,rooms);}
});
test('M1 friend invitation actual seats, separate preparation, pre-start withdrawal, complete match and both-confirm rematch', {timeout:40000},async()=>{
 const s=await createBattleServer(cfg('product-friend')),rooms:Room[]=[];
 try{
  const [host,guest,third]=await Promise.all(['host','guest','third'].map(id=>login(s,id)));
  const create=async(intent:string)=>{const r=await request(s,'/play/friend/create',{intentId:intent,topic:'general'},host!.token);assert.equal(r.status,200);return r.data;};
  const join=async(invite:string,intent:string)=>request(s,'/play/friend/join',{intentId:intent,invite},guest!.token);
  const failed=await create('friend-host-0001');const h1=await host!.sdk.consumeSeatReservation(failed.seat);rooms.push(h1);await view(h1,v=>v.phase==='waiting');h1.send('ready',{ready:true});
  const j1=await join(failed.invite,'friend-guest-0001');assert.equal(j1.status,200);const g1=await guest!.sdk.consumeSeatReservation(j1.data.seat);rooms.push(g1);const waiting=await view(g1,v=>v.phase==='waiting');assert.equal(waiting.ready,false);assert.equal(waiting.matchId,undefined);
  assert.equal((await request(s,'/play/friend/join',{intentId:'friend-third-0001',invite:failed.invite},third!.token)).status,409);
  assert.equal((await s.store.pool.query('select count(*)::int n from bg_match where room_id=$1',[failed.seat.roomId])).rows[0].n,0);
  const key=bankTopicKey('local-test','product-friend','general');
  const questions=(await s.store.pool.query('select r.questions from bg_release r join bg_bank b on b.active_release_id=r.id where b.topic=$1',[key])).rows[0].questions;
  await s.store.withdraw(key);g1.send('ready',{ready:true});const no=await view(h1,v=>v.reason==='NO_RELEASE');assert.equal(no.matchId,undefined);assert.equal(no.question,undefined);await h1.leave();await g1.leave();
  await s.store.publish(key,'friend-fresh-release',questions);
  const valid=await create('friend-host-0002'),h2=await host!.sdk.consumeSeatReservation(valid.seat);rooms.push(h2);
  const j2=await join(valid.invite,'friend-guest-0002');assert.equal(j2.status,200);const g2=await guest!.sdk.consumeSeatReservation(j2.data.seat);rooms.push(g2);
  await view(g2,v=>v.phase==='waiting');h2.send('ready',{ready:true});await view(h2,v=>v.ready===true);assert.equal((await s.store.pool.query('select count(*)::int n from bg_match where room_id=$1',[valid.seat.roomId])).rows[0].n,0);g2.send('ready',{ready:true});
  const result=await complete(s,h2,g2);assert.equal(result.end.mode,'friend');assert.equal((await join(valid.invite,'friend-guest-0003')).status,404);
  h2.send('rematch',{ready:true});await view(h2,v=>v.myRematchReady===true);await pause(250);
  assert.equal((await s.store.pool.query("select count(*)::int n from bg_match where app_id='product-friend'")).rows[0].n,1);
  const hSeat=once(h2,'rematchSeat'),gSeat=once(g2,'rematchSeat');g2.send('rematch',{ready:true});const [hs,gs]=await Promise.all([hSeat,gSeat]);
  const [hn,gn]=await Promise.all([host!.sdk.consumeSeatReservation(hs.seat),guest!.sdk.consumeSeatReservation(gs.seat)]);rooms.push(hn,gn);await h2.leave();await g2.leave();
  const [a,b]=await Promise.all([view(hn,v=>v.phase==='open'),view(gn,v=>v.phase==='open')]);assert.equal(a.matchId,b.matchId);assert.notEqual(a.matchId,result.matchId);assert.deepEqual(a.participants.map((p:any)=>p.score),[0,0]);
 }finally{await cleanup(s,rooms);}
});
test('M1 eligibility is not login: proactive revocation stops active match without click; orphaned restart explicitly aborts', {timeout:25000},async()=>{
 let denied=false;const qual=async():Promise<EligibilityDecision>=>({status:denied?'DENY':'ALLOW',validUntil:Date.now()+4000,reason:'ISOLATED_CONTROL',policyVersion:'test-qualification-v1'});
 const options={...cfg('product-qualification'),qualification:qual};let s=await createBattleServer(options),rooms:Room[]=[];
 try{
  const p=await login(s,'qualification-player');denied=true;assert.equal((await request(s,'/play/bot',{intentId:'denied-0001',topic:'general'},p.token)).status,403);
  denied=false;const allowed=await request(s,'/play/bot',{intentId:'allowed-0001',topic:'general'},p.token);assert.equal(allowed.status,200);const r=await p.sdk.consumeSeatReservation(allowed.data.seat);rooms.push(r);
  const start=await view(r,v=>v.phase==='open');denied=true;await pause(900);const m=await s.store.getMatch(start.matchId);assert.equal(m?.phase,'aborted');assert.equal((await s.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[start.matchId])).rows[0].n,0);
  // Unbound persisted match simulates a process dying without graceful room dispose.
  denied=false;const other=await login(s,'orphan-control-player');const orphan=await s.store.startMatch('orphan-room',bankTopicKey('local-test','product-qualification','general'),[p.playerId,other.playerId],rule,Date.now(),()=>true,{mode:'random',topic:'general',environment:'local-test',appId:'product-qualification'});assert.ok(orphan.ok);
  await cleanup(s,rooms);rooms=[];s=await createBattleServer(options);assert.equal((await s.store.getMatch(orphan.match.id))?.phase,'aborted');assert.equal((await s.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[orphan.match.id])).rows[0].n,0);
 }finally{await cleanup(s,rooms);}
});
