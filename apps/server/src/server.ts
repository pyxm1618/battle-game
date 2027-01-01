import {randomBytes} from 'node:crypto';
import net from 'node:net';
import express from 'express';
import pg from 'pg';
import {Server,Room,QueueRoom,matchMaker,ClientState,type Client as ServerClient,type QueueOptions,type QueueMatchGroup} from '@colyseus/core';
import {WebSocketTransport} from '@colyseus/ws-transport';
import {schema,t} from '@colyseus/schema';
import {z} from 'zod';
import {BattleStore,type Rule,type Match} from './db.ts';
import {createAuthService,type AuthConfig,type Principal} from './auth.ts';
import {fixtureQuestions,m0Rule} from './fixtures.ts';
import {MATCH_SEAT_GRACE_MS} from '../../../packages/rules/recovery.ts';
import {requireM0Database,M0TestScope} from './isolated-db.ts';

interface Config{connectionString:string;auth:AuthConfig;rule?:Rule;seed?:boolean;port?:number;testScope?:M0TestScope}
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
 try{await store.migrate();if(config.seed){const existing=await pool.query('select topic from bg_bank where topic=$1',['m0']);if(!existing.rowCount)await store.publish('m0','m0-sample-1',fixtureQuestions);}}catch(e){await pool.end();throw e}
 const auth=createAuthService(store,config.auth),rule=config.rule??m0Rule;
 const internalKey=randomBytes(32).toString('hex');
 const claims=new Map<string,{queueSession:string;stage:'queued'|'reserved'|'active';roomId?:string}>();
 // M0 isolated testing qualification only. No deployable formal mode or real-payment endpoint exists.
 const requirePrincipal=async(token:unknown)=>await auth.authenticate(token);
 class MatchRoom extends Room {
  maxClients=2;
  state=new State({phase:'waiting',revision:0});
  allowed:string[]=[];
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
   if(opts?.internalKey!==internalKey||!Array.isArray(opts.allowed)||opts.allowed.length!==2||new Set(opts.allowed).size!==2)throw new Error('Queue reservation required');
   this.allowed=opts.allowed;await this.setPrivate(true);this.seatReservationTimeout=15;
   this.waitingTimer=setTimeout(()=>{void this.enqueue(async()=>{
    if(!this.current&&!this.waitReason){this.waitReason='MATCH_EXPIRED';await this.broadcastViews();}
   });},15000);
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
  pendingKey(matchId:string,round:number){return matchId+':'+round;}
  hasTimelyPending(matchId:string,round:number){return (this.timelyPending.get(this.pendingKey(matchId,round))??0)>0;}
  enqueue(fn:()=>Promise<void>){
   const task=this.serial.then(async()=>{if(!this.disposed)await fn();});
   this.serial=task.catch(async()=>{this.waitReason='SERVER_ERROR';if(this.current)await store.abort(this.current.id).catch(()=>{});this.state.phase='aborted';for(const c of this.clients)c.send('view',{phase:'aborted',reason:'SERVER_ERROR'});clearTimeout(this.timer);});
   return this.serial;
  }
  async onJoin(client:ServerClient,_options:any,principal?:unknown){
   const p=await requirePrincipal((principal as Principal|undefined)?.token);
   const claim=p&&claims.get(p.playerId);
   if(!p||!this.allowed.includes(p.playerId)||!claim||claim.stage!=='reserved'||claim.roomId!==this.roomId||Array.from(this.users.values()).some(v=>v.playerId===p.playerId))throw new Error('Invalid seat');
   if(client.state===ClientState.LEAVING||client.state===ClientState.CLOSED)throw new Error('Disconnected seat');
   this.users.set(client.sessionId,p);this.online.add(client.sessionId);claim.stage='active';
   await this.enqueue(()=>this.tryStart());
  }
  bothOnline(){
   return this.online.size===2&&this.allowed.every(id=>[...this.users].some(([sid,p])=>p.playerId===id&&this.online.has(sid)&&this.clients.some(c=>c.sessionId===sid&&c.state!==ClientState.LEAVING&&c.state!==ClientState.CLOSED)));
  }
  async tryStart(){
   if(!this.current&&!this.waitReason&&this.bothOnline()){
    const all=[...this.users.values()];
    const qualified=(await Promise.all(all.map(p=>requirePrincipal(p.token)))).every(Boolean);
    if(this.bothOnline()){
     if(!qualified)this.waitReason='QUALIFICATION_UNKNOWN';
     else {
      const res=await store.startMatch(this.roomId,'m0',this.allowed,rule,Date.now(),()=>this.bothOnline()&&!this.waitReason);
      if(res.ok){this.current=res.match;clearTimeout(this.waitingTimer);}
      else if(res.reason!=='SEAT_NOT_READY')this.waitReason=res.reason;
     }
    }
   }
   if(this.current)await this.progress();else await this.broadcastViews();
  }
  async sendView(c:ServerClient,syncId?:number){
   const p=this.users.get(c.sessionId);if(!p)return;
   if(!(await requirePrincipal(p.token))){c.send('view',{phase:'aborted',reason:'QUALIFICATION_UNKNOWN'});return;}
   const view=this.current?await store.view(this.current.id,p.playerId):{phase:'waiting',reason:this.waitReason};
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
   if(m.phase==='open'||m.phase==='reveal'){
    const due=m.phase==='open'?m.deadline:(m.revealUntil??Date.now());
    // No busy timer while a due round is draining timely ingress: every handler
    // calls progress when its slot drains. Otherwise keep the one authoritative timer.
    if(m.phase!=='open'||due>Date.now()||!this.hasTimelyPending(m.id,m.round))
     this.timer=setTimeout(()=>{void this.enqueue(()=>this.progress());},Math.max(5,due-Date.now()));
   }
  }
  onDrop(client:ServerClient){this.online.delete(client.sessionId);this.allowReconnection(client,MATCH_SEAT_GRACE_MS/1000).catch(()=>{});}
  async onReconnect(client:ServerClient){
   if(this.users.has(client.sessionId))this.online.add(client.sessionId);
   await this.enqueue(()=>this.tryStart());
  }
  async onLeave(client:ServerClient){
   this.online.delete(client.sessionId);
   await this.enqueue(async()=>{const p=this.users.get(client.sessionId);if(p){this.users.delete(client.sessionId);if(claims.get(p.playerId)?.roomId===this.roomId)claims.delete(p.playerId);}
    if(this.current&&['open','reveal'].includes(this.current.phase)){await store.abort(this.current.id);await this.progress();}
    else if(!this.current){this.waitReason='PLAYER_LEFT';await this.broadcastViews();}
   });
  }
  async onDispose(){this.disposed=true;clearTimeout(this.timer);clearTimeout(this.waitingTimer);await this.serial.catch(()=>{});if(this.current)await store.abort(this.current.id);for(const p of this.allowed)if(claims.get(p)?.roomId===this.roomId)claims.delete(p);}
 }
 class MatchQueue extends QueueRoom {
  cycleTickInterval=100;
  static async onAuth(token:string){const p=await requirePrincipal(token);if(!p)throw new Error('Authentication required');return p;}
  onCreate(_opts:any){super.onCreate({matchRoomName:'m0quiz',maxPlayers:2,allowIncompleteGroups:false,maxWaitingCyclesForPriority:5,onGroupReady:async(group:QueueMatchGroup)=>{
    const players=group.clients.map(c=>(c.auth as Principal).playerId);
    if(players.length!==2||new Set(players).size!==2)throw new Error('Invalid pair');
    const reserved=players.map((id,i)=>{const claim=claims.get(id);if(!claim||claim.stage!=='queued'||claim.queueSession!==group.clients[i]!.sessionId)throw new Error('Queue claim expired');return claim;});
    for(const claim of reserved)claim.stage='reserved';
    try{
     const room=await matchMaker.createRoom('m0quiz',{internalKey,allowed:players});
     if(reserved.some((claim,i)=>claims.get(players[i]!)!==claim))throw new Error('Queue cancelled');
     for(const claim of reserved)claim.roomId=room.roomId;
     return room;
    }catch(e){for(let i=0;i<players.length;i++)if(claims.get(players[i]!)===reserved[i])claims.delete(players[i]!);throw e;}
   }} satisfies QueueOptions);}
  onJoin(client:any,_opts:any,principal?:unknown){
   const p=principal as Principal|undefined;if(!p||claims.has(p.playerId))throw new Error('Already queued or playing');
   claims.set(p.playerId,{queueSession:client.sessionId,stage:'queued'});super.onJoin(client,{rank:100},p);
  }
  onLeave(client:ServerClient){const p=client.auth as Principal|undefined;const claim=p&&claims.get(p.playerId);if(claim?.queueSession===client.sessionId&&claim.stage!=='active')claims.delete(p!.playerId);}
 }
 const game=new Server({transport:new WebSocketTransport(),greet:false,gracefullyShutdown:false,auth:false,express:app=>{
   app.use(express.json({limit:'8kb'}));
   app.post('/auth/test',async(req,res)=>{if(auth.mode!=='local-test'){res.status(404).json({error:'not available'});return};const body=Body.safeParse(req.body);if(!body.success){res.status(400).json({error:'invalid request'});return}try{res.json(await auth.loginTest(body.data.id,body.data.fixtureKey));}catch{res.status(403).json({error:'test login rejected'});}});
   app.post('/auth/wechat',async(req,res)=>{if(auth.mode!=='wx-experience'){res.status(404).json({error:'not available'});return};const body=WechatBody.safeParse(req.body);if(!body.success){res.status(400).json({error:'invalid request'});return}try{res.json(await auth.loginWechat(body.data.code));}catch{res.status(403).json({error:'official login rejected'});}});
   app.get('/health',(_req,res)=>{res.json({service:'battle-game-m0',mode:auth.mode,production:false});});
 }});
 game.define('m0queue',MatchQueue);
 game.define('m0quiz',MatchRoom);
 const port=config.port??await freePort();
 await game.listen(port,'127.0.0.1');
 return {url:'http://127.0.0.1:'+port,store,async stop(){await game.gracefullyShutdown(false);await pool.end();}};
}
