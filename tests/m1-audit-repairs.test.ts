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

// Actual browser canvas and actual HTTP/WS. wx APIs are shape adapters isolated to
// this test, not a WeChat account or real audio. No remote media request is made.
async function device(browser:any,base:string,bundle:string,id:string,width=360,openDataCode?:string,start:{accept?:boolean;query?:Record<string,string>}={}){
 const height=width===320?568:width===360?620:844,page=await browser.newPage({viewport:{width,height}});
 await page.goto(base+'/health');await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:0}canvas{display:block}</style>');
 const source=await readFile('apps/minigame/open-data/index.js','utf8');
 await page.evaluate(({id,width,height,base,source,od,query}:any)=>{
  const W:any=window,NativeWS=WebSocket,lines:any[]=[],rects:any[]=[],requests:any[]=[],audio:any[]=[],friendRequests:any[]=[],friendLines:any[]=[],painted:any[]=[];
  const storage=new Map([['battle-m0-fixture-id',id]]);let click:any,onShow:any,onHide:any,cloudMessage:any,copy='',offline=false,loginCalls=0,modalInput='合成测试说明',networkUntil=0;const modalPrefills:string[]=[];
  const main=document.createElement('canvas'),shared=document.createElement('canvas');shared.width=width-40;shared.height=220;document.body.appendChild(main);
  const ctx=main.getContext('2d')!,fctx=shared.getContext('2d')!;
  const mainText=ctx.fillText.bind(ctx),mainRect=ctx.fillRect.bind(ctx),mainClear=ctx.clearRect.bind(ctx),mainDraw=ctx.drawImage.bind(ctx);
  ctx.fillText=(v:any,x:number,y:number,...rest:any[])=>{lines.push({v:String(v),x,y,w:ctx.measureText(String(v)).width,align:ctx.textAlign});(mainText as any)(v,x,y,...rest);};
  ctx.fillRect=(x,y,w,h)=>{rects.push({x,y,w,h,color:String(ctx.fillStyle)});mainRect(x,y,w,h);};
  ctx.clearRect=(x,y,w,h)=>{lines.length=0;rects.length=0;mainClear(x,y,w,h);};
  ctx.drawImage=(s:any,...args:any[])=>{if(s===shared)painted.push([...friendLines]);(mainDraw as any)(s,...args);};
  const friendText=fctx.fillText.bind(fctx),friendClear=fctx.clearRect.bind(fctx);
  fctx.fillText=(s,x,y)=>{friendLines.push(String(s));friendText(s,x,y);};fctx.clearRect=(x,y,w,h)=>{friendLines.length=0;friendClear(x,y,w,h);};
  const openWx={getSharedCanvas:()=>shared,onMessage:(f:any)=>{cloudMessage=f;},getFriendCloudStorage:(q:any)=>friendRequests.push(q)};
  if(od)new Function('wx',source)(openWx);
  const rewrite=(url:string)=>url.startsWith('https://repair-test.invalid')?base+url.slice('https://repair-test.invalid'.length):url;
  W.wx={getWindowInfo:()=>({windowWidth:width,windowHeight:height,pixelRatio:1,safeArea:{top:44,bottom:height-26}}),getPerformance:()=>({now:()=>performance.now()*1000}),createCanvas:()=>main,
   getStorageSync:(k:string)=>storage.get(k),setStorageSync:(k:string,v:any)=>storage.set(k,v),onTouchEnd:(f:any)=>{click=f;main.addEventListener('click',e=>click({changedTouches:[{clientX:e.clientX,clientY:e.clientY}]}));},
   onShow:(f:any)=>{onShow=f;},onHide:(f:any)=>{onHide=f;},getLaunchOptionsSync:()=>({query}),login:({success}:any)=>{loginCalls++;success({code:id});},
   showModal:({success,content}:any)=>{modalPrefills.push(content);success({confirm:true,content:modalInput});},setClipboardData:({data,success}:any)=>{copy=data;success?.();},
   getOpenDataContext:()=>({canvas:shared,postMessage:(m:any)=>cloudMessage(m)}),
   createInnerAudioContext:()=>{let src='',loop=false;return {get src(){return src;},set src(v){src=v;audio.push(['src',src]);},get loop(){return loop;},set loop(v){loop=v;},onError(){},play(){audio.push(['play',src]);},pause(){audio.push(['pause',src]);},stop(){audio.push(['stop',src]);},destroy(){audio.push(['destroy',src]);}};},
   request:(o:any)=>{const url=rewrite(o.url),p=new URL(url).pathname,c=new AbortController();requests.push({path:p,method:o.method,body:o.data});if(offline&&p==='/catalog'){setTimeout(()=>o.fail({errMsg:'isolated catalog offline'}),20);return {abort(){}};}
    assertLocal(url);void fetch(url,{method:o.method,headers:o.header,body:typeof o.data==='string'?o.data:o.data===undefined?undefined:JSON.stringify(o.data),signal:c.signal}).then(async r=>o.success({statusCode:r.status,header:Object.fromEntries(r.headers),data:await r.text()})).catch(e=>o.fail({errMsg:e.name}));return {abort:()=>c.abort()};},
   connectSocket:(o:any)=>{const url=o.url.replace('wss://repair-test.invalid',base.replace('http:','ws:'));if(!url.startsWith(base.replace('http:','ws:')))throw Error('non-local socket');if(Date.now()<networkUntil){let close=(_:any)=>{},error=(_:any)=>{};setTimeout(()=>{error({errMsg:'isolated reconnect outage'});close({code:1006,reason:'isolated outage'});},8);return {onOpen:()=>{},onMessage:()=>{},onError:(f:any)=>{error=f;},onClose:(f:any)=>{close=f;},send:()=>{},close:()=>{}};}const ws=new NativeWS(url,o.protocols??[]);ws.binaryType='arraybuffer';return {onOpen:(f:any)=>ws.addEventListener('open',()=>f({})),onMessage:(f:any)=>ws.addEventListener('message',e=>f({data:e.data})),onClose:(f:any)=>ws.addEventListener('close',e=>f({code:e.code,reason:e.reason})),onError:(f:any)=>ws.addEventListener('error',()=>f({errMsg:'isolated socket error'})),send:({data,success,fail}:any)=>{if(ws.readyState!==1)return fail?.({errMsg:'closed'});ws.send(data);success?.({});},close:({code=1000,reason=''}:any)=>ws.close(code,reason)};}
  };
  function assertLocal(url:string){if(new URL(url).origin!==base)throw Error('non-local request');}
  W.__probe={lines,rects,requests,audio,friendRequests,friendLines,painted,copy:()=>copy,offline:(b:boolean)=>{offline=b;},show:(q={})=>onShow?.({query:q}),hide:()=>onHide?.(),logins:()=>loginCalls,modalPrefills,input:(v:string)=>{modalInput=v;},fixture:(v:string)=>storage.set('battle-m0-fixture-id',v),outage:(ms:number)=>{networkUntil=Date.now()+ms;},friend:(n:number,kind:string,rows:any[]=[])=>(kind==='fail'?friendRequests[n].fail({}):friendRequests[n].success({data:rows}))};
 },{id,width,height,base,source,od:!!openDataCode,query:start.query??{}});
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
 const app='repair-wx';const server=await local({mode:'wx-experience',appId:app,allowIsolatedExperience:true,exchange:async(code:string)=>({openid:'isolated-'+code})},{friendProvider:{verifiedConditionalVersionWrite:true,publish:async(_s:any,r:any)=>({confirmed:true,revision:r.revision,points:r.points})}});
 const base=server.url;try{
  const bundle=await build('wx-experience','https://repair-test.invalid',app);const d=await device(browser,base,bundle,'repair-wx-user',360,'shape-adapter');
  await d.click('战绩 / 排行 / 设置');await d.click('排行榜');await d.click('好友榜（微信开放数据域）');
  const count=()=>d.page.evaluate(()=>(window as any).__probe.friendRequests.length),draws=()=>d.page.evaluate(()=>(window as any).__probe.painted.length);
  await d.page.waitForFunction(()=> (window as any).__probe.friendRequests.length===1);
  const deliver=async(n:number,kind:string,data:any[]=[])=>d.page.evaluate(({n,kind,data}:any)=>(window as any).__probe.friend(n,kind,data),{n,kind,data});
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
 const app='a2-wx-friend',server=await local({mode:'wx-experience',appId:app,allowIsolatedExperience:true,exchange:async(code:string)=>({openid:'isolated-'+code})},{friendProvider:{verifiedConditionalVersionWrite:true,publish:async(_s:any,r:any)=>({confirmed:true,revision:r.revision,points:r.points})}});
 try{
  const d=await device(browser,server.url,await build('wx-experience','https://repair-test.invalid',app),'a2-rank',360,'shape-adapter');
  await d.click('战绩 / 排行 / 设置');await d.click('排行榜');await d.click('好友榜（微信开放数据域）');
  const row=(revision:any,points:number)=>({openid:'one-friend-in-open-domain-only',nickname:'同玩甲',KVDataList:[{key:'battle_rating_v1',value:JSON.stringify({points,revision})}]});
  const deliver=async(n:number,rows:any,expected:string)=>{
   if(n>0)await d.click('重新核验同步');await d.page.waitForFunction((n:number)=>(window as any).__probe.friendRequests.length===n+1,n);
   await d.page.evaluate(({n,rows}:any)=>(window as any).__probe.friend(n,'success',rows),{n,rows});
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

if(process.env.OPS_BROWSER_MODULE)test('A5-01 friend Canvas competition rank mirrors actual HTTP/PG points for ties, mixed and non-ties regardless of provider order', {timeout:45000},async()=>{
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE!);const browser=await chromium.launch({executablePath:process.env.OPS_BROWSER_BIN!,args:['--no-sandbox']});
 const app='a5-rank-ties',published=new Map<string,{points:number;revision:number}>();
 const server=await local({mode:'wx-experience',appId:app,allowIsolatedExperience:true,exchange:async(code:string)=>({openid:'isolated-'+code})},{seed:true,rule:{version:'a5-two',questionCount:2,questionMs:5000,revealMs:100,correctPoints:3},friendProvider:{verifiedConditionalVersionWrite:true,publish:async(subject:string,r:any)=>{published.set(subject,{points:r.points,revision:r.revision});return {confirmed:true,revision:r.revision,points:r.points};}}});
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
  const row=(openid:string,nickname:string,points:number,revision:number)=>({openid,nickname,KVDataList:[{key:'battle_rating_v1',value:JSON.stringify({points,revision})}]});
  async function sync(indexes:number[],expected:number[][]){
   const ranked=await Promise.all(indexes.map(i=>http(base,'/rankings?period=all',ps[i]!.token)));
   assert.deepEqual(ranked.map(v=>[v.self.rank,v.self.points]),expected);
   for(const i of indexes){const a=await http(base,'/me/friends/sync',ps[i]!.token,{});assert.equal(a.state,'synced');}
   return indexes.map((i,j)=>{const k='isolated-'+ids[i]!,r=published.get(k)!;assert.equal(r.points,expected[j]![1]);return row(k,names[i]!,r.points,r.revision);});
  }
  await game(0,1,'tie');const tie=await sync([0,1],[[1,3],[1,3]]);
  const bundle=await build('wx-experience','https://repair-test.invalid',app);
  assert.equal(await readFile('dist/minigame/open-data/index.js','utf8'),await readFile('apps/minigame/open-data/index.js','utf8'));
  const d=await device(browser,base,bundle,ids[0]!,360,'shape-adapter');
  await d.click('战绩 / 排行 / 设置');await d.click('排行榜');await d.click('好友榜（微信开放数据域）');
  let n=0;
  async function deliver(rows:any[],expected:string[],mark:string){
   if(n)await d.click('重新核验同步');await d.page.waitForFunction((n:number)=>(window as any).__probe.friendRequests.length===n+1,n);
   const before=await d.page.evaluate(()=> (window as any).__probe.painted.length);
   await d.page.evaluate(({n,rows}:any)=>(window as any).__probe.friend(n,'success',rows),{n,rows});
   const actual=await d.page.evaluate(()=> (window as any).__probe.friendLines.filter((s:string)=>/^\d+\./.test(s)));
   assert.deepEqual(actual,expected);
   await d.page.waitForFunction(({expected,before}:any)=>{const p=(window as any).__probe;if(p.painted.length<=before)return false;return JSON.stringify(p.painted.at(-1)?.filter((s:string)=>/^\d+\./.test(s)))===JSON.stringify(expected);},{expected,before});
   await d.mark(mark);n++;
  }
  await deliver(tie,['1. 甲  3','1. 乙  3'],'A5-01-real-tie-forward');
  await deliver([...tie].reverse(),['1. 甲  3','1. 乙  3'],'A5-01-real-tie-reverse');
  await game(0,2,'a');await game(1,2,'a');
  const mixed=await sync([0,1,2],[[1,13],[1,13],[3,2]]);
  await deliver([mixed[2],mixed[1],mixed[0]],['1. 甲  13','1. 乙  13','3. 丙  2'],'A5-01-real-mixed');
  await deliver(mixed,['1. 甲  13','1. 乙  13','3. 丙  2'],'A5-01-real-mixed-forward');
  await game(2,0,'a');const distinct=await sync([0,1,2],[[1,14],[2,13],[3,12]]);
  await deliver([...distinct].reverse(),['1. 甲  14','2. 乙  13','3. 丙  12'],'A5-01-real-distinct');
  // Exact numerical rule example, separately labelled isolated provider-shape
  // control, not recorded as real PG rankings or real friend relationships.
  const literal=[row('shape-tie-one','示例甲',10,1),row('shape-tie-two','示例乙',10,1),row('shape-low','示例丙',7,1)];
  await deliver([literal[2],literal[1],literal[0]],['1. 示例甲  10','1. 示例乙  10','3. 示例丙  7'],'A5-01-literal-rule');
  await deliver(literal,['1. 示例甲  10','1. 示例乙  10','3. 示例丙  7'],'A5-01-literal-rule-reverse');
  assert.equal(await d.page.evaluate(()=>JSON.stringify((window as any).__probe.requests).includes('isolated-a5-bb')),false);
  assert.equal(await d.page.evaluate(()=>JSON.stringify((window as any).__probe.requests).includes('shape-tie-two')),false);
  assert.equal((await server.store.pool.query('select count(*)::int n from bg_match m join bg_result r on r.match_id=m.id where m.app_id=$1',[app])).rows[0].n,4);
  console.log('A5-01 real friend games from two actual SDK seats and HTTP/PG: tie 6:6 → points3,3/ranks1,1; actual mixed points13,13,2/ranks1,1,3; actual distinct14,13,12/ranks1,2,3. Provider order reversed with stable display in actual open-domain plus main Canvas; exact separate shape10,10,7→1,1,3; no friend identities in product HTTP.');
 }finally{await browser.close();for(const r of rooms)await r.leave().catch(()=>{});await server.stop();}
});
