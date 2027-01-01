import {M0TestScope} from '../apps/server/src/isolated-db.ts';
const testScope=await M0TestScope.open();
const testDatabaseUrl=testScope.connectionString;
after(()=>testScope.close());
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {Client,type Room,type SeatReservation} from '@colyseus/sdk';
import {createM0Server} from '../apps/server/src/server.ts';
import {fixtureQuestions} from '../apps/server/src/fixtures.ts';
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
function onceMessage<T=any>(r:Room,name:string,timeout=7000):Promise<T>{
 return new Promise((resolve,reject)=>{const cancel=r.onMessage(name,(x:any)=>{clearTimeout(timer);cancel();resolve(x)});const timer=setTimeout(()=>{cancel();reject(new Error('timeout '+name))},timeout)});
}
async function waitView(r:Room,predicate:(x:any)=>boolean){
 const until=Date.now()+9000;
 while(Date.now()<until){const next=onceMessage(r,'view',3000);r.send('view');const value=await next;if(predicate(value))return value;await pause(25);}
 throw new Error('view predicate timeout');
}
test('real two SDK clients: queue, shared round deadline, duplicate/timeout, hidden answers, reconnect and single final result', {timeout:45000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-server',fixtureKey:'m0-fixture'},rule:{version:'m0-ws-test',questionCount:5,questionMs:2300,revealMs:100,correctPoints:1},seed:true});
 let qa:Room|undefined,qb:Room|undefined,ra:Room|undefined,rb:Room|undefined;
 try{
  const login=async(id:string)=>{const response=await fetch(server.url+'/auth/test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,fixtureKey:'m0-fixture'})});assert.equal(response.status,200);return await response.json() as any;};
  const [a,b]=await Promise.all([login('net-a'),login('net-b')]);assert.notEqual(a.playerId,b.playerId);
  const sdkA=new Client(server.url),sdkB=new Client(server.url);sdkA.auth.token=a.token;sdkB.auth.token=b.token;
  qa=await sdkA.joinOrCreate('m0queue');const seatA=onceMessage<SeatReservation>(qa,'seat');qb=await sdkB.joinOrCreate('m0queue');const seatB=onceMessage<SeatReservation>(qb,'seat');
  const [sa,sb]=await Promise.all([seatA,seatB]);assert.equal(sa.roomId,sb.roomId);
  [ra,rb]=await Promise.all([sdkA.consumeSeatReservation(sa),sdkB.consumeSeatReservation(sb)]);
  qa.send('confirm');qb.send('confirm');
  ra.reconnection.minUptime=0;ra.reconnection.minDelay=100;ra.reconnection.maxDelay=500;rb.reconnection.minUptime=0;
  let x=await waitView(ra,v=>v.phase==='open'&&v.roundNo===0);let y=await waitView(rb,v=>v.phase==='open'&&v.roundNo===0);
  assert.equal(x.matchId,y.matchId);assert.equal(x.deadline,y.deadline);assert.equal(x.packVersionId,y.packVersionId);assert.deepEqual(x.rule,y.rule);assert.equal(x.rule.questionMs,2300);assert.deepEqual(x.question,y.question);
  assert.ok(!JSON.stringify(x).includes('correctOptionId')&&!JSON.stringify(x).includes('explanation')&&!JSON.stringify(x).includes('source'));
  const id=x.matchId,version=x.packVersionId,originalOptions=x.question.options;
  const accepted=onceMessage(ra,'answerAck');ra.send('answer',{roundNo:0,matchId:id,optionId:'a'});assert.equal((await accepted).status,'accepted');
  // Withdraw now that the real match is already active; it must still finish its frozen pack.
  await server.store.withdraw('m0');
  const duplicate=onceMessage(ra,'answerAck');ra.send('answer',{roundNo:0,matchId:id,optionId:'b'});assert.equal((await duplicate).status,'duplicate');
  const reconnect=new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('no reconnect')),6000);ra!.onReconnect(()=>{clearTimeout(timer);resolve()});});
  // ordinary transport drop; the SDK reconnects to same session
  void ra.leave(false);await reconnect;const after=await waitView(ra,v=>v.matchId===id);
  assert.equal(after.packVersionId,version);if(after.roundNo===0){assert.deepEqual(after.question.options,originalOptions);assert.equal(after.ownChoice,'a')}
  // B does not answer the first round (server timeout). For remaining rounds, both answer.
  for(let i=1;i<5;i++){
    x=await waitView(ra,v=>v.phase==='open'&&v.roundNo===i);y=await waitView(rb,v=>v.phase==='open'&&v.roundNo===i);
    assert.equal(x.deadline,y.deadline);assert.equal(x.packVersionId,version);assert.deepEqual(x.rule,y.rule);assert.deepEqual(x.question,y.question);assert.ok(!x.reveal);assert.equal(x.history.length,i);assert.ok(!JSON.stringify(x.question).includes('correctOptionId')&&!JSON.stringify(x.question).includes('explanation')&&!JSON.stringify(x.question).includes('source'));
    for(const q of fixtureQuestions.slice(i+1))assert.ok(!JSON.stringify(x).includes(q.stem));
    const aa:Promise<any>=onceMessage(ra,'answerAck');const bb:Promise<any>=onceMessage(rb,'answerAck');
    ra.send('answer',{roundNo:i,matchId:id,optionId:'a'});rb.send('answer',{roundNo:i,matchId:id,optionId:'a'});
    assert.equal((await aa).status,'accepted');assert.equal((await bb).status,'accepted');
  }
  const [endA,endB]=await Promise.all([waitView(ra,v=>v.phase==='finished'),waitView(rb,v=>v.phase==='finished')]);
  assert.deepEqual(endA.result,endB.result);assert.equal(endA.result[a.playerId],5);assert.equal(endA.result[b.playerId],4);
  assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[id])).rows[0].n,1);
  await ra.leave();await rb.leave();ra=undefined;rb=undefined;qa=undefined;qb=undefined;
  await server.store.publish('m0','m0-before-waiting-withdraw',fixtureQuestions);
  // True waiting room exists, but release is withdrawn before second seat arrives.
  const c=await login('before-withdraw-c'),d=await login('before-withdraw-d');const sc=new Client(server.url),sd=new Client(server.url);sc.auth.token=c.token;sd.auth.token=d.token;
  qa=await sc.joinOrCreate('m0queue');const w1=onceMessage<SeatReservation>(qa,'seat');qb=await sd.joinOrCreate('m0queue');const w2=onceMessage<SeatReservation>(qb,'seat');const [res1,res2]=await Promise.all([w1,w2]);
  ra=await sc.consumeSeatReservation(res1);qa.send('confirm');await server.store.withdraw('m0');rb=await sd.consumeSeatReservation(res2);qb.send('confirm');
  const failure=await waitView(ra,v=>v.phase==='waiting'&&v.reason==='NO_RELEASE');assert.equal(failure.matchId,undefined);assert.equal(failure.question,undefined);assert.equal((await server.store.pool.query('select count(*)::int n from bg_match where room_id=$1',[res1.roomId])).rows[0].n,0);
  await ra.leave();await rb.leave();ra=undefined;rb=undefined;qa=undefined;qb=undefined;
  await server.store.publish('m0','m0-restored-after-withdraw',fixtureQuestions);
  // Cancel after reservation but before consuming seat; same identity can enter a new queue.
  const e=await login('cancel-e'),f=await login('cancel-f');const se=new Client(server.url),sf=new Client(server.url);se.auth.token=e.token;sf.auth.token=f.token;
  qa=await se.joinOrCreate('m0queue');const w3=onceMessage<SeatReservation>(qa,'seat');qb=await sf.joinOrCreate('m0queue');const w4=onceMessage<SeatReservation>(qb,'seat');await Promise.all([w3,w4]);await qa.leave();await qb.leave();qa=undefined;qb=undefined;
  qa=await se.joinOrCreate('m0queue');assert.ok(qa.sessionId);

 }finally{
  for(const r of [ra,rb,qa,qb])if(r) await Promise.race([r.leave(),pause(400)]).catch(()=>{});
  await server.stop();
 }
});

test('waiting seat drop: no start while offline; restored seats open once; expired absence opens zero', {timeout:45000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-ready',fixtureKey:'ready-key'},rule:{version:'m0-ready',questionCount:5,questionMs:4000,revealMs:300,correctPoints:1},seed:true});
 const rooms:Room[]=[];
 try{
  async function pair(suffix:string){
   const login=async(id:string)=>await (await fetch(server.url+'/auth/test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,fixtureKey:'ready-key'})})).json() as any;
   const [a,b]=await Promise.all([login('ready-a-'+suffix),login('ready-b-'+suffix)]);
   const sa=new Client(server.url),sb=new Client(server.url);sa.auth.token=a.token;sb.auth.token=b.token;
   const qa=await sa.joinOrCreate('m0queue');rooms.push(qa);const w1=onceMessage<SeatReservation>(qa,'seat');
   const qb=await sb.joinOrCreate('m0queue');rooms.push(qb);const w2=onceMessage<SeatReservation>(qb,'seat');
   const [s1,s2]=await Promise.all([w1,w2]);assert.equal(s1.roomId,s2.roomId);
   const ra=await sa.consumeSeatReservation(s1);rooms.push(ra);qa.send('confirm');
   await waitView(ra,v=>v.phase==='waiting');const token=ra.reconnectionToken;ra.reconnection.enabled=false;
   await ra.leave(false);await pause(180);
   const rb=await sb.consumeSeatReservation(s2);rooms.push(rb);qb.send('confirm');
   return {sa,rb,token,roomId:s1.roomId};
  }
  const count=async(roomId:string)=>(await server.store.pool.query('select count(*)::int n from bg_match where room_id=$1',[roomId])).rows[0].n;
  const p=await pair('restore');await waitView(p.rb,v=>v.phase==='waiting');assert.equal(await count(p.roomId),0);
  const restored=await p.sa.reconnect(p.token);rooms.push(restored);const [a,b]=await Promise.all([waitView(restored,v=>v.phase==='open'),waitView(p.rb,v=>v.phase==='open')]);assert.equal(a.matchId,b.matchId);assert.equal(await count(p.roomId),1);
  await restored.leave();await p.rb.leave();
  const q=await pair('expire');await waitView(q.rb,v=>v.phase==='waiting');assert.equal(await count(q.roomId),0);
  await pause(8500);const end=await waitView(q.rb,v=>v.phase==='waiting'&&!!v.reason);assert.equal(end.matchId,undefined);assert.equal(await count(q.roomId),0);
 }finally{for(const r of rooms) await Promise.race([r.leave(),pause(400)]).catch(()=>{});await server.stop();}
});

test('same match: confirmed history and per-round scores, exact late/previous/duplicate semantics', {timeout:30000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-history',fixtureKey:'history-key'},rule:{version:'m0-history',questionCount:5,questionMs:1100,revealMs:1000,correctPoints:2},seed:true});
 const rooms:Room[]=[];
 try{
  const login=async(id:string)=>await (await fetch(server.url+'/auth/test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,fixtureKey:'history-key'})})).json() as any;
  const [a,b]=await Promise.all([login('history-a'),login('history-b')]);
  const sa=new Client(server.url),sb=new Client(server.url);sa.auth.token=a.token;sb.auth.token=b.token;
  const qa=await sa.joinOrCreate('m0queue');rooms.push(qa);const w1=onceMessage<SeatReservation>(qa,'seat');const qb=await sb.joinOrCreate('m0queue');rooms.push(qb);const w2=onceMessage<SeatReservation>(qb,'seat');
  const [s1,s2]=await Promise.all([w1,w2]);const [ra,rb]=await Promise.all([sa.consumeSeatReservation(s1),sb.consumeSeatReservation(s2)]);rooms.push(ra,rb);qa.send('confirm');qb.send('confirm');
  const x=await waitView(ra,v=>v.phase==='open'&&v.roundNo===0);
  assert.deepEqual(x.history,[]);assert.ok(!x.reveal);
  const send=async(r:Room,roundNo:number)=>{const ack=onceMessage(r,'answerAck');r.send('answer',{matchId:x.matchId,roundNo,optionId:'a'});return await ack};
  assert.equal((await send(ra,0)).status,'accepted');
  const reveal=await waitView(rb,v=>v.phase==='reveal'&&v.roundNo===0);
  assert.deepEqual(reveal.history[0].question,x.question);assert.equal(reveal.history[0].reveal.correctOptionId,'a');
  assert.deepEqual(reveal.history[0].points,{[a.playerId]:2,[b.playerId]:0});assert.equal(reveal.history[0].ownChoice,null);
  const late=await send(rb,0);assert.equal(late.status,'timeout');assert.equal(late.roundNo,0);
  const next=await waitView(rb,v=>v.phase==='open'&&v.roundNo===1);assert.equal(next.history.length,1);assert.deepEqual(next.history[0].question,x.question);assert.ok(!next.reveal);
  assert.equal((await send(rb,0)).status,'stale');assert.equal((await send(ra,0)).status,'duplicate');
  rb.reconnection.enabled=false;const token=rb.reconnectionToken;await rb.leave(false);
  const restored=await sb.reconnect(token);rooms.push(restored);const after=await waitView(restored,v=>v.matchId===x.matchId);assert.deepEqual(after.history[0],next.history[0]);
 }finally{for(const r of rooms)await Promise.race([r.leave(),pause(400)]).catch(()=>{});await server.stop();}
});
