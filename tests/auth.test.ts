import {M0TestScope} from '../apps/server/src/isolated-db.ts';
const testScope=await M0TestScope.open();
after(()=>testScope.close());
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {createAuthService, wxCodeExchange, type Exchange} from '../apps/server/src/auth.ts';
import {BattleStore} from '../apps/server/src/db.ts';
test('local identity is separated; official exchange maps independently; test token is not accepted in experience auth',async()=>{
 const pool=await testScope.pool();
 try{const db=new BattleStore(pool);await db.migrate();
  const testAuth=createAuthService(db,{mode:'local-test',appId:'local-test',fixtureKey:'key-test'});
  await assert.rejects(()=>testAuth.loginTest('a','wrong'));
  const a=await testAuth.loginTest('a','key-test');const aa=await testAuth.loginTest('a','key-test');const b=await testAuth.loginTest('b','key-test');
  assert.equal(a.playerId,aa.playerId);assert.notEqual(a.playerId,b.playerId);assert.ok(await testAuth.authenticate(a.token));
  const calls:string[]=[];const exchange:Exchange=async(code)=>{calls.push(code);return {openid:'wx-'+code}};
  const official=createAuthService(db,{mode:'wx-experience',appId:'wx-test-fixture',exchange,allowIsolatedExperience:true});
  const wa=await official.loginWechat('codeA'); assert.deepEqual(calls,['codeA']);assert.notEqual(wa.playerId,a.playerId);
  assert.equal(await official.authenticate(a.token),null);assert.ok(await official.authenticate(wa.token));await assert.rejects(()=>official.loginTest('a','key-test'));
  const same=await official.loginWechat('codeA');assert.equal(same.playerId,wa.playerId);
 }finally{await pool.end();}
});

 test('official code exchange adapter uses official endpoint, returns minimal identity, rejects failed provider result without sensitive body',async()=>{
 const calls:URL[]=[];const exchange=wxCodeExchange('wx-fixture','fixture-secret',async(input)=>{calls.push(new URL(String(input)));return new Response(JSON.stringify({openid:'fixture-openid',session_key:'not-returned'}),{status:200,headers:{'content-type':'application/json'}})});
 assert.deepEqual(await exchange('fixture-code'),{openid:'fixture-openid'});assert.equal(calls[0]?.origin,'https://api.weixin.qq.com');assert.equal(calls[0]?.pathname,'/sns/jscode2session');assert.equal(calls[0]?.searchParams.get('appid'),'wx-fixture');assert.equal(calls[0]?.searchParams.get('js_code'),'fixture-code');
 const denied=wxCodeExchange('wx-fixture','fixture-secret',async()=>new Response(JSON.stringify({errcode:40029,errmsg:'secret should not appear'}),{status:200}));await assert.rejects(()=>denied('fixture-code'),/^Error: WeChat official exchange failed$/);
 });
