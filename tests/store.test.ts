import {M0TestScope} from '../apps/server/src/isolated-db.ts';
const testScope=await M0TestScope.open();
after(()=>testScope.close());
import { test,after } from 'node:test';
import assert from 'node:assert/strict';
import { BattleStore, type Rule, type Question } from '../apps/server/src/db.ts';
const rule:Rule={version:'m0-test-5',questionCount:5,questionMs:2000,revealMs:120,correctPoints:1};
const qs:Question[]=Array.from({length:5},(_,i)=>({id:'q'+i,version:'v1',stem:'测试题'+i,options:[{id:'a',text:'甲'},{id:'b',text:'乙'},{id:'c',text:'丙'},{id:'d',text:'丁'}],correctOptionId:'a',explanation:'解析'+i,source:'合成事实样本'}));
test('PG freezes only on start, withdrawal-before prevents match, withdrawal-after preserves prior pack and answers',async()=>{
 const pool=await testScope.pool();
 try{
  const db=new BattleStore(pool);await db.migrate();
  const a=await db.loginIdentity('test','test-app','fixture-a'); const b=await db.loginIdentity('test','test-app','fixture-b');
  assert.notEqual(a,b); assert.equal(await db.loginIdentity('test','test-app','fixture-a'),a);
  const [{rows:[role]}]=await Promise.all([pool.query('select rolsuper from pg_roles where rolname=current_user')]);assert.equal(role.rolsuper,false);
  await db.publish('test-bank','release1',qs);
  await db.withdraw('test-bank');
  const before=await db.startMatch('waiting-1','test-bank',[a,b],rule,Date.now()); assert.equal(before.ok,false);
  assert.equal((await pool.query("select count(*)::int n from bg_match where room_id='waiting-1'")).rows[0].n,0);
  await db.publish('test-bank','release2',qs.slice(0,4)); const insufficient=await db.startMatch('waiting-2','test-bank',[a,b],rule,Date.now());assert.equal(insufficient.ok,false);
  await db.publish('test-bank','release3',qs);
  // The readiness observation changes after the insert but before transaction completion.
  let checks=0;const interrupted=await db.startMatch('waiting-interrupted','test-bank',[a,b],rule,Date.now(),()=>++checks===1);
  assert.deepEqual(interrupted,{ok:false,reason:'SEAT_NOT_READY'});assert.equal(checks,2);
  assert.equal((await pool.query("select count(*)::int n from bg_match where room_id='waiting-interrupted'")).rows[0].n,0);
  const results=await Promise.all([db.startMatch('waiting-3','test-bank',[a,b],rule,Date.now()),db.startMatch('waiting-3','test-bank',[a,b],rule,Date.now())]);
  assert.ok(results[0]?.ok&&results[1]?.ok); assert.equal(results[0].match.id,results[1].match.id);
  await db.withdraw('test-bank'); const m=await db.getMatch(results[0].match.id);assert.ok(m);assert.equal(m.releaseId,'release3');assert.equal(m.pack.length,5);assert.deepEqual(m.pack,results[0].match.pack);
  const x=await db.answer(m.id,0,a,m.pack[0]!.correctOptionId,m.deadline-1);assert.equal(x.status,'accepted');
  const replay=await db.answer(m.id,0,a,'b',m.deadline-1);assert.equal(replay.status,'duplicate');assert.equal(replay.selectedOptionId,m.pack[0]!.correctOptionId);
  const late=await db.answer(m.id,0,b,'a',m.deadline+1);assert.equal(late.status,'timeout');
  assert.equal((await pool.query('select count(*)::int n from bg_answer where match_id=$1',[m.id])).rows[0].n,1);
 }finally{await pool.end();}
});
