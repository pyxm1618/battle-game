import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {Client,type Room} from '@colyseus/sdk';
import {createRequire} from 'node:module';
import {createBattleServer} from '../apps/server/src/server.ts';
import {M0TestScope} from '../apps/server/src/isolated-db.ts';
import type {VerifiedIncomeReport} from '../apps/server/src/domain/ads.ts';
const require=createRequire(import.meta.url),{createAdBridge}=require('../apps/minigame/ad-bridge.cjs');
const scope=await M0TestScope.open();after(()=>scope.close());
function waitView(r:Room,check:(v:any)=>boolean){return new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>{off();reject(Error('room view timeout'));},8000);const off=r.onMessage('view',(v:any)=>{if(check(v)){clearTimeout(timer);off();resolve(v);}});r.send('view');});}
test('M3 actual product server, real finished game, peer identity gates, reviewed policy, frequency, diagnostics and income',async t=>{
 const appId='ad-isolated',fixtureKey='ad-fixture',secret=randomBytes(24).toString('hex'),scopeTag='local-test';
 const report:VerifiedIncomeReport={appId,environment:scopeTag,kind:'synthetic',reference:'isolated-source-1234',periodStart:'2026-12-01',periodEnd:'2026-12-31',timezone:'Asia/Shanghai',currency:'CNY',metric:'fixture official-format period income',amountMinor:1234};
 const zero={...report,reference:'isolated-source-zero',periodStart:'2027-01-01',periodEnd:'2027-01-01',amountMinor:0};
 let allowed=true,qual=true,mismatch=false;
 const server=await createBattleServer({connectionString:scope.connectionString,testScope:scope,auth:{mode:'local-test',appId,fixtureKey},seed:true,botSeed:'ads-compare',rule:{version:'ad-test',questionCount:1,questionMs:1800,revealMs:20,correctPoints:1},
  qualification:async()=>({status:qual?'ALLOW':'DENY',validUntil:Date.now()+30000,reason:'ISOLATED_TEST_ONLY',policyVersion:'test'}),
  ads:{authorizePolicy:async(p,v)=>({appId:p.appId,environment:p.environment,allowed:true,reference:v.authorizationRef,unit:v.unit,validUntil:Date.now()+10000,simulation:true}),check:async(p,v)=>({appId:mismatch?'wrong':p.appId,environment:p.environment,allowed,reference:v.authorizationRef,unit:v.unit,validUntil:Date.now()+10000,simulation:true}),reports:[report,zero]},
  ops:{staff:[{id:'ads-manager',secretDigest:createHash('sha256').update(secret).digest('hex'),permissions:['ad.read','ad.edit','ad.review']}]}
 });
 const rooms:Room[]=[];
 async function call(path:string,token?:string,body?:unknown,expected=200){const r=await fetch(server.url+path,{method:body===undefined?'GET':'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});const v=await r.json().catch(()=>null);assert.equal(r.status,expected,path+' '+JSON.stringify(v));return v;}
 const login=(id:string)=>call('/auth/test',undefined,{id,fixtureKey});
 const user=await login('player'),outsider=await login('outsider'),staff=(await call('/ops/login',undefined,{id:'ads-manager',secret})).token;
 const adPolicy={enabled:true,unit:'synthetic-ad-unit',minIntervalMs:60000,authorizationRef:'synthetic-proof'};
 try{
  const sdk=new Client(server.url);sdk.auth.token=user.token;const seat=await call('/play/bot',user.token,{intentId:'ad-game-one',topic:'general'});const room=await sdk.consumeSeatReservation(seat.seat);rooms.push(room);
  const open=await waitView(room,v=>v.phase==='open');const id=open.matchId;
  assert.equal((await call('/ads/config?matchId='+id,user.token)).available,false);assert.equal((await call('/ads/opportunity',user.token,{matchId:id})).permit,null);
  const m=await server.store.getMatch(id);room.send('answer',{matchId:id,roundNo:0,optionId:m!.pack[0]!.correctOptionId});
  const end=await waitView(room,v=>v.phase==='finished');assert.equal(end.result[user.playerId],1);
  await t.test('closed by default, pending/declined/forbidden review does not enable actual interface',async()=>{
   const status=await call('/ops/ads',staff);assert.equal(status.policy.enabled,false);assert.equal(status.incomeState,'unknown');
   const make=(expectedRev=1)=>({expectedRev,policy:adPolicy,reason:'隔离广告控制',evidence:'合成授权原件',clientRef:randomUUID()});
   await call('/ops/ads',user.token,undefined,401);
   const x=make(),pending=await call('/ops/ads/proposals',staff,x,201);assert.equal((await call('/ops/ads/proposals',staff,x,201)).id,pending.id);
   assert.equal((await call('/ads/config?matchId='+id,user.token)).available,false);
   await call('/ops/ads/proposals/'+pending.id+'/decision',staff,{expectedRev:1,decision:'reject',note:'拒绝测试'});
   assert.equal((await call('/ops/ads',staff)).policy.enabled,false);
   const y=await call('/ops/ads/proposals',staff,make(),201);
   await call('/ops/ads/proposals/'+y.id+'/decision',staff,{expectedRev:1,decision:'approve',note:'确认合成策略'});
   assert.equal((await call('/ops/ads',staff)).policy.enabled,true);
  });
  await t.test('platform/app/qualification fail closed, only one opportunity for actual settled seat',async()=>{
   allowed=false;assert.equal((await call('/ads/config?matchId='+id,user.token)).available,false);allowed=true;mismatch=true;assert.equal((await call('/ads/opportunity',user.token,{matchId:id})).permit,null);mismatch=false;
   assert.equal((await call('/ads/opportunity',outsider.token,{matchId:id})).permit,null);qual=false;assert.equal((await call('/ads/opportunity',user.token,{matchId:id})).permit,null);qual=true;
   const [a,b]=await Promise.all([call('/ads/opportunity',user.token,{matchId:id}),call('/ads/opportunity',user.token,{matchId:id})]);const p=a.permit??b.permit;assert.ok(p);assert.ok(!a.permit||!b.permit);assert.equal(p.simulation,true);
   assert.equal((await call('/ads/validate',outsider.token,{id:p.id})).allowed,false);
   assert.equal((await call('/ads/validate',user.token,{id:p.id})).allowed,true);assert.equal((await call('/ads/validate',user.token,{id:p.id})).allowed,false);
   for(const event of ['load','show','show','close','show'])await call('/ads/events',user.token,{id:p.id,event});
   const stats=await call('/ops/ads',staff);assert.deepEqual(stats.diagnostic.map((x:any)=>[x.event,x.n]),[['close',1],['load',1],['show',1]]);
   assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[id])).rows[0].n,1);assert.deepEqual((await waitView(room,v=>v.phase==='finished')).result,end.result);
   await call('/ops/ads/disable',staff,{reason:'紧急关闭测试'});assert.equal((await call('/ads/config?matchId='+id,user.token)).available,false);
  });
  await t.test('authorized exact synthetic income 12.34 and zero, rejected wrong application/amount; no extrapolation',async()=>{
   await call('/ops/ads/income',staff,{...report,amountMinor:9999},422);await call('/ops/ads/income',staff,{...report,appId:'foreign-app'},422);
   await call('/ops/ads/income',staff,report,201);await call('/ops/ads/income',staff,zero,201);
   const status=await call('/ops/ads',staff);assert.equal(status.reports.length,2);assert.deepEqual(status.reports.map((x:any)=>Number(x.amount_minor)).sort((a:number,b:number)=>a-b),[0,1234]);assert.ok(status.reports.every((x:any)=>x.kind==='synthetic'));
  });
 }finally{for(const r of rooms)await r.leave().catch(()=>{});await server.stop();}
});
test('actual optional ad bridge: missing permission/error/late callbacks, showing and close, no duplicate or cross-game display',async()=>{
 let scene='settled',show=0,destroy=0,made=0,check=true,callback:()=>void=()=>{},resolveLoad:()=>void=()=>{},mode:'immediate'|'pending'|'fail'='immediate',event:string[]=[];
 const permit={id:randomUUID(),matchId:'settled',environment:'local-test',appId:'ad-isolated',unit:'synthetic-unit',revision:1,expiresMs:Date.now()+90000,simulation:true};
 let supplied:any=permit;
 const api=async(path:string,body:any)=>{if(path==='/ads/opportunity')return {permit:supplied};if(path==='/ads/validate')return {allowed:check};event.push(body.event);return{recorded:true};};
 const makeNative=()=>{made++;return {load:()=>mode==='fail'?Promise.reject(Error('no fill')):mode==='pending'?new Promise<void>(r=>{resolveLoad=r;}):Promise.resolve(),show:async()=>{show++;},onClose:(f:()=>void)=>{callback=f;},onError:()=>{},destroy:()=>{destroy++;}};};
 const bridge=createAdBridge({api,scene:()=>scene,mode:'local-test',appId:'ad-isolated',allowSimulation:true,makeNative,timeoutMs:300});
 supplied=null;assert.equal(await bridge.start('settled'),false);assert.equal(made,0);supplied=permit;check=false;assert.equal(await bridge.start('settled'),false);assert.equal(show,0);
 check=true;mode='fail';assert.equal(await bridge.start('settled'),false);assert.equal(show,0);
 mode='pending';const p=bridge.start('settled');await new Promise(r=>setTimeout(r,5));assert.equal(await bridge.start('settled'),false);scene='matching';bridge.sceneChanged();resolveLoad();assert.equal(await p,false);assert.equal(show,0);
 scene='settled';mode='immediate';assert.equal(await bridge.start('settled'),true);assert.equal(show,1);assert.equal(bridge.busy(),true);callback();assert.equal(bridge.busy(),false);assert.ok(destroy>=4);await new Promise(r=>setTimeout(r,10));assert.ok(event.includes('cancel')&&event.includes('close')&&event.includes('error'));
});

test('A2-03 policy approval requires trusted current scope authorization; no adapter, mismatches, expiry, denial and revocation fail closed',async()=>{
 const secret=randomBytes(24).toString('hex'),unit='local-authorized-unit',reference='local-authorized-ref';
 const desired={enabled:true,unit,authorizationRef:reference,minIntervalMs:60000};
 const staff=[{id:'a2-ad-manager',secretDigest:createHash('sha256').update(secret).digest('hex'),permissions:['ad.read','ad.edit','ad.review'] as const}];
 let fault='none',authorizeCalls=0;
 const provider={
  authorizePolicy:async(s:any,v:any)=>{authorizeCalls++;assert.deepEqual(Object.keys(s).sort(),['appId','environment']);if(fault==='unavailable')throw Error('isolated unavailable');return {allowed:fault!=='denied',appId:fault==='app'?'other-app':s.appId,environment:fault==='environment'?'wx-experience':s.environment,unit:fault==='unit'?'wrong-unit':unit,reference:fault==='ref'?'wrong-ref':reference,validUntil:Date.now()+(fault==='expired'?-100:10000),simulation:fault!=='real'};},
  check:async(p:any,v:any)=>({allowed:true,appId:p.appId,environment:p.environment,unit:v.unit,reference:v.authorizationRef,validUntil:Date.now()+10000,simulation:true})
 };
 for(const configured of [false,true]){
  const appId='a2-policy-'+configured,server=await createBattleServer({connectionString:scope.connectionString,testScope:scope,auth:{mode:'local-test',appId,fixtureKey:'a2-ad-fixture'},seed:true,rule:{version:'a2-ad',questionCount:1,questionMs:1800,revealMs:50,correctPoints:1},ops:{staff:staff.map(s=>({...s,permissions:[...s.permissions]}))},...(configured?{ads:provider}:{})});
  async function call(path:string,token?:string,body?:unknown,status=200){const r=await fetch(server.url+path,{method:body===undefined?'GET':'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const v=await r.json();assert.equal(r.status,status,path+' '+JSON.stringify(v));return v;}
  try{
   const t=(await call('/ops/login',undefined,{id:staff[0]!.id,secret})).token;
   const before=await call('/ops/ads',t);assert.equal(before.platformConfigured,configured);assert.equal(before.policy.enabled,false);
   const q=await call('/ops/ads/proposals',t,{expectedRev:before.policy.revision,policy:desired,reason:'独立隔离拟议启用',evidence:'不是实际平台授权，仅测试',clientRef:randomUUID()},201);
   const decision={expectedRev:before.policy.revision,decision:'approve',note:'验证平台审批'};
   const faults=configured?['app','environment','unit','ref','expired','denied','unavailable','real']:['none'];
   for(const f of faults){fault=f;const v=await call('/ops/ads/proposals/'+q.id+'/decision',t,decision,409);assert.equal(v.status,'pending');assert.match(v.error,/未生效/);const after=await call('/ops/ads',t);assert.deepEqual(after.policy,before.policy);assert.equal(after.requests.find((x:any)=>x.id===q.id).status,'pending');}
   const logged=await server.store.pool.query("select outcome,reason from bg_ops_audit where app_id=$1 and action='ad-policy-review' and target=$2",[appId,q.id]);assert.equal(logged.rowCount,faults.length);assert.ok(logged.rows.every(x=>x.outcome==='blocked'&&x.reason.includes('当前平台授权')));
   if(!configured){assert.equal(authorizeCalls,0);continue;}
   fault='none';
   if(process.env.OPS_BROWSER_MODULE){
    const {chromium}=await import(process.env.OPS_BROWSER_MODULE);const browser=await chromium.launch({headless:true,executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
    try{const page=await browser.newPage({viewport:{width:1200,height:920}});await page.goto(server.url+'/admin/');await page.getByLabel('员工标识').fill(staff[0]!.id);await page.getByLabel('运营凭据').fill(secret);await page.getByRole('button',{name:'登录',exact:true}).click();await page.getByRole('button',{name:'广告',exact:true}).click();
     await page.getByText('运营策略关闭',{exact:true}).waitFor();await page.getByLabel('复核意见').fill(decision.note);await page.getByRole('button',{name:'确认通过',exact:true}).click();await page.getByText('运营策略已批准且授权有效',{exact:true}).waitFor();
     if(process.env.BG_REPAIR_ARTIFACT_DIR)await page.screenshot({path:process.env.BG_REPAIR_ARTIFACT_DIR+'/A2-03-admin-authorized.png'});
     fault='denied';await page.getByRole('button',{name:'刷新实际状态',exact:true}).click();await page.getByText('策略已批准 · 当前授权不可核，广告关闭',{exact:true}).waitFor();
     if(process.env.BG_REPAIR_ARTIFACT_DIR)await page.screenshot({path:process.env.BG_REPAIR_ARTIFACT_DIR+'/A2-03-admin-revoked.png'});
     fault='none';
    }finally{await browser.close();}
   }else await call('/ops/ads/proposals/'+q.id+'/decision',t,decision);
   const enabled=await call('/ops/ads',t);assert.equal(enabled.policy.enabled,true);assert.equal(enabled.policyAuthorized,true);assert.equal(enabled.policy.revision,before.policy.revision+1);
   const user=await call('/auth/test',undefined,{id:'a2-ad-player',fixtureKey:'a2-ad-fixture'});const sdk=new Client(server.url);sdk.auth.token=user.token;
   const seat=await call('/play/bot',user.token,{intentId:'a2-authorization-check',topic:'general'});const room=await sdk.consumeSeatReservation(seat.seat);
   try{const open=await waitView(room,v=>v.phase==='open');const match=await server.store.getMatch(open.matchId);
    // Default fixture can contain multiple questions; submit each then wait for own authoritative next open/finished.
    let v=open;
    while(v.phase==='open'){room.send('answer',{matchId:v.matchId,roundNo:v.roundNo,optionId:match!.pack[v.roundNo]!.correctOptionId});
      const rn=v.roundNo;v=await waitView(room,x=>x.phase==='finished'||(x.phase==='open'&&x.roundNo>rn));}
    assert.equal((await call('/ads/config?matchId='+open.matchId,user.token)).available,true);
    fault='denied';assert.equal((await call('/ops/ads',t)).policyAuthorized,false);assert.equal((await call('/ads/config?matchId='+open.matchId,user.token)).available,false);assert.equal((await call('/ads/opportunity',user.token,{matchId:open.matchId})).permit,null);
    const changed=await call('/ops/ads/proposals',t,{expectedRev:enabled.policy.revision,policy:{...desired,minIntervalMs:120000},reason:'变更策略',evidence:'当前已撤回',clientRef:randomUUID()},201);
    await call('/ops/ads/proposals/'+changed.id+'/decision',t,{...decision,expectedRev:enabled.policy.revision},409);assert.deepEqual((await call('/ops/ads',t)).policy,enabled.policy);
    await call('/ops/ads/disable',t,{reason:'紧急关闭'});assert.equal((await call('/ops/ads',t)).policy.enabled,false);assert.equal((await call('/ads/config?matchId='+open.matchId,user.token)).available,false);assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[open.matchId])).rows[0].n,1);
   }finally{await room.leave();}
  }finally{await server.stop();}
 }
 console.log('A2-03 isolated SQL/HTTP: absent platform adapter and eight wrong/invalid authorization responses preserve original policy, log blocked review and pending proposal; exact trusted match enables only after explicit review; revocation blocks actual settled opportunity, modification rejected and emergency disable works. No platform requests.');
});
