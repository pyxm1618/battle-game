const {installPlatform,wxFetch,loginCode,postJson,observeSocketSend}=require('./platform.cjs');
installPlatform();
// Important: SDK module captures global WebSocket at import time.
const {Client}=require('@colyseus/sdk');
const zones=require('./zones.cjs');
const {MATCH_RETRY_INTERVAL_MS,MATCH_CLIENT_RECOVERY_MS}=require('../../packages/rules/recovery.ts');
const config=__BG_CONFIG__;
const dims=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync();
const width=dims.windowWidth||390,height=dims.windowHeight||844,ratio=dims.pixelRatio||1;
// One vertical layout transform for text, visible rectangles AND touch rectangles.
// At 620 px the 48-design-pixel controls remain about 44 px, within the canvas.
const layoutScale=Math.min(1,height/680);
const layoutY=y=>y*layoutScale;
const canvas=wx.createCanvas();canvas.width=width*ratio;canvas.height=height*ratio;
const ctx=canvas.getContext('2d');ctx.scale(ratio,ratio);
let sdk=null,queue=null,room=null,playerId=null,current=null,phase='lobby',detail='',nonce=0,busy=false;
let historyIndex=null,pendingAnswer=null,feedback=null,clockSample=null,clockPending=null,clockSequence=0,recoveryTimer=null;
let answerIntent=null,lastAnswerAttempt=null,answerCheckTimer=null,attemptSequence=0,syncSequence=0;
const ANSWER_CHECK_MS=700,MAX_ANSWER_CHECKS=3,MAX_ANSWER_ATTEMPTS=3;
const sameRound=(a,v)=>!!a&&!!v&&a.matchId===v.matchId&&a.roundNo===v.roundNo;
function clearPendingAnswer(){clearTimeout(answerCheckTimer);answerCheckTimer=null;pendingAnswer=null;}
function resetAnswerState(){clearPendingAnswer();answerIntent=null;lastAnswerAttempt=null;}
function answerFeedback(a,label){feedback={matchId:a.matchId,roundNo:a.roundNo,label};}
function canRetry(v,optionId){
 return !sameRound(answerIntent,v)||(answerIntent.optionId===optionId&&answerIntent.attempts<MAX_ANSWER_ATTEMPTS);
}
function scheduleAnswerCheck(attempt,delay=ANSWER_CHECK_MS){
 clearTimeout(answerCheckTimer);
 answerCheckTimer=setTimeout(()=>checkAnswer(attempt),delay);
}
function checkAnswer(attempt){
 if(pendingAnswer!==attempt||!sameRound(attempt,current)||current.phase!=='open'||!connected(room))return;
 if(remainingMs()===0||attempt.checks>=MAX_ANSWER_CHECKS){
  if(!attempt.confirmed)answerFeedback(attempt,'暂未确认，等待服务器同步');
  paint();return;
 }
 const syncId=++syncSequence;attempt.syncIds.add(syncId);attempt.checks++;
 try{room.send('view',{syncId});}catch{}
 scheduleAnswerCheck(attempt); // bounded read-only checks, never resend answers.
}
function nativeAnswerFailure(attempt){
 if(pendingAnswer!==attempt||!sameRound(attempt,current)||current.phase!=='open'||attempt.confirmed)return;
 answerFeedback(attempt,'发送失败，正在核对提交状态');paint();
 // Native fail can mean the server actually got the frame. Only a matching
 // authoritative snapshot can unlock the original selection for another tap.
 scheduleAnswerCheck(attempt,0);
}
function absentReceipt(attempt){
 clearPendingAnswer();
 answerFeedback(attempt,answerIntent?.attempts>=MAX_ANSWER_ATTEMPTS?'本题未记录，重试次数已达上限':'暂未记录，请点原选项重试');
}
function stopRecovery(){if(recoveryTimer!==null)clearTimeout(recoveryTimer);recoveryTimer=null;}
function connected(r){return !!r?.connection?.isOpen&&!r.reconnection.isReconnecting;}
function selectClock(){
 // Official WeChat MINI-GAME Performance.now returns microseconds.
 // Standard Performance.now and Date.now return milliseconds. Fix the source
 // once, and never mix origins or units within a clock exchange.
 try{
  const native=typeof wx.getPerformance==='function'?wx.getPerformance():null;
  if(typeof native?.now==='function'){
   const now=()=>native.now()/1000;
   if(Number.isFinite(now()))return now;
  }
 }catch{} // Older runtime with no native performance implementation.
 const standard=globalThis.performance;
 if(typeof standard?.now==='function'){
  const now=()=>standard.now();
  if(Number.isFinite(now()))return now;
 }
 return ()=>Date.now();
}
const monotonic=selectClock();
function resetClock(){clockSample=null;clockPending=null;}
function requestClock(){
 if(!connected(room))return;
 const now=monotonic();if(!Number.isFinite(now)){resetClock();return;}if(clockPending&&now>=clockPending.sentAt&&now-clockPending.sentAt<5000)return;
 const requestId=++clockSequence;clockPending={requestId,sentAt:now};room.send('clock',{requestId});
}
function remainingMs(){
 const now=monotonic();
 if(!Number.isFinite(now)||!clockSample||now<clockSample.sentAt||now-clockSample.sentAt>10000||!current)return null;
 // Clock reply is stamped at server response; using the CLIENT SEND instant (not arrival)
 // bounds the server time conservatively even with asymmetric latency.
 return Math.max(0,current.deadline-clockSample.serverTime-(now-clockSample.sentAt));
}
function answerPending(v){return pendingAnswer?.matchId===v.matchId&&pendingAnswer?.roundNo===v.roundNo;}
function showHistory(index){historyIndex=Math.max(0,index);paint();}
function showCurrent(){historyIndex=null;paint();}

function text(s,x,y,size=16,color='#e9edf9'){ctx.fillStyle=color;ctx.font=(size*layoutScale)+'px sans-serif';ctx.textAlign='left';ctx.fillText(String(s),x,layoutY(y))}
function button(id,label,y,fn,disabled=false,chosen=false){const x=20,w=width-40,h=layoutY(48),top=layoutY(y);ctx.fillStyle=chosen?'#527fbe':disabled?'#384052':'#365f9c';ctx.fillRect(x,top,w,h);text(label,x+12,y+30,16);zones.hot(id,x,top,w,h,fn,disabled)}
function paint(){
 zones.begin();ctx.clearRect(0,0,width,height);ctx.fillStyle='#121c2f';ctx.fillRect(0,0,width,height);
 text('知识对战 · M0',20,44,24);text(config.mode==='local-test'?'隔离合成身份测试':'微信体验验证 · 非生产',20,70,12,'#a8bfd7');
 if(phase==='lobby'||phase==='error'){button('join','进入匹配',98,()=>void join(),busy||!config.endpoint);if(!config.endpoint)text('尚未配置授权测试服务',20,173,14);if(detail)text(detail,20,195,14);return}
 if(phase==='connecting'||phase==='queue'||phase==='waiting'||phase==='reconnecting'){
  text(phase==='connecting'?'正在连接':phase==='queue'?'等待真人匹配':phase==='reconnecting'?'正在重连':'等待开局',20,125,19);
  if(detail)text(detail,20,157,14);
  button('exit','取消 / 退出',430,()=>void exit());return;
 }
 if(current){
  const x=current;
  if(historyIndex!==null&&x.history?.length){
   const i=Math.min(historyIndex,x.history.length-1),h=x.history[i];
   text('回看第 '+(h.roundNo+1)+' 题',20,118,19);text(h.question.stem,20,159,16);
   const correct=h.question.options.find(o=>o.id===h.reveal.correctOptionId)?.text||'';
   const own=h.question.options.find(o=>o.id===h.ownChoice)?.text||'未作答';
   text('正确：'+correct,20,206,16);text('我的选择：'+own,20,240,16);
   text(h.reveal.explanation,20,282,14);text('来源：'+h.reveal.source,20,312,12);
   const other=x.participants?.find(p=>p.id!==playerId);
   text('本题得分：'+(h.points[playerId]??0)+' : '+(h.points[other?.id]??0),20,355,21);
   button('previous','上一道',390,()=>showHistory(i-1),i===0);
   button('next','下一道',445,()=>showHistory(i+1),i>=x.history.length-1);
   button('current','返回当前对局',500,showCurrent);
   return;
  }
  if(feedback?.matchId===x.matchId)text('第 '+(feedback.roundNo+1)+' 题：'+feedback.label,20,92,13,'#e9c881');
  if(x.phase==='finished'){
   text('已结算',20,128,24);text('我方：'+(x.result?.[playerId]??0),20,175,23);
   const other=x.participants?.find(p=>p.id!==playerId);text('对方：'+(x.result?.[other?.id]??0),20,211,23);
   if(x.history?.length)button('history','回看已揭晓（'+x.history.length+'）',368,()=>showHistory(x.history.length-1));
   button('back','返回大厅',430,()=>void exit());return;
  }
  if(x.phase==='aborted'){
   text('本局已中止',20,128,20);
   if(x.history?.length)button('history','回看已揭晓（'+x.history.length+'）',368,()=>showHistory(x.history.length-1));
   button('exit','返回大厅',430,()=>void exit());return;
  }
  text('第 '+(x.roundNo+1)+' / '+x.questionCount+' 题',20,118,19);
  text(x.question?.stem||'',20,159,17);
  const remaining=x.phase==='open'?remainingMs():0;
  if(x.phase==='open')text(remaining===null?'同步服务器时间…':'剩余约：'+Math.ceil(remaining/1000)+'秒',20,190,14);
  const selected=x.ownChoice;
  (x.question?.options||[]).forEach((o,i)=>button('option-'+i,(i+1)+'. '+o.text+(selected===o.id?' · 已选':''),220+i*56,()=>choose(o.id),x.phase!=='open'||!!selected||answerPending(x)||!canRetry(x,o.id)||remaining===null||remaining<=0,selected===o.id));
  if(selected){const own=x.question?.options.find(o=>o.id===selected);if(own)text('我的选择：'+own.text,20,448,14,'#e9c881');}
  if(x.reveal){
   const label=x.question.options.find(o=>o.id===x.reveal.correctOptionId)?.text||'';
   text('正确：'+label,20,465,16);text(x.reveal.explanation,20,490,14);text('来源：'+x.reveal.source,20,515,12);
  }
  const a=x.participants?.find(p=>p.id===playerId),b=x.participants?.find(p=>p.id!==playerId);
  text('比分 '+(a?.score??0)+' : '+(b?.score??0),20,540,20);
  if(x.history?.length)button('history','回看已揭晓（'+x.history.length+'）',548,()=>showHistory(x.history.length-1));
  button('exit','退出本局',606,()=>void exit());
 }
}
function choose(optionId){
 if(!connected(room)||phase!=='game'||!current||current.phase!=='open'||current.ownChoice||answerPending(current)||!canRetry(current,optionId))return;
 const remaining=remainingMs();
 if(remaining===null||remaining<=0){paint();return;}
 if(!sameRound(answerIntent,current))answerIntent={matchId:current.matchId,roundNo:current.roundNo,optionId,attempts:0};
 answerIntent.attempts++;
 const attempt={matchId:current.matchId,roundNo:current.roundNo,optionId,attemptId:++attemptSequence,checks:0,syncIds:new Set(),confirmed:false};
 pendingAnswer=attempt;lastAnswerAttempt=attempt;answerFeedback(attempt,'正在确认答题');paint();scheduleAnswerCheck(attempt);
 try{observeSocketSend(()=>room.send('answer',{matchId:attempt.matchId,roundNo:attempt.roundNo,optionId:attempt.optionId,attemptId:attempt.attemptId}),()=>nativeAnswerFailure(attempt));}
 catch{nativeAnswerFailure(attempt);}
}
function attachRoom(r,run){
 room=r;stopRecovery();r.reconnection.minUptime=0;
 // Each attempt is SDK reconnection of the original seat, never a new match.
 // Constant short retry interval spans the complete server grace even when
 // every attempt fails immediately. Global watchdog also bounds silent attempts.
 r.reconnection.minDelay=MATCH_RETRY_INTERVAL_MS;r.reconnection.maxDelay=MATCH_RETRY_INTERVAL_MS;
 r.reconnection.maxRetries=Math.ceil(MATCH_CLIENT_RECOVERY_MS/MATCH_RETRY_INTERVAL_MS)+1;
 r.onMessage('view',v=>{
  if(run!==nonce)return;
  if(!v){detail='暂未取得状态';return;}
  if(v.phase==='waiting'){phase='waiting';detail=v.reason==='INSUFFICIENT_QUESTIONS'?'可用题目不足，未开局':v.reason==='NO_RELEASE'?'暂无可用题库，未开局':v.reason||'';paint();return;}
  // No client-derived scores or answer content. Ignore stale state from old revisions, including after reconnect.
  if(current?.matchId===v.matchId&&v.revision!==undefined&&v.revision<current.revision)return;
  const attempt=pendingAnswer;
  if(attempt){
   if(!sameRound(attempt,v)||v.phase!=='open'||v.ownChoice){
    if(sameRound(attempt,v)&&v.ownChoice)answerFeedback(attempt,'答案已记录');
    clearPendingAnswer();
   }else if(!attempt.confirmed&&attempt.syncIds.has(v.syncId)){
    // Only this attempt's serial server-side read, not an uncorrelated or
    // stale broadcast with ownChoice=null, authorizes another explicit tap.
    absentReceipt(attempt);
   }
  }
  if(answerIntent){
   if(!sameRound(answerIntent,v)||v.phase!=='open'||v.ownChoice)answerIntent=null;
   else if(answerIntent.afterDrop){answerIntent.afterDrop=false;absentReceipt(answerIntent);}
  }
  current=v;busy=false;phase='game';paint();
 });
 r.onMessage('clock',reply=>{
  if(run!==nonce||!clockPending||reply?.requestId!==clockPending.requestId||!Number.isFinite(reply.serverTime))return;
  const now=monotonic();if(now>=clockPending.sentAt&&now-clockPending.sentAt<=5000)clockSample={sentAt:clockPending.sentAt,receivedAt:now,serverTime:reply.serverTime};
  clockPending=null;paint();
 });
 r.onMessage('answerAck',ack=>{
  if(run!==nonce||!current||ack?.matchId!==current.matchId||!sameRound(lastAnswerAttempt,ack)||ack.attemptId!==lastAnswerAttempt.attemptId)return;
  const labels={accepted:'答案已记录',duplicate:'已保留原答案',timeout:'答题超时',stale:'旧题已结束',invalid:'答案无效',denied:'暂不可答题',unknown:'对局未找到'};
  answerFeedback(lastAnswerAttempt,labels[ack.status]||'暂未确认');
  if(pendingAnswer===lastAnswerAttempt){
   if(['accepted','duplicate'].includes(ack.status))pendingAnswer.confirmed=true;
   else {clearPendingAnswer();answerIntent=null;}
  }
  paint();if(connected(r))r.send('view');
 });
 r.onDrop(()=>{
  if(run!==nonce||room!==r)return;
  phase='reconnecting';busy=false;clearPendingAnswer();if(answerIntent)answerIntent.afterDrop=true;resetClock();
  // Nothing submitted while offline is replayed by the application. Request a
  // fresh server view after the SDK's original-seat handshake completes.
  r.reconnection.enqueuedMessages.length=0;
  // SDK also calls onDrop for failed attempts. Do not renew this budget on
  // those notifications; only a successful rejoin ends this outage.
  if(recoveryTimer===null)recoveryTimer=setTimeout(()=>{
   if(run===nonce&&room===r&&r.reconnection.isReconnecting)void r.leave().catch(()=>{});
  },MATCH_CLIENT_RECOVERY_MS);
  paint();
 });
 r.onReconnect(()=>{if(run===nonce&&room===r){stopRecovery();resetClock();requestClock();r.send('view')}});
 r.onLeave(()=>{if(run===nonce&&room===r&&phase!=='lobby'){stopRecovery();phase='error';detail='连接结束，请重新进入';busy=false;current=null;room=null;historyIndex=null;resetAnswerState();feedback=null;resetClock();paint()}});
 resetClock();requestClock();r.send('view');
}
async function join(){
 if(busy||!config.endpoint)return;const run=++nonce;current=null;historyIndex=null;resetAnswerState();feedback=null;resetClock();busy=true;phase='connecting';detail='';paint();
 try {
  let identity;
  if(config.mode==='local-test'){
    const id=wx.getStorageSync('battle-m0-fixture-id')||('fixture-'+Math.random().toString(36).slice(2));
    wx.setStorageSync('battle-m0-fixture-id',id);
    identity=await postJson(config.endpoint,'/auth/test',{id,fixtureKey:config.fixtureKey});
  }else{
    const code=await loginCode();identity=await postJson(config.endpoint,'/auth/wechat',{code});
  }
  if(run!==nonce)return;
  if(!identity?.token||!identity?.playerId||identity.environment!==config.mode)throw new Error('身份返回不符');
  playerId=identity.playerId;sdk=new Client(config.endpoint,{fetchFn:wxFetch});sdk.auth.token=identity.token;
  const q=await sdk.joinOrCreate('m0queue');
  if(run!==nonce){void q.leave();return}
  queue=q;phase='queue';busy=false;paint();
  q.onMessage('clients',()=>{});
  q.onMessage('seat',async seat=>{
   if(run!==nonce||phase!=='queue')return;
   phase='waiting';busy=true;paint();
   try{const r=await sdk.consumeSeatReservation(seat);if(run!==nonce){void r.leave();return;}attachRoom(r,run);q.send('confirm');queue=null;busy=false;paint();}
   catch{if(run===nonce){phase='error';detail='加入对局失败';busy=false;void q.leave();paint()}}
  });
  q.onLeave(()=>{if(run===nonce&&phase==='queue'){phase='error';busy=false;detail='匹配结束';paint()}});
 }catch{if(run===nonce){phase='error';busy=false;detail='登录或联机失败';paint()}}
}
async function exit(){
 nonce++;stopRecovery();const oldRoom=room,oldQueue=queue;room=null;queue=null;current=null;historyIndex=null;resetAnswerState();feedback=null;resetClock();busy=false;phase='lobby';detail='';paint();
 if(oldRoom)void oldRoom.leave().catch(()=>{});if(oldQueue)void oldQueue.leave().catch(()=>{});
}
wx.onTouchEnd(e=>{const p=e.changedTouches?.[0];if(p)zones.dispatch(p.clientX,p.clientY)});
wx.onHide(()=>{if(room&&current?.phase!=='finished'&&current?.phase!=='aborted'){phase='reconnecting';busy=true;resetClock();paint();}});
wx.onShow(()=>{if(connected(room)&&(phase==='reconnecting'||phase==='game')){resetClock();requestClock();room.send('view');}});
setInterval(()=>{
 if(room&&phase==='game'&&current?.phase==='open'){
  const now=monotonic();if(!clockSample||now<clockSample.receivedAt||now-clockSample.receivedAt>=3500)requestClock();
  paint();
 }
},250);
paint();
