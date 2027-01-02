import {M0TestScope} from '../apps/server/src/isolated-db.ts';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import vm from 'node:vm';
import {WebSocket} from 'ws';
import {createBattleServer} from '../apps/server/src/server.ts';
const scope=await M0TestScope.open();after(()=>scope.close());
const delay=(n:number)=>new Promise(r=>setTimeout(r,n));
async function wait(f:()=>boolean,desc:string){const until=Date.now()+11000;while(Date.now()<until){if(f())return;await delay(20);}throw Error('native UI timeout: '+desc);}
const adStaffSecret=randomBytes(24).toString('hex');
const cfg={connectionString:scope.connectionString,testScope:scope,auth:{mode:'local-test' as const,appId:'native-product',fixtureKey:'native-product-key'},rule:{version:'m1-native-full',questionCount:5,questionMs:2300,revealMs:100,correctPoints:1},seed:true,botSeed:'native-bot',ops:{staff:[{id:'native-ad',secretDigest:createHash('sha256').update(adStaffSecret).digest('hex'),permissions:['ad.read','ad.edit','ad.review'] as ['ad.read','ad.edit','ad.review']}]},ads:{authorizePolicy:async(p:any,v:any)=>({allowed:true,environment:p.environment,appId:p.appId,reference:v.authorizationRef,unit:v.unit,validUntil:Date.now()+10000,simulation:true}),check:async(p:any,v:any)=>({allowed:true,environment:p.environment,appId:p.appId,reference:v.authorizationRef,unit:v.unit,validUntil:Date.now()+10000,simulation:true})}};
function device(bundle:string,id:string){
 const draw:{text:string;x:number;y:number}[]=[],rects:{x:number;y:number;w:number;h:number;fill:string}[]=[];
 const timers=new Set<ReturnType<typeof setInterval>>(),sockets=new Set<WebSocket>();
 const width=360,height=620,storage=new Map<string,any>([['battle-m0-fixture-id',id]]);
 let touch=(e:any)=>{},onShow=(e:any)=>{},hide=()=>{},modalContent='',shared:any=null,copied='';
 let adShows=0,adDestroyed=0,adClosed=()=>{};let calls=0;const ctx={fillStyle:'',font:'',textAlign:'',scale:()=>{},measureText:(t:string)=>({width:Array.from(t).reduce((s,c)=>s+(/[\x00-\x7F]/.test(c)?7:12),0)}),
  fillRect:(x:number,y:number,w:number,h:number)=>rects.push({x,y,w,h,fill:ctx.fillStyle}),clearRect:()=>{draw.length=0;rects.length=0;},fillText:(text:string,x:number,y:number)=>draw.push({text:String(text),x,y})};
 const wx={
  getWindowInfo:()=>({windowWidth:width,windowHeight:height,pixelRatio:1,safeArea:{top:44,bottom:594}}),
  getPerformance:()=>({now:()=>Number(process.hrtime.bigint()/1000n)}),
  createCanvas:()=>({width,height,getContext:()=>ctx}),
  getStorageSync:(k:string)=>storage.get(k),setStorageSync:(k:string,v:any)=>storage.set(k,v),
  onTouchEnd:(fn:any)=>{touch=fn;},onShow:(fn:any)=>{onShow=fn;},onHide:(fn:any)=>{hide=fn;},
  getLaunchOptionsSync:()=>({query:{}}),
  __battleSyntheticAd:(unit:string)=>{assert.equal(unit,'native-synthetic-unit');return{load:async()=>{},show:async()=>{adShows++;},onClose:(f:()=>void)=>{adClosed=f;},onError:()=>{},destroy:()=>{adDestroyed++;}};},
  createInterstitialAd:()=>{throw Error('Real ad API must not be used in synthetic build');},
  showModal:({success}:any)=>success({confirm:true,content:modalContent}),
  setClipboardData:({data,success}:any)=>{copied=data;success?.();},
  shareAppMessage:(x:any)=>{shared=x;},
  request:(o:any)=>{calls++;const c=new AbortController();void fetch(o.url,{method:o.method,headers:o.header,body:typeof o.data==='string'?o.data:o.data===undefined?undefined:JSON.stringify(o.data),signal:c.signal}).then(async r=>o.success({statusCode:r.status,header:Object.fromEntries(r.headers),data:await r.text()})).catch(e=>o.fail({errMsg:e.name}));return{abort:()=>c.abort()};},
  connectSocket:(o:any)=>{const ws=new WebSocket(o.url,o.protocols??[]);sockets.add(ws);ws.binaryType='arraybuffer';ws.on('error',()=>{});ws.on('close',()=>sockets.delete(ws));return{
   onOpen:(f:any)=>ws.on('open',()=>f({})),onMessage:(f:any)=>ws.on('message',data=>f({data})),onClose:(f:any)=>ws.on('close',(code,reason)=>f({code,reason:String(reason)})),onError:(f:any)=>ws.on('error',()=>f({errMsg:'test transport error'})),
   send:({data,success,fail}:any)=>{if(typeof data!=='string')assert.equal(Object.prototype.toString.call(data),'[object ArrayBuffer]');if(ws.readyState!==WebSocket.OPEN){fail?.({errMsg:'closed'});return;}ws.send(data,e=>e?fail?.({errMsg:'send failed'}):success?.({}));},
   close:({code=1000,reason=''}:any)=>{try{ws.close(code,reason);}catch{ws.close();}}
  };},
 };
 const v=vm.createContext({wx,console:{log:()=>{},info:()=>{},warn:()=>{},error:()=>{}},ArrayBuffer,Uint8Array,Int8Array,Uint16Array,Int16Array,Uint32Array,Int32Array,Float32Array,Float64Array,DataView,setTimeout,clearTimeout,setInterval:(fn:()=>void,ms:number)=>{const t=setInterval(fn,ms);timers.add(t);return t;},clearInterval:(t:ReturnType<typeof setInterval>)=>{timers.delete(t);clearInterval(t);}});
 vm.runInContext(bundle,v,{filename:'product-game.js',timeout:5000});
 return {get lines(){return draw.map(d=>d.text);},draw,rects,calls:()=>calls,has:(s:string)=>draw.some(v=>v.text===s),enabled:(s:string)=>{const t=draw.find(v=>v.text===s);if(!t)return false;const r=rects.findLast(v=>v.x>0&&t.x>=v.x&&t.x<v.x+v.w&&t.y>=v.y&&t.y<v.y+v.h);return !!r&&r.fill!=='#384052';},setInput:(s:string)=>{modalContent=s;},share:()=>shared,copied:()=>copied,adShows:()=>adShows,adDestroyed:()=>adDestroyed,closeAd:()=>adClosed(),launch:(query:any)=>onShow({query}),
 click(s:string){const label=draw.find(d=>d.text===s);assert.ok(label,'Missing UI label '+s+' among '+draw.map(d=>d.text).join('|'));const rect=rects.findLast(r=>r.x>0&&label.x>=r.x&&label.x<r.x+r.w&&label.y>=r.y&&label.y<r.y+r.h);assert.ok(rect,'Missing button for '+s);touch({changedTouches:[{clientX:rect.x+rect.w/2,clientY:rect.y+rect.h/2}]});},
 drop(){hide();for(const ws of sockets)ws.terminate();onShow({});},
 stop(){for(const t of timers)clearInterval(t);for(const ws of sockets)ws.terminate();}
 };
}
const ready=(x:ReturnType<typeof device>,round:number)=>x.has('第 '+round+' / 5 题')&&x.lines.some(s=>/^剩余约：[1-9]\d*秒$/.test(s));
async function finish(players:ReturnType<typeof device>[]){
 for(let i=1;i<=5;i++){await wait(()=>players.every(p=>ready(p,i)),'round '+i);for(const p of players){const option=p.lines.find(s=>s.startsWith('1. '));assert.ok(option);p.click(option);}}
 await wait(()=>players.every(p=>p.lines.some(s=>['获胜','平局','本局惜败'].includes(s))),'final result');
}
test('actual full Canvas product: profile, bot, random, friend share/ready, settlement and second-confirm exit', {timeout:65000},async()=>{
 const server=await createBattleServer(cfg);const devices:ReturnType<typeof device>[]=[];
 try{
  execFileSync(process.execPath,['scripts/build-minigame.mjs'],{env:{...process.env,BG_CLIENT_VARIANT:'product',BG_SYNTHETIC_AD_TEST:'yes',BG_CLIENT_MODE:'local-test',BG_CLIENT_ENDPOINT:server.url,BG_CLIENT_FIXTURE_KEY:'native-product-key'},stdio:'pipe'});
  const source=await readFile('dist/minigame/game.js','utf8');assert.ok(!source.includes('联合国教科文组织于哪一年')&&!source.includes('ISOLATED_SAMPLE_ONLY'));
  const make=(id:string)=>{const d=device(source,id);devices.push(d);d.click('了解并继续登录');return d;};
  const staff=await fetch(server.url+'/ops/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'native-ad',secret:adStaffSecret})}).then(r=>r.json());
  const op=async(path:string,body:unknown)=>{const r=await fetch(server.url+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+staff.token},body:JSON.stringify(body)});assert.ok(r.ok,path+' '+r.status);return r.json();};
  const proposal=await op('/ops/ads/proposals',{expectedRev:1,policy:{enabled:true,unit:'native-synthetic-unit',minIntervalMs:60000,authorizationRef:'local-native-synthetic-proof'},reason:'仅隔离Canvas实际点击测试',evidence:'合成证据',clientRef:randomUUID()});
  await op('/ops/ads/proposals/'+proposal.id+'/decision',{expectedRev:1,decision:'approve',note:'确认合成适配，不触发真实广告'});
  const bot=make('native-single');await wait(()=>bot.enabled('随机真人 1V1'),'startup authoritative catalog');assert.ok(bot.has('随机真人 1V1')&&bot.has('单人对战 · 电脑')&&bot.has('创建好友房'));assert.ok(bot.draw.find(d=>d.text==='知识对战')!.y>44);
  bot.click('个人资料');await wait(()=>bot.has('保存资料'),'profile');bot.setInput('答题达人');bot.click('玩家');await wait(()=>bot.has('答题达人'),'profile edit rendered');bot.click('保存资料');await wait(()=>bot.has('资料已保存'),'profile saved');bot.click('退出登录');await wait(()=>bot.has('已退出登录'),'logout');bot.click('个人资料');await wait(()=>bot.has('答题达人'),'same identity profile restored');bot.click('返回大厅');await wait(()=>bot.enabled('单人对战 · 电脑'),'home after profile');
  bot.click('当前专题：通识  ·  切换');bot.click('单人对战 · 电脑');await finish([bot]);assert.ok(bot.lines.some(s=>s.includes('电脑')));
  await wait(()=>bot.enabled('可选合成广告测试'),'actual isolated ad button');const shownScore=bot.lines.find(s=>/^\d+  :  \d+$/.test(s));bot.click('可选合成广告测试');await wait(()=>bot.adShows()===1,'actual native synthetic show');bot.closeAd();await wait(()=>bot.adDestroyed()===1&&bot.has(shownScore!),'close preserves real settled screen');bot.click('返回大厅');await wait(()=>bot.enabled('随机真人 1V1'),'bot lobby');
  const a=make('native-random-a'),b=make('native-random-b');await wait(()=>a.enabled('随机真人 1V1')&&b.enabled('随机真人 1V1'),'both authoritative catalogs');a.click('随机真人 1V1');b.click('随机真人 1V1');await finish([a,b]);assert.ok(a.has('平局')&&b.has('平局'));
  a.click('分享本局成绩');await wait(()=>a.share()?.query?.startsWith('battleShare='),'explicit settled score share');const share=decodeURIComponent(a.share().query.split('=')[1]);
  a.click('返回大厅');b.click('返回大厅');await wait(()=>a.enabled('创建好友房')&&b.enabled('输入好友邀请码'),'random lobby');
  b.launch({battleShare:share});b.click('查看收到的成绩分享');await wait(()=>b.has('好友分享的成绩')&&b.lines.some(s=>/^\d+ : \d+$/.test(s)),'round trip result sharing');b.click('返回大厅');
  a.click('战绩 / 排行 / 设置');await wait(()=>a.lines.some(s=>s.includes('3 竞技积分')),'server-derived growth rendered');a.click('历史战绩');await wait(()=>a.lines.some(s=>s.startsWith('真人匹配 · 平局 ')),'actual settled history');a.click(a.lines.find(s=>s.startsWith('真人匹配 · 平局 '))!);await wait(()=>a.has('平局'),'historical result');a.click('返回大厅');await wait(()=>a.enabled('战绩 / 排行 / 设置'),'history return');
  a.click('战绩 / 排行 / 设置');await wait(()=>a.enabled('排行榜'),'center rank');a.click('排行榜');await wait(()=>a.has('我的排名 1 · 3 积分'),'actual leaderboard');a.click('好友榜（微信开放数据域）');await wait(()=>a.enabled('返回个人中心')&&a.lines.some(s=>s.includes('尚未取得真实微信好友')),'honest unavailable official capability');a.click('返回个人中心');await wait(()=>a.enabled('音乐 / 音效设置'),'settings entry');
  a.click('音乐 / 音效设置');await wait(()=>a.enabled('背景音乐：开'),'settings persisted start');a.click('背景音乐：开');await wait(()=>a.enabled('背景音乐：关')&&a.has('操作音效：开'),'independent switch');a.click('返回个人中心');await wait(()=>a.enabled('音乐 / 音效设置'),'settings return');a.click('音乐 / 音效设置');await wait(()=>a.enabled('背景音乐：关'),'saved audio preference returns');a.click('返回个人中心');await wait(()=>a.enabled('反馈与处理进度'),'feedback center');
  a.click('反馈与处理进度');await wait(()=>a.enabled('提交意见'),'feedback form');a.setInput('希望优化题目显示');a.click('提交意见');await wait(()=>a.enabled('返回个人中心')&&a.lines.some(s=>s.startsWith('待处理 · 希望优化题目')),'feedback stored and read back');a.click('返回个人中心');await wait(()=>a.enabled('返回大厅'),'return center');a.click('返回大厅');await wait(()=>a.enabled('创建好友房')&&b.enabled('输入好友邀请码'),'after growth and feedback');
  a.click('创建好友房');try{await wait(()=>a.has('邀请微信好友')&&a.has('我准备好了'),'friend host');}catch(e){console.log('friend host UI',a.lines);throw e;}a.click('邀请微信好友');assert.ok(a.share()?.query?.startsWith('battleInvite='));const token=decodeURIComponent(a.share().query.split('=')[1]);a.click('复制邀请码');assert.equal(a.copied(),token);
  b.launch({battleInvite:token});b.click('加入收到的好友邀请');await wait(()=>b.has('我准备好了')&&a.has('我准备好了'),'friend guest');
  a.click('我准备好了');await wait(()=>a.has('取消准备'),'host ready');b.click('我准备好了');await finish([a,b]);assert.ok(a.has('平局')&&b.has('平局'));
  a.click('再来一局');await wait(()=>a.has('等待对方确认 · 取消'),'rematch confirmation');b.click('再来一局');await wait(()=>ready(a,1)&&ready(b,1),'same partner new match');
  a.click('退出本局');await wait(()=>a.has('确认退出本局？'),'confirmation');a.click('继续对战');await wait(()=>ready(a,1),'confirmation cancellation retains match');
  a.click('退出本局');a.click('确认退出');await wait(()=>b.has('本局已中止'),'actual second-confirm abort');
  const rows=await server.store.pool.query("select m.mode,m.phase,r.match_id from bg_match m left join bg_result r on r.match_id=m.id where m.app_id='native-product' order by m.opened_ms");
  assert.deepEqual(rows.rows.map(r=>[r.mode,r.phase,!!r.match_id]).sort(),[['bot','finished',true],['friend','aborted',false],['friend','finished',true],['random','finished',true]].sort());
  assert.ok(devices.every(d=>d.calls()>0));assert.equal(bot.adShows(),1);assert.equal((await server.store.pool.query("select count(*)::int n from bg_ad_event where event='show'")).rows[0].n,1);console.log('M1 native actual three modes and identity, profile, invitation UI, ready, rematch and confirmation: 3 settlements + one abort, no phantom matches');
 }finally{for(const d of devices)d.stop();await server.stop();}
});
