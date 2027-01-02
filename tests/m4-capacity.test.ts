import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {Client,type Room} from '@colyseus/sdk';
import {createBattleServer} from '../apps/server/src/server.ts';
import {M0TestScope} from '../apps/server/src/isolated-db.ts';
const scope=await M0TestScope.open();after(()=>scope.close());
test('M4 isolated concurrent 8 real SDK clients, four matches, one settlement each, no cross-room data', {timeout:30000},async()=>{
 const s=await createBattleServer({connectionString:scope.connectionString,testScope:scope,auth:{mode:'local-test',appId:'capacity-eight',fixtureKey:'capacity-fixture'},seed:true,rule:{version:'load-one',questionCount:1,questionMs:6000,revealMs:20,correctPoints:1}});
 const rooms:Room[]=[];const start=Date.now();
 const call=async(path:string,body?:any)=>{const r=await fetch(s.url+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});assert.equal(r.status,200);return r.json();};
 const view=(r:Room,check:(v:any)=>boolean)=>new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>{off();reject(Error('capacity view timeout'));},10000);const off=r.onMessage('view',(v:any)=>{if(check(v)){clearTimeout(timer);off();resolve(v);}});r.send('view');});
 try{
  assert.equal((await call('/ready')).ready,true);
  const players=await Promise.all(Array.from({length:8},async(_,i)=>{const a=await call('/auth/test',{id:'capacity-'+i,fixtureKey:'capacity-fixture'});const sdk=new Client(s.url);sdk.auth.token=a.token;return {sdk,id:a.playerId};}));
  const matched=await Promise.all(players.map(async p=>{const queue=await p.sdk.joinOrCreate('m0queue',{topic:'general'});rooms.push(queue);const seat=await new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('capacity seat timeout')),15000);queue.onMessage('seat',v=>{clearTimeout(timer);resolve(v);});});const room=await p.sdk.consumeSeatReservation(seat);rooms.push(room);queue.send('confirm');return {p,room};}));
  const open=await Promise.all(matched.map(async p=>({...p,state:await view(p.room,v=>v.phase==='open')})));
  assert.equal(new Set(open.map(x=>x.state.matchId)).size,4);for(const x of open){assert.ok(x.state.participants.some((p:any)=>p.id===x.p.id));assert.equal(x.state.participants.length,2);}
  const joinElapsed=Date.now()-start;
  await Promise.all(open.map(async x=>{const m=await s.store.getMatch(x.state.matchId);x.room.send('answer',{matchId:x.state.matchId,roundNo:0,optionId:m!.pack[0]!.correctOptionId});}));
  const end=await Promise.all(open.map(x=>view(x.room,v=>v.phase==='finished')));
  assert.ok(end.every(x=>Object.values(x.result).every(score=>score===1)));
  const count=(await s.store.pool.query("select count(*)::int n from bg_result r join bg_match m on m.id=r.match_id where app_id='capacity-eight'")).rows[0].n;assert.equal(count,4);
  assert.equal((await s.store.pool.query("select count(*)::int n from bg_rating_event where app_id='capacity-eight'")).rows[0].n,8);
  console.log(JSON.stringify({localOnly:true,concurrentClients:8,matches:4,joinAndOpenMs:joinElapsed,allSettledMs:Date.now()-start,rssBytes:process.memoryUsage().rss,uniqueSettlements:count}));
 }finally{for(const room of rooms)await Promise.race([room.leave(),new Promise(r=>setTimeout(r,300))]).catch(()=>{});await s.stop();}
});
