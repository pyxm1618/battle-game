import {M0TestScope} from '../apps/server/src/isolated-db.ts';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import type {PoolClient} from 'pg';
import {createM0Server} from '../apps/server/src/server.ts';
const testScope=await M0TestScope.open();
const testDatabaseUrl=testScope.connectionString;
after(()=>testScope.close());
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
test('two independent SDK processes: timely received answers survive a real PG row lock crossing deadline; both 5:5', {timeout:35000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-fairness-lock',fixtureKey:'fairness-fixture'},rule:{version:'m0-fairness-lock',questionCount:5,questionMs:1600,revealMs:300,correctPoints:1},seed:true});
 const players=[0,1].map(()=>({proc:fork('./tests/helpers/independent-player.mjs',[],{stdio:['ignore','ignore','ignore','ipc']}),msgs:[] as any[]}));
 let lock:PoolClient|undefined;
 async function wait(predicate:(m:any)=>boolean,label:string){
  const end=Date.now()+10000;while(Date.now()<end){
   for(const p of players){const e=p.msgs.find(m=>m.op==='err');if(e)throw Error(e.error);}
   if(players.every(p=>p.msgs.some(predicate)))return;await sleep(10);
  }
  throw Error('two independent clients timeout: '+label);
 }
 try{
  assert.notEqual(players[0]!.proc.pid,players[1]!.proc.pid);
  players.forEach((p,i)=>{p.proc.on('message',m=>p.msgs.push(m));p.proc.send({op:'join',url:server.url,id:'fair-'+i});});
  for(let round=0;round<5;round++){
   await wait(m=>m.op==='view'&&m.v.phase==='open'&&m.v.roundNo===round,'open '+round);
   const views=players.map(p=>p.msgs.find(m=>m.op==='view'&&m.v.phase==='open'&&m.v.roundNo===round).v);
   const v=views[0];assert.equal(views[1].matchId,v.matchId);assert.equal(views[1].deadline,v.deadline);
   if(round===0){lock=await server.store.pool.connect();await lock.query('BEGIN');await lock.query('select id from bg_match where id=$1 for update',[v.matchId]);}
   for(const p of players)p.proc.send({op:'answer',id:v.matchId,round});
   await wait(m=>m.op==='stamp'&&m.requestId===round+1,'server clock after each same-WS answer');
   const margins=players.map(p=>v.deadline-p.msgs.find(m=>m.op==='stamp'&&m.requestId===round+1).serverTime);
   assert.ok(margins.every(n=>n>0),'both server receipt stamps must precede the same deadline');
   if(round===0){await sleep(Math.max(0,v.deadline+150-Date.now()));await lock!.query('COMMIT');lock!.release();lock=undefined;}
   await wait(m=>m.op==='ack'&&m.ack.roundNo===round,'ack '+round);
   const acks=players.map(p=>p.msgs.find(m=>m.op==='ack'&&m.ack.roundNo===round).ack.status);
   console.log('FAIRNESS_CONTROL round='+round+' receipt_margins_ms='+JSON.stringify(margins)+' ack='+JSON.stringify(acks));
   assert.deepEqual(acks,['accepted','accepted']);
   const answerRows=await server.store.pool.query('select received_ms,score from bg_answer where match_id=$1 and round_no=$2',[v.matchId,round]);
   assert.equal(answerRows.rowCount,2);assert.ok(answerRows.rows.every(r=>Number(r.received_ms)<v.deadline&&r.score===1));
  }
  await wait(m=>m.op==='view'&&m.v.phase==='finished','finished');
  const ends=players.map(p=>p.msgs.find(m=>m.op==='view'&&m.v.phase==='finished').v);assert.deepEqual(ends[0].result,ends[1].result);
  assert.deepEqual(Object.values(ends[0].result).sort(),[5,5]);
  assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[ends[0].matchId])).rows[0].n,1);
 }finally{if(lock){await lock.query('ROLLBACK');lock.release();}for(const p of players)p.proc.kill();await sleep(100);await server.stop();}
});
