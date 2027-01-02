import {randomBytes} from 'node:crypto';
import net from 'node:net';
import express from 'express';
import pg from 'pg';
import {Server,Room,QueueRoom,matchMaker,ClientState,type Client as ServerClient,type QueueOptions,type QueueMatchGroup} from '@colyseus/core';
import {WebSocketTransport} from '@colyseus/ws-transport';
import {schema,t} from '@colyseus/schema';
import {z} from 'zod';
import {createAdService,type AdsConfig} from './domain/ads.ts';
import {privacyList,newPrivacyRequest,ownPrivacyRequest} from './domain/privacy.ts';
import {registerOpsRoutes,type OpsConfig} from './ops/index.ts';
import {myGrowth,history,ranking,weekStart,createShare,getShare,friendSync,type FriendSyncProvider} from './domain/growth.ts';
import {BattleStore,type Rule,type Match,type MatchMode,type Question} from './db.ts';
import {bankTopicKey,validTopic} from './domain/keys.ts';
import {botAction,validDifficulty,type BotDifficulty} from './domain/bot.ts';
import {readFile} from 'node:fs/promises';
import {createAuthService,type AuthConfig,type Principal} from './auth.ts';
import {fixtureQuestions,m0Rule} from './fixtures.ts';
import {MATCH_SEAT_GRACE_MS} from '../../../packages/rules/recovery.ts';
import {requireM0Database,M0TestScope} from './isolated-db.ts';

export interface EligibilityDecision{status:'ALLOW'|'DENY'|'UNKNOWN';validUntil:number;reason:string;policyVersion:string}
export interface Config{connectionString:string;auth:AuthConfig;rule?:Rule;seed?:boolean;port?:number;testScope?:M0TestScope;product?:boolean;inviteTtlMs?:number;qualification?:(principal:Principal)=>Promise<EligibilityDecision>;botSeed?:string;ops?:OpsConfig;friendProvider?:FriendSyncProvider;ads?:AdsConfig}
type Claim={queueSession:string;stage:'queued'|'reserved'|'active';roomId?:string;mode?:MatchMode;expiresAt?:number};
type Invite={room:Awaited<ReturnType<typeof matchMaker.createRoom>>;host:string;topic:string;expiresAt:number;guest?:string;token:string};
const tokenFrom=(req:express.Request)=>/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('authorization')||'')?.[1];
const Intent=z.string().regex(/^[A-Za-z0-9_-]{8,80}$/);
const Topic=z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/);
const Direct=z.object({intentId:Intent,topic:Topic,difficulty:z.enum(['easy','normal','hard']).optional()}).strict();
const FriendJoin=z.object({intentId:Intent,invite:z.string().regex(/^[A-Za-z0-9_-]{24}$/)}).strict();
const Cancel=z.object({intentId:Intent}).strict();
const ProfileBody=z.object({displayName:z.string().trim().min(1).max(20).regex(/^[^\p{C}\r\n]+$/u),avatar:z.enum(['blue','gold','green','pink']),revision:z.number().int().positive()}).strict();
const State=schema({phase:t.string(),revision:t.int32()});
const Body=z.object({id:z.string().min(1).max(80),fixtureKey:z.string().max(256)});
const WechatBody=z.object({code:z.string().min(1).max(256)});
const Answer=z.object({matchId:z.string().uuid(),roundNo:z.number().int().nonnegative(),optionId:z.string().min(1).max(80),attemptId:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()}).strict();
const ViewSync=z.object({syncId:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).strict();
async function freePort(){const s=net.createServer();await new Promise<void>((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)});const port=(s.address() as net.AddressInfo).port;await new Promise<void>(resolve=>s.close(()=>resolve()));return port;}
export async function createM0Server(config:Config){
 const connectionString=requireM0Database(config.connectionString);
 if(config.testScope!==undefined&&!(config.testScope instanceof M0TestScope))throw new Error('Invalid M0 test scope');
 const pool=config.testScope?await config.testScope.pool(connectionString):new pg.Pool({connectionString});
 const store=new BattleStore(pool);
 const product=config.product===true,defaultTopic=product?'general':'m0';
 const scopedTopic=(topic:string)=>product?bankTopicKey(config.auth.mode,config.auth.appId,topic):topic;
 const inviteTtl=Math.max(1000,Math.min(config.inviteTtlMs??300000,900000));
 let scopeLock:pg.PoolClient|undefined;
 try{
  if(product){
   // Exactly one authoritative game process per isolated app/schema; do not abort somebody else's live matches.
   scopeLock=await pool.connect();const lock=(await scopeLock.query("select pg_try_advisory_lock(hashtext(current_schema()),hashtext($1)) as ok",[JSON.stringify([config.auth.mode,config.auth.appId])])).rows[0];if(!lock.ok)throw Error('Battle server already running for this app');
  }
  await store.migrate();
  if(product)await store.abortOrphaned(config.auth.mode,config.auth.appId);
  if(config.seed){
   if(product){
    const sample=JSON.parse(await readFile(new URL('./domain/sample-content.json',import.meta.url),'utf8')) as {topics:Record<string,Question[]>;status:string};
    if(sample.status!=='ISOLATED_SAMPLE_ONLY')throw Error('Unapproved sample manifest');
    for(const [topic,questions] of Object.entries(sample.topics)){
     const key=scopedTopic(topic);if(!(await pool.query('select topic from bg_bank where topic=$1',[key])).rowCount)await store.publish(key,key+':sample-v1',questions);
    }
   }else if(!(await pool.query('select topic from bg_bank where topic=$1',['m0'])).rowCount)await store.publish('m0','m0-sample-1',fixtureQuestions);
  }
 }catch(e){scopeLock?.release(true);await pool.end();throw e}
 const auth=createAuthService(store,config.auth),rule=config.rule??m0Rule;
 const internalKey=randomBytes(32).toString('hex');
 const claims=new Map<string,Claim>(),invites=new Map<string,Invite>(),joinAttempts=new Map<string,{count:number;until:number}>();
 const eligibility=async(p:Principal):Promise<EligibilityDecision>=>{
  // Only explicit isolated test/experience configurations exist; no formal eligibility is inferred from login.
  if(!product||!config.qualification)return {status:'ALLOW',validUntil:Date.now()+1000,reason:'ISOLATED_ONLY',policyVersion:'isolated-v1'};
  try{const d=await Promise.race([config.qualification(p),new Promise<never>((_,reject)=>setTimeout(()=>reject(Error('Qualification timeout')),2000))]);if(!d||!['ALLOW','DENY','UNKNOWN'].includes(d.status)||!Number.isFinite(d.validUntil)||typeof d.reason!=='string'||typeof d.policyVersion!=='string')throw Error('Invalid decision');return d;}catch{return {status:'UNKNOWN',validUntil:0,reason:'PROVIDER_UNAVAILABLE',policyVersion:'unavailable'};}
 };
 const requirePrincipal=async(token:unknown)=>{const p=await auth.authenticate(token);if(!p)return null;const d=await eligibility(p);return d.status==='ALLOW'&&Number.isFinite(d.validUntil)&&d.validUntil>Date.now()?p:null;};
 const liveClaim=(id:string)=>{const c=claims.get(id);if(c?.stage==='reserved'&&c.expiresAt!==undefined&&c.expiresAt<=Date.now()){claims.delete(id);return undefined;}return c;};
 const topicExists=async(topic:string)=>validTopic(topic)&&(await pool.query('select 1 from bg_bank where topic=$1',[scopedTopic(topic)])).rowCount===1;
 const revokeRoomInvite=(roomId:string)=>{for(const [token,record] of invites)if(record.room.roomId===roomId)invites.delete(token);};
 const directClaim=(p:Principal,intentId:string,mode:MatchMode)=>{if(liveClaim(p.playerId))return null;const claim:Claim={queueSession:intentId,stage:'reserved',mode,expiresAt:Date.now()+15000};claims.set(p.playerId,claim);return claim;};
 const removeClaim=(id:string,claim:Claim)=>{if(claims.get(id)===claim)claims.delete(id);};
 const joinAttempt=(id:string)=>{const now=Date.now();if(joinAttempts.size>2000)for(const [k,v] of joinAttempts)if(v.until<=now)joinAttempts.delete(k);if(joinAttempts.size>5000&&!joinAttempts.has(id))return false;let r=joinAttempts.get(id);if(!r||r.until<=now){r={count:0,until:now+60000};joinAttempts.set(id,r);}return ++r.count<=12;};
 class MatchRoom extends Room {
  maxClients=2;
  state=new State({phase:'waiting',revision:0});
  allowed:string[]=[];
  mode:MatchMode='random';
  topic=defaultTopic;
  botId:string|undefined;
  difficulty:BotDifficulty='normal';
  botSeed='';
  botTimer:ReturnType<typeof setTimeout>|undefined;
  botScheduledKey='';
  qualificationTimer:ReturnType<typeof setInterval>|undefined;
  readyPlayers=new Set<string>();
  rematchReady=new Set<string>();
  rematchDispatched=false;
  rematchClosed:'PEER_LEFT'|'REMATCH_UNAVAILABLE'|null=null;
  qualificationPending=false;
  playerNames=new Map<string,string>();
  users=new Map<string,Principal>();
  online=new Set<string>();
  // Synchronous ingress accounting is distinct from the async database FIFO.
  timelyPending=new Map<string,number>();
  current:Match|null=null;
  waitReason:string|null=null;
  serial:Promise<void>=Promise.resolve();
  timer:ReturnType<typeof setTimeout>|undefined;
  waitingTimer:ReturnType<typeof setTimeout>|undefined;
  disposed=false;
  async onCreate(opts:any){
   const mode:MatchMode=opts?.mode??'random';
   const topic=opts?.topic??defaultTopic;
   if(opts?.internalKey!==internalKey||!['random','friend','bot'].includes(mode)||!Array.isArray(opts.allowed)||opts.allowed.length!==(mode==='friend'&&opts.rematch!==true?1:2)||new Set(opts.allowed).size!==opts.allowed.length||!validTopic(topic))throw new Error('Authorized reservation required');
   if(mode!=='random'&&!product)throw new Error('Product mode unavailable');
   this.mode=mode;this.topic=topic;this.allowed=[...opts.allowed];this.botId=mode==='bot'?opts.botId:undefined;
   if(mode==='bot'&&(!this.botId||!this.allowed.includes(this.botId)||!validDifficulty(opts.difficulty)))throw Error('Invalid bot seat');
   if(mode==='bot')this.maxClients=1;if(mode==='friend'&&opts.rematch===true)for(const id of this.allowed)this.readyPlayers.add(id);
   this.difficulty=validDifficulty(opts.difficulty)?opts.difficulty:'normal';this.botSeed=config.botSeed??randomBytes(24).toString('hex');
   await this.setPrivate(true);this.seatReservationTimeout=15;
   this.waitingTimer=setTimeout(()=>{void this.enqueue(async()=>{
    if(!this.current&&!this.waitReason){this.waitReason='MATCH_EXPIRED';revokeRoomInvite(this.roomId);await this.broadcastViews();}
   });},mode==='friend'?inviteTtl:15000);
   if(product)this.qualificationTimer=setInterval(()=>{
    if(this.qualificationPending||this.disposed)return;this.qualificationPending=true;
    void this.enqueue(async()=>{if(this.current&&(this.current.phase==='open'||this.current.phase==='reveal'))await this.progress();else if(!this.current&&this.users.size){const qualified=(await Promise.all([...this.users.values()].map(p=>requirePrincipal(p.token)))).every(Boolean);if(!qualified&&!this.waitReason){this.waitReason='QUALIFICATION_UNKNOWN';revokeRoomInvite(this.roomId);await this.broadcastViews();}}}).finally(()=>{this.qualificationPending=false;});
   },500);
   this.onMessage('ready',(client,data)=>{
    if(this.mode!=='friend'||typeof data?.ready!=='boolean')return;
    void this.enqueue(async()=>{const p=this.users.get(client.sessionId);if(!p||this.current||this.waitReason||!(await requirePrincipal(p.token)))return;if(data.ready)this.readyPlayers.add(p.playerId);else this.readyPlayers.delete(p.playerId);await this.tryStart();});
   });
   this.onMessage('rematch',(client,data)=>{
    if(!product||typeof data?.ready!=='boolean')return;
    void this.enqueue(async()=>{const p=this.users.get(client.sessionId);if(!p||this.current?.phase!=='finished'||this.rematchDispatched||this.rematchClosed||!(await requirePrincipal(p.token)))return;if(data.ready)this.rematchReady.add(p.playerId);else this.rematchReady.delete(p.playerId);await this.tryRematch();});
   });
   this.onMessage('view',(client,data)=>{
    // A correlated read is serialized behind any received answer, as ordinary
    // snapshots are. The ID is echoed only to this requesting seat.
    const sync=ViewSync.safeParse(data);void this.enqueue(()=>this.sendView(client,sync.success?sync.data.syncId:undefined));
   });
   this.onMessage('clock',(client,data)=>{
    if(this.users.has(client.sessionId)&&typeof data?.requestId==='number'&&Number.isSafeInteger(data.requestId))client.send('clock',{requestId:data.requestId,serverTime:Date.now()});
   });
   this.onMessage('answer',(client,data)=>{
    // Capture the server receive time and admitted round before touching the promise queue.
    // A later DB lock cannot turn a timely accepted input into a late one.
    const received=Date.now(),p=this.users.get(client.sessionId),a=Answer.safeParse(data),m=this.current;
    const admission=a.success&&p&&m&&m.phase==='open'&&m.id===a.data.matchId&&m.round===a.data.roundNo&&
      received>=m.openedAt&&received<m.deadline&&m.pack[m.round]?.options.some(o=>o.id===a.data.optionId)?this.pendingKey(m.id,m.round):null;
    if(admission)this.timelyPending.set(admission,(this.timelyPending.get(admission)??0)+1);
    void this.enqueue(async()=>{
     let response:{status:string;selectedOptionId?:string};
     try{
      if(!p||!(await requirePrincipal(p.token)))response={status:'denied'};
      else if(!a.success||!this.current||this.current.id!==a.data.matchId)response={status:'invalid'};
      else response=await store.answer(this.current.id,a.data.roundNo,p.playerId,a.data.optionId,received);
     }finally{
      if(admission){const pending=(this.timelyPending.get(admission)??1)-1;if(pending>0)this.timelyPending.set(admission,pending);else this.timelyPending.delete(admission);}
     }
     client.send('answerAck',{...response,...(a.success?{matchId:a.data.matchId,roundNo:a.data.roundNo,...(a.data.attemptId!==undefined?{attemptId:a.data.attemptId}:{})}:{})});
     // Invalid/denied inputs also drain the queue so a due round never hangs.
     await this.progress();
    });
   });
  }
  async cancelReserved(key:string,player:string){
   if(key!==internalKey||this.current||!this.allowed.includes(player))return;
   await this.enqueue(async()=>{if(!this.current){this.waitReason='PLAYER_LEFT';revokeRoomInvite(this.roomId);await this.broadcastViews();}});
  }
  async tryRematch(){
   if(this.current?.phase!=='finished'||this.rematchDispatched||this.rematchClosed)return;
   const people=[...this.users.values()],humans=this.allowed.filter(id=>id!==this.botId);
   if(!this.bothOnline()||!humans.every(id=>this.rematchReady.has(id))){await this.broadcastViews();return;}
   const qualified=(await Promise.all(people.map(p=>requirePrincipal(p.token)))).every(Boolean);
   if(!qualified){this.rematchClosed='REMATCH_UNAVAILABLE';this.rematchReady.clear();await this.broadcastViews();return;}
   if(!this.bothOnline()){await this.broadcastViews();return;}
   const oldClaims=people.map(p=>claims.get(p.playerId));
   if(oldClaims.some(c=>!c||c.roomId!==this.roomId||c.stage!=='active')){this.rematchClosed='REMATCH_UNAVAILABLE';this.rematchReady.clear();await this.broadcastViews();return;}
   this.rematchDispatched=true;
   let nextRoomId:string|undefined;
   const nextClaims:Claim[]=people.map(p=>({queueSession:'rematch-'+randomBytes(12).toString('hex'),stage:'reserved',mode:this.mode,expiresAt:Date.now()+15000}));
   try{
    const nextRoom=await matchMaker.createRoom('m0quiz',{internalKey,allowed:this.allowed,mode:this.mode,topic:this.topic,botId:this.botId,difficulty:this.difficulty,rematch:true});
    nextRoomId=nextRoom.roomId;
    if(!this.bothOnline()||people.some((p,i)=>claims.get(p.playerId)!==oldClaims[i]))throw Error('Rematch cancelled');
    for(const [i,p] of people.entries()){const c=nextClaims[i]!;c.roomId=nextRoom.roomId;claims.set(p.playerId,c);}
    const seats=await Promise.all(people.map(p=>matchMaker.reserveSeatFor(nextRoom,{},p)));
    if(!this.bothOnline()||people.some((p,i)=>claims.get(p.playerId)!==nextClaims[i]))throw Error('Rematch cancelled');
    for(const c of this.clients){const p=this.users.get(c.sessionId),i=people.findIndex(v=>v.playerId===p?.playerId);if(i>=0)c.send('rematchSeat',{seat:seats[i],mode:this.mode,topic:this.topic});}
   }catch{
    for(const [i,p] of people.entries())if(claims.get(p.playerId)===nextClaims[i])claims.set(p.playerId,oldClaims[i]!);
    if(nextRoomId)for(const p of people)await matchMaker.remoteRoomCall(nextRoomId,'cancelReserved',[internalKey,p.playerId]).catch(()=>{});
    this.rematchDispatched=false;this.rematchReady.clear();for(const c of this.clients)c.send('rematchError',{reason:'REMATCH_UNAVAILABLE'});await this.broadcastViews();
   }
  }
  async bindFriend(key:string,guest:string){
   if(key!==internalKey||this.mode!=='friend'||this.current||this.waitReason||this.allowed.length!==1||this.allowed.includes(guest))throw Error('Invitation unavailable');
   this.allowed.push(guest);await this.enqueue(()=>this.broadcastViews());
  }
  async unbindFriend(key:string,guest:string){
   if(key!==internalKey||this.current||this.mode!=='friend')return;
   if(![...this.users.values()].some(p=>p.playerId===guest)){this.allowed=this.allowed.filter(id=>id!==guest);this.readyPlayers.delete(guest);}
  }
  pendingKey(matchId:string,round:number){return matchId+':'+round;}
  hasTimelyPending(matchId:string,round:number){return (this.timelyPending.get(this.pendingKey(matchId,round))??0)>0;}
  enqueue(fn:()=>Promise<void>){
   const task=this.serial.then(async()=>{if(!this.disposed)await fn();});
   this.serial=task.catch(async()=>{this.waitReason='SERVER_ERROR';if(this.current)await store.abort(this.current.id).catch(()=>{});this.state.phase='aborted';for(const c of this.clients)c.send('view',{phase:'aborted',reason:'SERVER_ERROR'});clearTimeout(this.timer);});
   return this.serial;
  }
  async onJoin(client:ServerClient,_options:any,principal?:unknown){
   const p=await requirePrincipal((principal as Principal|undefined)?.token);
   const claim=p&&liveClaim(p.playerId);
   if(this.waitReason||!p||!this.allowed.includes(p.playerId)||!claim||claim.stage!=='reserved'||claim.roomId!==this.roomId||Array.from(this.users.values()).some(v=>v.playerId===p.playerId))throw new Error('Invalid seat');
   if(client.state===ClientState.LEAVING||client.state===ClientState.CLOSED)throw new Error('Disconnected seat');
   this.users.set(client.sessionId,p);this.online.add(client.sessionId);claim.stage='active';if(product){const profile=await store.profile(p.playerId,p.environment,p.appId);this.playerNames.set(p.playerId,profile?.displayName??'玩家');}
   await this.enqueue(()=>this.tryStart());
  }
  bothOnline(){
   const humans=this.allowed.filter(id=>id!==this.botId);
   return this.allowed.length===2&&this.online.size===humans.length&&humans.every(id=>[...this.users].some(([sid,p])=>p.playerId===id&&this.online.has(sid)&&this.clients.some(c=>c.sessionId===sid&&c.state!==ClientState.LEAVING&&c.state!==ClientState.CLOSED)))&&(this.mode!=='friend'||humans.every(id=>this.readyPlayers.has(id)));
  }
  async tryStart(){
   if(!this.current&&!this.waitReason&&this.bothOnline()){
    const all=[...this.users.values()];
    const qualified=(await Promise.all(all.map(p=>requirePrincipal(p.token)))).every(Boolean);
    if(this.bothOnline()){
     if(!qualified)this.waitReason='QUALIFICATION_UNKNOWN';
     else {
      const res=await store.startMatch(this.roomId,scopedTopic(this.topic),this.allowed,rule,Date.now(),()=>this.bothOnline()&&!this.waitReason,product?{mode:this.mode,topic:this.topic,environment:auth.mode,appId:auth.appId}:undefined);
      if(res.ok){this.current=res.match;clearTimeout(this.waitingTimer);revokeRoomInvite(this.roomId);}
      else if(res.reason!=='SEAT_NOT_READY')this.waitReason=res.reason;
     }
    }
   }
   if(this.current)await this.progress();else await this.broadcastViews();
  }
  async adScene(key:string,playerId:string,matchId:string){return key===internalKey&&this.current?.id===matchId&&this.current.phase==='finished'&&!this.rematchDispatched&&!this.rematchReady.has(playerId)&&[...this.users].some(([sid,p])=>p.playerId===playerId&&this.online.has(sid));}
  async sendView(c:ServerClient,syncId?:number){
   const p=this.users.get(c.sessionId);if(!p)return;
   if(!(await requirePrincipal(p.token))){c.send('view',{phase:'aborted',reason:'QUALIFICATION_UNKNOWN'});return;}
   let view:any=this.current?await store.view(this.current.id,p.playerId):{phase:'waiting',reason:this.waitReason};
   if(product&&view){
    view.mode=this.mode;view.topic=this.topic;
    if(!this.current)view={...view,ready:this.readyPlayers.has(p.playerId),seats:this.allowed.map(id=>({self:id===p.playerId,bot:id===this.botId,online:id===this.botId||[...this.users].some(([sid,v])=>v.playerId===id&&this.online.has(sid)),ready:this.readyPlayers.has(id)}))};
    else {view.participants=view.participants.map((q:any)=>({...q,isBot:q.id===this.botId,displayName:q.id===this.botId?'电脑':this.playerNames.get(q.id)??'玩家'}));if(this.current.phase==='finished'){view.myRematchReady=this.rematchReady.has(p.playerId);view.opponentRematchReady=this.mode==='bot'||this.allowed.filter(id=>id!==p.playerId).every(id=>this.rematchReady.has(id));view.rematchDispatched=this.rematchDispatched;view.rematchStatus=this.rematchClosed?'closed':this.rematchDispatched?'dispatched':this.bothOnline()?'available':'reconnecting';view.rematchReason=this.rematchClosed;}}
   }
   c.send('view',view&&syncId!==undefined?{...view,syncId}:view);
  }
  async broadcastViews(){for(const c of this.clients)await this.sendView(c);}
  async progress(){
   if(!this.current)return;
   const active=this.current.phase==='open'||this.current.phase==='reveal';
   if(active&&!(await Promise.all([...this.users.values()].map(p=>requirePrincipal(p.token)))).every(Boolean)){await store.abort(this.current.id);}
   let m=await store.getMatch(this.current.id);if(!m)return;
   if(m.phase==='open'){
    const id=m.id,round=m.round;
    const drained=()=>!this.hasTimelyPending(id,round);
    if(drained())m=await store.closeRound(id,Date.now(),drained)??m;
   }
   else if(m.phase==='reveal')m=await store.next(m.id,Date.now())??m;
   this.current=m;this.state.phase=m.phase;this.state.revision=m.revision;await this.broadcastViews();clearTimeout(this.timer);
   if(this.botId&&m.phase==='open')this.scheduleBot(m);else{clearTimeout(this.botTimer);this.botScheduledKey='';}
   if(m.phase==='open'||m.phase==='reveal'){
    const due=m.phase==='open'?m.deadline:(m.revealUntil??Date.now());
    // No busy timer while a due round is draining timely ingress: every handler
    // calls progress when its slot drains. Otherwise keep the one authoritative timer.
    if(m.phase!=='open'||due>Date.now()||!this.hasTimelyPending(m.id,m.round))
     this.timer=setTimeout(()=>{void this.enqueue(()=>this.progress());},Math.max(5,due-Date.now()));
   }
  }
  scheduleBot(m:Match){
   if(!this.botId)return;
   const key=this.pendingKey(m.id,m.round);if(this.botScheduledKey===key)return;
   this.botScheduledKey=key;clearTimeout(this.botTimer);
   const q=m.pack[m.round];if(!q)return;
   const action=botAction(this.botSeed,m.round,m.rule.questionMs,q.correctOptionId,q.options.map(x=>x.id),this.difficulty);
   if(!action)return;const due=m.openedAt+action.delayMs;
   this.botTimer=setTimeout(()=>{
    const received=Date.now(),current=this.current;
    if(!current||current.id!==m.id||current.round!==m.round||current.phase!=='open'||received>=m.deadline)return;
    this.timelyPending.set(key,(this.timelyPending.get(key)??0)+1);
    void this.enqueue(async()=>{try{if(this.botId)await store.answer(m.id,m.round,this.botId,action.optionId,received);}finally{const count=(this.timelyPending.get(key)??1)-1;if(count>0)this.timelyPending.set(key,count);else this.timelyPending.delete(key);}await this.progress();});
   },Math.max(0,due-Date.now()));
  }
  onDrop(client:ServerClient){this.online.delete(client.sessionId);if(product&&this.current?.phase==='finished')void this.enqueue(()=>this.broadcastViews());this.allowReconnection(client,MATCH_SEAT_GRACE_MS/1000).catch(()=>{});}
  async onReconnect(client:ServerClient){
   if(this.users.has(client.sessionId))this.online.add(client.sessionId);
   await this.enqueue(()=>product&&this.current?.phase==='finished'?this.tryRematch():this.tryStart());
  }
  async onLeave(client:ServerClient){
   this.online.delete(client.sessionId);
   await this.enqueue(async()=>{const p=this.users.get(client.sessionId);if(p){this.users.delete(client.sessionId);if(claims.get(p.playerId)?.roomId===this.roomId)claims.delete(p.playerId);}
    if(this.current&&['open','reveal'].includes(this.current.phase)){await store.abort(this.current.id);await this.progress();}
    else if(!this.current){this.waitReason='PLAYER_LEFT';revokeRoomInvite(this.roomId);await this.broadcastViews();}
    else if(product&&p&&this.current.phase==='finished'&&!this.rematchDispatched){this.rematchClosed='PEER_LEFT';this.rematchReady.clear();await this.broadcastViews();}
   });
  }
  async onDispose(){this.disposed=true;clearTimeout(this.timer);clearTimeout(this.waitingTimer);clearTimeout(this.botTimer);clearInterval(this.qualificationTimer);revokeRoomInvite(this.roomId);await this.serial.catch(()=>{});if(this.current)await store.abort(this.current.id);for(const p of this.allowed)if(claims.get(p)?.roomId===this.roomId)claims.delete(p);}
 }
 class MatchQueue extends QueueRoom {
  cycleTickInterval=100;
  topic=defaultTopic;
  static async onAuth(token:string){const p=await requirePrincipal(token);if(!p)throw new Error('Authentication required');return p;}
  async onCreate(opts:any){this.topic=opts?.topic??defaultTopic;if(!validTopic(this.topic)||(product&&!(await topicExists(this.topic))))throw Error('Unknown topic');super.onCreate({matchRoomName:'m0quiz',maxPlayers:2,allowIncompleteGroups:false,maxWaitingCyclesForPriority:5,onGroupReady:async(group:QueueMatchGroup)=>{
    const players=group.clients.map(c=>(c.auth as Principal).playerId);
    if(players.length!==2||new Set(players).size!==2)throw new Error('Invalid pair');
    const reserved=players.map((id,i)=>{const claim=claims.get(id);if(!claim||claim.stage!=='queued'||claim.queueSession!==group.clients[i]!.sessionId)throw new Error('Queue claim expired');return claim;});
    for(const claim of reserved)claim.stage='reserved';
    try{
     const room=await matchMaker.createRoom('m0quiz',{internalKey,allowed:players,mode:'random',topic:this.topic});
     if(reserved.some((claim,i)=>claims.get(players[i]!)!==claim))throw new Error('Queue cancelled');
     for(const claim of reserved)claim.roomId=room.roomId;
     return room;
    }catch(e){for(let i=0;i<players.length;i++)if(claims.get(players[i]!)===reserved[i])claims.delete(players[i]!);throw e;}
   }} satisfies QueueOptions);}
  onJoin(client:any,opts:any,principal?:unknown){
   const p=principal as Principal|undefined;if(!p||liveClaim(p.playerId)||(opts?.topic??defaultTopic)!==this.topic)throw new Error('Already queued or playing or wrong topic');
   claims.set(p.playerId,{queueSession:client.sessionId,stage:'queued',mode:'random'});super.onJoin(client,{rank:100,topic:this.topic},p);
  }
  onLeave(client:ServerClient){const p=client.auth as Principal|undefined;const claim=p&&claims.get(p.playerId);if(claim?.queueSession===client.sessionId&&claim.stage!=='active')claims.delete(p!.playerId);}
 }
 const ads=createAdService(pool,config.ads,async p=>!!(await requirePrincipal(p.token)),async(p,id)=>{
  const claim=liveClaim(p.playerId);if(!claim||claim.stage!=='active'||!claim.roomId)return false;
  try{return await matchMaker.remoteRoomCall(claim.roomId,'adScene',[internalKey,p.playerId,id])===true;}catch{return false;}
 });
 const game=new Server({transport:new WebSocketTransport(),greet:false,gracefullyShutdown:false,auth:false,express:app=>{
   if(product)app.use((_q,r,n)=>{r.set('Cache-Control','no-store');r.set('X-Content-Type-Options','nosniff');n();});
   if(product)registerOpsRoutes(app,pool,{environment:auth.mode,appId:auth.appId,authenticatePlayer:auth.authenticate,ops:config.ops,ads:config.ads});
   app.use(express.json({limit:'8kb'}));
   app.post('/auth/test',async(req,res)=>{if(auth.mode!=='local-test'){res.status(404).json({error:'not available'});return};const body=Body.safeParse(req.body);if(!body.success){res.status(400).json({error:'invalid request'});return}try{res.json(await auth.loginTest(body.data.id,body.data.fixtureKey));}catch{res.status(403).json({error:'test login rejected'});}});
   app.post('/auth/wechat',async(req,res)=>{if(auth.mode!=='wx-experience'){res.status(404).json({error:'not available'});return};const body=WechatBody.safeParse(req.body);if(!body.success){res.status(400).json({error:'invalid request'});return}try{res.json(await auth.loginWechat(body.data.code));}catch{res.status(403).json({error:'official login rejected'});}});
   if(product){
    const fail=(res:express.Response,code:number,reason:string)=>res.status(code).json({error:reason});
    app.post('/auth/logout',async(req,res)=>{await auth.logout(tokenFrom(req));res.json({loggedOut:true});});
    app.get('/catalog',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}const d=await eligibility(p);if(d.status!=='ALLOW'||!Number.isFinite(d.validUntil)||d.validUntil<=Date.now()){fail(res,403,'QUALIFICATION_UNKNOWN');return;}res.json({topics:await store.catalog(p.environment,p.appId)});});
    app.get('/me/profile',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}res.json(await store.profile(p.playerId,p.environment,p.appId));});
    app.post('/me/profile',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req)),v=ProfileBody.safeParse(req.body);if(!p){fail(res,401,'AUTH_REQUIRED');return;}if(!v.success){fail(res,400,'INVALID_PROFILE');return;}const profile=await store.saveProfile(p.playerId,p.environment,p.appId,v.data.displayName,v.data.avatar,v.data.revision);if(!profile){fail(res,409,'PROFILE_CHANGED');return;}res.json(profile);});
    app.get('/me/qualification',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}const d=await eligibility(p);res.json({status:d.status,validUntil:d.validUntil,reason:d.reason,policyVersion:d.policyVersion,isolated:true});});
    app.post('/play/bot',async(req,res)=>{
     const p=await requirePrincipal(tokenFrom(req)),body=Direct.safeParse(req.body);if(!p){fail(res,403,'QUALIFICATION_UNKNOWN');return;}if(!body.success||!(await topicExists(body.data.topic))){fail(res,400,'INVALID_TOPIC');return;}
     const claim=directClaim(p,body.data.intentId,'bot');if(!claim){fail(res,409,'ALREADY_PLAYING');return;}
     try{const difficulty=body.data.difficulty??'normal',botId=await store.botIdentity(p.environment,p.appId,difficulty);
      const room=await matchMaker.createRoom('m0quiz',{internalKey,allowed:[p.playerId,botId],botId,difficulty,mode:'bot',topic:body.data.topic});claim.roomId=room.roomId;
      if(claims.get(p.playerId)!==claim)throw Error('Cancelled');
      const seat=await matchMaker.reserveSeatFor(room,{},p);if(claims.get(p.playerId)!==claim)throw Error('Cancelled');
      res.json({seat,mode:'bot',topic:body.data.topic});
     }catch{removeClaim(p.playerId,claim);fail(res,409,'PLAY_UNAVAILABLE');}
    });
    app.post('/play/friend/create',async(req,res)=>{
     const p=await requirePrincipal(tokenFrom(req)),body=Direct.safeParse(req.body);if(!p){fail(res,403,'QUALIFICATION_UNKNOWN');return;}if(!body.success||!(await topicExists(body.data.topic))){fail(res,400,'INVALID_TOPIC');return;}
     const claim=directClaim(p,body.data.intentId,'friend');if(!claim){fail(res,409,'ALREADY_PLAYING');return;}
     let token:string|undefined;
     try{
      const room=await matchMaker.createRoom('m0quiz',{internalKey,allowed:[p.playerId],mode:'friend',topic:body.data.topic});claim.roomId=room.roomId;
      if(claims.get(p.playerId)!==claim)throw Error('Cancelled');
      const seat=await matchMaker.reserveSeatFor(room,{},p);if(claims.get(p.playerId)!==claim)throw Error('Cancelled');
      token=randomBytes(18).toString('base64url');const expiresAt=Date.now()+inviteTtl;
      invites.set(token,{room,host:p.playerId,topic:body.data.topic,expiresAt,token});res.json({seat,invite:token,expiresAt,mode:'friend',topic:body.data.topic});
     }catch{if(token)invites.delete(token);removeClaim(p.playerId,claim);fail(res,409,'PLAY_UNAVAILABLE');}
    });
    app.post('/play/friend/join',async(req,res)=>{
     const p=await requirePrincipal(tokenFrom(req)),body=FriendJoin.safeParse(req.body);if(!p){fail(res,403,'QUALIFICATION_UNKNOWN');return;}if(!body.success){fail(res,400,'INVALID_INVITE');return;}if(!joinAttempt(p.playerId)){fail(res,429,'INVITE_RATE_LIMIT');return;}
     const inv=invites.get(body.data.invite);if(!inv||inv.expiresAt<=Date.now()){if(inv)invites.delete(inv.token);fail(res,404,'INVITE_EXPIRED');return;}
     if(inv.host===p.playerId||inv.guest){fail(res,409,'INVITE_FULL');return;}
     const claim=directClaim(p,body.data.intentId,'friend');if(!claim){fail(res,409,'ALREADY_PLAYING');return;}claim.roomId=inv.room.roomId;inv.guest=p.playerId;
     try{
      await matchMaker.remoteRoomCall(inv.room.roomId,'bindFriend',[internalKey,p.playerId]);
      if(claims.get(p.playerId)!==claim||invites.get(inv.token)!==inv)throw Error('Cancelled');
      const seat=await matchMaker.reserveSeatFor(inv.room,{},p);
      if(claims.get(p.playerId)!==claim||invites.get(inv.token)!==inv)throw Error('Cancelled');
      res.json({seat,mode:'friend',topic:inv.topic});
     }catch{removeClaim(p.playerId,claim);if(inv.guest===p.playerId)delete inv.guest;await matchMaker.remoteRoomCall(inv.room.roomId,'unbindFriend',[internalKey,p.playerId]).catch(()=>{});fail(res,409,'INVITE_UNAVAILABLE');}
    });
    app.post('/play/cancel',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req)),body=Cancel.safeParse(req.body);if(!p){fail(res,401,'AUTH_REQUIRED');return;}if(!body.success){fail(res,400,'INVALID_INTENT');return;}const claim=claims.get(p.playerId);if(claim?.stage==='reserved'&&claim.queueSession===body.data.intentId){removeClaim(p.playerId,claim);if(claim.roomId){revokeRoomInvite(claim.roomId);await matchMaker.remoteRoomCall(claim.roomId,'cancelReserved',[internalKey,p.playerId]).catch(()=>{});}}res.json({cancelled:true});});
    app.get('/ads/config',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));res.set('Cache-Control','no-store');res.json(p&&typeof req.query.matchId==='string'?await ads.preflight(p,req.query.matchId):{available:false});});
    app.post('/ads/opportunity',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req)),b=z.object({matchId:z.string().uuid()}).strict().safeParse(req.body);res.set('Cache-Control','no-store');res.json({permit:p&&b.success?await ads.issue(p,b.data.matchId):null});});
    app.post('/ads/validate',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req)),b=z.object({id:z.string().uuid()}).strict().safeParse(req.body);res.json({allowed:!!(p&&b.success&&await ads.validate(p,b.data.id))});});
    app.post('/ads/events',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req)),b=z.object({id:z.string().uuid(),event:z.enum(['load','show','close','error','cancel'])}).strict().safeParse(req.body);res.json({recorded:!!(p&&b.success&&await ads.event(p,b.data.id,b.data.event))});});
    app.get('/me/settings',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}const row=(await pool.query('select music,effects,revision from bg_player_settings where player_id=$1 and environment=$2 and app_id=$3',[p.playerId,p.environment,p.appId])).rows[0];res.json(row??{music:true,effects:true,revision:0});});
    app.post('/me/settings',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req)),body=z.object({music:z.boolean(),effects:z.boolean(),revision:z.number().int().nonnegative()}).strict().safeParse(req.body);if(!p){fail(res,401,'AUTH_REQUIRED');return;}if(!body.success){fail(res,400,'INVALID_SETTINGS');return;}const v=body.data;
     const row=(await pool.query(`insert into bg_player_settings(player_id,environment,app_id,music,effects,revision)
       select p.id,p.environment,p.app_id,$4,$5,1 from bg_player p where p.id=$1 and p.environment=$2 and p.app_id=$3 and not p.disabled and ($6=0 or exists(select 1 from bg_player_settings s where s.player_id=p.id)) for update of p
       on conflict(player_id) do update set music=excluded.music,effects=excluded.effects,revision=bg_player_settings.revision+1 where bg_player_settings.environment=$2 and bg_player_settings.app_id=$3 and bg_player_settings.revision=$6 returning music,effects,revision`,[p.playerId,p.environment,p.appId,v.music,v.effects,v.revision])).rows[0];
     if(!row){fail(res,409,'SETTINGS_CHANGED');return;}res.json(row);});
    app.get('/me/privacy',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}const offset=Number(req.query.offset??0),limit=Number(req.query.limit??20);if(!Number.isSafeInteger(offset)||offset<0||offset>100000||!Number.isSafeInteger(limit)||limit<1||limit>20){fail(res,422,'INVALID_PAGE');return;}res.set('Cache-Control','no-store');res.json(await privacyList(pool,p,offset,limit));});
    app.get('/me/privacy/:id',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}res.set('Cache-Control','no-store');const record=await ownPrivacyRequest(pool,p,req.params.id);if(!record){fail(res,404,'NOT_FOUND');return;}res.json(record);});
    app.post('/me/privacy',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req)),body=z.object({kind:z.enum(['access','delete']),reason:z.string().trim().min(1).max(500),clientRef:Intent}).strict().safeParse(req.body);if(!p){fail(res,401,'AUTH_REQUIRED');return;}if(!body.success){fail(res,400,'INVALID_PRIVACY_REQUEST');return;}const v=await newPrivacyRequest(pool,p,body.data);if(!v){fail(res,409,'REQUEST_CONFLICT');return;}res.status(201).json(v);});
    app.get('/me/growth',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}res.json(await myGrowth(pool,p));});
    app.get('/me/matches',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}const offset=Number(req.query.offset??0);if(!Number.isSafeInteger(offset)||offset<0||offset>100000){fail(res,400,'INVALID_PAGE');return;}res.json(await history(pool,p,offset));});
    app.get('/rankings',async(req,res)=>{
     res.set('Cache-Control','no-store');const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}
     const period=req.query.period??'all';if(period!=='all'&&period!=='week'){fail(res,400,'INVALID_PERIOD');return;}
     let value=await ranking(pool,p,period);
     // A query that started in the previous week can wait for a database
     // lock. Never label its old snapshot current when the query completes.
     if(period==='week'&&weekStart(Date.now())!==value.startMs){
      value=await ranking(pool,p,period);
      if(weekStart(Date.now())!==value.startMs){fail(res,503,'RANKING_PERIOD_CHANGED');return;}
     }
     res.json(value);
    });
    app.post('/me/friends/sync',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}res.json(await friendSync(pool,p,config.friendProvider));});
    app.post('/shares',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req)),b=z.object({matchId:z.string().uuid()}).strict().safeParse(req.body);if(!p){fail(res,401,'AUTH_REQUIRED');return;}if(!b.success){fail(res,400,'INVALID_MATCH');return;}const share=await createShare(pool,p,b.data.matchId);if(!share){fail(res,404,'NOT_FOUND');return;}res.json(share);});
    app.get('/shares/:token',async(req,res)=>{res.set('Cache-Control','no-store');const token=z.string().regex(/^[A-Za-z0-9_-]{24}$/).safeParse(req.params.token);if(!token.success){fail(res,404,'NOT_FOUND');return;}const value=await getShare(pool,auth.mode,auth.appId,token.data);if(!value){fail(res,404,'NOT_FOUND');return;}res.json(value);});
    app.get('/me/matches/:id',async(req,res)=>{const p=await auth.authenticate(tokenFrom(req));if(!p){fail(res,401,'AUTH_REQUIRED');return;}const id=z.string().uuid().safeParse(req.params.id);if(!id.success){fail(res,400,'INVALID_MATCH');return;}const m=await store.getMatch(id.data);if(!m||m.environment!==p.environment||m.appId!==p.appId||!m.participants.includes(p.playerId)){fail(res,404,'NOT_FOUND');return;}res.json(await store.view(id.data,p.playerId));});
   }
   app.get('/ready',async(_req,res)=>{res.set('Cache-Control','no-store');try{await pool.query('select 1');res.json({ready:true,isolated:true});}catch{res.status(503).json({ready:false,isolated:true});}});
   app.use((err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{const incident=randomBytes(8).toString('hex');const status=(err as any)?.type==='entity.parse.failed'?400:(err as any)?.status===413?413:500;console.warn(JSON.stringify({event:'request_error',status,incident}));res.status(status).json({error:'REQUEST_FAILED',incident});});
   app.get('/health',(_req,res)=>{res.json({service:product?'battle-game':'battle-game-m0',mode:auth.mode,production:false});});
 }});
 game.define('m0queue',MatchQueue).filterBy(['topic']);
 game.define('m0quiz',MatchRoom);
 const port=config.port??await freePort();
 try{await game.listen(port,'127.0.0.1');}catch(e){await game.gracefullyShutdown(false).catch(()=>{});scopeLock?.release(true);await pool.end();throw e;}
 return {url:'http://127.0.0.1:'+port,store,async stop(){try{await game.gracefullyShutdown(false);}finally{scopeLock?.release(true);await pool.end();}}};
}

export function createBattleServer(config:Omit<Config,'product'>){return createM0Server({...config,product:true});}
