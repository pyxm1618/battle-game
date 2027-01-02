import {M0TestScope} from '../apps/server/src/isolated-db.ts';
const testScope=await M0TestScope.open();
const testDatabaseUrl=testScope.connectionString;
// Preserve the exact M0 compatibility surface and regressions; full product tests build the product variant.
process.env.BG_CLIENT_VARIANT='m0';
after(()=>testScope.close());
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {WebSocket as NodeWS} from 'ws';
import {createM0Server} from '../apps/server/src/server.ts';
const canAnswer=(v:string[])=>v.some(line=>/^剩余约：[1-9]\d*秒$/.test(line));
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(f:()=>boolean,desc:string){const end=Date.now()+12000;while(Date.now()<end){if(f())return;await sleep(30)}throw new Error('UI timeout '+desc)}
type DeviceProfile={width:number;height:number;clock:'wx-micros'|'standard-ms'|'wall-ms'|'wx-devtools-legacy-ms'};
function device(source:string,id:string,latency=0,officialEndpoint?:string,profile:DeviceProfile={width:390,height:844,clock:'wall-ms'}){
 const lines:string[]=[];const draw:{text:string;x:number;y:number}[]=[];const rects:{x:number;y:number;w:number;h:number;fill:string}[]=[];const sockets=new Set<NodeWS>();const stats={requests:0,ws:0,arrayBuffer:0,logins:0};
 let outgoingDelay=latency;
 type AnswerFault='drop'|'silent'|'delivered-fail'|'late-fail'|'late-drop';
 let answerFault:AnswerFault|null=null,suppressReceipt=false,answerCalls=0;
 const bufferHas=(data:any,word:string)=>typeof data!=='string'&&Buffer.from(data).includes(Buffer.from(word));
 let networkUntil=0,disconnectedAt=0,silentConnect=false;const failedAttemptsMs:number[]=[];
 const timers=new Set<ReturnType<typeof setInterval>>();
 let touch:(e:any)=>void=()=>{};let show:()=>void=()=>{};let hide:()=>void=()=>{};
 const ctx2d={fillStyle:'',font:'',textAlign:'',textBaseline:'',scale:()=>{},fillRect:(x:number,y:number,w:number,h:number)=>rects.push({x,y,w,h,fill:ctx2d.fillStyle}),clearRect:()=>{lines.length=0;draw.length=0;rects.length=0},fillText:(text:string,x:number,y:number)=>{lines.push(String(text));draw.push({text:String(text),x,y})}};
 const storage=new Map<string,any>([['battle-m0-fixture-id',id]]);
 const wx={
  ...(profile.clock==='wx-micros'?{getPerformance:()=>({now:()=>Number(process.hrtime.bigint()/1000n)})}:{}),
  ...(profile.clock==='wx-devtools-legacy-ms'?{getPerformance:()=>({now:()=>Number(process.hrtime.bigint())/1e6}),
    getDeviceInfo:()=>{throw Error('older DevTools API shape');},getSystemInfoSync:()=>({platform:'devtools',windowWidth:profile.width,windowHeight:profile.height,pixelRatio:1})}:{}),
  getWindowInfo:()=>({windowWidth:profile.width,windowHeight:profile.height,pixelRatio:1}),
  createCanvas:()=>({width:390,height:844,getContext:()=>ctx2d}),
  getStorageSync:(k:string)=>storage.get(k),setStorageSync:(k:string,v:any)=>storage.set(k,v),removeStorageSync:(k:string)=>storage.delete(k),
  onTouchEnd:(fn:any)=>{touch=fn},onShow:(fn:any)=>{show=fn},onHide:(fn:any)=>{hide=fn},
  login:({success}:any)=>{if(!officialEndpoint)throw new Error('synthetic local test must not call official wx.login');stats.logins++;success({code:id})},
  request:(opts:any)=>{
   stats.requests++;const controller=new AbortController();
   void fetch(officialEndpoint?String(opts.url).replace('https://m0.invalid',officialEndpoint):opts.url,{method:opts.method,headers:opts.header,body:typeof opts.data==='string'?opts.data:opts.data===undefined?undefined:JSON.stringify(opts.data),signal:controller.signal}).then(async res=>opts.success({statusCode:res.status,header:Object.fromEntries(res.headers),data:await res.text()})).catch(e=>opts.fail({errMsg:e.name}));
   return {abort:()=>controller.abort()};
  },
  connectSocket:(opts:any)=>{
   if(Date.now()<networkUntil){
    stats.ws++;failedAttemptsMs.push(Date.now()-disconnectedAt);
    let onError:(e:any)=>void=()=>{},onClose:(e:any)=>void=()=>{};
    // Only the unavailable interval substitutes transport failure; successful
    // connections still use genuine local HTTP/WS and unchanged SDK/server.
    if(!silentConnect)setTimeout(()=>{onError({errMsg:'isolated fixture offline'});onClose({code:1006,reason:'fixture offline'});},8);
    return {onOpen:()=>{},onMessage:()=>{},onError:(f:any)=>{onError=f},onClose:(f:any)=>{onClose=f},send:()=>{},close:()=>{}};
   }
   stats.ws++;const url=officialEndpoint?String(opts.url).replace('wss://m0.invalid',officialEndpoint.replace('http:','ws:')):opts.url;const socket=new NodeWS(url,opts.protocols??[]);sockets.add(socket);socket.binaryType='arraybuffer';socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
   return {onOpen:(fn:any)=>socket.on('open',()=>fn({})),onMessage:(fn:any)=>socket.on('message',d=>{
     if(suppressReceipt&&(bufferHas(d,'answerAck')||bufferHas(d,'view'))){
      // Withhold only normal receipt/view. The authoritative correlated
      // snapshot still comes over the real socket, not a fabricated response.
      if(!bufferHas(d,'syncId'))return;
      suppressReceipt=false;
     }
     setTimeout(()=>fn({data:d}),latency);
    }),onClose:(fn:any)=>socket.on('close',(code,reason)=>fn({code,reason:reason.toString()})),onError:(fn:any)=>socket.on('error',()=>fn({errMsg:'socket error'})),
    send:({data,success,fail}:any)=>{
     if(typeof data!=='string'){assert.equal(Object.prototype.toString.call(data),'[object ArrayBuffer]');stats.arrayBuffer++;}
     let fault:AnswerFault|null=null;
     if(bufferHas(data,'answer')){answerCalls++;fault=answerFault;answerFault=null;}
     if(fault==='drop'||fault==='silent'||fault==='late-drop'){
      if(fault!=='silent')setTimeout(()=>fail?.({errMsg:'isolated answer send failed'}),fault==='late-drop'?800:5);
      else success?.({}); // native send completion does not prove application receipt.
      return;
     }
     if(fault==='delivered-fail'||fault==='late-fail')setTimeout(()=>fail?.({errMsg:'isolated ambiguous transport outcome'}),fault==='late-fail'?950:25);
     setTimeout(()=>{if(socket.readyState!==NodeWS.OPEN){fail?.({errMsg:'closed'});return}socket.send(data,e=>e?fail?.({errMsg:'send failed'}):success?.({}));},outgoingDelay);
    },
    close:({code=1000,reason=''}:any)=>{try{socket.close(code,reason)}catch{socket.close()}}
   };
  }
 };
 const context=vm.createContext({wx,...(profile.clock==='standard-ms'?{performance:{now:()=>Number(process.hrtime.bigint())/1e6}}:{}),console:{log:()=>{},info:()=>{},warn:()=>{},error:()=>{}},ArrayBuffer,Uint8Array,Int8Array,Uint16Array,Int16Array,Uint32Array,Int32Array,Float32Array,Float64Array,DataView,setTimeout,clearTimeout,
 setInterval:(fn:()=>void,ms:number)=>{const timer=setInterval(fn,ms);timers.add(timer);return timer;},clearInterval:(timer:ReturnType<typeof setInterval>)=>{timers.delete(timer);clearInterval(timer);}});
 vm.runInContext(source,context,{filename:'game.js',timeout:5000});
 const buttonRect=(label:string)=>{
  const t=draw.find(d=>d.text===label);assert.ok(t,'visible label missing: '+label);
  const r=rects.findLast(x=>x.x>0&&t.x>=x.x&&t.x<x.x+x.w&&t.y>=x.y&&t.y<x.y+x.h);
  assert.ok(r,'visible touch rectangle missing: '+label);return r;
 };
 return {lines,draw,rects,profile,buttonRect,failedAttemptsMs,failNextAnswer:(fault:AnswerFault,withhold=false)=>{answerFault=fault;suppressReceipt=withhold;},answerCalls:()=>answerCalls,resume:()=>{hide();show();},disconnectFor:(ms:number,silent=false)=>{disconnectedAt=Date.now();networkUntil=disconnectedAt+ms;silentConnect=silent;for(const socket of sockets)socket.terminate();},clickLabel:(label:string)=>{const r=buttonRect(label);touch({changedTouches:[{clientX:r.x+r.w/2,clientY:r.y+r.h/2}]});},stats,setOutgoingDelay:(ms:number)=>{outgoingDelay=ms},click:(x:number,y:number)=>touch({changedTouches:[{clientX:x,clientY:y}]}),drop:()=>{hide();for(const socket of sockets)socket.terminate();show();},stop:()=>{for(const t of timers)clearInterval(t);for(const socket of sockets)socket.terminate();}};
}
test('compiled native game.js, two isolated wx runtimes with real HTTP and binary WS', {timeout:55000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-wx-sim',fixtureKey:'bridge-key'},rule:{version:'m0-wx-fixture',questionCount:5,questionMs:3500,revealMs:150,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'bridge-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');assert.ok(!src.includes('太阳系中')&&!src.includes('correctOptionId":"a"'));
  a=device(src,'wx-sim-a');b=device(src,'wx-sim-b',100);
  await until(()=>a!.lines.some(v=>v.includes('进入匹配'))&&b!.lines.some(v=>v.includes('进入匹配')),'lobby');
  a.click(150,122);b.click(150,122);
  for(let i=1;i<=5;i++){
   await until(()=>a!.lines.includes('第 '+i+' / 5 题')&&b!.lines.includes('第 '+i+' / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'round '+i);
   if(i===1){a.drop();await until(()=>a!.stats.ws>=3&&a!.lines.includes('第 1 / 5 题')&&canAnswer(a!.lines),'reconnected current UI over fresh socket');}
   a.click(100,244);b.click(100,244);
  }
  await until(()=>a!.lines.some(v=>v.includes('已结算'))&&b!.lines.some(v=>v.includes('已结算')),'both final pages');
  assert.ok(a.lines.includes('我方：5')&&b.lines.includes('我方：5'),JSON.stringify({a:a.lines,b:b.lines}));
  assert.equal(a.stats.logins,0);assert.equal(b.stats.logins,0);
  assert.ok(a.stats.requests>=2&&b.stats.requests>=2&&a.stats.ws>=3&&b.stats.ws>=2&&a.stats.arrayBuffer>0&&b.stats.arrayBuffer>0);
  const result=await server.store.pool.query("select scores from bg_result r join bg_match m on m.id=r.match_id where m.rule->>'version'='m0-wx-fixture'");
  assert.equal(result.rowCount,1);assert.deepEqual(Object.values(result.rows[0].scores).sort(),[5,5]);
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('compiled wx-experience login branch, two synthetic codes, injected provider and real same-match sockets', {timeout:55000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'wx-experience',appId:'wx-test-only',allowIsolatedExperience:true,exchange:async code=>({openid:'isolated-provider-'+code})},rule:{version:'m0-wx-experience-sim',questionCount:5,questionMs:3500,revealMs:150,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  const none=await fetch(server.url+'/auth/test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'fixture',fixtureKey:'example'})});assert.equal(none.status,404);
  // Reserved non-routable domain is mapped to the isolated local transport, not an external endpoint.
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'wx-experience',BG_CLIENT_ENDPOINT:'https://m0.invalid',BG_CLIENT_APPID:'wx-test-only',BG_CLIENT_FIXTURE_KEY:''},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');a=device(src,'synthetic-code-a',0,server.url);b=device(src,'synthetic-code-b',70,server.url);
  a.click(150,122);b.click(150,122);
  for(let i=1;i<=5;i++){
   await until(()=>a!.lines.includes('第 '+i+' / 5 题')&&b!.lines.includes('第 '+i+' / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'experience simulation round '+i);
   a.click(100,244);b.click(100,244);
  }
  await until(()=>a!.lines.some(v=>v.includes('已结算'))&&b!.lines.some(v=>v.includes('已结算')),'two experience simulation final pages');
  assert.equal(a.stats.logins,1);assert.equal(b.stats.logins,1);
  assert.ok(a.lines.includes('我方：5')&&b.lines.includes('我方：5'));
  const result=await server.store.pool.query("select scores from bg_result r join bg_match m on m.id=r.match_id where m.rule->>'version'='m0-wx-experience-sim'");
  assert.equal(result.rowCount,1);const ids=Object.keys(result.rows[0].scores);assert.equal(ids.length,2);
  const players=await server.store.pool.query("select environment,app_id,subject from bg_player where id=any($1::text[]) order by subject",[ids]);
  assert.deepEqual(players.rows,[{environment:'wx-experience',app_id:'wx-test-only',subject:'isolated-provider-synthetic-code-a'},{environment:'wx-experience',app_id:'wx-test-only',subject:'isolated-provider-synthetic-code-b'}]);
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('slow WX bridge stops answering by authoritative close and sees prior history', {timeout:40000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-wx-clock',fixtureKey:'clock-key'},rule:{version:'m0-wx-clock',questionCount:5,questionMs:5000,revealMs:1800,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'clock-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');a=device(src,'clock-a',0,undefined,{width:390,height:844,clock:'standard-ms'});b=device(src,'clock-b',750,undefined,{width:390,height:844,clock:'wx-micros'});
  a.click(150,122);b.click(150,122);
  await until(()=>a!.lines.includes('第 1 / 5 题')&&b!.lines.includes('第 1 / 5 题'),'first round');
  const {rows}=await server.store.pool.query("select id, deadline_ms from bg_match where rule->>'version'='m0-wx-clock'");
  const deadline=Number(rows[0].deadline_ms);
  // A legitimate answer click before local cutoff encounters a new one-off outbound delay.
  // It arrives after the server cutoff; the genuine acknowledgement must be shown, not called accepted.
  await sleep(Math.max(0,deadline-400-Date.now()));assert.ok(canAnswer(a.lines));
  a.setOutgoingDelay(850);a.click(100,244);a.setOutgoingDelay(0);
  await sleep(Math.max(0,deadline+310-Date.now()));
  const m=await server.store.getMatch(rows[0].id);assert.equal(m?.phase,'reveal');
  const line=b.lines.find(x=>x.includes('剩余约'));assert.ok(!line||line==='剩余约：0秒','slow display remains positive after common close: '+line);
  const sent=b.stats.arrayBuffer;b.click(100,244);assert.equal(b.stats.arrayBuffer,sent,'no late answer sent from UI');
  await until(()=>a!.lines.includes('第 1 题：答题超时'),'genuine timeout acknowledgement on actual canvas');
  await until(()=>a!.lines.includes('第 2 / 5 题')&&b!.lines.includes('第 2 / 5 题'),'second round');
  assert.ok(b.lines.some(v=>v.includes('回看已揭晓')));
  b.click(130,572);assert.ok(b.lines.some(v=>v.includes('回看第 1 题')));assert.ok(b.lines.some(v=>v.includes('得分')));
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('native Canvas reconnect identifies only that player’s recorded B or C current choice', {timeout:45000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-choice-restore',fixtureKey:'restore-key'},rule:{version:'m0-choice-restore',questionCount:5,questionMs:10000,revealMs:1500,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'restore-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  for(const [index,opt,label] of [[1,'b','第一颗'],[2,'c','第五颗']] as const){
   a=device(src,'restore-a-'+opt);b=device(src,'restore-b-'+opt);a.click(150,122);b.click(150,122);
   await until(()=>a!.lines.includes('第 1 / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'first open');
   a.click(100,244+index*56);await until(()=>a!.lines.includes('第 1 题：答案已记录'),'accepted');
   const row=(await server.store.pool.query("select a.match_id,a.player_id,a.option_id from bg_answer a join bg_match m on m.id=a.match_id where m.rule->>'version'='m0-choice-restore' and m.phase='open' order by a.received_ms desc limit 1")).rows[0];
   assert.equal(row.option_id,opt);assert.ok(!b.lines.some(s=>s.startsWith('我的选择：')),'opponent must not see choice');
   a.drop();await until(()=>a!.stats.ws>=3&&a!.lines.includes('第 1 / 5 题')&&canAnswer(a!.lines),'restored current round');
   assert.ok(a.lines.includes('我的选择：'+label),'restored actual own option '+opt+' must be visible: '+JSON.stringify(a.lines));
   assert.ok(!b.lines.some(s=>s.startsWith('我的选择：')));
   a.click(130,620);await until(()=>b!.lines.includes('本局已中止'),'aborted after exit');a.stop();b.stop();a=undefined;b=undefined;
  }
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('native Canvas and PG retain actually revealed history after abort; unrevealed rounds stay private', {timeout:45000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-abort-history',fixtureKey:'abort-key'},rule:{version:'m0-abort-history',questionCount:5,questionMs:5000,revealMs:1800,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'abort-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  for(const duringReveal of [true,false]){
   a=device(src,'abort-a-'+duringReveal);b=device(src,'abort-b-'+duringReveal);a.click(150,122);b.click(150,122);
   await until(()=>a!.lines.includes('第 1 / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'first open');
   a.click(100,300);b.click(100,244);
   await until(()=>a!.lines.some(s=>s.startsWith('正确：'))&&b!.lines.some(s=>s.startsWith('正确：')),'first revealed');
   const row=(await server.store.pool.query("select a.match_id,a.player_id from bg_answer a join bg_match m on m.id=a.match_id where m.rule->>'version'='m0-abort-history' and m.phase in ('open','reveal') and a.option_id='b' order by a.received_ms desc limit 1")).rows[0];
   if(!duringReveal)await until(()=>a!.lines.includes('第 2 / 5 题')&&b!.lines.includes('第 2 / 5 题'),'next open');
   const before=await server.store.view(row.match_id,row.player_id);assert.equal(before?.history.length,1);
   b.click(130,620);await until(()=>a!.lines.includes('本局已中止'),'opponent left');
   const after=await server.store.view(row.match_id,row.player_id);assert.equal(after?.phase,'aborted');assert.deepEqual(after?.history,before?.history);assert.ok(!after?.reveal&&!after?.question&&!after?.result);
   assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[row.match_id])).rows[0].n,0);
   assert.ok(a.lines.includes('回看已揭晓（1）'));a.click(130,390);assert.ok(a.lines.includes('回看第 1 题'));assert.ok(a.lines.includes('我的选择：第一颗'));
   a.click(130,523);assert.ok(a.lines.includes('本局已中止'));
   a.stop();b.stop();a=undefined;b=undefined;
  }
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('A3 source clock: official wx microseconds and standard ms allow same-match answers and reconnect', {timeout:45000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-clock-unit',fixtureKey:'clock-unit-key'},rule:{version:'m0-clock-unit',questionCount:5,questionMs:12000,revealMs:500,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'clock-unit-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  a=device(src,'micro-clock',60,undefined,{width:390,height:844,clock:'wx-micros'});
  b=device(src,'standard-clock',60,undefined,{width:390,height:844,clock:'standard-ms'});
  a.clickLabel('进入匹配');b.clickLabel('进入匹配');
  await until(()=>a!.lines.includes('第 1 / 5 题')&&b!.lines.includes('第 1 / 5 题')&&canAnswer(b!.lines),'both first round and ms positive');
  await sleep(650);
  const match=(await server.store.pool.query("select id,deadline_ms from bg_match where rule->>'version'='m0-clock-unit'")).rows[0];
  const remaining=Number(match.deadline_ms)-Date.now();assert.ok(remaining>7000);
  assert.ok(canAnswer(a.lines),'microsecond clock should enable answers: '+JSON.stringify(a.lines));assert.ok(canAnswer(b.lines));
  console.log('A3_CLOCK_CONTROL normal_remaining_ms='+remaining+' wx='+a.lines.find(s=>s.includes('剩余约'))+' standard='+b.lines.find(s=>s.includes('剩余约')));
  const first=(d:ReturnType<typeof device>)=>d.lines.find(s=>s.startsWith('1. '))!;
  a.clickLabel(first(a));await until(()=>a!.lines.includes('第 1 题：答案已记录'),'native first answer accepted');
  const beforeDrop=await server.store.pool.query('select p.subject,a.option_id from bg_answer a join bg_player p on p.id=a.player_id where a.match_id=$1',[match.id]);
  assert.deepEqual(beforeDrop.rows,[{subject:'micro-clock',option_id:'a'}]);
  a.drop();await until(()=>a!.stats.ws>=3&&a!.lines.includes('第 1 / 5 题')&&a!.lines.includes('我的选择：第三颗')&&canAnswer(a!.lines),'native fresh reconnect and clock re-sync');
  b.clickLabel(first(b));
  for(let i=2;i<=5;i++){
   await until(()=>a!.lines.includes('第 '+i+' / 5 题')&&b!.lines.includes('第 '+i+' / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'both current open '+i);
   a.clickLabel(first(a));b.clickLabel(first(b));
  }
  await until(()=>a!.lines.includes('已结算')&&b!.lines.includes('已结算'),'both final');
  assert.ok(a.lines.includes('我方：5')&&b.lines.includes('我方：5'));
  const rows=await server.store.pool.query('select scores from bg_result where match_id=$1',[match.id]);
  assert.equal(rows.rowCount,1);assert.deepEqual(Object.values(rows.rows[0].scores).sort(),[5,5]);
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('A3 portrait: actual visible history and exit controls do not overlap; history returning continues game', {timeout:45000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-layout-safe',fixtureKey:'layout-key'},rule:{version:'m0-layout-safe',questionCount:5,questionMs:10000,revealMs:350,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'layout-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  const first=(d:ReturnType<typeof device>)=>d.lines.find(s=>s.startsWith('1. '))!;
  for(const size of [[360,620],[320,568]] as const){
   a=device(src,'short-'+size[1],20,undefined,{width:size[0],height:size[1],clock:'wall-ms'});
   b=device(src,'tall-'+size[1],20,undefined,{width:390,height:844,clock:'wall-ms'});
   a.clickLabel('进入匹配');b.clickLabel('进入匹配');
   await until(()=>a!.lines.includes('第 1 / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'first open');
   a.clickLabel(first(a));b.clickLabel(first(b));
   await until(()=>a!.lines.includes('第 2 / 5 题')&&b!.lines.includes('第 2 / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'second open');
   for(const d of [a,b]){
    const h=d.buttonRect('回看已揭晓（1）'),x=d.buttonRect('退出本局');
    assert.ok(h.y+h.h<x.y,'history and exit overlap: '+JSON.stringify({size:d.profile,h,x}));
    for(const r of d.rects.filter(r=>r.x>0))assert.ok(r.x>=0&&r.y>=0&&r.x+r.w<=d.profile.width+0.001&&r.y+r.h<=d.profile.height+0.001);
    // A physical tap in the gap must not trigger either control.
    d.click(h.x+h.w/2,(h.y+h.h+x.y)/2);assert.ok(d.lines.includes('第 2 / 5 题'));
    d.clickLabel('回看已揭晓（1）');assert.ok(d.lines.includes('回看第 1 题'));
    d.clickLabel('返回当前对局');assert.ok(d.lines.includes('第 2 / 5 题'));
    console.log('A3_LAYOUT_CONTROL '+JSON.stringify({size:[d.profile.width,d.profile.height],history:h,exit:x}));
   }
   const active=(await server.store.pool.query("select id,phase from bg_match where rule->>'version'='m0-layout-safe' and phase='open'")).rows[0];assert.equal(active.phase,'open');
   a.clickLabel(first(a));b.clickLabel(first(b));
   await until(()=>a!.lines.includes('第 3 / 5 题')&&b!.lines.includes('第 3 / 5 题'),'both continue game after history');
   assert.equal((await server.store.pool.query('select count(*)::int n from bg_answer where match_id=$1 and round_no=1',[active.id])).rows[0].n,2);
   a.clickLabel('回看已揭晓（2）');assert.ok(a.lines.includes('回看第 2 题'));a.clickLabel('上一道');assert.ok(a.lines.includes('回看第 1 题'));a.clickLabel('下一道');assert.ok(a.lines.includes('回看第 2 题'));a.clickLabel('返回当前对局');
   assert.ok(a.lines.includes('第 3 / 5 题'));a.clickLabel('退出本局');await until(()=>b!.lines.includes('本局已中止'),'only explicit exit triggers abort');
   const row=(await server.store.pool.query('select phase,revealed_count,(select count(*)::int from bg_result where match_id=$1) results from bg_match where id=$1',[active.id])).rows[0];
   assert.deepEqual(row,{phase:'aborted',revealed_count:2,results:0});
   a.stop();b.stop();a=undefined;b=undefined;
  }
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('A5 native short and mid-window outage recovery retains original choice and frozen match', {timeout:75000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-recovery',fixtureKey:'recovery-key'},rule:{version:'m0-recovery',questionCount:5,questionMs:16000,revealMs:350,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'recovery-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  for(const [outage,silent] of [[1000,false],[5700,false],[7000,false],[5700,true]] as const){
   a=device(src,'recovery-a-'+outage+'-'+silent,0,undefined,{width:320,height:568,clock:'wx-micros'});b=device(src,'recovery-b-'+outage+'-'+silent,0,undefined,{width:390,height:844,clock:'standard-ms'});
   a.clickLabel('进入匹配');b.clickLabel('进入匹配');
   await until(()=>a!.lines.includes('第 1 / 5 题')&&b!.lines.includes('第 1 / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'paired first round');
   a.clickLabel('2. 第一颗');await until(()=>a!.lines.includes('我的选择：第一颗'),'B option committed');
   const row=(await server.store.pool.query("select m.id,a.player_id,a.option_id,a.received_ms from bg_answer a join bg_match m on m.id=a.match_id where phase='open' and m.rule->>'version'='m0-recovery'")).rows[0];
   assert.equal(row.option_id,'b');const frozen=await server.store.getMatch(row.id);assert.ok(frozen);
   const beforeView=await server.store.view(row.id,row.player_id);assert.ok(beforeView);const beforeRequests=a.stats.requests;
   const start=Date.now();a.disconnectFor(outage,silent);
   await until(()=>a!.lines.includes('正在重连'),'disconnect UI');await sleep(outage+50);
   assert.equal((await server.store.getMatch(row.id))?.phase,'open','original seat remains open at network restoration');
   await until(()=>a!.lines.includes('第 1 / 5 题')&&a!.lines.includes('我的选择：第一颗')&&canAnswer(a!.lines),'same-round restored after '+outage+'ms silent='+silent);
   const elapsed=Date.now()-start;
   assert.ok(elapsed>=outage&&elapsed<8400,'must restore original seat before server expiry: '+elapsed);
   assert.equal(a.stats.requests,beforeRequests,'reconnect must not log in or rematch');
   assert.deepEqual(await server.store.getMatch(row.id),frozen,'same match/room/release/pack/round/deadline, without replay');
   const restored=await server.store.view(row.id,row.player_id);assert.ok(restored);assert.deepEqual({...restored,serverTime:0},{...beforeView,serverTime:0});
   assert.ok(!b.lines.some(s=>s.startsWith('我的选择：')),'opponent does not see chosen option');
   const sent=a.stats.arrayBuffer;a.clickLabel('1. 第三颗');assert.equal(a.stats.arrayBuffer,sent,'already selected cannot send again');
   assert.deepEqual((await server.store.pool.query('select player_id,option_id,received_ms from bg_answer where match_id=$1',[row.id])).rows,[{player_id:row.player_id,option_id:row.option_id,received_ms:row.received_ms}]);
   b.clickLabel('1. 第三颗');
   for(let i=2;i<=5;i++){
    await until(()=>a!.lines.includes('第 '+i+' / 5 题')&&b!.lines.includes('第 '+i+' / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'both resumed '+i);
    a.clickLabel(a.lines.find(s=>s.startsWith('1. '))!);b.clickLabel(b.lines.find(s=>s.startsWith('1. '))!);
   }
   await until(()=>a!.lines.includes('已结算')&&b!.lines.includes('已结算'),'both settled');
   assert.ok(a.lines.includes('我方：4')&&a.lines.includes('对方：5')&&b.lines.includes('我方：5')&&b.lines.includes('对方：4'));
   const final=await server.store.getMatch(row.id);assert.ok(final);assert.equal(final.phase,'finished');assert.equal(final.packId,frozen.packId);assert.deepEqual(final.pack,frozen.pack);
   const results=await server.store.pool.query('select scores from bg_result where match_id=$1',[row.id]);
   assert.equal(results.rowCount,1);assert.deepEqual(Object.values(results.rows[0].scores).sort(),[4,5]);
   const count=(await server.store.pool.query('select count(*)::int n from bg_answer where match_id=$1',[row.id])).rows[0].n;assert.equal(count,10);
   console.log('A5_RECOVERY '+JSON.stringify({outage,silent,elapsed,failedAttemptsMs:a.failedAttemptsMs,sameMatch:true,samePack:true,originalChoice:'b',answerCount:count,results:results.rowCount,scores:[4,5]}));
   a.clickLabel('返回大厅');b.clickLabel('返回大厅');a.stop();b.stop();a=undefined;b=undefined;
  }
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('A5 genuine expiry, silent transport and explicit cancellation end without rematching or settling', {timeout:55000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-terminal',fixtureKey:'terminal-key'},rule:{version:'m0-terminal',questionCount:5,questionMs:16000,revealMs:350,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'terminal-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  for(const mode of ['expiry','silent','cancel'] as const){
   a=device(src,'terminal-a-'+mode);b=device(src,'terminal-b-'+mode);
   a.clickLabel('进入匹配');b.clickLabel('进入匹配');
   await until(()=>a!.lines.includes('第 1 / 5 题')&&b!.lines.includes('第 1 / 5 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'first open '+mode);
   a.clickLabel('2. 第一颗');await until(()=>a!.lines.includes('我的选择：第一颗'),'choice before loss');
   const match=(await server.store.pool.query("select id from bg_match where phase='open' and rule->>'version'='m0-terminal'")).rows[0];
   const beforeRequests=a.stats.requests,start=Date.now();a.disconnectFor(mode==='cancel'?5700:9200,mode==='silent');
   await until(()=>a!.lines.includes('正在重连'),'recovery UI '+mode);
   if(mode==='cancel'){await sleep(600);a.clickLabel('取消 / 退出');assert.ok(a.lines.includes('进入匹配'));}
   else{await sleep(5700);assert.ok(a.lines.includes('正在重连'),'client must not discard still-held seat at 5.7s: '+JSON.stringify(a.lines));assert.equal((await server.store.getMatch(match.id))?.phase,'open');}
   const attemptsWhenCancelled=a.stats.ws;
   await until(()=>b!.lines.includes('本局已中止'),'server really expired '+mode);
   const abortMs=Date.now()-start;assert.ok(abortMs>=7700&&abortMs<10200,'actual server expiry: '+abortMs);
   if(mode!=='cancel')await until(()=>a!.lines.includes('进入匹配'),'finite failed reconnection '+mode);
   const endedMs=Date.now()-start;assert.ok(endedMs<=11500);
   const stopped=a.stats.ws;await sleep(Math.max(0,start+10200-Date.now()));assert.equal(a.stats.ws,stopped,'no attempts after terminal state');
   if(mode==='cancel')assert.equal(a.stats.ws,attemptsWhenCancelled,'explicit exit cancels pending reconnect attempts');
   assert.equal(a.stats.requests,beforeRequests,'no implicit login or rematch');
   const m=await server.store.getMatch(match.id);assert.ok(m);assert.equal(m.phase,'aborted');assert.equal(m.revealedCount,0);
   assert.ok(!a.lines.includes('已结算')&&!b.lines.includes('已结算'));
   assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[match.id])).rows[0].n,0);
   assert.equal((await server.store.pool.query('select count(*)::int n from bg_answer where match_id=$1',[match.id])).rows[0].n,1);
   console.log('A5_TERMINAL '+JSON.stringify({mode,abortMs,endedMs,attempts:a.failedAttemptsMs,match:'aborted',results:0}));
   b.clickLabel('返回大厅');a.stop();b.stop();a=undefined;b=undefined;
  }
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('A6 dropped, unacknowledged and committed-uncertain native answers reconcile against the real same-round record', {timeout:60000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-answer-receipt',fixtureKey:'receipt-key'},rule:{version:'m0-answer-receipt',questionCount:2,questionMs:6500,revealMs:350,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'receipt-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  for(const variant of ['normal','drop','drop-resume','silent','delivered-fail'] as const){
   a=device(src,'receipt-a-'+variant);b=device(src,'receipt-b-'+variant);
   a.clickLabel('进入匹配');b.clickLabel('进入匹配');
   await until(()=>a!.lines.includes('第 1 / 2 题')&&b!.lines.includes('第 1 / 2 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'paired start');
   const match=(await server.store.pool.query("select id,deadline_ms from bg_match where phase='open' and rule->>'version'='m0-answer-receipt'")).rows[0];
   const p=(await server.store.pool.query('select id from bg_player where subject=$1',['receipt-a-'+variant])).rows[0].id;
   const calls=a.answerCalls(),start=Date.now();
   if(variant!=='normal')a.failNextAnswer(variant==='drop-resume'?'drop':variant,variant==='delivered-fail');
   a.clickLabel('1. 第三颗');a.clickLabel('1. 第三颗');
   assert.equal(a.answerCalls(),calls+1,'rapid clicks must not duplicate a pending send');
   if(variant==='drop-resume'){await sleep(100);a.resume();}
   if(variant==='drop'||variant==='drop-resume'||variant==='silent'){
    b.clickLabel('1. 第三颗');
    await until(()=>a!.lines.includes('第 1 / 2 题')&&!!a!.lines.find(s=>s.includes('原选项')&&s.includes('重试'))&&a!.buttonRect('1. 第三颗').fill==='#365f9c','same-round authoritative absence allows explicit retry: '+variant);
    const view=await server.store.view(match.id,p);assert.equal(view?.phase,'open');assert.equal(view?.ownChoice,null);assert.ok(view?.participants.some(x=>x.id!==p&&x.answered));
    assert.ok(Number(match.deadline_ms)-Date.now()>3000,'must recover in time, not after cutoff');
    a.clickLabel('2. 第一颗');assert.equal(a.answerCalls(),calls+1,'ambiguous result never changes original intent');
    a.clickLabel('1. 第三颗');a.clickLabel('1. 第三颗');assert.equal(a.answerCalls(),calls+2,'single deliberate retry');
   }else{
    await until(()=>a!.lines.includes('我的选择：第三颗'),'authoritative recorded choice: '+variant);
    assert.equal((await server.store.view(match.id,p))?.ownChoice,'a');
    a.clickLabel('1. 第三颗 · 已选');assert.equal(a.answerCalls(),calls+1);
    b.clickLabel('1. 第三颗');
   }
   await until(()=>a!.lines.includes('第 2 / 2 题')&&b!.lines.includes('第 2 / 2 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'second round');
   const first=(await server.store.pool.query('select option_id,score from bg_answer where match_id=$1 and player_id=$2 and round_no=0',[match.id,p])).rows;
   assert.deepEqual(first,[{option_id:'a',score:1}]);
   a.clickLabel('1. 366天');b.clickLabel('1. 366天');
   await until(()=>a!.lines.includes('已结算')&&b!.lines.includes('已结算'),'final');
   const v=await server.store.view(match.id,p);assert.deepEqual(v?.history.map(x=>x.ownChoice),['a','a']);assert.deepEqual(Object.values(v!.result!).sort(),[2,2]);
   const count=(await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[match.id])).rows[0].n;assert.equal(count,1);
   assert.equal(a.answerCalls()-calls,variant==='drop'||variant==='drop-resume'||variant==='silent'?3:2);
   console.log('A6_RECEIPT '+JSON.stringify({variant,elapsed:Date.now()-start,answerCalls:a.answerCalls()-calls,ownHistory:v?.history.map(x=>x.ownChoice),scores:[2,2],settlements:count}));
   a.clickLabel('返回大厅');b.clickLabel('返回大厅');a.stop();b.stop();a=undefined;b=undefined;
  }
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('A6 delayed native failure after next round cannot release its pending answer or send across cutoff', {timeout:45000},async()=>{
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'m0-late-receipt',fixtureKey:'late-key'},rule:{version:'m0-late-receipt',questionCount:2,questionMs:4500,revealMs:300,correctPoints:1},seed:true});
 let a:ReturnType<typeof device>|undefined,b:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'late-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  for(const mode of ['late-fail','late-drop'] as const){
   a=device(src,'late-a-'+mode);b=device(src,'late-b-'+mode);
   a.clickLabel('进入匹配');b.clickLabel('进入匹配');
   await until(()=>a!.lines.includes('第 1 / 2 题')&&b!.lines.includes('第 1 / 2 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'open');
   const match=(await server.store.pool.query("select id,deadline_ms from bg_match where phase='open' and rule->>'version'='m0-late-receipt'")).rows[0];
   const p=(await server.store.pool.query('select id from bg_player where subject=$1',['late-a-'+mode])).rows[0].id;
   b.clickLabel('1. 第三颗');
   if(mode==='late-drop')await sleep(Math.max(0,Number(match.deadline_ms)-Date.now()-400));
   a.failNextAnswer(mode);a.clickLabel('1. 第三颗');assert.equal(a.answerCalls(),1);
   await until(()=>a!.lines.includes('第 2 / 2 题')&&b!.lines.includes('第 2 / 2 题')&&canAnswer(a!.lines)&&canAnswer(b!.lines),'new round');
   // Hold this actual current-round transport long enough for a late callback
   // from the previous round to fire while this new answer is pending.
   a.setOutgoingDelay(900);a.clickLabel('1. 366天');assert.equal(a.answerCalls(),2);await sleep(680);
   a.clickLabel('1. 366天');assert.equal(a.answerCalls(),2,'old failure must not enable repeated or stale answer');
   a.setOutgoingDelay(0);b.clickLabel('1. 366天');
   await until(()=>a!.lines.includes('已结算')&&b!.lines.includes('已结算'),'final');
   const v=await server.store.view(match.id,p);assert.deepEqual(v?.history.map(x=>x.ownChoice),[mode==='late-drop'?null:'a','a']);
   const scores=Object.values(v!.result!).sort();assert.deepEqual(scores,[mode==='late-drop'?1:2,2]);
   assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[match.id])).rows[0].n,1);assert.equal(a.answerCalls(),2);
   console.log('A6_LATE '+JSON.stringify({mode,answerCalls:a.answerCalls(),history:v?.history.map(x=>x.ownChoice),scores,settlements:1}));
   a.clickLabel('返回大厅');b.clickLabel('返回大厅');a.stop();b.stop();a=undefined;b=undefined;
  }
 }finally{a?.stop();b?.stop();await server.stop();}
});

test('MAC-CLOCK legacy simulator native milliseconds without global performance retain conservative weak-network deadline', {timeout:40000},async()=>{
 const rule={version:'mac-clock-legacy-weak',questionCount:5,questionMs:5000,revealMs:1800,correctPoints:1};
 const server=await createM0Server({connectionString:testDatabaseUrl,testScope,auth:{mode:'local-test',appId:'mac-clock-legacy',fixtureKey:'legacy-key'},rule,seed:true});
 let fast:ReturnType<typeof device>|undefined,slow:ReturnType<typeof device>|undefined;
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'legacy-key'},stdio:'pipe'});
  const src=await readFile('dist/minigame/game.js','utf8');
  fast=device(src,'clock-legacy-native',0,undefined,{width:390,height:844,clock:'wx-micros'});
  slow=device(src,'clock-legacy-devtools',750,undefined,{width:390,height:844,clock:'wx-devtools-legacy-ms'});
  fast.clickLabel('进入匹配');slow.clickLabel('进入匹配');
  await until(()=>fast!.lines.includes('第 1 / 5 题')&&slow!.lines.includes('第 1 / 5 题')&&canAnswer(fast!.lines)&&canAnswer(slow!.lines),'current round with normalized legacy clock');
  const m=(await server.store.pool.query("select id,deadline_ms from bg_match where rule->>'version'='mac-clock-legacy-weak'")).rows[0];
  const deadline=Number(m.deadline_ms);
  fast.clickLabel(fast.lines.find(x=>x.startsWith('1. '))!);
  await sleep(Math.max(0,deadline+310-Date.now()));
  assert.equal((await server.store.getMatch(m.id))?.phase,'reveal');
  const line=slow.lines.find(x=>x.includes('剩余约'));
  console.log('MAC_CLOCK_LEGACY_CLOSE',JSON.stringify({serverAfterDeadline:Date.now()-deadline,slowLine:line,round:slow.lines.find(x=>x.includes('/ 5 题'))}));
  assert.ok(!line||line==='剩余约：0秒','legacy DevTools displays a positive remaining time after authoritative close');
  const sent=slow.answerCalls();slow.click(100,244);assert.equal(slow.answerCalls(),sent,'legacy UI cannot submit after authoritative close');
  assert.equal((await server.store.pool.query('select count(*)::int n from bg_answer where match_id=$1 and round_no=0',[m.id])).rows[0].n,1);
  await until(()=>fast!.lines.includes('第 2 / 5 题')&&slow!.lines.includes('第 2 / 5 题')&&canAnswer(fast!.lines)&&canAnswer(slow!.lines),'fresh second round remains playable');
  const second=slow.lines.find(x=>x.includes('剩余约'))!;assert.ok(Number(second.match(/\d+/)![0])<=5,'next round must not inherit inflated legacy time');
  slow.clickLabel(slow.lines.find(x=>x.startsWith('1. '))!);fast.clickLabel(fast.lines.find(x=>x.startsWith('1. '))!);
  await until(()=>slow!.lines.includes('第 2 题：答案已记录'),'legacy simulator new valid answer accepted after conservative cutoff');
 }finally{fast?.stop();slow?.stop();await server.stop();}
});
