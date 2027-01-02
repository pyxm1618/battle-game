import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {M0TestScope} from '../apps/server/src/isolated-db.ts';
import {createBattleServer} from '../apps/server/src/server.ts';
import {preview,toQuestion} from '../apps/server/src/ops/content.ts';
import {bankTopicKey} from '../apps/server/src/domain/keys.ts';
import {rights} from '../apps/server/src/ops/review.ts';
import {matchMaker} from '@colyseus/core';
import {Client,type Room} from '@colyseus/sdk';
import {friendGeneration,friendOwnerBinding} from '../packages/platform/friend-owner.ts';
const scope=await M0TestScope.open();after(()=>scope.close());
const fixture='repair-fixture',secret=randomBytes(24).toString('hex'),appId='review-repair';
const manifest=JSON.stringify({version:1,assets:{music:{url:'https://audio-test.invalid/music.mp3',authorizationRef:'SYNTHETIC-NO-MEDIA'},tap:{url:'https://audio-test.invalid/tap.mp3',authorizationRef:'SYNTHETIC-NO-MEDIA'},reveal:{url:'https://audio-test.invalid/reveal.mp3',authorizationRef:'SYNTHETIC-NO-MEDIA'}}});
const local=(auth:any,extra:any={})=>createBattleServer({testScope:scope,connectionString:scope.connectionString,auth,rule:{version:'repair-long',questionCount:1,questionMs:15000,revealMs:350,correctPoints:3},seed:false,botSeed:'repair-long',ops:{staff:[{id:'repair-review',secretDigest:createHash('sha256').update(secret).digest('hex'),permissions:[...rights]}]},...extra});
const build=(mode:string,endpoint:string,app:string,raw?:string)=>{
 const env={...process.env,BG_CLIENT_VARIANT:'product',BG_CLIENT_MODE:mode,BG_CLIENT_ENDPOINT:endpoint,BG_CLIENT_APPID:app,BG_CLIENT_FIXTURE_KEY:mode==='local-test'?fixture:'',BG_AUTHORIZED_AUDIO_MANIFEST:raw??'',BG_SYNTHETIC_AD_TEST:'no'};
 execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env,stdio:'pipe'});
 return readFile('dist/minigame/game.js','utf8');
};
const pause=(n:number)=>new Promise(r=>setTimeout(r,n));
type PublishedRating={revision:number;points:number;binding:string};
// Simulated authorized platform writer. Read-back controls deliberately use
// a retained or current *actual written value*, never a fabricated HTTP ack.
function ratingCloud(){
 const published=new Map<string,PublishedRating>();let wrongAck=false;
 return {published,setWrongAck:(v:boolean)=>{wrongAck=v;},provider:{verifiedConditionalVersionWrite:true as const,publish:async(subject:string,r:PublishedRating)=>{const exact={revision:r.revision,points:r.points,binding:r.binding};if(wrongAck)return {...exact,binding:'f'.repeat(64),confirmed:true};published.set(subject,exact);return {...exact,confirmed:true};}}};
}
async function cloudDelivery(d:any,n:number,kind:string,rows:any,own:PublishedRating|Record<string,unknown>|null|'fail'|undefined){
 await d.page.evaluate(({n,kind,rows,own}:any)=>(window as any).__probe.friend(n,kind,rows,own),{n,kind,rows,own});
}

test('R5 authorization references: standard product build admits explicit manifest, otherwise quiet; invalid input rejected',async()=>{
 const mod=await import('../scripts/authorized-audio.mjs' as string);assert.deepEqual(mod.authorizedAudio(undefined,'product'),{});assert.equal(mod.authorizedAudio(manifest,'product').music,'https://audio-test.invalid/music.mp3');
 for(const v of ['{"version":1,"assets":{"music":{"url":"http://example.invalid/a.mp3","authorizationRef":"x"}}}','{"version":1,"assets":{"tap":{"url":"https://example.invalid/a.mp3"}}}','{}'])assert.throws(()=>mod.authorizedAudio(v,'product'));assert.throws(()=>mod.authorizedAudio(manifest,'m0'));
 const source=await readFile('apps/minigame/audio.cjs','utf8'),calls:[string,string][]=[],module:any={exports:{}};
 vm.runInNewContext(source,{module,wx:{getStorageSync:()=>null,setStorageSync(){},createInnerAudioContext:()=>{let src='';return {set src(v:string){src=v;},get src(){return src;},onError(){},play(){calls.push(['play',src]);},pause(){calls.push(['pause',src]);},stop(){calls.push(['stop',src]);},destroy(){calls.push(['destroy',src]);}};}}});
 const a=module.exports;a.configure(mod.authorizedAudio(manifest,'product'));a.start();a.play('tap');
 assert.equal(calls.filter(x=>x[0]==='play'&&x[1].endsWith('music.mp3')).length,1);
 a.apply({music:true,effects:false});assert.ok(calls.some(x=>x[0]==='stop'&&x[1].endsWith('tap.mp3')));const offCount=calls.length;a.play('tap');assert.equal(calls.length,offCount);assert.ok(!calls.some(x=>x[0]==='pause'&&x[1].endsWith('music.mp3')));
 a.apply({music:false,effects:true});assert.ok(calls.some(x=>x[0]==='pause'&&x[1].endsWith('music.mp3')));a.play('tap');assert.equal(calls.filter(x=>x[0]==='play'&&x[1].endsWith('tap.mp3')).length,2);
 const off=await build('wx-experience','','repair-wx');assert.ok(!off.includes('audio-test.invalid'));const configured=await build('wx-experience','','repair-wx',manifest);assert.ok(configured.includes('https://audio-test.invalid/music.mp3')&&configured.includes('https://audio-test.invalid/tap.mp3'));
});

test('OWNER native open-data compiled hash / self read needs neither WebCrypto nor TextEncoder; reset cancels reads',async()=>{
 const appId='scope-中文',environment='wx-experience',period='all',subject='own-用户-synthetic',generation=friendGeneration(environment,appId,'own-generation');
 const binding=friendOwnerBinding(environment,appId,period,generation,subject),other=friendOwnerBinding(environment,appId,period,generation,'other-用户-synthetic');
 assert.notEqual(binding,other);assert.notEqual(binding,friendOwnerBinding(environment,appId,period,friendGeneration(environment,appId,'replacement-generation'),subject));assert.notEqual(binding,friendOwnerBinding(environment,appId,'week',generation,subject));
 await build('wx-experience','',appId);
 const js=await readFile('dist/minigame/open-data/index.js','utf8');let onMessage:any,lines:string[]=[];const friends:any[]=[],self:any[]=[];
 vm.runInNewContext(js,{TextEncoder:undefined,crypto:undefined,wx:{getSharedCanvas:()=>({width:320,height:220,getContext:()=>({clearRect:()=>{lines=[];},fillRect(){},fillText:(s:string)=>lines.push(s)})}),onMessage:(f:any)=>{onMessage=f;},getFriendCloudStorage:(o:any)=>friends.push(o),getUserCloudStorage:(o:any)=>self.push(o)}});
 const receipt={type:'show-confirmed-ranking',key:'battle_rating_v1',appId,environment,period,generation,binding,points:13,revision:2},kv=(v:any)=>[{key:'battle_rating_v1',value:JSON.stringify(v)}],row=(value:any)=>({openid:subject,nickname:'本人',KVDataList:kv(value)});
 onMessage(receipt);friends[0].success({data:[row({...receipt,points:3,revision:1})]});self[0].success({KVDataList:kv(receipt)});assert.deepEqual(lines,['好友榜未同步 / 不可核验']);
 onMessage(receipt);friends[1].success({data:[row(receipt)]});self[1].success({KVDataList:kv(receipt)});assert.deepEqual(lines,['同玩好友','1. 本人  13']);
 onMessage(receipt);friends[2].success({data:[row(receipt)]});onMessage({type:'reset-ranking'});self[2].success({KVDataList:kv(receipt)});assert.deepEqual(lines,[]);
 console.log('OWNER_NATIVE_VM scoped hash matches Node with no TextEncoder or WebCrypto; old row rejected, current accepted, reset discards pending self read');
});

// Actual browser canvas and actual HTTP/WS. wx APIs are shape adapters isolated to
// this test, not a WeChat account or real audio. No remote media request is made.
async function device(browser:any,base:string,bundle:string,id:string,width=360,openDataCode?:string,start:{accept?:boolean;query?:Record<string,string>;clockProfile?:'devtools-ms'|'native-micros'}={}){
 const height=width===320?568:width===360?620:844,page=await browser.newPage({viewport:{width,height}});
 await page.goto(base+'/health');await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:0}canvas{display:block}</style>');
 const source=await readFile('dist/minigame/open-data/index.js','utf8');
 await page.evaluate(({id,width,height,base,source,od,query,clockProfile}:any)=>{
  const W:any=window,NativeWS=WebSocket,lines:any[]=[],rects:any[]=[],requests:any[]=[],audio:any[]=[],friendRequests:any[]=[],selfRequests:any[]=[],openMessages:any[]=[],friendLines:any[]=[],painted:any[]=[];
  const storage=new Map([['battle-m0-fixture-id',id]]);let click:any,onShow:any,onHide:any,cloudMessage:any,copy='',offline=false,loginCalls=0,loginId=id,modalInput='合成测试说明',networkUntil=0;const modalPrefills:string[]=[];
  const main=document.createElement('canvas'),shared=document.createElement('canvas');shared.width=width-40;shared.height=220;document.body.appendChild(main);
  const ctx=main.getContext('2d')!,fctx=shared.getContext('2d')!;
  const mainText=ctx.fillText.bind(ctx),mainRect=ctx.fillRect.bind(ctx),mainClear=ctx.clearRect.bind(ctx),mainDraw=ctx.drawImage.bind(ctx);
  ctx.fillText=(v:any,x:number,y:number,...rest:any[])=>{lines.push({v:String(v),x,y,w:ctx.measureText(String(v)).width,align:ctx.textAlign});(mainText as any)(v,x,y,...rest);};
  ctx.fillRect=(x,y,w,h)=>{rects.push({x,y,w,h,color:String(ctx.fillStyle)});mainRect(x,y,w,h);};
  ctx.clearRect=(x,y,w,h)=>{lines.length=0;rects.length=0;mainClear(x,y,w,h);};
  ctx.drawImage=(s:any,...args:any[])=>{if(s===shared)painted.push([...friendLines]);(mainDraw as any)(s,...args);};
  const friendText=fctx.fillText.bind(fctx),friendClear=fctx.clearRect.bind(fctx);
  fctx.fillText=(s,x,y)=>{friendLines.push(String(s));friendText(s,x,y);};fctx.clearRect=(x,y,w,h)=>{friendLines.length=0;friendClear(x,y,w,h);};
  const openWx={getSharedCanvas:()=>shared,onMessage:(f:any)=>{cloudMessage=f;},getFriendCloudStorage:(q:any)=>friendRequests.push(q),getUserCloudStorage:(q:any)=>selfRequests.push(q)};
  if(od)new Function('wx',source)(openWx);
  const rewrite=(url:string)=>url.startsWith('https://repair-test.invalid')?base+url.slice('https://repair-test.invalid'.length):url;
  W.wx={getWindowInfo:()=>({windowWidth:width,windowHeight:height,pixelRatio:1,safeArea:{top:44,bottom:height-26}}),getPerformance:()=>({now:()=>performance.now()*(clockProfile==='devtools-ms'?1:1000)}),...(clockProfile==='devtools-ms'?{getDeviceInfo:()=>({platform:'devtools'})}:{}),createCanvas:()=>main,
   getStorageSync:(k:string)=>storage.get(k),setStorageSync:(k:string,v:any)=>storage.set(k,v),onTouchEnd:(f:any)=>{click=f;main.addEventListener('click',e=>click({changedTouches:[{clientX:e.clientX,clientY:e.clientY}]}));},
   onShow:(f:any)=>{onShow=f;},onHide:(f:any)=>{onHide=f;},getLaunchOptionsSync:()=>({query}),login:({success}:any)=>{loginCalls++;success({code:loginId});},
   showModal:({success,content}:any)=>{modalPrefills.push(content);success({confirm:true,content:modalInput});},setClipboardData:({data,success}:any)=>{copy=data;success?.();},
   getOpenDataContext:()=>({canvas:shared,postMessage:(m:any)=>{openMessages.push(m);cloudMessage(m);}}),
   createInnerAudioContext:()=>{let src='',loop=false;return {get src(){return src;},set src(v){src=v;audio.push(['src',src]);},get loop(){return loop;},set loop(v){loop=v;},onError(){},play(){audio.push(['play',src]);},pause(){audio.push(['pause',src]);},stop(){audio.push(['stop',src]);},destroy(){audio.push(['destroy',src]);}};},
   request:(o:any)=>{const url=rewrite(o.url),p=new URL(url).pathname,c=new AbortController();requests.push({path:p,method:o.method,body:o.data});if(offline&&p==='/catalog'){setTimeout(()=>o.fail({errMsg:'isolated catalog offline'}),20);return {abort(){}};}
    assertLocal(url);void fetch(url,{method:o.method,headers:o.header,body:typeof o.data==='string'?o.data:o.data===undefined?undefined:JSON.stringify(o.data),signal:c.signal}).then(async r=>o.success({statusCode:r.status,header:Object.fromEntries(r.headers),data:await r.text()})).catch(e=>o.fail({errMsg:e.name}));return {abort:()=>c.abort()};},
   connectSocket:(o:any)=>{const url=o.url.replace('wss://repair-test.invalid',base.replace('http:','ws:'));if(!url.startsWith(base.replace('http:','ws:')))throw Error('non-local socket');if(Date.now()<networkUntil){let close=(_:any)=>{},error=(_:any)=>{};setTimeout(()=>{error({errMsg:'isolated reconnect outage'});close({code:1006,reason:'isolated outage'});},8);return {onOpen:()=>{},onMessage:()=>{},onError:(f:any)=>{error=f;},onClose:(f:any)=>{close=f;},send:()=>{},close:()=>{}};}const ws=new NativeWS(url,o.protocols??[]);ws.binaryType='arraybuffer';return {onOpen:(f:any)=>ws.addEventListener('open',()=>f({})),onMessage:(f:any)=>ws.addEventListener('message',e=>f({data:e.data})),onClose:(f:any)=>ws.addEventListener('close',e=>f({code:e.code,reason:e.reason})),onError:(f:any)=>ws.addEventListener('error',()=>f({errMsg:'isolated socket error'})),send:({data,success,fail}:any)=>{if(ws.readyState!==1)return fail?.({errMsg:'closed'});ws.send(data);success?.({});},close:({code=1000,reason=''}:any)=>ws.close(code,reason)};}
  };
  function assertLocal(url:string){if(new URL(url).origin!==base)throw Error('non-local request');}
  const deliverSelf=(n:number,own:any)=>own==='fail'?selfRequests[n].fail({}):selfRequests[n].success({KVDataList:own?[{key:'battle_rating_v1',value:JSON.stringify(own)}]:[]});
  W.__probe={lines,rects,requests,audio,friendRequests,selfRequests,openMessages,friendLines,painted,copy:()=>copy,offline:(b:boolean)=>{offline=b;},show:(q={})=>onShow?.({query:q}),hide:()=>onHide?.(),logins:()=>loginCalls,modalPrefills,input:(v:string)=>{modalInput=v;},fixture:(v:string)=>storage.set('battle-m0-fixture-id',v),switchLogin:(v:string)=>{loginId=v;},self:deliverSelf,outage:(ms:number)=>{networkUntil=Date.now()+ms;},friend:(n:number,kind:string,rows:any[]=[],own:any=undefined)=>{const before=selfRequests.length;kind==='fail'?friendRequests[n].fail({}):friendRequests[n].success({data:rows});if(own!==undefined&&selfRequests.length===before+1)deliverSelf(before,own);}};
 },{id,width,height,base,source,od:!!openDataCode,query:start.query??{},clockProfile:start.clockProfile??'native-micros'});
 await page.addScriptTag({content:bundle});
 async function label(l:string){return page.evaluate((l:string)=>{const p=(window as any).__probe;for(const item of p.lines.filter((t:any)=>t.v===l)){const r=p.rects.findLast((r:any)=>r.x>0&&item.x>=r.x&&item.x<r.x+r.w&&item.y>=r.y&&item.y<r.y+r.h);if(r)return {x:r.x+r.w/2,y:r.y+r.h/2,enabled:r.color!=='#384052'};}return null;},l);}
 async function waitEnabled(l:string){await page.waitForFunction((l:string)=>{const p=(window as any).__probe;return p.lines.some((t:any)=>t.v===l&&p.rects.some((r:any)=>r.x>0&&t.x>=r.x&&t.x<r.x+r.w&&t.y>=r.y&&t.y<r.y+r.h&&r.color!=='#384052'));},l,{timeout:12000});}
 async function click(l:string){await waitEnabled(l);const r=await label(l);assert.ok(r?.enabled,l);await page.mouse.click(r.x,r.y);}
 const lines=()=>page.evaluate(()=>((window as any).__probe.lines as any[]).map(t=>t.v));
 const waitText=(v:string)=>page.waitForFunction((v:string)=>((window as any).__probe.lines as any[]).some(t=>t.v.includes(v)),v,{timeout:20000});
 const mark=async(name:string)=>{if(process.env.BG_REPAIR_ARTIFACT_DIR)await page.screenshot({path:process.env.BG_REPAIR_ARTIFACT_DIR+'/'+name+'.png'});};
 const section=async(l:string,revealed:boolean)=>{
  await click(l);const all:string[]=[];const topInset=34,scale=Math.min(1,(height-34-26)/680),first=topInset+(revealed?334:284)*scale,last=first+(revealed?6:8)*21*scale;
  for(let i=0;i<100;i++){
   const rs=await page.evaluate(({first,last}:any)=>((window as any).__probe.lines as any[]).filter(t=>t.x===20&&t.y>=first-.01&&t.y<=last+.01),{first,last});
   for(const r of rs){assert.ok(r.x+r.w<=width-19.9,'visible text clipped at width '+width+' '+JSON.stringify(r));all.push(r.v);}
   if(!(await label('下一页'))?.enabled)break;await click('下一页');
  }return all.join('');
 };
 if(start.accept!==false)await click('了解并继续登录');
 return {page,click,waitEnabled,lines,waitText,label,mark,section};
}
async function http(base:string,path:string,token?:string,body?:unknown,status=200){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const v=await r.json();assert.equal(r.status,status,path+' '+JSON.stringify(v).slice(0,180));return v;}
const player=(base:string,id:string)=>http(base,'/auth/test',undefined,{id,fixtureKey:fixture});
const staff=(base:string)=>http(base,'/ops/login',undefined,{id:'repair-review',secret});
async function decide(base:string,t:string,kind:string,target:string,extra:any={}){
 const p={kind,target,expectedRev:1,reason:'隔离复审',evidence:'本地验证依据',clientRef:randomUUID(),...(kind.startsWith('privacy-')?{reply:'已核对'}:{}),...extra};
 const q=await http(base,'/ops/requests',t,p,201);return http(base,'/ops/requests/'+q.id+'/decisions',t,{decision:'approve',expectedRev:p.expectedRev,versionRef:p.versionRef??null,note:'隔离复审批准'});
}
if(process.env.OPS_BROWSER_MODULE)test('R1/R3/R4/R5 actual Chromium Canvas and HTTP/WS/PG with long approved question, full records, live catalog and silent adapters', {timeout:105000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const server=await local({mode:'local-test',appId,fixtureKey:fixture});
 const stem='展柜里的四件器物都有编号。'.repeat(10)+'请选出材料与其余三件不同的器物。';
 const prefix='博物馆馆藏陈列名录上摆在展厅入口处的展柜里且外形相似的那件器物编号为';
 const row={id:'repair-long-q',version:'v1',category:'museum',difficulty:'normal',stem,A:prefix+'甲',B:prefix+'乙',C:prefix+'丙',D:prefix+'丁',correct:'B',explanation:'逐项比对器物材料和登记记录，不能只看外形。'.repeat(26)+'最后核验：乙是材料不同的器物。',source:'https://example.invalid/'+('catalog/'.repeat(50))+'last-entry'};
 const base=server.url;try{
  const st=(await staff(base)).token;await http(base,'/ops/taxa',st,{kind:'topic',id:'museum',label:'博物馆'},201);await http(base,'/ops/taxa',st,{kind:'category',id:'museum',label:'博物馆类'},201);
  assert.equal(preview([row],new Set(['museum'])).valid,true);
  const draft=await http(base,'/ops/drafts',st,{topic:'museum',expectedRev:1,format:'json',data:[row]},201);await decide(base,st,'publish','museum',{expectedRev:2,versionRef:draft.id});
  const bundle=await build('local-test',base,appId,manifest);
  const devices=await Promise.all([320,360,390].map(w=>device(browser,base,bundle,'repair-'+w,w)));
  await Promise.all(devices.map(async(d,i)=>{
   await d.waitEnabled('当前专题：博物馆  ·  切换');assert.equal((await d.page.evaluate(()=>((window as any).__probe.requests as any[]).filter(x=>x.path==='/catalog'))).length,1);
   await d.click('单人对战 · 电脑');await d.waitText('第 1 / 1 题');assert.equal(await d.section('题干',false),stem);
   for(const [n,key] of [...'ABCD'].entries()){assert.equal(await d.section(String(n+1),false),(row as any)[key]);}
   await d.click('2');await d.mark('R1-'+[320,360,390][i]+'-option');await d.click('选择选项 2');await d.waitText('回看已揭晓'); // first reveal or final
   await d.waitText('返回大厅');const historyLabel=(await d.lines()).find((v:string)=>v.startsWith('回看已揭晓'));assert.ok(historyLabel);await d.click(historyLabel);
   assert.equal(await d.section('解析',true),row.explanation);assert.equal(await d.section('来源',true),row.source);await d.mark('R1-'+[320,360,390][i]+'-source');await d.click('返回当前对局');const sound=await d.page.evaluate(()=>(window as any).__probe.audio);assert.ok(sound.some((r:any)=>r[0]==='play'&&r[1].endsWith('tap.mp3'))&&sound.some((r:any)=>r[0]==='play'&&r[1].endsWith('reveal.mp3')));await d.click('返回大厅');
  }));
  const results=await server.store.pool.query("select r.match_id,m.pack,r.scores from bg_result r join bg_match m on m.id=r.match_id where m.app_id=$1",[appId]);assert.equal(results.rows.length,3);const answers=await server.store.pool.query("select a.option_id,a.score from bg_answer a join bg_player p on p.id=a.player_id where p.kind='human' and p.app_id=$1",[appId]);assert.equal(answers.rows.length,3);assert.ok(answers.rows.every(r=>r.option_id==='B'&&r.score===3));
  console.log('R1 actual 320/360/390 complete stem, all four suffixes, full paged explanation and source; three real isolated scores 3 each');
  const d0=devices[0]!;await d0.waitEnabled('当前专题：博物馆  ·  切换');await server.store.withdraw(bankTopicKey('local-test',appId,'museum'));
  const startsBefore=await d0.page.evaluate(()=>((window as any).__probe.requests as any[]).filter(q=>q.path==='/play/bot').length);await d0.click('单人对战 · 电脑');await d0.waitText('原专题已撤回');assert.equal(await d0.page.evaluate(()=>((window as any).__probe.requests as any[]).filter(q=>q.path==='/play/bot').length),startsBefore);
  await d0.click('刷新题库');await d0.waitText('暂无可用专题');assert.equal((await d0.label('单人对战 · 电脑'))?.enabled,false);
  await d0.page.evaluate(()=> (window as any).__probe.offline(true));await d0.click('刷新题库');await d0.waitText('请刷新题库');
  const maxRow={...row,id:'repair-max',stem:'查看器物\n'.repeat(47)+'哪件是乙？',A:'展签条目\n'.repeat(23)+'末尾为编号甲',B:'展签条目\n'.repeat(23)+'末尾为编号乙',C:'展签条目\n'.repeat(23)+'末尾为编号丙',D:'展签条目\n'.repeat(23)+'末尾为编号丁'};
  // 240/120 are the operation preview's real bounds. Keep adversarial hard breaks.
  maxRow.stem=maxRow.stem.slice(0,240);for(const k of ['A','B','C','D'] as const){maxRow[k]=maxRow[k].slice(0,119)+({A:'甲',B:'乙',C:'丙',D:'丁'}[k]);}
  assert.equal(maxRow.stem.length,240);assert.equal(maxRow.B.length,120);assert.equal(preview([maxRow],new Set(['museum'])).valid,true);
  await server.store.publish(bankTopicKey('local-test',appId,'new-topic'),'repair-release',[toQuestion(maxRow as any)]);await d0.page.evaluate(()=> (window as any).__probe.offline(false));await d0.click('刷新题库');await d0.waitEnabled('当前专题：new-topic  ·  切换');await d0.mark('R3-catalog-recovered');
  await d0.click('单人对战 · 电脑');await d0.waitText('第 1 / 1 题');assert.equal(await d0.section('题干',false),maxRow.stem.replaceAll('\n',''));assert.equal(await d0.section('2',false),maxRow.B.replaceAll('\n',''));await d0.mark('R1-max-last-option-page');await d0.click('选择选项 2');await d0.waitText('返回大厅');await d0.click('返回大厅');console.log('R1 additionally 240/120 hard-newline maximum rendered through pages, actual valid selection before deadline');
  // New accounts' actual scoped feedback and privacy request records across ordering.
  const d=devices[1]!,a=await player(base,'repair-360'),b=await player(base,'repair-other');const at=a.token,bt=b.token;
  const oldest=await http(base,'/me/feedback',at,{kind:'feedback',text:'第一条旧意见',clientRef:randomUUID()},201);
  for(let i=0;i<5;i++){await pause(5);await http(base,'/me/feedback',at,{kind:'feedback',text:'更新意见'+i,clientRef:randomUUID()},201);}
  await decide(base,st,'resolve',oldest.id,{reply:'刚刚收到的第五条以后回复'});await http(base,'/me/feedback/'+oldest.id,bt,undefined,404);
  await d.click('战绩 / 排行 / 设置');await d.click('反馈与处理进度');await d.click('下一页');await d.click('已处理 · 第一条旧意见');await d.waitText('刚刚收到的第五条以后回复');await d.mark('R4-feedback-old-reply');await d.click('返回反馈列表');await d.click('返回个人中心');
  const access=await http(base,'/me/privacy',at,{kind:'access',reason:'查阅',clientRef:randomUUID()},201);await decide(base,st,'privacy-complete',access.id);await pause(5);const del=await http(base,'/me/privacy',at,{kind:'delete',reason:'删除',clientRef:randomUUID()},201);await http(base,'/me/privacy/'+access.id,bt,undefined,404);
  await d.click('隐私与账号');await d.click('查阅申请 · 已完成 · 查看结果');await d.click('复制完整申请结果（本人资料）');await d.page.waitForFunction(()=>{try{return JSON.parse((window as any).__probe.copy()).profile!==undefined;}catch{return false;}});await d.waitText('已复制');assert.equal(await d.page.evaluate(()=>{const p=(window as any).__probe,t=p.lines.find((x:any)=>x.v==='已复制');return p.rects.some((r:any)=>r.x>0&&t.x>=r.x&&t.x<r.x+r.w&&t.y>=r.y&&t.y<r.y+r.h);}),false);await d.mark('R4-privacy-older-access');
  const bdel=await http(base,'/me/privacy',bt,{kind:'delete',reason:'先申请删除',clientRef:randomUUID()},201);await pause(5);const baccess=await http(base,'/me/privacy',bt,{kind:'access',reason:'后申请查阅',clientRef:randomUUID()},201);await decide(base,st,'privacy-complete',baccess.id);
  const other=await device(browser,base,bundle,'repair-other');await other.click('战绩 / 排行 / 设置');await other.click('反馈与处理进度');await other.waitText('本页没有反馈记录');await other.click('返回个人中心');await other.click('隐私与账号');await other.click('查阅申请 · 已完成 · 查看结果');await other.click('复制完整申请结果（本人资料）');await other.page.waitForFunction(()=>{try{return JSON.parse((window as any).__probe.copy()).profile!==undefined;}catch{return false;}});
  await decide(base,st,'privacy-complete',del.id);const before=await d.page.evaluate(()=>(window as any).__probe.copy());await d.click('复制完整申请结果（本人资料）');await d.waitText('记录已不可查阅');assert.equal(await d.page.evaluate(()=>(window as any).__probe.copy()),before);await http(base,'/me/privacy/'+access.id,at,undefined,401);
  // Real account preference persistence and silent createInnerAudioContext adapter.
  await other.click('返回个人中心');await other.click('音乐 / 音效设置');await other.waitText('音乐 已配置 / 音效 已配置');const log0=await other.page.evaluate(()=>(window as any).__probe.audio);
  assert.ok(log0.some((r:any)=>r[0]==='play'&&r[1].endsWith('music.mp3')));
  await other.click('操作音效：开');await other.waitEnabled('操作音效：关');let log=await other.page.evaluate(()=>(window as any).__probe.audio);assert.equal(log.filter((r:any)=>r[0]==='pause'&&r[1].endsWith('music.mp3')).length,0);
  await other.click('背景音乐：开');await other.waitEnabled('背景音乐：关');log=await other.page.evaluate(()=>(window as any).__probe.audio);assert.ok(log.some((r:any)=>r[0]==='pause'&&r[1].endsWith('music.mp3')));
  await other.click('操作音效：关');await other.waitEnabled('操作音效：开');assert.equal((await http(base,'/me/settings',bt)).music,false);assert.equal((await http(base,'/me/settings',bt)).effects,true);
  await other.mark('R5-account-settings');console.log('R3/R4/R5 actual browser custom catalog startup/revoke/empty/network recovery, oldest replied ticket, privacy orders/cross-user/deletion and independent account settings; no media fetch');
 }finally{await browser.close();await server.stop();}
});
if(process.env.OPS_BROWSER_MODULE)test('R2 actual main Canvas refresh and open domain asynchronous success/empty/failure, stale sequence and exit stop; isolated WX provider', {timeout:30000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='repair-wx',cloud=ratingCloud();const server=await local({mode:'wx-experience',appId:app,allowIsolatedExperience:true,exchange:async(code:string)=>({openid:'isolated-'+code})},{friendProvider:cloud.provider});
 const base=server.url;try{
  const bundle=await build('wx-experience','https://repair-test.invalid',app);const d=await device(browser,base,bundle,'repair-wx-user',360,'shape-adapter');
  await d.click('战绩 / 排行 / 设置');await d.click('排行榜');await d.click('好友榜（微信开放数据域）');
  const count=()=>d.page.evaluate(()=>(window as any).__probe.friendRequests.length),draws=()=>d.page.evaluate(()=>(window as any).__probe.painted.length);
  await d.page.waitForFunction(()=> (window as any).__probe.friendRequests.length===1);
  const deliver=async(n:number,kind:string,data:any[]=[])=>cloudDelivery(d,n,kind,data,cloud.published.get('isolated-repair-wx-user')!);
  const row={openid:'isolated-peer-1',nickname:'同玩甲',KVDataList:[{key:'battle_rating_v1',value:JSON.stringify({points:100,revision:3})}]};
  await deliver(0,'success',[row]);await d.page.waitForFunction(()=> (window as any).__probe.painted.at(-1)?.some((x:string)=>x.includes('同玩甲')));await d.mark('R2-friend-success');
  await d.click('重新核验同步');await d.page.waitForFunction(()=> (window as any).__probe.friendRequests.length===2);await deliver(1,'success',[]);await d.page.waitForFunction(()=> (window as any).__probe.painted.at(-1)?.includes('暂无授权同玩好友成绩'));
  await d.click('重新核验同步');await d.page.waitForFunction(()=> (window as any).__probe.friendRequests.length===3);await deliver(2,'fail');await d.page.waitForFunction(()=> (window as any).__probe.painted.at(-1)?.includes('好友榜读取失败'));await deliver(1,'success',[row]);await pause(320);assert.ok(await d.page.evaluate(()=> (window as any).__probe.painted.at(-1)?.includes('好友榜读取失败')));
  await d.click('返回排行榜');const before=await draws();await deliver(2,'success',[row]);await pause(650);assert.equal(await draws(),before);assert.equal(await count(),3);console.log('R2 actual shared canvas auto-refresh success, empty and failure; old callback ignored; leave stopped redraw; three requests total');
 }finally{await browser.close();await server.stop();}
});

if(process.env.OPS_BROWSER_MODULE)test('A2-01/02 actual Canvas first-entry choice, cold invite/share, failed or lost privacy receipts retried once with the original intent', {timeout:45000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='a2-wx-start',server=await local({mode:'wx-experience',appId:app,allowIsolatedExperience:true,exchange:async(code:string)=>({openid:'isolated-'+code})});
 const base=server.url;try{
  const bundle=await build('wx-experience','https://repair-test.invalid',app);
  const counts=async()=> (await server.store.pool.query('select (select count(*)::int from bg_player where app_id=$1) players,(select count(*)::int from bg_session where app_id=$1) sessions',[app])).rows[0];
  const controls:Record<string,string>[]=[{battleInvite:'a'.repeat(24)},{battleShare:'b'.repeat(24)}];
  const ds=await Promise.all(controls.map((query,i)=>device(browser,base,bundle,'a2-cold-'+i,i?320:360,undefined,{accept:false,query})));
  const observed=async(d:any)=>d.page.evaluate(()=>{const p=(window as any).__probe;return {logins:p.logins(),requests:p.requests.length};});
  for(const [i,d] of ds.entries()){
   await d.waitText('进入前请阅读');assert.deepEqual(await observed(d),{logins:0,requests:0});
   await d.mark('A2-01-first-entry-'+i);await d.click('暂不进入');await d.waitText('尚未登录');
   await d.page.evaluate((query:Record<string,string>)=>{const p=(window as any).__probe;p.hide();p.show(query);},controls[1-i]!);
   await pause(350);assert.deepEqual(await observed(d),{logins:0,requests:0});
   assert.ok((await d.lines()).includes('了解并继续登录'));await d.mark('A2-01-deferred-'+i);
  }
  assert.deepEqual(await counts(),{players:0,sessions:0});
  for(const d of ds){await d.click('了解并继续登录');await d.waitText('暂无可用专题');assert.equal((await observed(d)).logins,1);}
  assert.deepEqual((await counts()).players,2);assert.equal((await counts()).sessions,2);
  for(const [i,d] of ds.entries()){
   assert.ok((await d.lines()).includes('加入收到的好友邀请'));assert.ok((await d.lines()).includes('查看收到的成绩分享'));
   assert.equal(await d.page.evaluate(()=> (window as any).__probe.requests.filter((q:any)=>q.path.includes('/play/')||q.path.includes('/shares/')).length),0);
   // Explicitly view a supplied score share; the nonexistent token has no disclosure.
   await d.click('查看收到的成绩分享');await d.waitText('没有可核对的分享');await d.click('返回大厅');
   await d.click('战绩 / 排行 / 设置');await d.click('隐私与账号');await d.waitText('本页没有申请记录');
   const kind=i?'delete':'access',name=i?'删除':'查阅',initial=i?'申请删除账号数据':'申请查阅我的资料',retry='重试'+name+'申请（说明已保留）',reason='合成独立说明 '+name;
   await d.page.evaluate((v:string)=>(window as any).__probe.input(v),reason);
   let mode:'reject'|'lost'|'success'='reject';const bodies:any[]=[];
   await d.page.route('**/me/privacy',async (route:any)=>{if(route.request().method()!=='POST')return route.continue();bodies.push(route.request().postDataJSON());if(mode==='reject')return route.fulfill({status:503,contentType:'application/json',body:'{"error":"ISOLATED_TEST_FAILURE"}'});if(mode==='lost'){const actual=await route.fetch();assert.equal(actual.status(),201);return route.abort('failed');}return route.continue();});
   const count=async()=> (await server.store.pool.query('select count(*)::int n from bg_privacy_request where app_id=$1 and kind=$2',[app,kind])).rows[0].n;
   await d.click(initial);await d.waitText(name+'申请未确认');assert.equal(await count(),0);
   await d.click('刷新');await d.waitText('本页没有申请记录');await d.waitText(name+'申请未确认');await d.mark('A2-02-'+kind+'-explicit-failure');
   mode='lost';await d.click(retry);await d.waitText(name+'申请未确认');await d.page.waitForFunction(()=> (window as any).__probe.requests.filter((q:any)=>q.path==='/me/privacy'&&q.method==='POST').length===2);
   await d.click('刷新');await d.waitText(name+'申请 · 待处理');await d.waitText(name+'申请未确认');assert.equal(await count(),1);await d.mark('A2-02-'+kind+'-lost-receipt');
   mode='success';await d.click(retry);await d.waitText(name+'申请已确认');await d.waitText(name+'申请 · 待处理');
   assert.equal(await count(),1);assert.equal(bodies.length,3);assert.deepEqual(bodies,[bodies[0],bodies[0],bodies[0]]);assert.equal(bodies[0].reason,reason);
   assert.deepEqual(await d.page.evaluate(()=> (window as any).__probe.modalPrefills.slice(-3)),['',reason,reason]);
   await d.mark('A2-02-'+kind+'-confirmed');await d.page.unroute('**/me/privacy');
  }
  console.log('A2-01 two real Canvas cold invite/share: zero wx.login, HTTP or PG account/session before explicit consent, including hide/show/defer; two distinct synthetic accounts only after tap. A2-02 each type: 503=0 rows, response lost after real PG commit=1 row, refresh preserves error, exact reason/ref retry=1 row and read-back confirmed.');
 }finally{await browser.close();await server.stop();}
});
if(process.env.OPS_BROWSER_MODULE)test('A2-04 actual shared Canvas version high-water within open domain; invalid and unavailable data are not empty', {timeout:35000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='a2-wx-friend',cloud=ratingCloud(),server=await local({mode:'wx-experience',appId:app,allowIsolatedExperience:true,exchange:async(code:string)=>({openid:'isolated-'+code})},{friendProvider:cloud.provider});
 try{
  const d=await device(browser,server.url,await build('wx-experience','https://repair-test.invalid',app),'a2-rank',360,'shape-adapter');
  await d.click('战绩 / 排行 / 设置');await d.click('排行榜');await d.click('好友榜（微信开放数据域）');
  const row=(revision:any,points:number)=>({openid:'one-friend-in-open-domain-only',nickname:'同玩甲',KVDataList:[{key:'battle_rating_v1',value:JSON.stringify({points,revision})}]});
  const deliver=async(n:number,rows:any,expected:string)=>{
   if(n>0)await d.click('重新核验同步');await d.page.waitForFunction((n:number)=>(window as any).__probe.friendRequests.length===n+1,n);
   await cloudDelivery(d,n,'success',rows,cloud.published.get('isolated-a2-rank')!);
   await d.page.waitForFunction((v:string)=>(window as any).__probe.painted.at(-1)?.some((x:string)=>x.includes(v)),expected);
   await d.mark('A2-04-'+n);
  };
  const unknown='好友榜未同步 / 不可核验';
  await deliver(0,[row(8,40)],'同玩甲  40');
  await deliver(1,[row(7,30)],unknown);await deliver(2,[row(8,41)],unknown);
  await deliver(3,[row('invalid',40)],unknown);await deliver(4,[{openid:'missing',nickname:'未知',KVDataList:[]}],unknown);
  await deliver(5,null,unknown);await deliver(6,[],'暂无授权同玩好友成绩');
  await deliver(7,[row(7,30)],unknown); // empty and failures must not clear high-water
  await deliver(8,[row(9,20)],'同玩甲  20'); // valid new revision may reduce points
  await deliver(9,[row(9,20)],'同玩甲  20'); // exact repeat is consistent
  await d.click('返回排行榜');const draws=await d.page.evaluate(()=> (window as any).__probe.painted.length);
  await d.page.evaluate((rows:any)=>(window as any).__probe.friend(9,'success',rows),[row(10,100)]);await pause(450);
  assert.equal(await d.page.evaluate(()=> (window as any).__probe.painted.length),draws);
  assert.equal(await d.page.evaluate(()=>JSON.stringify((window as any).__probe.requests).includes('one-friend-in-open-domain-only')),false);
  console.log('A2-04 actual open-domain and main Canvas rev8/40, stale7/30, same-revision conflict, invalid version, missing key, malformed response, true empty, stale after empty, higher rev9/20 and same-repeat, stale after leaving; no relationship identity in HTTP requests.');
 }finally{await browser.close();await server.stop();}
});

if(process.env.OPS_BROWSER_MODULE)test('A3-01/02 complete native Canvas old invitation replacement, transient retry, opponent leave and actual reconnect/expiry after settlement', {timeout:65000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='a3-invite-rematch',server=await local({mode:'local-test',appId:app,fixtureKey:fixture},{seed:true,rule:{version:'a3-one',questionCount:1,questionMs:1300,revealMs:100,correctPoints:3},inviteTtlMs:45000});
 const base=server.url;
 try{
  const bundle=await build('local-test',base,app);
  const host=await device(browser,base,bundle,'a3-host'),peer=await device(browser,base,bundle,'a3-peer',360,undefined,{accept:false});
  const create=async(d:any)=>{await d.click('创建好友房');await d.click('复制邀请码');const t=await d.page.evaluate(()=>(window as any).__probe.copy());assert.equal(t.length,24);return t;};
  const enter=async(d:any,t:string)=>{await d.page.evaluate((v:string)=>(window as any).__probe.input(v),t);await d.click('输入好友邀请码');await d.waitEnabled('我准备好了');};
  const finish=async(a:any,b:any)=>{await a.click('我准备好了');await b.click('我准备好了');await Promise.all([a.waitEnabled('再来一局'),b.waitEnabled('再来一局')]);};
  const settled=async()=> (await server.store.pool.query("select m.id,m.room_id,m.participants,r.scores from bg_match m join bg_result r on r.match_id=m.id where m.app_id=$1 order by m.opened_ms desc,id desc",[app])).rows;
  const old=await create(host);await host.click('取消 / 退出');const fresh=await create(host);assert.notEqual(old,fresh);
  await peer.page.evaluate((v:string)=>(window as any).__probe.show({battleInvite:v}),old);await peer.click('了解并继续登录');
  await peer.click('加入收到的好友邀请');await peer.waitText('好友邀请已过期');assert.equal(await peer.label('加入收到的好友邀请'),null);assert.equal((await peer.label('输入好友邀请码'))?.enabled,true);await peer.mark('A3-01-expired-cleared');
  let offline=true;await peer.page.route('**/play/friend/join',async(route:any)=>{if(offline)return route.fulfill({status:503,contentType:'application/json',body:'{"error":"ISOLATED_NETWORK_FAILURE"}'});return route.continue();});
  await peer.page.evaluate((v:string)=>(window as any).__probe.input(v),fresh);await peer.click('输入好友邀请码');await peer.waitText('登录或联机失败');
  assert.equal((await peer.label('加入收到的好友邀请'))?.enabled,true);assert.equal((await peer.label('输入好友邀请码'))?.enabled,true);await peer.mark('A3-01-transient-both-choices');
  offline=false;await peer.click('加入收到的好友邀请');await peer.waitEnabled('我准备好了');await peer.page.unroute('**/play/friend/join');
  const requests=await peer.page.evaluate(()=> (window as any).__probe.requests.filter((r:any)=>r.path==='/play/friend/join').map((r:any)=>JSON.parse(r.body).invite));assert.deepEqual(requests,[old,fresh,fresh]);
  await finish(host,peer);const prior=(await settled())[0]!;assert.ok(prior);
  const scoreText=(await host.lines()).find((x:string)=>/^\d+  :  \d+$/.test(x));assert.ok(scoreText);
  await host.click('再来一局');await host.waitEnabled('等待对方确认 · 取消');await peer.click('返回大厅');
  await host.waitText('对手已退出 · 再战不可用');assert.equal((await host.label('对手已退出 · 再战不可用'))?.enabled,false);
  await create(peer);await host.mark('A3-02-explicit-peer-left');assert.equal((await settled()).length,1);assert.ok((await host.lines()).includes(scoreText!));assert.deepEqual((await settled())[0]!.scores,prior.scores);
  const disabled=await host.label('对手已退出 · 再战不可用');await host.page.mouse.click(disabled!.x,disabled!.y);await pause(200);assert.equal((await settled()).length,1);assert.equal((await host.label('对手已退出 · 再战不可用'))?.enabled,false);
  await host.click('返回大厅');await peer.click('取消 / 退出');
  // Use the real server transport to disconnect one seat, rather than synthesize a game view.
  // The healthy seat retains the authoritative settlement; during the outage only reconnections fail.
  async function disconnectGuest(guest:any,subject:string,ms:number,match:any){
   const id=(await server.store.pool.query('select id from bg_player where app_id=$1 and subject=$2',[app,subject])).rows[0].id;
   const r:any=matchMaker.getLocalRoomById(match.room_id);const c=r.clients.find((c:any)=>r.users.get(c.sessionId)?.playerId===id);assert.ok(c?.ref?.terminate);
   await guest.page.evaluate((ms:number)=>(window as any).__probe.outage(ms),ms);c.ref.terminate();
  }
  const h2=await device(browser,base,bundle,'a3-recover-host'),g2=await device(browser,base,bundle,'a3-recover-guest');
  await enter(g2,await create(h2));await finish(h2,g2);const before=(await settled())[0]!;
  await h2.click('再来一局');await h2.waitEnabled('等待对方确认 · 取消');await disconnectGuest(g2,'a3-recover-guest',1800,before);
  await h2.waitText('对手正在重连');await h2.waitEnabled('等待对方确认 · 取消');await h2.mark('A3-02-peer-reconnecting');
  await g2.waitEnabled('再来一局');await h2.page.waitForFunction(()=>!(window as any).__probe.lines.some((x:any)=>x.v.includes('对手正在重连')));
  assert.equal((await settled()).length,2);await g2.click('再来一局');
  await Promise.all([h2.waitText('第 1 / 1 题'),g2.waitText('第 1 / 1 题')]);assert.equal((await server.store.pool.query("select count(*)::int n from bg_match where app_id=$1",[app])).rows[0].n,3);await Promise.all([h2.waitEnabled('再来一局'),g2.waitEnabled('再来一局')]);await h2.mark('A3-02-recovered-rematch');const afterRecovery=await settled();assert.equal(afterRecovery.length,3);assert.deepEqual(afterRecovery.find((r:any)=>r.id===before.id)?.scores,before.scores);assert.deepEqual(afterRecovery.find((r:any)=>r.id===prior.id)?.scores,prior.scores);
  await h2.click('返回大厅');await g2.click('返回大厅');
  const h3=await device(browser,base,bundle,'a3-expire-host'),g3=await device(browser,base,bundle,'a3-expire-guest');
  await enter(g3,await create(h3));await finish(h3,g3);const last=(await settled())[0]!,counts=(await settled()).length;
  await h3.click('再来一局');await h3.waitEnabled('等待对方确认 · 取消');const began=Date.now();await disconnectGuest(g3,'a3-expire-guest',13000,last);await h3.waitText('对手正在重连');
  await pause(250);assert.equal((await h3.label('等待对方确认 · 取消'))?.enabled,true);
  await h3.waitText('对手已退出 · 再战不可用');assert.ok(Date.now()-began>=7600,'not closed within recoverable seat grace');assert.equal((await h3.label('对手已退出 · 再战不可用'))?.enabled,false);await h3.mark('A3-02-grace-expired');
  const finalResults=await settled();assert.equal(finalResults.length,counts);assert.deepEqual(finalResults[0]!.scores,last.scores);for(const former of afterRecovery)assert.deepEqual(finalResults.find((r:any)=>r.id===former.id)?.scores,former.scores);
  console.log('A3-01 exact HTTP old code once expired; manual new code retry same after transient 503 joins correct actual friend room. A3-02 explicit peer leave/new room immediately disables rematch, actual short transport drop preserves seat/confirmation and normal double-confirm opens one new match, real >8s expiry disables and preserves old result. All four original settled records unchanged in place; only normal double-confirm creates another.');
 }finally{await browser.close();await server.stop();}
});
if(process.env.OPS_BROWSER_MODULE)test('A3-03 actual successful public score token survives transient error and leaving during slow read; own center never displaced', {timeout:35000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='a3-score-share',server=await local({mode:'local-test',appId:app,fixtureKey:fixture},{seed:true,rule:{version:'a3-share',questionCount:1,questionMs:1000,revealMs:100,correctPoints:3}});
 try{
  const base=server.url,bundle=await build('local-test',base,app),author=await device(browser,base,bundle,'a3-score-author');
  await author.click('单人对战 · 电脑');await author.waitEnabled('分享本局成绩');await author.click('分享本局成绩');await author.waitText('当前不支持微信分享');
  const origin=(await server.store.pool.query('select token,summary from bg_public_share where app_id=$1',[app])).rows[0]!,token=origin.token,score=origin.summary.mine+' : '+origin.summary.opponent;
  assert.ok(token);assert.equal((await http(base,'/shares/'+token)).summary.mine,origin.summary.mine);
  const d=await device(browser,base,bundle,'a3-score-reader',320,undefined,{query:{battleShare:token}});
  const labels=[await d.label('战绩 / 排行 / 设置'),await d.label('查看收到的成绩分享')];assert.ok(labels[0]?.enabled&&labels[1]?.enabled&&labels[0].x<labels[1].x);
  let fail=true,n=0;await d.page.route('**/shares/*',async(route:any)=>{n++;assert.equal(new URL(route.request().url()).pathname,'/shares/'+token);if(fail){await pause(180);return route.abort('failed');}return route.continue();});
  assert.equal((await d.label('战绩 / 排行 / 设置'))?.enabled,true);await d.click('查看收到的成绩分享');await d.waitText('正在读取成绩分享');assert.equal((await d.lines()).some((x:string)=>x.includes('过期')||x.includes('失效')),false);
  await d.waitText('成绩暂未读取成功');await d.mark('A3-03-retryable-error');assert.equal((await d.label('重试读取分享'))?.enabled,true);fail=false;await d.click('重试读取分享');await d.waitText(score);assert.equal(n,2);await d.mark('A3-03-retry-success');
  await d.click('返回大厅');await d.waitEnabled('战绩 / 排行 / 设置');assert.equal(await d.label('查看收到的成绩分享'),null);
  const slow=await device(browser,base,bundle,'a3-score-slow',360,undefined,{query:{battleShare:token}});
  let start!:()=>void,release!:()=>void;const entered=new Promise<void>(r=>{start=r;}),gate=new Promise<void>(r=>{release=r;});let hold=true;
  await slow.page.route('**/shares/*',async(route:any)=>{if(hold){start();await gate;}return route.continue();});
  await slow.click('查看收到的成绩分享');await entered;await slow.waitText('正在读取成绩分享');await slow.mark('A3-03-slow-loading');await slow.click('返回大厅');
  await slow.waitEnabled('战绩 / 排行 / 设置');await slow.waitEnabled('查看收到的成绩分享');await slow.mark('A3-03-return-centre-and-share');
  await slow.click('战绩 / 排行 / 设置');await slow.waitEnabled('历史战绩');hold=false;release();await pause(350);assert.equal((await slow.label('历史战绩'))?.enabled,true);assert.equal((await slow.lines()).includes(score),false);
  await slow.click('返回大厅');await slow.waitEnabled('查看收到的成绩分享');await slow.click('查看收到的成绩分享');await slow.waitText(score);await slow.mark('A3-03-inapp-return-retry');await slow.click('返回大厅');await slow.waitEnabled('战绩 / 排行 / 设置');assert.equal(await slow.label('查看收到的成绩分享'),null);
  const invalid='z'.repeat(24);assert.notEqual(invalid,token);await slow.page.evaluate((v:string)=>(window as any).__probe.show({battleShare:v}),invalid);await slow.click('查看收到的成绩分享');await slow.waitText('已失效或不可查看');assert.equal(await slow.label('重试读取分享'),null);await slow.mark('A3-03-authoritative-missing');await slow.click('返回大厅');await slow.waitEnabled('战绩 / 排行 / 设置');assert.equal(await slow.label('查看收到的成绩分享'),null);
  assert.deepEqual((await http(base,'/shares/'+token)).summary,origin.summary);console.log('A3-03 actual settled share HTTP token: transport abort → explicit retry exact same score; held HTTP response → back → own center and pending link independently accessible; late response cannot override center, in-app return retry exact score; real missing 404 distinguished, valid token unchanged.');
 }finally{await browser.close();await server.stop();}
});

if(process.env.OPS_BROWSER_MODULE)test('A4-01 actual Canvas and operator tickets: per player/match/round pending correction survives A→B→A, other match and legitimate new duplicate text', {timeout:55000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='a4-correction-target',server=await local({mode:'local-test',appId:app,fixtureKey:fixture},{seed:true,rule:{version:'a4-two',questionCount:2,questionMs:4000,revealMs:120,correctPoints:7}});
 try{
  const base=server.url,st=(await staff(base)).token,d=await device(browser,base,await build('local-test',base,app),'a4-corrector',320);
  async function play(correct:boolean){
   await d.click('单人对战 · 电脑');await d.waitText('第 1 / 2 题');
   const row=(await server.store.pool.query('select id from bg_match where app_id=$1 order by opened_ms desc limit 1',[app])).rows[0],m=await server.store.getMatch(row.id);assert.ok(m);
   for(let n=0;n<2;n++){await d.waitText('第 '+(n+1)+' / 2 题');const q=m.pack[n]!,index=q.options.findIndex(o=>correct?o.id===q.correctOptionId:o.id!==q.correctOptionId);await d.click((index+1)+'. '+q.options[index]!.text);}
   await d.waitEnabled('再来一局');return m.id;
  }
  const first=await play(true);await d.click('返回大厅');const second=await play(false);await d.click('返回大厅');assert.notEqual(first,second);
  const playerToken=(await player(base,'a4-corrector')).token,hist=await http(base,'/me/matches',playerToken);assert.equal(hist.entries.find((r:any)=>r.id===first).mine,14);assert.equal(hist.entries.find((r:any)=>r.id===second).mine,0);
  const go=async(score:number)=>{await d.click('战绩 / 排行 / 设置');await d.click('历史战绩');await d.waitText('电脑练习');const label=(await d.lines()).find((x:string)=>x.startsWith('电脑练习')&&x.includes(' '+score+':'));assert.ok(label);await d.click(label!);await d.click('回看已揭晓（2）');await d.click('上一道');await d.waitText('回看第 1 题');};
  const back=async()=>{await d.click('返回当前对局');await d.click('返回大厅');await d.waitEnabled('战绩 / 排行 / 设置');};
  const A='第一题图例标注需核对',B='第二题选项需要区分';
  const input=async(value:string)=>d.page.evaluate((v:string)=>(window as any).__probe.input(v),value);
  const prefill=()=>d.page.evaluate(()=> (window as any).__probe.modalPrefills.at(-1));
  const tickets=()=>http(base,'/ops/tickets',st);
  let lose=true;const posted:any[]=[];
  await d.page.route('**/me/feedback',async(route:any)=>{if(route.request().method()!=='POST')return route.continue();posted.push(route.request().postDataJSON());if(lose){lose=false;const real=await route.fetch();assert.equal(real.status(),201);return route.abort('failed');}return route.continue();});
  await go(14);await input(A);await d.click('反馈本题错误');await d.waitText('提交未确认');assert.equal(await prefill(),'');assert.equal((await tickets()).length,1);await d.mark('A4-01-first-question-lost-receipt');
  await d.click('下一道');await d.waitText('回看第 2 题');assert.equal((await d.lines()).some((x:string)=>x.includes('提交未确认')),false);await input(B);await d.click('反馈本题错误');await d.waitText('反馈已提交');assert.equal(await prefill(),'');await d.mark('A4-01-second-question-independent');
  await d.click('上一道');await d.waitText('回看第 1 题');await d.waitText('提交未确认');await input(A);await d.click('反馈本题错误');await d.waitText('反馈已提交');assert.equal(await prefill(),A);
  let rows=await tickets();assert.equal(rows.length,2);assert.equal(rows.filter((x:any)=>x.match_id===first&&x.round_no===0&&x.text===A).length,1);assert.equal(rows.filter((x:any)=>x.match_id===first&&x.round_no===1&&x.text===B).length,1);
  assert.deepEqual(posted[0],posted[2]);assert.notEqual(posted[0].clientRef,posted[1].clientRef);await d.mark('A4-01-first-question-confirmed');
  // Same target, new submission after confirmed success is legal; then hold
  // its receipt and visit a different actual match with the same round.
  lose=true;await input(A);await d.click('反馈本题错误');await d.waitText('提交未确认');assert.equal(await prefill(),'');assert.notEqual(posted[3].clientRef,posted[0].clientRef);
  await back();await go(0);assert.equal((await d.lines()).some((x:string)=>x.includes('提交未确认')),false);await input(A);await d.click('反馈本题错误');await d.waitText('反馈已提交');assert.equal(await prefill(),'');assert.notEqual(posted[4].clientRef,posted[3].clientRef);await d.mark('A4-01-other-match-independent');
  await back();await go(14);await d.waitText('提交未确认');await input(A);await d.click('反馈本题错误');await d.waitText('反馈已提交');assert.equal(await prefill(),A);assert.deepEqual(posted[5],posted[3]);
  rows=await tickets();assert.equal(rows.length,4);assert.equal(rows.filter((x:any)=>x.match_id===first&&x.round_no===0&&x.text===A).length,2);assert.equal(rows.filter((x:any)=>x.match_id===first&&x.round_no===1&&x.text===B).length,1);assert.equal(rows.filter((x:any)=>x.match_id===second&&x.round_no===0&&x.text===A).length,1);
  const actual=(await server.store.pool.query("select client_ref,match_id,round_no,text from bg_ops_ticket where app_id=$1",[app])).rows;assert.equal(actual.length,4);assert.equal(new Set(actual.map((x:any)=>x.client_ref)).size,4);
  await d.mark('A4-01-other-match-return-original-intent');console.log('A4-01 actual operator and PG: A→B→A has exactly two correct tickets; two distinct match/round targets preserve independent prefill; consciously new same-text submission after confirmation gets new ref; cross-match pending re-entry reuses original ref; six HTTP attempts four legitimate tickets.');
 }finally{await browser.close();await server.stop();}
});
if(process.env.OPS_BROWSER_MODULE)test('A4-01 same runtime and account changes: feedback intents scoped to verified player, no global text deduplication, retry same operation once', {timeout:35000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='a4-feedback-owner',server=await local({mode:'local-test',appId:app,fixtureKey:fixture},{seed:true});
 try{
  const base=server.url,st=(await staff(base)).token,d=await device(browser,base,await build('local-test',base,app),'a4-owner-one');
  const go=async()=>{await d.click('战绩 / 排行 / 设置');await d.click('反馈与处理进度');await d.waitEnabled('提交意见');};
  const switchPlayer=async(id:string)=>{await d.click('返回个人中心');await d.click('返回大厅');await d.click('个人资料');await d.waitEnabled('退出登录');await d.click('退出登录');await d.waitText('已退出登录');await d.page.evaluate((v:string)=>(window as any).__probe.fixture(v),id);await d.click('个人资料');await d.waitEnabled('保存资料');await d.click('返回大厅');await go();};
  const value='独立意见同样文字',input=()=>d.page.evaluate((v:string)=>(window as any).__probe.input(v),value),prefill=()=>d.page.evaluate(()=> (window as any).__probe.modalPrefills.at(-1));
  let lose=true;const posts:any[]=[];
  await d.page.route('**/me/feedback',async(route:any)=>{if(route.request().method()!=='POST')return route.continue();posts.push(route.request().postDataJSON());if(lose){lose=false;const actual=await route.fetch();assert.equal(actual.status(),201);return route.abort('failed');}return route.continue();});
  await go();await input();await d.click('提交意见');await d.waitText('提交未确认');assert.equal(await prefill(),'');
  await switchPlayer('a4-owner-two');assert.equal((await d.lines()).some((s:string)=>s.includes('提交未确认')),false);await input();await d.click('提交意见');await d.waitText('反馈已提交');assert.equal(await prefill(),'');assert.notEqual(posts[0].clientRef,posts[1].clientRef);await d.mark('A4-01-other-account-no-prefill');
  await switchPlayer('a4-owner-one');await d.waitText('提交未确认');await input();await d.click('提交意见');await d.waitText('反馈已提交');assert.equal(await prefill(),value);assert.deepEqual(posts[0],posts[2]);
  const rows=await http(base,'/ops/tickets',st);assert.equal(rows.length,2);
  const db=(await server.store.pool.query("select p.subject,t.client_ref,t.text from bg_ops_ticket t join bg_player p on p.id=t.player_id where t.app_id=$1 order by p.subject",[app])).rows;
  assert.deepEqual(db.map(x=>x.subject),['a4-owner-one','a4-owner-two']);assert.deepEqual(db.map(x=>x.text),[value,value]);assert.equal(db[0].client_ref,posts[0].clientRef);assert.equal(db[1].client_ref,posts[1].clientRef);await d.mark('A4-01-original-account-confirmed');
  console.log('A4-01 account switch in same actual Canvas runtime: verified other account no draft/notice, identical legal text distinct ref; original account returns with exact draft/ref; 3 attempts, 2 actual owner-scoped operator tickets.');
 }finally{await browser.close();await server.stop();}
});

if(process.env.OPS_BROWSER_MODULE)test('A5-01 / OWNER friend Canvas competition rank and current-owner read-after-write, scope and privacy with actual HTTP/PG', {timeout:90000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='a5-rank-ties',cloud=ratingCloud(),published=cloud.published;
 const server=await local({mode:'wx-experience',appId:app,allowIsolatedExperience:true,exchange:async(code:string)=>({openid:'isolated-'+code})},{seed:true,rule:{version:'a5-two',questionCount:2,questionMs:5000,revealMs:100,correctPoints:3},friendProvider:cloud.provider});
 const rooms:Room[]=[];
 try{
  const base=server.url,ids=['a5-aa','a5-bb','a5-cc'],names=['甲','乙','丙'];
  const ps=await Promise.all(ids.map(code=>http(base,'/auth/wechat',undefined,{code})));
  const wait=async(fn:()=>any)=>{const until=Date.now()+8000;while(Date.now()<until){const v=fn();if(v)return v;await pause(20);}throw Error('A5 rank match view timeout');};
  async function attach(player:any,seat:any){const sdk=new Client(base);sdk.auth.token=player.token;const room=await sdk.consumeSeatReservation(seat);rooms.push(room);const views:any[]=[];room.onMessage('view',v=>views.push(v));room.onMessage('answerAck',()=>{});room.send('view');return {room,views};}
  async function game(ai:number,bi:number,win:'tie'|'a'|'b'){
   const a=ps[ai]!,b=ps[bi]!,made=await http(base,'/play/friend/create',a.token,{topic:'spring',intentId:randomUUID()});
   const first=await attach(a,made.seat),joined=await http(base,'/play/friend/join',b.token,{invite:made.invite,intentId:randomUUID()}),second=await attach(b,joined.seat);
   try{
    first.room.send('ready',{ready:true});second.room.send('ready',{ready:true});
    let matchId='';
    for(let n=0;n<2;n++){
     const [x,y]=await Promise.all([first,second].map(p=>wait(()=>p.views.find(v=>v.phase==='open'&&v.roundNo===n))));
     assert.equal(x.matchId,y.matchId);assert.deepEqual(x.question,y.question);assert.ok(!x.reveal&&!y.reveal);matchId=x.matchId;
     const m=await server.store.getMatch(matchId),q=m!.pack[n]!,wrong=q.options.find(o=>o.id!==q.correctOptionId)!.id;
     first.room.send('answer',{matchId,roundNo:n,optionId:win==='b'?wrong:q.correctOptionId});
     second.room.send('answer',{matchId,roundNo:n,optionId:win==='a'?wrong:q.correctOptionId});
    }
    const [x,y]=await Promise.all([first,second].map(p=>wait(()=>p.views.find(v=>v.phase==='finished'))));
    assert.deepEqual(x.result,y.result);assert.deepEqual([x.result[a.playerId],x.result[b.playerId]],win==='tie'?[6,6]:win==='a'?[6,0]:[0,6]);
    assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=$1',[matchId])).rows[0].n,1);
   }finally{await first.room.leave();await second.room.leave();}
  }
  const row=(openid:string,nickname:string,points:number,revision:number,binding?:string)=>({openid,nickname,KVDataList:[{key:'battle_rating_v1',value:JSON.stringify({points,revision,...(binding?{binding}:{})})}]});
  async function sync(indexes:number[],expected:number[][]){
   const ranked=await Promise.all(indexes.map(i=>http(base,'/rankings?period=all',ps[i]!.token)));
   assert.deepEqual(ranked.map(v=>[v.self.rank,v.self.points]),expected);
   for(const i of indexes){const a=await http(base,'/me/friends/sync',ps[i]!.token,{});assert.equal(a.state,'synced');}
   return indexes.map((i,j)=>{const k='isolated-'+ids[i]!,r=published.get(k)!;assert.equal(r.points,expected[j]![1]);return row(k,names[i]!,r.points,r.revision,r.binding);});
  }
  await game(0,1,'tie');const tie=await sync([0,1],[[1,3],[1,3]]);
  const bundle=await build('wx-experience','https://repair-test.invalid',app);
  assert.ok((await readFile('dist/minigame/open-data/index.js','utf8')).includes('battle-rating-owner-v1'));assert.ok((await readFile('dist/minigame/THIRD_PARTY_NOTICES.txt','utf8')).includes('@noble/hashes 2.5.1 (MIT)'));
  const d=await device(browser,base,bundle,ids[0]!,360,'shape-adapter');
  await d.click('战绩 / 排行 / 设置');await d.click('排行榜');await d.click('好友榜（微信开放数据域）');
  let n=0;
  async function deliver(rows:any[],expected:string[],mark:string,own:PublishedRating|Record<string,unknown>|null|'fail'|undefined=published.get('isolated-'+ids[0]!)!){
   if(n)await d.click('重新核验同步');await d.page.waitForFunction((n:number)=>(window as any).__probe.friendRequests.length===n+1,n);
   const before=await d.page.evaluate(()=> (window as any).__probe.painted.length);
   await cloudDelivery(d,n,'success',rows,own);
   const actual=await d.page.evaluate(()=> (window as any).__probe.friendLines);
   const ranks=actual.filter((s:string)=>/^\d+\./.test(s)),status=actual[0];assert.deepEqual(ranks,expected);
   assert.ok(status==='同玩好友'||status==='好友榜未同步 / 不可核验'||status==='暂无授权同玩好友成绩');
   await d.page.waitForFunction(({expected,before,status}:any)=>{const p=(window as any).__probe;if(p.painted.length<=before)return false;return p.painted.at(-1)?.[0]===status&&JSON.stringify(p.painted.at(-1)?.filter((s:string)=>/^\d+\./.test(s)))===JSON.stringify(expected);},{expected,before,status});
   await d.mark(mark);n++;
  }
  await deliver(tie,['1. 甲  3','1. 乙  3'],'A5-01-real-tie-forward');
  await deliver([...tie].reverse(),['1. 甲  3','1. 乙  3'],'A5-01-real-tie-reverse');
  const priorReceipt=await http(base,'/me/friends/sync',ps[0]!.token,{});
  const staleOwn={...published.get('isolated-'+ids[0]!)!};
  await game(0,2,'a');await game(1,2,'a');
  const mixed=await sync([0,1,2],[[1,13],[1,13],[3,2]]);
  // Exact independent red counterexample: provider's next real write is 13/2;
  // read returns previous whole list 3/1, even if own cloud read is current.
  const own2=published.get('isolated-'+ids[0]!)!,other2=published.get('isolated-'+ids[1]!)!;
  assert.deepEqual([staleOwn.points,staleOwn.revision,own2.points,own2.revision],[3,1,13,2]);assert.notEqual(own2.binding,other2.binding);
  await deliver(tie,[],'OWNER-stale-old-list',own2);
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验')));
  await deliver(mixed,[],'OWNER-stale-own-read',staleOwn);
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验')));
  await deliver([row('isolated-'+ids[0]!,'甲',14,2,own2.binding),mixed[1],mixed[2]],[],'OWNER-conflicting-same-revision',own2);
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验')));
  await deliver(mixed,[],'OWNER-own-read-higher-unconfirmed',{...own2,revision:3,points:14});
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验')));
  await deliver(mixed,[],'OWNER-wrong-account-same-score',other2);
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验')));
  await deliver(mixed,[],'OWNER-unbound-legacy-read',{points:13,revision:2});
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验')));
  await deliver([],[],'OWNER-empty-without-readback',null);
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验')));
  await deliver([],[],'OWNER-verified-empty',own2);
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.friendLines.includes('暂无授权同玩好友成绩')));
  await deliver([mixed[2]],['1. 丙  2'],'OWNER-other-friend-older-revision',own2);
  // No self row required if identity and own value are independently verified.
  await deliver([mixed[2],mixed[1],mixed[0]],['1. 甲  13','1. 乙  13','3. 丙  2'],'A5-01-real-mixed');
  await deliver(mixed,['1. 甲  13','1. 乙  13','3. 丙  2'],'A5-01-real-mixed-forward');
  // Old HTTP receipt replay should not reduce the known confirmed write
  // floor, even before making any additional provider read request.
  for(const [i,receipt] of [priorReceipt,{...priorReceipt,revision:2,points:12}].entries()){
   await d.page.route('**/me/friends/sync',async(route:any)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(receipt)}));
   await d.click('重新核验同步');await d.page.waitForFunction(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验'));
   assert.equal(await d.page.evaluate(()=> (window as any).__probe.friendRequests.length),n);await d.mark('OWNER-write-floor-'+i);await d.page.unroute('**/me/friends/sync');
  }
  console.log('OWNER_READBACK '+JSON.stringify({prior:[staleOwn.points,staleOwn.revision],confirmed:[own2.points,own2.revision],matchedOwnOnly:true,otherAccountSameScoreBindingDiffers:own2.binding!==other2.binding,staleReadAndConflictingReceiptRejected:true}));
  // Late own-read callback after exit is discarded, including when the next
  // request has already drawn a valid result. Global week remains separate.
  await d.click('重新核验同步');await d.page.waitForFunction((n:number)=>(window as any).__probe.friendRequests.length===n+1,n);
  const lateIndex=await d.page.evaluate(()=> (window as any).__probe.selfRequests.length);
  await cloudDelivery(d,n,'success',tie,undefined);n++;
  await d.click('返回排行榜');await d.click('全服 / 周榜：全服 · 切换');await d.waitText('全服 / 周榜：本周 · 切换');
  await d.click('好友榜（微信开放数据域）');await d.page.waitForFunction((n:number)=>(window as any).__probe.friendRequests.length===n+1,n);
  await cloudDelivery(d,n,'success',mixed,own2);n++;
  await d.page.waitForFunction(()=> (window as any).__probe.friendLines.includes('1. 甲  13'));
  await d.page.evaluate(({i,record}:any)=>(window as any).__probe.self(i,record),{i:lateIndex,record:staleOwn});await pause(300);
  assert.deepEqual(await d.page.evaluate(()=> (window as any).__probe.friendLines.filter((s:string)=>/^\d+\./.test(s))),['1. 甲  13','1. 乙  13','3. 丙  2']);
  assert.ok((await d.lines()).includes('微信好友榜 · 总积分'));await d.mark('OWNER-week-and-late-read');
  // A cold page, with no observed own row, must still reject the known stale
  // one; keep actual server receipt and data scoped to this authenticated user.
  const cold=await device(browser,base,bundle,ids[0]!,360,'shape-adapter');await cold.click('战绩 / 排行 / 设置');await cold.click('排行榜');await cold.click('好友榜（微信开放数据域）');
  await cold.page.waitForFunction(()=> (window as any).__probe.friendRequests.length===1);
  await cloudDelivery(cold,0,'success',tie,own2);await cold.page.waitForFunction(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验'));await cold.mark('OWNER-cold-stale');
  await cold.click('重新核验同步');await cold.page.waitForFunction(()=> (window as any).__probe.friendRequests.length===2);
  await cloudDelivery(cold,1,'success',mixed,own2);await cold.page.waitForFunction(()=> (window as any).__probe.friendLines.includes('1. 甲  13'));await cold.mark('OWNER-cold-recovery');
  await cold.page.close();

  await game(2,0,'a');const distinct=await sync([0,1,2],[[1,14],[2,13],[3,12]]);
  await deliver([...distinct].reverse(),['1. 甲  14','2. 乙  13','3. 丙  12'],'A5-01-real-distinct');
  // Exact numerical rule example, separately labelled isolated provider-shape
  // control, not recorded as real PG rankings or real friend relationships.
  const literal=[row('shape-tie-one','示例甲',10,1),row('shape-tie-two','示例乙',10,1),row('shape-low','示例丙',7,1)];
  await deliver([literal[2],literal[1],literal[0]],['1. 示例甲  10','1. 示例乙  10','3. 示例丙  7'],'A5-01-literal-rule');
  await deliver(literal,['1. 示例甲  10','1. 示例乙  10','3. 示例丙  7'],'A5-01-literal-rule-reverse');
  // Same process account switch after logout: old open-domain high-water and
  // pending read must not poison the new authorized scope. Wrong old binding
  // cannot pass even when the platform scores happen to coincide.
  await d.click('返回个人中心');await d.click('返回大厅');await d.click('个人资料');await d.waitText('退出登录');
  await d.click('退出登录');await d.waitText('已退出登录');await d.page.evaluate((v:string)=>(window as any).__probe.switchLogin(v),ids[1]!);
  await d.click('战绩 / 排行 / 设置');await d.click('排行榜');await d.click('好友榜（微信开放数据域）');
  await d.page.waitForFunction((n:number)=>(window as any).__probe.friendRequests.length===n+1,n);
  const currentB=published.get('isolated-'+ids[1]!)!,currentA=published.get('isolated-'+ids[0]!)!;
  await cloudDelivery(d,n,'success',distinct,currentA);n++;
  await d.page.waitForFunction(()=> (window as any).__probe.friendLines.includes('好友榜未同步 / 不可核验'));await d.mark('OWNER-switch-old-binding-rejected');
  // New account's authorized per-friend observation history is fresh; the
  // literal friend had been seen at 10/1 by A, now B's own verified list can
  // show its independently valid lower revision, without applying A's cache.
  const switched=[row('shape-tie-one','示例甲',5,0)];
  await deliver(switched,['1. 示例甲  5'],'OWNER-switch-fresh-scope',currentB);
  await deliver(distinct,['1. 甲  14','2. 乙  13','3. 丙  12'],'OWNER-switch-correct-current-account',currentB);
  cloud.setWrongAck(true);await d.click('重新核验同步');await d.waitText('成绩同步失败');
  assert.equal(await d.page.evaluate(()=> (window as any).__probe.friendRequests.length),n);await d.mark('OWNER-wrong-write-ack');cloud.setWrongAck(false);
  await d.click('重新核验同步');await d.page.waitForFunction((n:number)=>(window as any).__probe.friendRequests.length===n+1,n);await cloudDelivery(d,n,'success',distinct,currentB);n++;
  await d.page.waitForFunction(()=> (window as any).__probe.friendLines.includes('2. 乙  13'));await d.mark('OWNER-write-recovery');
  const accountReceipt=await http(base,'/me/friends/sync',ps[1]!.token,{});assert.equal(accountReceipt.binding,currentB.binding);assert.equal(accountReceipt.generation,friendGeneration('wx-experience',app,ps[1]!.playerId));assert.equal(accountReceipt.binding,friendOwnerBinding('wx-experience',app,'all',accountReceipt.generation,'isolated-'+ids[1]!));assert.ok(!JSON.stringify(accountReceipt).includes('isolated-'));
  assert.ok(await d.page.evaluate(()=> (window as any).__probe.openMessages.some((m:any)=>m.type==='reset-ranking')));
  assert.equal(await d.page.evaluate(()=>JSON.stringify((window as any).__probe.openMessages).includes('isolated-')),false);
  assert.equal(await d.page.evaluate(()=>JSON.stringify((window as any).__probe.requests).includes('isolated-a5-bb')),false);
  assert.equal(await d.page.evaluate(()=>JSON.stringify((window as any).__probe.requests).includes('shape-tie-two')),false);
  assert.equal((await server.store.pool.query('select count(*)::int n from bg_match m join bg_result r on r.match_id=m.id where m.app_id=$1',[app])).rows[0].n,4);
  console.log('A5-01 real friend games from two actual SDK seats and HTTP/PG: tie 6:6 → points3,3/ranks1,1; actual mixed points13,13,2/ranks1,1,3; actual distinct14,13,12/ranks1,2,3. Provider order reversed with stable display in actual open-domain plus main Canvas; exact separate shape10,10,7→1,1,3; true stale3/1 vs confirmed13/2 rejected in warm and cold clients, equal revision conflict rejected, own read must have exact binding, valid empty and older independent friend accepted, late callback/week separation/account switch and failed writer recovered; no friend identities in product HTTP/open-domain messages.');
 }finally{await browser.close();for(const r of rooms)await r.leave().catch(()=>{});await server.stop();}
});

// Real Mac DevTools 2.02.2611301 RC / lib 3.18.0 was measured twice:
// Date.now delta ~1002 ms, wx.getPerformance().now delta ~1002.7,
// standard performance.now delta ~1002.7, platform devtools. The native
// official mini-game contract is microseconds. Exercise both profiles in
// actual Chromium Canvas clients over the same real HTTP/WS/PG match.
if(process.env.OPS_BROWSER_MODULE)test('MAC-CLOCK product Canvas: measured DevTools milliseconds and native microseconds never extend the authoritative countdown across five rounds', {timeout:70000},async()=>{
 const app='repair-clock-mac',rule={version:'repair-clock-mac-5',questionCount:5,questionMs:12000,revealMs:250,correctPoints:1};
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const server=await local({mode:'local-test',appId:app,fixtureKey:fixture},{rule,seed:true});
 try{
  const bundle=await build('local-test',server.url,app);
  const [sim,native]=await Promise.all([
   device(browser,server.url,bundle,'clock-real-devtools-ms',390,undefined,{clockProfile:'devtools-ms'}),
   device(browser,server.url,bundle,'clock-native-micro',390,undefined,{clockProfile:'native-micros'})
  ]);
  await Promise.all([sim.waitEnabled('当前专题：通识  ·  切换'),native.waitEnabled('当前专题：通识  ·  切换')]);
  await Promise.all([sim.click('随机真人 1V1'),native.click('随机真人 1V1')]);
  const seconds=async(d:typeof sim)=>{const line=(await d.lines()).find((x:string)=>/^剩余约：[1-9]\d*秒$/.test(x));assert.ok(line,'visible positive countdown');return Number(line.match(/\d+/)![0]);};
  let id='';
  const open=async(d:typeof sim,i:number)=>d.page.waitForFunction((i:number)=>{const lines=(window as any).__probe.lines.map((x:any)=>x.v);return lines.includes('第 '+i+' / 5 题')&&lines.some((x:string)=>/^剩余约：[1-9]\d*秒$/.test(x));},i,{timeout:15000});
  for(let i=1;i<=5;i++){
   await Promise.all([open(sim,i),open(native,i)]);
   const initial=await Promise.all([seconds(sim),seconds(native)]);
   const m=(await server.store.pool.query("select id,round_no,opened_ms,deadline_ms from bg_match where app_id=$1 and mode='random' and phase='open'",[app])).rows[0];
   assert.ok(m);assert.equal(Number(m.round_no),i-1);assert.equal(Number(m.deadline_ms)-Number(m.opened_ms),rule.questionMs);
   if(!id)id=m.id;assert.equal(m.id,id);
   await pause(1750);
   const elapsed=await Promise.all([seconds(sim),seconds(native)]);
   const remaining=Number(m.deadline_ms)-Date.now();
   console.log('MAC_CLOCK_CONTROL',JSON.stringify({round:i,initial,elapsed,serverRemaining:remaining}));
   assert.ok(remaining>5000,'test remains inside authoritative window');
   await sim.mark('MAC-CLOCK-round-'+i+'-devtools');
   await native.mark('MAC-CLOCK-round-'+i+'-native');
   for(let n=0;n<2;n++){
    assert.ok(initial[n]!<=12&&elapsed[n]!<=12,'display exceeds the 12-second rule: '+JSON.stringify({i,initial,elapsed}));
    assert.ok(elapsed[n]!<=initial[n]!-1,'elapsed countdown did not decrease: '+JSON.stringify({i,initial,elapsed}));
    assert.ok(elapsed[n]!<=Math.ceil(remaining/1000)+1,'client overstates server remaining time');
   }
   const choose=async(d:typeof sim)=>{const label=(await d.lines()).find((x:string)=>/^1\. /.test(x));assert.ok(label);await d.click(label);};
   await Promise.all([choose(sim),choose(native)]);
   // The next loop compares both fresh round labels; the server's actual
   // result counts prove both independent inputs remained usable.
  }
  await Promise.all([sim.waitText('再来一局'),native.waitText('再来一局')]);
  assert.ok((await sim.lines()).includes('回看已揭晓（5）')&&(await native.lines()).includes('回看已揭晓（5）'));
  const m=(await server.store.pool.query('select phase,revealed_count from bg_match where id=$1',[id])).rows[0];assert.equal(m.phase,'finished');assert.equal(m.revealed_count,5);
  const r=(await server.store.pool.query('select scores from bg_result where match_id=$1',[id]));assert.equal(r.rowCount,1);
  const count=(await server.store.pool.query('select count(*)::int n from bg_answer where match_id=$1',[id])).rows[0].n;assert.equal(count,10);
  await Promise.all([sim.mark('MAC-CLOCK-finished-devtools'),native.mark('MAC-CLOCK-finished-native')]);
 }finally{await browser.close();await server.stop();}
});

if(process.env.OPS_BROWSER_MODULE)test('READ-STATE real lists distinguish failed/loading/last confirmed/true empty, preserve exact query and owner across late responses', {timeout:100000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='read-state-audit',server=await local({mode:'local-test',appId:app,fixtureKey:fixture},{seed:true,rule:{version:'list-genuine-one',questionCount:1,questionMs:2500,revealMs:100,correctPoints:1}}),base=server.url,rooms:Room[]=[];
 const fail=async(route:any)=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'TEMPORARY_UNAVAILABLE'})});
 const malformed=async(route:any)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({entries:[]})});
 const forbidden=async(route:any)=>route.fulfill({status:403,contentType:'text/plain',body:'ACCESS_DENIED'});
 const noFalseEmpty=async(d:any)=>{const ls=await d.lines();for(const v of ['我还没有真人竞技成绩','暂无排名','还没有已结束的对局','本页没有反馈记录'])assert.ok(!ls.includes(v),'unverified empty '+v+' '+JSON.stringify(ls));};
 const listen=(d:any,pattern:string,handler:any)=>d.page.route(pattern,handler);
 const unlisten=(d:any,pattern:string,handler:any)=>d.page.unroute(pattern,handler);
 const rankPattern='**/rankings?*',historyPattern='**/me/matches?*',feedbackPattern='**/me/feedback?*';
 try{
  const ids=['list-self','list-peer','list-new'];const [a,b,c]=await Promise.all(ids.map(id=>player(base,id)));
  const bundle=await build('local-test',base,app);
  const d=await device(browser,base,bundle,ids[0]!,360);
  // Before any match, all three independently successful empties are real.
  await d.click('战绩 / 排行 / 设置');await d.click('排行榜');await d.waitText('暂无排名');await d.waitText('我还没有真人竞技成绩');await d.mark('LIST-true-empty-ranking');
  await listen(d,rankPattern,fail);await d.click('刷新榜单');await d.waitText('排行读取失败');await noFalseEmpty(d);await d.mark('LIST-cached-empty-rank-unread');await unlisten(d,rankPattern,fail);await d.click('刷新榜单');await d.waitText('暂无排名');
  await d.click('返回个人中心');await d.click('历史战绩');await d.waitText('还没有已结束的对局');await d.mark('LIST-true-empty-history');
  await listen(d,historyPattern,fail);await d.click('刷新战绩');await d.waitText('战绩读取失败');await noFalseEmpty(d);await unlisten(d,historyPattern,fail);await d.click('刷新战绩');await d.waitText('还没有已结束的对局');
  await d.click('返回个人中心');await d.click('反馈与处理进度');await d.waitText('本页没有反馈记录');await d.mark('LIST-true-empty-feedback');
  await listen(d,feedbackPattern,fail);await d.click('刷新');await d.waitText('反馈读取失败');await noFalseEmpty(d);await unlisten(d,feedbackPattern,fail);await d.click('刷新');await d.waitText('本页没有反馈记录');
  // Two real friend clients over WS/HTTP, one completed tie, PG authority 3 points.
  const setup=async(p:any,seat:any)=>{const cl=new Client(base);cl.auth.token=p.token;const room=await cl.consumeSeatReservation(seat);rooms.push(room);const log:any[]=[];room.onMessage('view',v=>log.push(v));room.onMessage('answerAck',()=>{});room.send('view');return {room,log};};
  const make=await http(base,'/play/friend/create',a.token,{topic:'general',intentId:randomUUID()}),first=await setup(a,make.seat),join=await http(base,'/play/friend/join',b.token,{invite:make.invite,intentId:randomUUID()}),second=await setup(b,join.seat);first.room.send('ready',{ready:true});second.room.send('ready',{ready:true});
  const end=Date.now()+12000;while(!first.log.some(v=>v.phase==='finished')&&Date.now()<end)await pause(20);const settled=first.log.find(v=>v.phase==='finished');assert.ok(settled);await Promise.all(rooms.map(r=>r.leave()));rooms.length=0;
  const [all,week,hist]=await Promise.all([http(base,'/rankings?period=all',a.token),http(base,'/rankings?period=week',a.token),http(base,'/me/matches?offset=0',a.token)]);assert.equal(all.self.points,3);assert.equal(week.self.points,3);assert.equal(hist.entries.length,1);assert.equal(hist.entries[0].id,settled.matchId);
  for(let i=1;i<=5;i++){await http(base,'/me/feedback',a.token,{kind:'feedback',text:'实测工单 '+i,clientRef:randomUUID()},201);await pause(4);}
  const tickets=await http(base,'/me/feedback?offset=0&limit=5',a.token);assert.equal(tickets.length,5);
  const snapshot=async()=> (await server.store.pool.query(`select (select jsonb_agg(to_jsonb(r) order by r.match_id) from bg_result r join bg_match m on m.id=r.match_id where m.app_id=$1) results,(select jsonb_agg(to_jsonb(e) order by e.match_id,e.player_id) from bg_rating_event e where e.app_id=$1) rating,(select jsonb_agg(to_jsonb(t) order by t.id) from bg_ops_ticket t where t.app_id=$1) tickets`,[app])).rows[0];
  const before=await snapshot();
  // Feedback same page stays visible when refreshing fails; another page may
  // not use those rows. Malformed HTTP 200 is also a failure, not empty.
  await d.click('刷新');await d.waitText(tickets[0].text);await d.mark('LIST-confirmed-feedback');
  await listen(d,feedbackPattern,fail);await d.click('刷新');await d.waitText('反馈更新失败 · 下方为上次记录');await d.waitText(tickets[0].text);await noFalseEmpty(d);await d.mark('LIST-stale-feedback');
  await d.click('下一页');await d.waitText('反馈读取失败');await noFalseEmpty(d);assert.ok(!(await d.lines()).some((l:string)=>l.includes(tickets[0].text)));await d.mark('LIST-feedback-next-page-unread');
  await unlisten(d,feedbackPattern,fail);await d.click('刷新');await d.waitText(tickets[4].text);await d.mark('LIST-feedback-next-page-recovered');
  await listen(d,feedbackPattern,malformed);await d.click('刷新');await d.waitText('反馈更新失败 · 下方为上次记录');await d.waitText(tickets[4].text);await noFalseEmpty(d);await unlisten(d,feedbackPattern,malformed);await d.click('刷新');await d.waitText(tickets[4].text);
  await listen(d,feedbackPattern,forbidden);await d.click('刷新');await d.waitText('反馈读取失败');await noFalseEmpty(d);assert.ok(!(await d.lines()).some((x:string)=>x.includes(tickets[4].text)));await d.mark('LIST-denied-cache-hidden');await unlisten(d,feedbackPattern,forbidden);await d.click('刷新');await d.waitText(tickets[4].text);
  // Previous confirmed history survives a 503, including actual open of the
  // still-authorized detail. A valid retry restores the fresh label.
  await d.click('返回个人中心');await d.waitText('3 竞技积分');const growthPattern='**/me/growth';await listen(d,growthPattern,fail);await d.click('刷新个人数据');await d.waitText('个人数据更新失败 · 下方为上次记录');await d.waitText('3 竞技积分');await d.mark('LIST-stale-growth');await unlisten(d,growthPattern,fail);await d.click('刷新个人数据');await d.waitText('3 竞技积分');
  await d.click('历史战绩');await d.waitText('好友对战 · 平局');await listen(d,historyPattern,malformed);await d.click('刷新战绩');await d.waitText('战绩更新失败 · 下方为上次记录');await noFalseEmpty(d);await unlisten(d,historyPattern,malformed);await d.click('刷新战绩');await d.waitText('好友对战 · 平局');await listen(d,historyPattern,fail);await d.click('刷新战绩');await d.waitText('战绩更新失败 · 下方为上次记录');await d.waitText('好友对战 · 平局');await noFalseEmpty(d);await d.mark('LIST-stale-history');
  const historic=(await d.lines()).find((x:string)=>x.startsWith('好友对战 · 平局'));assert.ok(historic);await d.click(historic);await d.page.waitForFunction(()=> (window as any).__probe.lines.some((t:any)=>t.v==='平局'));await d.click('返回大厅');await unlisten(d,historyPattern,fail);await d.click('战绩 / 排行 / 设置');await d.click('历史战绩');await d.waitText('好友对战 · 平局');assert.ok(!(await d.lines()).some((x:string)=>x.includes('更新失败')));await d.mark('LIST-history-recovered');
  await d.click('返回个人中心');await d.click('排行榜');await d.waitText('我的排名 1 · 3 积分');await listen(d,rankPattern,fail);await d.click('刷新榜单');await d.waitText('排行更新失败 · 下方为上次记录');await d.waitText('我的排名 1 · 3 积分');await noFalseEmpty(d);await d.mark('LIST-stale-ranking');await unlisten(d,rankPattern,fail);await d.click('刷新榜单');await d.waitText('我的排名 1 · 3 积分');
  // Real server response held by the transport; changing from all to never
  // fetched this-week abandons the read without presenting all-period cache.
  let releaseRank=()=>{},rankCaptured=false;const rankGate=new Promise<void>(r=>{releaseRank=r;});
  const heldRank=async(route:any)=>{if(new URL(route.request().url()).searchParams.get('period')==='all'){const real=await route.fetch();rankCaptured=true;await rankGate;await route.fulfill({response:real});}else await fail(route);};
  await listen(d,rankPattern,heldRank);await d.click('刷新榜单');await d.waitText('正在刷新 · 下方为上次记录');await d.mark('LIST-rank-loading-old');
  const rankUntil=Date.now()+6000;while(!rankCaptured&&Date.now()<rankUntil)await pause(15);assert.ok(rankCaptured);
  await d.click('全服 / 周榜：全服 · 切换');await d.waitText('排行读取失败');await noFalseEmpty(d);assert.ok(!(await d.lines()).some((x:string)=>x.includes('我的排名')));releaseRank();await pause(250);await d.waitText('排行读取失败');assert.ok(!(await d.lines()).some((x:string)=>x.includes('我的排名')));await d.mark('LIST-week-late-all-ignored');await unlisten(d,rankPattern,heldRank);await d.click('刷新榜单');await d.waitText('我的排名 1 · 3 积分');assert.ok((await d.lines()).includes('全服 / 周榜：本周 · 切换'));await d.mark('LIST-week-recovered');
  // A malformed success with no period/self/complete response is not
  // authoritative empty, even when a weekly snapshot had been confirmed.
  await listen(d,rankPattern,malformed);await d.click('刷新榜单');await d.waitText('排行更新失败 · 下方为上次记录');await noFalseEmpty(d);await unlisten(d,rankPattern,malformed);
  // Real old history read held across leaving the screen, logging out and
  // logging in a different actual synthetic account within the same runtime.
  await d.click('返回个人中心');await d.click('历史战绩');await d.waitText('好友对战 · 平局');
  let releaseHistory=()=>{},histCaptured=false;const historyGate=new Promise<void>(r=>{releaseHistory=r;});let firstHold=true;
  const heldHistory=async(route:any)=>{if(firstHold){firstHold=false;const real=await route.fetch();histCaptured=true;await historyGate;await route.fulfill({response:real});}else await route.continue();};
  await listen(d,historyPattern,heldHistory);await d.click('刷新战绩');await d.waitText('正在刷新 · 下方为上次记录');const histUntil=Date.now()+6000;while(!histCaptured&&Date.now()<histUntil)await pause(15);assert.ok(histCaptured);
  await d.click('返回个人中心');await d.click('返回大厅');await d.click('个人资料');await d.waitEnabled('退出登录');await d.click('退出登录');await d.waitText('已退出登录');await d.page.evaluate((id:string)=>(window as any).__probe.fixture(id),ids[2]!);
  await d.click('战绩 / 排行 / 设置');await d.click('历史战绩');await d.waitText('还没有已结束的对局');releaseHistory();await pause(250);assert.ok((await d.lines()).includes('还没有已结束的对局'));assert.ok(!(await d.lines()).some((x:string)=>x.startsWith('好友对战 · 平局')));await d.mark('LIST-late-old-account-ignored');await unlisten(d,historyPattern,heldHistory);
  // Another owner's cold read cannot display A's cached feedback or own rank.
  await d.click('返回个人中心');await listen(d,feedbackPattern,fail);await d.click('反馈与处理进度');await d.waitText('反馈读取失败');await noFalseEmpty(d);assert.ok(!(await d.lines()).some((x:string)=>x.includes('实测工单')));await d.mark('LIST-new-account-unread-feedback');await unlisten(d,feedbackPattern,fail);await d.click('刷新');await d.waitText('本页没有反馈记录');
  await d.click('返回个人中心');await d.click('排行榜');await d.waitText('我还没有真人竞技成绩');assert.ok(!(await d.lines()).some((x:string)=>x.startsWith('我的排名')));
  // Failed first GET with 401 and a re-auth into A must clear C's snapshot
  // before reading A. A later legitimate response re-establishes A's rank.
  await d.page.evaluate((id:string)=>(window as any).__probe.fixture(id),ids[0]!);let expired=true;
  const reauth=async(route:any)=>{if(expired){expired=false;return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:'AUTH_REQUIRED'})});}return route.continue();};
  await listen(d,rankPattern,reauth);await d.click('刷新榜单');await d.waitText('我的排名 1 · 3 积分');await unlisten(d,rankPattern,reauth);assert.ok(!(await d.lines()).includes('我还没有真人竞技成绩'));await d.mark('LIST-reauth-new-owner');
  assert.equal((await http(base,'/me/matches?offset=0',c.token)).entries.length,0);assert.equal((await http(base,'/rankings?period=all',c.token)).self,null);assert.equal((await http(base,'/me/feedback?offset=0&limit=5',c.token)).length,0);
  assert.deepEqual(await snapshot(),before);assert.equal((await http(base,'/me/matches?offset=0',a.token)).entries[0].id,settled.matchId);
  console.log('LIST_READ_STATE '+JSON.stringify({realMatches:1,realRating:3,feedbackTickets:5,isolatedRowsUnchanged:true,coldEmptyControls:3,cachedEmptyNotTreatedAsCurrent:true,nonemptyRetainedAndMarkedOld:true,wrongPeriodAndPageNotShared:true,lateResponseAfterPeriodAndAccountChangeIgnored:true,retryAndReauthenticationRestoreCorrectOwner:true,explicitDeniedCacheHidden:true,sharedGrowthStatus:true}));
 }finally{for(const r of rooms)await r.leave().catch(()=>{});await browser.close();await server.stop();}
});

// Two genuine friend-room settlements on opposite sides of the published
// Sunday-to-Monday Beijing boundary; the server clock is isolated
// and controlled, the browser's wall clock deliberately wrong. Transport
// fault controls only hold real responses or return explicit 503.
if(process.env.OPS_BROWSER_MODULE)test('WEEK-AUTHORITY real rankings revalidate on resume and live boundary; delayed previous week never becomes current', {timeout:110000},async()=>{
 const native=Date.now.bind(Date),boundary=Date.parse('2027-01-04T00:00:00+08:00');
 let offset=boundary-120000-native();Date.now=()=>native()+offset;
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='week-authority-audit',server=await local({mode:'local-test',appId:app,fixtureKey:fixture},{seed:true,rule:{version:'weekly-two-real',questionCount:1,questionMs:2500,revealMs:100,correctPoints:1}}),base=server.url,rooms:Room[]=[];
 let unlock:(()=>Promise<void>)|null=null,releaseOld=()=>{};
 const fail=(route:any)=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'TEMPORARY_UNAVAILABLE'})});
 const pattern='**/rankings?*';
 try{
  const ids=['week-player-a','week-player-b'];const [a,b]=await Promise.all(ids.map(id=>player(base,id)));
  const game=async(win:boolean)=>{
   const setup=async(p:any,seat:any)=>{const cl=new Client(base);cl.auth.token=p.token;const room=await cl.consumeSeatReservation(seat);rooms.push(room);const log:any[]=[];room.onMessage('view',v=>log.push(v));room.onMessage('answerAck',()=>{});room.send('view');return {room,log};};
   const i=await http(base,'/play/friend/create',a.token,{topic:'general',intentId:randomUUID()}),x=await setup(a,i.seat);
   const j=await http(base,'/play/friend/join',b.token,{invite:i.invite,intentId:randomUUID()}),y=await setup(b,j.seat);
   x.room.send('ready',{ready:true});y.room.send('ready',{ready:true});
   let end=native()+7000;while(!x.log.some(v=>v.phase==='open')&&native()<end)await pause(15);const opening=x.log.find(v=>v.phase==='open');assert.ok(opening);
   if(win){
    // Only the test examines the frozen answer; the bots here are two
    // ordinary SDK human principals using authenticated game messages.
    const m=await server.store.getMatch(opening.matchId);assert.ok(m);const q=m.pack[0]!,wrong=q.options.find(o=>o.id!==q.correctOptionId)!.id;
    x.room.send('answer',{matchId:m.id,roundNo:0,optionId:q.correctOptionId});y.room.send('answer',{matchId:m.id,roundNo:0,optionId:wrong});
   }
   end=native()+9000;while(!x.log.some(v=>v.phase==='finished')&&native()<end)await pause(15);const settled=x.log.find(v=>v.phase==='finished');assert.ok(settled);
   await Promise.all(rooms.map(r=>r.leave()));rooms.length=0;return settled.matchId;
  };
  const oldMatch=await game(false);
  const bundle=await build('local-test',base,app);
  const [warm,late,live]=await Promise.all([device(browser,base,bundle,ids[0]!,360),device(browser,base,bundle,ids[0]!,360),device(browser,base,bundle,ids[0]!,390,undefined,{clockProfile:'devtools-ms'})]);
  for(const u of [warm,late,live]){
   await u.page.evaluate(()=>{Date.now=()=>Date.UTC(2033,6,12,12);}); // cannot establish server week
   await u.click('战绩 / 排行 / 设置');await u.click('排行榜');await u.waitText('我的排名 1 · 3 积分');
  }
  for(const u of [warm,late]){await u.click('全服 / 周榜：全服 · 切换');await u.waitText('我的排名 1 · 3 积分');}
  const oldResp=await fetch(base+'/rankings?period=week',{headers:{authorization:'Bearer '+a.token}});assert.equal(oldResp.headers.get('cache-control'),'no-store');const old=await oldResp.json();assert.equal(old.startMs,boundary-604800000);assert.equal(old.self.points,3);
  const reads=(u:any)=>u.page.evaluate(()=>(window as any).__probe.requests.filter((r:any)=>r.path==='/rankings').length);
  const oldReads=await reads(warm);await warm.page.evaluate(()=>{const p=(window as any).__probe;p.hide();p.show();p.show();p.show();});await warm.waitText('我的排名 1 · 3 积分');await warm.waitEnabled('刷新榜单');assert.equal(await reads(warm),oldReads+1);
  assert.ok(!(await warm.lines()).some((s:string)=>s.includes('上次记录')));await warm.mark('WEEK-same-period-duplicate-resume');
  await warm.page.route(pattern,fail);await warm.click('刷新榜单');await warm.waitText('排行更新失败 · 下方为上次记录');await warm.mark('WEEK-same-period-failure');await warm.page.unroute(pattern,fail);await warm.click('刷新榜单');await warm.waitEnabled('刷新榜单');
  let captured=false,once=true;const gate=new Promise<void>(r=>{releaseOld=r;});
  const overdue=async(route:any)=>{if(!once)return route.continue();once=false;const oldHttp=await route.fetch();captured=true;await gate;await route.fulfill({response:oldHttp});};
  await late.page.route(pattern,overdue);await late.click('刷新榜单');await late.waitText('正在刷新 · 下方为上次记录');let until=native()+5000;while(!captured&&native()<until)await pause(15);assert.ok(captured);
  await Promise.all([warm,late].map(u=>u.page.evaluate(()=>(window as any).__probe.hide())));
  const warmBefore=await reads(warm),lateBefore=await reads(late);
  // Still in foreground on another actual engine. Set authoritative time
  // just before rollover, then let it advance naturally. An ACCESS EXCLUSIVE
  // lock holds another real ranking SQL statement across midnight.
  offset=boundary-5000-native();await live.click('全服 / 周榜：全服 · 切换');await live.waitEnabled('刷新榜单');await live.waitText('我的排名 1 · 3 积分');await live.mark('WEEK-live-before');
  const liveBefore=await reads(live);const locker=await server.store.pool.connect();
  unlock=async()=>{try{await locker.query('rollback');}finally{locker.release();}};
  await locker.query('begin');await locker.query('lock table bg_rating_event in access exclusive mode');
  const held=fetch(base+'/rankings?period=week',{headers:{authorization:'Bearer '+a.token}});
  let blocked=false;until=native()+2000;while(native()<until){await locker.query('select pg_stat_clear_snapshot()');const n=await locker.query("select count(*)::int n from pg_stat_activity where wait_event_type='Lock' and query like '%with totals as(%'");if(n.rows[0].n>0){blocked=true;break;}await pause(15);}assert.ok(blocked,'real ranking SQL blocked before midnight');assert.ok(Date.now()<boundary);
  await pause(Math.max(0,boundary-Date.now()+200));await unlock();unlock=null;
  const heldReply=await held,queried=await heldReply.json();assert.equal(heldReply.status,200);assert.equal(queried.startMs,boundary);assert.equal(queried.self,null);assert.equal(queried.entries.length,0);
  await live.waitText('暂无排名');await live.waitText('我还没有真人竞技成绩');assert.ok(!(await live.lines()).includes('我的排名 1 · 3 积分'));assert.ok((await reads(live))-liveBefore<=2);await live.mark('WEEK-live-authoritative-empty');
  await warm.page.route(pattern,fail);await warm.page.evaluate(()=>{const p=(window as any).__probe;p.show();p.show();});await warm.waitText('排行更新失败 · 下方为上次记录');assert.equal(await reads(warm),warmBefore+1);assert.ok((await warm.lines()).includes('我的排名 1 · 3 积分'));assert.ok(!(await warm.lines()).includes('暂无排名'));await warm.mark('WEEK-resume-offline-old-labelled');
  await late.page.evaluate(()=>{const p=(window as any).__probe;p.show();p.show();});await late.waitText('暂无排名');assert.equal(await reads(late),lateBefore+1);releaseOld();await pause(300);assert.ok((await late.lines()).includes('暂无排名'));assert.ok(!(await late.lines()).includes('我的排名 1 · 3 积分'));await late.mark('WEEK-late-Sunday-ignored');await late.page.unroute(pattern,overdue);
  await warm.page.unroute(pattern,fail);await warm.click('刷新榜单');await warm.waitText('暂无排名');await warm.mark('WEEK-resume-retry-true-empty');
  // A valid new week contains a distinct actual score; a late old response,
  // even when a faulty intermediary replays it for a later request, cannot
  // demote the previously established current server week.
  const newMatch=await game(true);const newRank=await http(base,'/rankings?period=week',a.token),all=await http(base,'/rankings?period=all',a.token),rankB=await http(base,'/rankings?period=week',b.token);
  assert.deepEqual([newRank.startMs,newRank.self.points,all.self.points,rankB.self.rank,rankB.self.points],[boundary,10,13,2,1]);
  await warm.click('刷新榜单');await warm.waitText('我的排名 1 · 10 积分');await warm.mark('WEEK-new-game-new-week');
  const replay=async(route:any)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(old)});
  await warm.page.route(pattern,replay);await warm.click('刷新榜单');await warm.waitText('尚未确认本周榜单，请刷新');await warm.waitText('排行更新失败 · 下方为上次记录');assert.ok((await warm.lines()).includes('我的排名 1 · 10 积分'));assert.ok(!(await warm.lines()).includes('我的排名 1 · 3 积分'));await warm.mark('WEEK-replayed-prior-week-rejected');await warm.page.unroute(pattern,replay);await warm.click('刷新榜单');await warm.waitEnabled('刷新榜单');
  await warm.click('全服 / 周榜：本周 · 切换');await warm.waitText('我的排名 1 · 13 积分');await warm.mark('WEEK-all-time-distinct');
  await warm.click('全服 / 周榜：全服 · 切换');await warm.waitText('我的排名 1 · 10 积分');await warm.click('返回个人中心');await warm.click('返回大厅');await warm.click('个人资料');await warm.waitEnabled('退出登录');await warm.click('退出登录');await warm.waitText('已退出登录');await warm.page.evaluate((id:string)=>(window as any).__probe.fixture(id),ids[1]!);
  await warm.click('战绩 / 排行 / 设置');await warm.click('排行榜');await warm.click('全服 / 周榜：全服 · 切换');await warm.waitText('我的排名 2 · 1 积分');await warm.mark('WEEK-other-account');
  const db=await server.store.pool.query('select match_id,player_id,settled_ms,delta from bg_rating_event where app_id=$1 order by settled_ms,player_id',[app]);
  assert.equal(db.rowCount,4);assert.equal(db.rows.filter(r=>r.match_id===oldMatch&&Number(r.settled_ms)<boundary&&r.delta===3).length,2);assert.equal(db.rows.filter(r=>r.match_id===newMatch&&Number(r.settled_ms)>=boundary).length,2);
  assert.equal((await server.store.pool.query('select count(*)::int n from bg_result where match_id=any($1::text[])',[[oldMatch,newMatch]])).rows[0].n,2);
  console.log('WEEK_AUTHORITY '+JSON.stringify({oldWeekStart:old.startMs,currentWeekStart:newRank.startMs,realGames:2,oldSelf:old.self.points,newSelf:newRank.self.points,allSelf:all.self.points,otherSelf:rankB.self.points,realDbLockCrossedWeek:true,liveRevalidation:true,incorrectDeviceWallClockIgnored:true,actualResumeDeduplicated:true,lateResponseIgnored:true,http503VisibleOldAndManualRecovery:true,explicitReplayRejected:true,ownerAndPeriodDistinct:true}));
 }finally{releaseOld();if(unlock)await unlock();for(const r of rooms)await r.leave().catch(()=>{});await browser.close();await server.stop();Date.now=native;}
});
