const {installPlatform,wxFetch,loginCode,postJson,observeSocketSend}=require('./platform.cjs');
installPlatform();
// Important: SDK module captures global WebSocket at import time.
const {Client}=require('@colyseus/sdk');
const zones=require('./zones.cjs');
const audio=require('./audio.cjs');
const {createAdBridge}=require('./ad-bridge.cjs');
const {MATCH_RETRY_INTERVAL_MS,MATCH_CLIENT_RECOVERY_MS}=require('../../packages/rules/recovery.ts');
const {WEEK_MS,weekStart}=require('../../packages/rules/weekly.ts');
const config=__BG_CONFIG__;
const full=config.variant==='product';
if(full)audio.configure(config.authorizedAudio);
const dims=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync();
const width=dims.windowWidth||390,height=dims.windowHeight||844,ratio=dims.pixelRatio||1;
// One vertical layout transform for text, visible rectangles AND touch rectangles.
// At 620 px the 48-design-pixel controls remain about 44 px, within the canvas.
const topInset=full?Math.max(0,Math.min(86,Number(dims.safeArea?.top)||0)-10):0;
const bottomInset=full?Math.max(0,height-(Number(dims.safeArea?.bottom)||height)):0;
const layoutScale=Math.min(1,Math.max(1,height-topInset-bottomInset)/680);
const layoutY=y=>topInset+y*layoutScale;
const canvas=wx.createCanvas();canvas.width=width*ratio;canvas.height=height*ratio;
const ctx=canvas.getContext('2d');ctx.scale(ratio,ratio);
let sdk=null,queue=null,room=null,playerId=null,current=null,phase=full?'notice':'lobby',detail='',nonce=0,busy=false;
let noticeAccepted=!full,noticeDeferred=false;
let identity=null,selectedTopic=full?null:'m0',selectedDifficulty='normal',playMode='random';
let catalogTopics=[],catalogState=full?'idle':'ready',catalogNotice='';
let waitState=null,inviteCode=null,pendingInvite=null,pendingDirect=null,confirmingExit=false,profile=null,profileDraft=null;
let settingsRevision=0,centerData=null,historyPage=0,historyCursor=0,rankPeriod='all',rankPage=0,feedbackOffset=0,privacyOffset=0,recordPage=0,archive=false,pendingShare=null,sharePreview=null,shareToken=null,shareState='idle',friendData=null,privacyData=null;
// Pending sensitive submissions are kept only for this runtime and this authenticated player.
// A refresh itself never resubmits and old attempts cannot cross an account change.
let privacyOwner=null;const pendingPrivacy=new Map(),privacyNotices=new Map();
// Only runtime memory, never local persisted free text. A draft is bound to
// the verified account AND exact feedback target. More than one uncertain
// text on that target keeps individual intent IDs until each gets a receipt.
const feedbackPending=new Map(),feedbackNotices=new Map();
function feedbackKey(owner,kind,target={}){
 return JSON.stringify([owner.environment,owner.appId,owner.playerId,kind,target.matchId??null,target.roundNo??null,target.subjectId??null]);
}
function feedbackNotice(kind,target={}){
 if(!identity)return '';
 const k=feedbackKey(identity,kind,target),state=feedbackNotices.get(k),pending=feedbackPending.get(k)?.size;
 if(state==='sending')return '正在提交反馈…';
 if(state==='invalid')return '说明请控制在800字以内';
 if(pending)return state==='confirmed'?'反馈已提交；另有未确认说明可重试':'提交未确认；同一说明可安全重试。';
 return state==='confirmed'?'反馈已提交，可在个人中心查看':'';
}
function visibleFeedback(kind,target){
 if(kind==='feedback')return phase==='feedback-list';
 if(phase!=='game'||current?.matchId!==target.matchId)return false;
 if(kind==='report')return current.phase==='finished'&&historyIndex===null&&current.participants?.some(p=>p.id===target.subjectId);
 return historyIndex!==null&&current.history?.[Math.min(historyIndex,current.history.length-1)]?.roundNo===target.roundNo;
}

function bindPrivacyOwner(id){if(privacyOwner!==id){privacyOwner=id;pendingPrivacy.clear();privacyNotices.clear();privacyData=null;}}
const validInvite=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{24}$/.test(v);
function captureInvite(o){const code=o?.query?.battleInvite;if(validInvite(code))pendingInvite=code;const share=o?.query?.battleShare;if(validInvite(share))pendingShare=share;}
if(full){try{captureInvite(wx.getLaunchOptionsSync?.());}catch{}}
const topicName=()=>catalogTopics.find(t=>t.topic===selectedTopic)?.title||selectedTopic||'暂无可用专题';
const modeName=()=>playMode==='friend'?'好友对战':playMode==='bot'?'电脑对战':'真人匹配';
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
 // The native WeChat MINI-GAME Performance.now contract is microseconds.
 // Actual Mac DevTools reports platform "devtools" and returns milliseconds
 // (measured against both Date.now and standard Performance.now). Prefer the
 // standard millisecond clock in that runtime; its native fallback is also
 // milliseconds. Preserve the official native microsecond branch elsewhere.
 // Select the source and units once; never mix clock origins during a sample.
 let platform;
 try{platform=wx.getDeviceInfo?.()?.platform;}catch{}
 if(typeof platform!=='string'||!platform){
  try{platform=wx.getSystemInfoSync?.()?.platform;}catch{}
 }
 const simulator=platform==='devtools';
 const standard=globalThis.performance;
 function standardClock(){
  try{
   if(typeof standard?.now==='function'){
    const now=()=>standard.now();
    if(Number.isFinite(now()))return now;
   }
  }catch{}
  return null;
 }
 if(simulator){const now=standardClock();if(now)return now;}
 try{
  const native=typeof wx.getPerformance==='function'?wx.getPerformance():null;
  if(typeof native?.now==='function'){
   const divisor=simulator?1:1000;
   const now=()=>native.now()/divisor;
   if(Number.isFinite(now()))return now;
  }
 }catch{} // Older runtime with no native performance implementation.
 return standardClock()??(()=>Date.now());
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
function button(id,label,y,fn,disabled=false,chosen=false){const x=20,w=width-40,h=48*layoutScale,top=layoutY(y);ctx.fillStyle=chosen?'#527fbe':disabled?'#384052':'#365f9c';ctx.fillRect(x,top,w,h);text(label,x+12,y+30,16);zones.hot(id,x,top,w,h,fn,disabled)}
function textBlock(value,x,y,size=16,color='#e9edf9',maxLines=3){
 const widthLimit=width-x-20;const chars=Array.from(String(value||''));let line='',lines=[];
 const measured=v=>typeof ctx.measureText==='function'?ctx.measureText(v).width:Array.from(v).reduce((n,c)=>n+(/[\u0000-\u007f]/.test(c)?0.56:1)*size*layoutScale,0);
 ctx.font=(size*layoutScale)+'px sans-serif';
 for(const c of chars){if(c==='\n'||(line&&measured(line+c)>widthLimit)){lines.push(line);line=c==='\n'?'':c;}else line+=c;}
 if(line)lines.push(line);
 if(lines.length>maxLines){lines=lines.slice(0,maxLines);let last=lines[maxLines-1];while(last&&measured(last+'…')>widthLimit)last=last.slice(0,-1);lines[maxLines-1]=last+'…';}
 lines.forEach((v,i)=>text(v,x,y+i*(size+4),size,color));
}
// Complete measured wrapping and pagination for variable-length product records.
// Never cut visible answer text or put a touch zone across the fixed footer.
function wrap(value,x,size=16,right=20){
 ctx.font=(size*layoutScale)+'px sans-serif';
 const max=width-x-right;
 const measure=v=>typeof ctx.measureText==='function'?ctx.measureText(v).width:Array.from(v).reduce((n,c)=>n+(/[\u0000-\u007f]/.test(c)?0.56:1)*size*layoutScale,0);
 const out=[];let line='';
 for(const c of Array.from(String(value??''))){if(c==='\n'){out.push(line);line='';continue;}if(line&&measure(line+c)>max){out.push(line);line='';}line+=c;}
 if(line||!out.length)out.push(line);return out;
}
function fits(value,x,size=16,lines=1,right=20){return wrap(value,x,size,right).length<=lines;}
function segment(id,label,x,y,w,fn,disabled=false,chosen=false,size=14){
 const top=layoutY(y),h=44*layoutScale;ctx.fillStyle=chosen?'#527fbe':disabled?'#384052':'#365f9c';ctx.fillRect(x,top,w,h);ctx.fillStyle='#e9edf9';ctx.font=(size*layoutScale)+'px sans-serif';ctx.textAlign='center';ctx.fillText(String(label),x+w/2,layoutY(y+28));ctx.textAlign='left';zones.hot(id,x,top,w,h,fn,disabled);
}
function strip(items,y){const gap=6,w=(width-40-(items.length-1)*gap)/items.length;items.forEach((v,i)=>segment(v.id,v.label,20+i*(w+gap),y,w,v.action,v.disabled,v.chosen,v.size??14));}
function pageText(value,y,rows,page,set){
 const size=16,lines=wrap(value,20,size),max=Math.max(0,Math.ceil(lines.length/rows)-1),p=Math.max(0,Math.min(max,page));
 lines.slice(p*rows,p*rows+rows).forEach((v,i)=>text(v,20,y+i*21,size));
 return {p,max};
}
function pageControls(p,max,y,change){
 if(max>0)strip([{id:'reading-prev',label:'上一页',action:()=>change(p-1),disabled:p===0},{id:'reading-page',label:(p+1)+' / '+(max+1),disabled:true,action:()=>{}},{id:'reading-next',label:'下一页',action:()=>change(p+1),disabled:p===max}],y);
}
let reading={key:null,section:0,page:0};
function roundNeedsReader(q,reveal,own,history=false){
 if(!q)return false;
 if(!fits(q.stem,20,16,3))return true;
 if(q.options.some((o,i)=>!fits((i+1)+'. '+o.text+(o.id===own?' · 已选':''),32,16,1,32)))return true;
 if(own&&!fits('我的选择：'+(q.options.find(o=>o.id===own)?.text||''),20,history?16:14))return true;
 if(reveal){const correct=q.options.find(o=>o.id===reveal.correctOptionId)?.text||'';
  return !fits('正确：'+correct,20,16)||!fits(reveal.explanation,20,history?14:13,history?3:2)||!fits('来源：'+reveal.source,20,11,history?2:1);
 }return false;
}
function drawReader(x,q,reveal,own,hist=null,i=0){
 const history=!!hist,open=!history&&x.phase==='open';
 const key=x.matchId+':'+(history?'h'+hist.roundNo:'r'+x.roundNo)+':'+(open?'open':'revealed');
 if(reading.key!==key)reading={key,section:reveal&&!history?5:0,page:0};
 const sections=[{label:'题干',value:q.stem},...q.options.map((o,n)=>({label:String(n+1),value:o.text,option:o,index:n+1}))];
 if(reveal)sections.push({label:'解析',value:reveal.explanation},{label:'来源',value:reveal.source});
 if(reading.section>=sections.length)reading.section=0;
 const sec=sections[reading.section],idx=id=>q.options.findIndex(o=>o.id===id)+1,remaining=open?remainingMs():0;
 text(history?'回看第 '+(hist.roundNo+1)+' 题':'第 '+(x.roundNo+1)+' / '+x.questionCount+' 题',20,118,19);
 if(open)text(remaining===null?'同步服务器时间…':'剩余约：'+Math.ceil(remaining/1000)+'秒',20,147,14);
 else text('正确选项：'+idx(reveal?.correctOptionId)+' · 我的选择：'+(own?idx(own):'未作答'),20,147,14,'#e9c881');
 const other=x.participants?.find(p=>p.id!==playerId);
 const score=history?'本题得分：'+(hist.points[playerId]??0)+' : '+(hist.points[other?.id]??0):'比分 '+(x.participants?.find(p=>p.id===playerId)?.score??0)+' : '+(other?.score??0);
 text(score,20,173,16,'#a8bfd7');
 strip(sections.slice(0,5).map((v,n)=>({id:'reader-tab-'+n,label:v.label,action:()=>{reading.section=n;reading.page=0;paint();},chosen:n===reading.section})),187);
 if(reveal)strip(sections.slice(5).map((v,n)=>({id:'reader-tab-'+(n+5),label:v.label,action:()=>{reading.section=n+5;reading.page=0;paint();},chosen:n+5===reading.section})),237);
 text(sec.option?'选项 '+sec.index+(own===sec.option.id?' · 已选':''):sec.label,20,reveal?307:257,17,'#a8bfd7');
 const pg=pageText(sec.value,reveal?334:284,reveal?7:9,reading.page,p=>{reading.page=p;paint();});
 reading.page=pg.p;pageControls(pg.p,pg.max,480,p=>{reading.page=p;paint();});
 if(history){
  strip([{id:'previous',label:'上一道',action:()=>showHistory(i-1),disabled:i===0},{id:'next',label:'下一道',action:()=>showHistory(i+1),disabled:i>=x.history.length-1}],532);
  strip([{id:'current',label:'返回当前对局',action:showCurrent},{id:'correct',label:'反馈本题错误',action:()=>void sendFeedback('correction',{matchId:x.matchId,roundNo:hist.roundNo}),disabled:busy}],588);
  const notice=feedbackNotice('correction',{matchId:x.matchId,roundNo:hist.roundNo})||detail;if(notice)textBlock(notice,20,648,12,'#e9c881',1);return;
 }
 if(open&&sec.option){const id=sec.option.id;button('reader-answer','选择选项 '+sec.index,535,()=>choose(id),!!own||answerPending(x)||!canRetry(x,id)||remaining===null||remaining<=0||pg.p<pg.max,own===id);}
 else if(open)text('点上方 1–4 可阅读并选择完整选项',20,563,14,'#a8bfd7');
 strip([{id:'history',label:'回看已揭晓（'+(x.history?.length||0)+'）',action:()=>showHistory(x.history.length-1),disabled:!x.history?.length},{id:'exit',label:'退出本局',action:()=>{if(current?.phase==='open'||current?.phase==='reveal'){confirmingExit=true;paint();}else void exit();}}],606);
}
function drawNotice(){
 text('进入前请阅读',20,125,23);
 textBlock('我们使用微信登录标识建立或恢复账号、维护登录会话。游戏会保存作答、计分、战绩及必要的安全记录，用于联机与排行。',20,169,14,'#a8bfd7',6);
 textBlock('头像昵称可用默认值，无需额外授权。你可以选择是否分享、使用好友榜、提交反馈；好友关系只在微信授权开放域内读取。',20,288,14,'#a8bfd7',6);
 textBlock('隐私与账号中可申请查阅、删除本人资料。当前为隔离体验，正式隐私及实名准玩、广告资格仍待核验。',20,404,14,'#a8bfd7',5);
 if(noticeDeferred)text('尚未登录，可随时回来继续。',20,507,13,'#e9c881');
 button('notice-continue','了解并继续登录',532,()=>{noticeAccepted=true;noticeDeferred=false;phase='lobby';paint();void refreshCatalog();},!config.endpoint);
 button('notice-defer','暂不进入',588,()=>{noticeDeferred=true;paint();});
 if(!config.endpoint)text('当前尚未配置授权测试服务',20,658,12,'#e9c881');
}
function fullHome(){
 const selectable=catalogState==='ready'&&!!selectedTopic&&!!config.endpoint;
 text('选择知识专题',20,95,14,'#a8bfd7');
 button('topic',catalogState==='loading'?'正在读取专题…':selectable?'当前专题：'+topicName()+'  ·  切换':'读取可用专题',105,()=>{const all=catalogTopics.filter(t=>t.available);if(selectable&&all.length){selectedTopic=all[(all.findIndex(t=>t.topic===selectedTopic)+1)%all.length].topic;paint();}else void refreshCatalog();},busy||catalogState==='loading'||!config.endpoint);
 strip([{id:'catalog-refresh',label:'刷新题库',action:()=>void refreshCatalog(),disabled:busy||catalogState==='loading'||!config.endpoint}],158);
 button('random','随机真人 1V1',208,()=>void joinProduct('random'),busy||!selectable);
 button('bot','单人对战 · 电脑',260,()=>void joinProduct('bot'),busy||!selectable);
 button('difficulty','电脑难度：'+({easy:'轻松',normal:'普通',hard:'挑战'}[selectedDifficulty])+'  ·  切换',312,()=>{const order=['easy','normal','hard'];selectedDifficulty=order[(order.indexOf(selectedDifficulty)+1)%order.length];paint();},busy);
 button('friend-create','创建好友房',364,()=>void joinProduct('friend-create'),busy||!selectable);
 const linkDisabled=busy||!config.endpoint;
 if(pendingInvite)strip([{id:'friend-invite',label:'加入收到的好友邀请',action:()=>void joinFriendPrompt(true),disabled:linkDisabled},{id:'friend-manual',label:'输入好友邀请码',action:()=>void joinFriendPrompt(false),disabled:linkDisabled}],416);
 else button('friend-join','输入好友邀请码',416,()=>void joinFriendPrompt(false),linkDisabled);
 button('profile','个人资料',468,()=>void openProfile(),linkDisabled);
 if(pendingShare)strip([{id:'center',label:'战绩 / 排行 / 设置',action:()=>void openCenter(),disabled:linkDisabled},{id:'shared',label:'查看收到的成绩分享',action:()=>void openShared(),disabled:linkDisabled}],520);
 else button('center','战绩 / 排行 / 设置',520,()=>void openCenter(),linkDisabled);
 text('实时公平对战 · 免费游玩',20,601,12,'#a8bfd7');
 if(!config.endpoint)textBlock('尚未配置授权测试服务。当前界面无法发起真实对局。',20,625,12,'#e9c881',2);
 else if(detail||catalogNotice)textBlock(detail||catalogNotice,20,625,12,'#e9c881',2);
}

function drawProfile(){
 if(!profile||!profileDraft){text('正在读取个人资料…',20,125,18);button('back-profile','返回大厅',430,()=>void exit());return;}
 text('昵称',20,115,14,'#a8bfd7');button('name',profileDraft.displayName,130,()=>void editProfileName(),busy);
 text('默认头像可更换，不要求提供平台真实头像',20,207,14,'#a8bfd7');
 button('avatar','当前头像：'+({blue:'蓝色',gold:'金色',green:'绿色',pink:'粉色'}[profileDraft.avatar]||'蓝色'),220,()=>{const colors=['blue','gold','green','pink'];profileDraft.avatar=colors[(colors.indexOf(profileDraft.avatar)+1)%colors.length];paint();},busy);
 button('profile-save','保存资料',292,()=>void saveProfile(),busy);
 button('profile-back','返回大厅',350,()=>void exit(),busy);
 button('logout','退出登录',408,()=>void logout(),busy);
 if(detail)textBlock(detail,20,486,14,'#e9c881',2);
}
const modeLabel=mode=>({bot:'电脑练习',friend:'好友对战',random:'真人匹配'}[mode]||'对战');
const outcomeLabel=o=>({win:'获胜',draw:'平局',loss:'惜败'}[o]||'中止');
function centerBack(){button('back-center','返回个人中心',606,()=>void openCenter(),busy&&!listReadPending());}
function detailLine(y=581){if(detail)textBlock(detail,20,y,13,'#e9c881',2);}
function drawCenter(){
 if(phase==='center'){
  const state=listModel('center','growth'),g=state.value;
  listReadNotice(state,'个人数据',101);
  if(g){text(g.tier+' · '+g.points+' 竞技积分',20,129,24);text('真人 '+g.matches+' 局 · 胜率 '+Math.round(g.winRate*100)+'% · 练习 '+g.practice+' 局',20,164,14,'#a8bfd7');}
  else text('个人中心',20,134,22);
  button('matches','历史战绩',195,()=>void openHistory(0),busy);
  button('rank','排行榜',251,()=>void openRanking('all'),busy);
  button('audio','音乐 / 音效设置',307,()=>void openSettings(),busy);
  button('feedback-center','反馈与处理进度',363,()=>void openFeedback(),busy);
  button('privacy-center','隐私与账号',419,()=>void openPrivacy(),busy);
  button('center-refresh','刷新个人数据',475,()=>void openCenter(),busy);
  button('home','返回大厅',606,()=>void exit(),busy&&!listReadPending());detailLine();return;
 }
 if(phase==='history-list'){
  text('历史战绩 · 真人与练习分开标明',20,120,17);
  const state=listModel('history-list',historyPage),data=state.value,entries=data?.entries??[],chunk=entries.slice(historyCursor,historyCursor+5);
  listReadNotice(state,'战绩',138);
  if(state.status==='ready'&&!entries.length)text(historyPage?'本页没有已结束的对局':'还没有已结束的对局',20,160,16,'#a8bfd7');
  chunk.forEach((x,i)=>button('history-row-'+i,modeLabel(x.mode)+' · '+(x.phase==='finished'?outcomeLabel(x.outcome)+' '+x.mine+':'+x.opponent:'中止'),148+i*56,()=>void openArchive(x.id),busy));
  button('history-prev','上一页',440,()=>{if(historyCursor>0){historyCursor-=5;paint();}else void openHistory(Math.max(0,historyPage-10),5);},busy||(!historyCursor&&!historyPage));
  strip([{id:'history-refresh',label:'刷新战绩',action:()=>void openHistory(historyPage,historyCursor),disabled:busy},
   {id:'history-next',label:'下一页',action:()=>{if(entries.length>historyCursor+5){historyCursor+=5;paint();}else void openHistory(historyPage+10);},disabled:busy||(!data?.hasMore&&entries.length<=historyCursor+5)}],496);centerBack();detailLine();return;
 }
 if(phase==='ranking'){
  text('排行 · 当前仅隔离测试记录',20,113,16,'#a8bfd7');
  button('rank-all','全服 / 周榜：'+(rankPeriod==='all'?'全服':'本周')+' · 切换',125,()=>void openRanking(rankPeriod==='all'?'week':'all'),busy&&!listReadPending());
  button('rank-friend','好友榜（微信开放数据域）',181,()=>void openFriends(),busy);
  const state=listModel('ranking',rankPeriod),data=state.value,rows=data?.entries??[];
  listReadNotice(state,'排行',240);
  if(data?.self)text('我的排名 '+data.self.rank+' · '+data.self.points+' 积分',20,260,16);
  else if(state.status==='ready')text('我还没有真人竞技成绩',20,260,16,'#a8bfd7');
  if(state.status==='ready'&&!rows.length)text('暂无排名',20,287,16,'#a8bfd7');
  rows.slice(rankPage,rankPage+6).forEach((x,i)=>text(x.rank+'. '+(x.self?'我 · ':'')+String(x.display_name||'玩家').slice(0,10)+'   '+x.points,20,290+i*28,15));
  strip([{id:'rank-refresh',label:'刷新榜单',action:()=>void openRanking(rankPeriod,rankPage),disabled:busy},{id:'rank-more',label:rankPage?'查看前列 / 继续':'查看更多',action:()=>{rankPage=rankPage+6<rows.length?rankPage+6:0;paint();},disabled:busy||rows.length<=6}],482);centerBack();detailLine();return;
 }
 if(phase==='friends'){
  text('微信好友榜 · 总积分',20,117,22);
  textBlock(busy?'正在核验本应用好友榜权限与同步…':friendData?.state==='synced'?'服务器已确认本次成绩同步；仍须在授权开放域核对好友榜。':friendData?.state==='failed'?'成绩同步失败，不展示不可靠好友榜。':'尚未取得真实微信好友榜同步与读取资格。',20,163,15,'#a8bfd7',4);
  if(friendData?.state==='synced'&&friendCanvas)try{ctx.drawImage(friendCanvas,20,layoutY(260),width-40,220*layoutScale);}catch{closeFriendView();friendContextFailed=true;}
  if(friendContextFailed)text('授权开放域读取不可用，请重新核验',20,255,14,'#e9c881');else if(!friendCanvas)text('好友关系不会发送到游戏服务器',20,255,14,'#a8bfd7');
  button('sync-friends','重新核验同步',450,()=>void openFriends(),busy);
  button('rank-return','返回排行榜',506,()=>void openRanking(rankPeriod),busy);centerBack();detailLine();return;
 }
 if(phase==='settings'){
  const v=audio.state();
  text('声音设置',20,128,22);
  button('music-toggle','背景音乐：'+(v.music?'开':'关'),160,()=>void changeSetting('music'),busy);
  button('effects-toggle','操作音效：'+(v.effects?'开':'关'),216,()=>void changeSetting('effects'),busy);
  textBlock('登录后声音偏好按账号保存，并同步本机。声音关闭不影响答题、计分和计时；未配置获准音源时保持静音。',20,292,14,'#a8bfd7',4);text('音源配置：音乐 '+(v.availableMusic?'已配置':'未配置')+' / 音效 '+(v.availableEffects?'已配置':'未配置'),20,395,14,'#a8bfd7');detailLine();centerBack();return;
 }
 if(phase==='feedback-list'){
  text('反馈与处理进度',20,119,22);
  button('new-feedback','提交意见',140,()=>void sendFeedback('feedback'),busy);
  const state=listModel('feedback-list',feedbackOffset),rows=state.value??[];
  listReadNotice(state,'反馈',202);
  if(state.status==='ready'&&!rows.length)text('本页没有反馈记录',20,222,16,'#a8bfd7');
  rows.slice(0,4).forEach((v,i)=>button('feedback-'+i,(v.status==='open'?'待处理':'已处理')+' · '+String(v.text).slice(0,12),213+i*56,()=>void openFeedbackDetail(v.id),busy));
  strip([{id:'feedback-prev',label:'上一页',action:()=>void openFeedback(Math.max(0,feedbackOffset-4)),disabled:busy||feedbackOffset===0},{id:'feedback-refresh',label:'刷新',action:()=>void openFeedback(feedbackOffset),disabled:busy},{id:'feedback-next',label:'下一页',action:()=>void openFeedback(feedbackOffset+4),disabled:busy||rows.length<=4}],460);centerBack();const notice=feedbackNotice('feedback')||detail;if(notice)textBlock(notice,20,581,13,'#e9c881',2);return;
 }
 if(phase==='feedback-detail'){
  text('反馈详情',20,125,22);
  if(centerData){const value='本人说明：\n'+centerData.text+'\n\n'+(centerData.status==='open'?'等待处理':'已处理')+'\n回复：'+(centerData.reply||'暂无回复');const pg=pageText(value,164,14,recordPage);recordPage=pg.p;pageControls(pg.p,pg.max,460,p=>{recordPage=p;paint();});}
  else text(busy?'正在核对记录…':'记录不可查阅，请返回列表刷新',20,184,15,'#a8bfd7');
  button('feedback-return','返回反馈列表',518,()=>void openFeedback(feedbackOffset),busy);centerBack();detailLine();return;
 }
 if(phase==='shared'){
  text('好友分享的成绩',20,128,22);const x=sharePreview?.summary;
  if(shareState==='ready'&&x){text(outcomeLabel(x.outcome),20,181,25);text(x.mine+' : '+x.opponent,20,232,36);text(modeLabel(x.mode)+' · '+x.topic,20,271,15);}
  else if(shareState==='loading')text('正在读取成绩分享…',20,181,16,'#a8bfd7');
  else if(shareState==='missing')text('没有可核对的分享（已失效或不可查看）',20,181,15,'#a8bfd7');
  else if(shareState==='retry'){textBlock('成绩暂未读取成功，网络恢复后可重试同一分享。',20,181,16,'#e9c881',3);button('share-retry','重试读取分享',270,()=>void openShared(shareToken),busy);}
  else text('尚未读取分享',20,181,15,'#a8bfd7');
  button('shared-back','返回大厅',606,()=>void exit());detailLine();return;
 }
 if(phase==='privacy-detail'){
  text('本人申请结果',20,125,22);const r=centerData,v=r?.result;
  if(r){text('申请：'+privacyKind(r.kind)+' · '+privacyStatus(r.status),20,158,16,'#a8bfd7');const value=v?(v.notice||v.note||'已处理')+(v.profile?'\n昵称：'+v.profile.display_name+' · 已结束对局 '+v.matchesCount:''):'尚无可查阅结果';const pg=pageText(value,192,11,recordPage);recordPage=pg.p;pageControls(pg.p,pg.max,440,p=>{recordPage=p;paint();});}
  else text(busy?'正在核对申请…':'记录不可查阅，请返回列表刷新',20,184,15,'#a8bfd7');
  if(v)button('copy-own','复制完整申请结果（本人资料）',492,()=>void copyPrivacy(r.id),busy);
  button('privacy-back','返回隐私与账号',548,()=>void openPrivacy(privacyOffset),busy);centerBack();if(detail)textBlock(detail,20,96,12,'#e9c881',1);return;
 }
 if(phase==='privacy'){
  text('隐私与账号',20,118,22);
  textBlock('保存登录映射、游戏记录、本人资料和反馈；不收集身份证或导出好友关系。当前仅隔离验证，正式资格未验。',20,154,14,'#a8bfd7',5);
  button('data-access',pendingPrivacy.has('access')?'重试查阅申请（说明已保留）':'申请查阅我的资料',264,()=>void sendPrivacy('access'),busy);
  button('data-delete',pendingPrivacy.has('delete')?'重试删除申请（说明已保留）':'申请删除账号数据',316,()=>void sendPrivacy('delete'),busy);
  if(!privacyData?.length)text(busy?'正在读取申请…':privacyData===null?'申请列表未确认，请刷新':'本页没有申请记录',20,400,14,'#a8bfd7');
  (privacyData??[]).slice(0,3).forEach((r,j)=>button('privacy-record-'+j,privacyKind(r.kind)+' · '+privacyStatus(r.status)+(r.result?' · 查看结果':''),368+j*52,()=>void openPrivacyDetail(r.id),busy));
  strip([{id:'privacy-prev',label:'上一页',action:()=>void openPrivacy(Math.max(0,privacyOffset-3)),disabled:busy||privacyOffset===0},{id:'privacy-refresh',label:'刷新',action:()=>void openPrivacy(privacyOffset),disabled:busy},{id:'privacy-next',label:'下一页',action:()=>void openPrivacy(privacyOffset+3),disabled:busy||!privacyData||privacyData.length<=3}],530);
  ['access','delete'].forEach((k,i)=>{const msg=privacyNotices.get(k);if(msg)textBlock(msg,20,578+i*19,12,'#e9c881',1);});
  centerBack();if(detail)textBlock(detail,20,96,12,'#e9c881',1);return;
 }

}
let friendCanvas=null,friendContext=null,friendDomain=null,friendContextFailed=false,adAvailable=false,adChecked=null,adAttempted=null,appHidden=false;
const ads=createAdBridge({api,mode:config.mode,appId:()=>identity?.appId??config.appid,allowSimulation:config.mode==='local-test'&&config.syntheticAdTest===true,scene:()=>!appHidden&&phase==='game'&&current?.phase==='finished'&&!archive&&!current.myRematchReady&&!current.rematchDispatched?current.matchId:null,
 makeNative:(unit,simulation)=>{if(simulation){return config.mode==='local-test'&&config.syntheticAdTest===true&&typeof wx.__battleSyntheticAd==='function'?wx.__battleSyntheticAd(unit):null;}if(config.mode!=='wx-experience'||typeof wx.createInterstitialAd!=='function')return null;try{return wx.createInterstitialAd({adUnitId:unit});}catch{return null;}},
 onChange:()=>paint()});
function checkAds(x){if(!x||adChecked===x.matchId)return;adChecked=x.matchId;adAvailable=false;
 api('/ads/config?matchId='+encodeURIComponent(x.matchId)).then(v=>{if(adChecked===x.matchId&&current?.matchId===x.matchId&&phase==='game'){adAvailable=v.available===true&&((v.simulation===false&&config.mode==='wx-experience'&&typeof wx.createInterstitialAd==='function')||(v.simulation===true&&config.mode==='local-test'&&config.syntheticAdTest===true&&typeof wx.__battleSyntheticAd==='function'));paint();}}).catch(()=>{});
}

// A list read is not a list value. Keep confirmed snapshots in memory only,
// keyed by the authenticated owner AND the exact page/period, never treat a
// missing/failed/malformed read as an empty successful server result.
let listView=null,activeListRead=null;
const listCache=new Map(),LIST_CACHE_MAX=32;
const listOwner=()=>identity?JSON.stringify([identity.environment,identity.appId,identity.playerId]):null;
const cacheKey=(owner,kind,filter)=>JSON.stringify([owner,kind,filter]);
function listReadPending(){return !!activeListRead&&activeListRead.run===nonce;}
function resetListOwner(){listCache.clear();if(listView){listView.value=null;listView.owner=null;}}
function listModel(kind,filter){
 const v=listView;
 if(!v||v.kind!==kind||v.filter!==filter)return {status:'error',value:null};
 if(!v.owner||v.owner!==listOwner())return {status:v.status==='loading'?'loading':'error',value:null};
 return v;
}
function hasOldRecords(v){return v.kind==='center'?!!v.value:v.kind==='ranking'?!!v.value&&(v.value.entries.length>0||v.value.self!==null):v.kind==='history-list'?!!v.value&&v.value.entries.length>0:Array.isArray(v.value)&&v.value.length>0;}
function listReadNotice(v,label,y){
 if(v.status==='ready')return;
 const old=hasOldRecords(v),message=v.status==='loading'?(old?'正在刷新 · 下方为上次记录':'正在读取'+label+'…'):(old?label+'更新失败 · 下方为上次记录':label+'读取失败，请刷新');
 text(message,20,y,13,v.status==='error'?'#e9c881':'#a8bfd7');
}
const natural=v=>Number.isSafeInteger(v)&&v>=0;
const validId=v=>typeof v==='string'&&v.length>0;
const validRank=v=>!!v&&natural(v.rank)&&v.rank>=1&&natural(v.points)&&natural(v.matches)&&natural(v.wins)&&v.wins<=v.matches;
function validListResult(kind,filter,v){
 if(kind==='center')return !!v&&validId(v.tier)&&natural(v.points)&&natural(v.matches)&&natural(v.practice)&&typeof v.winRate==='number'&&Number.isFinite(v.winRate)&&v.winRate>=0&&v.winRate<=1;
 if(kind==='ranking')return !!v&&v.period===filter&&natural(v.startMs)&&natural(v.endMs)&&v.endMs>=v.startMs&&(filter==='week'?v.startMs===weekStart(v.endMs):v.startMs===0)&&Array.isArray(v.entries)&&v.entries.length<=20&&v.entries.every(r=>validRank(r)&&typeof r.self==='boolean'&&typeof r.display_name==='string')&&(v.self===null||validRank(v.self))&&!(v.self&&v.entries.length===0)&&v.entries.filter(r=>r.self).length<=1&&v.entries.filter(r=>r.self).every(r=>v.self&&v.self.rank===r.rank&&v.self.points===r.points);
 if(kind==='history-list')return !!v&&v.offset===filter&&typeof v.hasMore==='boolean'&&Array.isArray(v.entries)&&v.entries.length<=10&&(!v.hasMore||v.entries.length===10)&&new Set(v.entries.map(x=>x?.id)).size===v.entries.length&&v.entries.every(x=>x&&validId(x.id)&&['bot','random','friend'].includes(x.mode)&&(x.phase==='aborted'||(x.phase==='finished'&&natural(x.mine)&&natural(x.opponent)&&['win','draw','loss'].includes(x.outcome))));
 if(kind==='feedback-list')return Array.isArray(v)&&v.length<=5&&new Set(v.map(x=>x?.id)).size===v.length&&v.every(x=>x&&validId(x.id)&&typeof x.text==='string'&&['open','resolved','dismissed'].includes(x.status));
 return false;
}
function bindListRead(s){s.owner=listOwner();s.value=s.owner?(listCache.get(cacheKey(s.owner,s.kind,s.filter))??null):null;}
async function readList(kind,filter,path,onSuccess){
 if(!config.endpoint||(busy&&!listReadPending()))return;
 const run=++nonce,s={run,kind,filter,owner:null,value:null,status:'loading'};
 activeListRead=listView=s;bindListRead(s);busy=true;phase=kind;detail='';paint();
 const current=()=>run===nonce&&activeListRead===s&&listView===s&&phase===kind;
 try{
  if(!identity){await platformLogin(run);if(!current())return;bindListRead(s);paint();}
  let sentAt=monotonic(),v;try{v=await api(path);}catch(e){
   if(e.status!==401||!current())throw e;
   // Authentication is uncertain. Do not retain a previous account's visible
   // snapshots while asking the platform to establish the current identity.
   resetListOwner();paint();await platformLogin(run);if(!current())return;bindListRead(s);paint();sentAt=monotonic();v=await api(path);
  }
  if(!current()||s.owner!==listOwner())return;
  if(!validListResult(kind,filter,v))throw Error('INVALID_LIST_RESPONSE');
  if(kind==='ranking'&&filter==='week'){
   // endMs is the server's snapshot cutoff (not the device wall clock).
   // The request's elapsed duration gives a conservative bound: a Sunday
   // snapshot delayed across the boundary cannot be promoted to current.
   const receivedAt=monotonic(),expiresAt=sentAt+v.startMs+WEEK_MS-v.endMs;
   if(!Number.isFinite(sentAt)||!Number.isFinite(receivedAt)||receivedAt<sentAt||receivedAt>=expiresAt||s.value?.startMs>v.startMs)throw Error('RANKING_PERIOD_CHANGED');
   s.weekSample={sentAt,expiresAt};
  }
  s.value=v;s.status='ready';const key=cacheKey(s.owner,kind,filter);listCache.delete(key);listCache.set(key,v);
  if(listCache.size>LIST_CACHE_MAX)listCache.delete(listCache.keys().next().value);
  onSuccess?.(v);
 }catch(e){if(current()){
  // Authentication or explicit access denial invalidates permission to
  // show cached personal records; preserve stale data only on other failures.
  if(e.status===401||e.status===403){resetListOwner();s.owner=listOwner();}
  s.status='error';detail=e.message==='RANKING_PERIOD_CHANGED'?'尚未确认本周榜单，请刷新':readableError(e);
 }}finally{if(current()){activeListRead=null;busy=false;paint();}}
}
async function centerLoad(name,operation){if(busy||!config.endpoint)return;const run=++nonce;busy=true;phase=name;detail='';paint();try{if(!identity)await platformLogin(run);let v;try{v=await operation();}catch(e){if(e.status!==401||run!==nonce)throw e;await platformLogin(run);v=await operation();}if(run===nonce)return v;}catch(e){if(run===nonce){detail=readableError(e);paint();}}finally{if(run===nonce){busy=false;paint();}}}
async function openCenter(){if(busy&&!listReadPending())return;archive=false;current=null;centerData=null;await readList('center','growth','/me/growth');}
async function openHistory(offset,cursor=0){if(busy&&!listReadPending())return;historyPage=offset;historyCursor=cursor;centerData=null;await readList('history-list',offset,'/me/matches?offset='+offset,v=>{historyCursor=Math.min(historyCursor,Math.max(0,Math.floor((v.entries.length-1)/5)*5));});}
async function openArchive(id){const v=await centerLoad('history-list',()=>api('/me/matches/'+id));if(v&&phase==='history-list'){archive=true;current=v;phase='game';historyIndex=null;paint();}}
async function openRanking(period,page=0){if(busy&&!listReadPending())return;rankPeriod=period;rankPage=page;centerData=null;await readList('ranking',period,'/rankings?period='+period,v=>{rankPage=Math.min(rankPage,Math.max(0,Math.floor((v.entries.length-1)/6)*6));});}
function closeFriendView(){const open=friendContext;friendContext=null;friendCanvas=null;try{open?.postMessage({type:'hide-ranking'});}catch{}}
function resetFriendOwner(){closeFriendView();try{friendDomain?.postMessage({type:'reset-ranking'});}catch{}friendDomain=null;friendData=null;}
async function openFriends(){
 if(busy)return;closeFriendView();friendData=null;friendContextFailed=false;
 const v=await centerLoad('friends',()=>api('/me/friends/sync',{}));
 if(v&&phase==='friends'&&!appHidden){
  friendData=v;
  if(v.state==='synced'&&config.mode==='wx-experience'){
   const valid=v.ownerId===identity?.playerId&&v.appId===identity?.appId&&v.environment===identity?.environment&&v.period==='all'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&Number.isSafeInteger(v.points)&&v.points>=0&&typeof v.generation==='string'&&/^[0-9a-f]{64}$/.test(v.generation)&&typeof v.binding==='string'&&/^[0-9a-f]{64}$/.test(v.binding);
   if(!valid){friendData={state:'failed'};friendContextFailed=true;}
   else try{const open=wx.getOpenDataContext();friendDomain=friendContext=open;friendCanvas=open.canvas;friendCanvas.width=width-40;friendCanvas.height=220;
    open.postMessage({type:'show-confirmed-ranking',key:'battle_rating_v1',revision:v.revision,points:v.points,appId:v.appId,environment:v.environment,period:v.period,generation:v.generation,binding:v.binding});
   }catch{closeFriendView();friendContextFailed=true;}
  }
  paint();
 }
}

async function openSettings(){const v=await centerLoad('settings',()=>api('/me/settings'));if(v&&phase==='settings'){settingsRevision=v.revision;audio.apply(v);paint();}}
async function changeSetting(key){if(busy||phase!=='settings')return;const prior=audio.state(),next={music:prior.music,effects:prior.effects};next[key]=!next[key];const run=nonce;busy=true;paint();try{const v=await api('/me/settings',{...next,revision:settingsRevision});if(run===nonce){settingsRevision=v.revision;audio.apply(v);detail='设置已保存';}}catch(e){if(run===nonce){detail='设置未确认，请重新读取';const v=await api('/me/settings').catch(()=>null);if(run===nonce&&v){settingsRevision=v.revision;audio.apply(v);}}}finally{if(run===nonce){busy=false;paint();}}}
async function openFeedback(offset=0){if(busy&&!listReadPending())return;feedbackOffset=offset;centerData=null;await readList('feedback-list',offset,'/me/feedback?offset='+offset+'&limit=5');}
async function openFeedbackDetail(id){if(busy)return;centerData=null;recordPage=0;const v=await centerLoad('feedback-detail',()=>api('/me/feedback/'+encodeURIComponent(id)));if(v&&phase==='feedback-detail'){centerData=v;paint();}}
async function sendFeedback(kind,target={}){
 if(busy||!identity||!visibleFeedback(kind,target))return;
 const run=nonce,owner=identity,key=feedbackKey(owner,kind,target);
 // An outstanding in-flight request already represents the operation. A page
 // exit does not make a second concurrent attempt safe or necessary.
 if(feedbackNotices.get(key)==='sending')return;
 const sameOwner=()=>identity?.playerId===owner.playerId&&identity?.appId===owner.appId&&identity?.environment===owner.environment;
 const samePage=()=>run===nonce&&sameOwner();
 const bucket=feedbackPending.get(key)??new Map();
 const previous=Array.from(bucket.values()).at(-1);
 busy=true;paint();
 try{
  const textValue=await promptText(kind==='correction'?'反馈本题':kind==='report'?'提交对局举报':'提交意见',previous?.text||'','请说明问题');
  if(!samePage()||!visibleFeedback(kind,target)||textValue===null||!textValue.trim())return;
  const body={kind,text:textValue.trim(),...target};
  if(body.text.length>800){feedbackNotices.set(key,'invalid');return;}
  // Exact original text on this exact target is the same uncertain operation.
  // A changed text is a different operation; don't discard the first one.
  const intent=bucket.get(body.text)??{...body,clientRef:newIntent()};
  bucket.delete(body.text);bucket.set(body.text,intent);feedbackPending.set(key,bucket);feedbackNotices.set(key,'sending');paint();
  try{
   const receipt=await api('/me/feedback',intent,owner.token);
   if(typeof receipt?.id!=='string'||!receipt.id||!['open','resolved','dismissed'].includes(receipt.status))throw Error('INVALID_FEEDBACK_RECEIPT');
   if(bucket.get(body.text)===intent)bucket.delete(body.text);
   if(!bucket.size)feedbackPending.delete(key);
   feedbackNotices.set(key,'confirmed');
   // Refresh only the still-current feedback list, not another page or account.
   if(samePage()&&phase==='feedback-list'&&kind==='feedback'){busy=false;await openFeedback();}
  }catch{feedbackNotices.set(key,'failed');}
 }finally{if(samePage()){busy=false;paint();}else if(sameOwner()&&visibleFeedback(kind,target))paint();}
}
async function shareResult(){if(!identity||!current||current.phase!=='finished'||busy)return;busy=true;paint();const run=nonce;try{const v=await api('/shares',{matchId:current.matchId});if(run!==nonce)return;if(typeof wx.shareAppMessage==='function')wx.shareAppMessage({title:'我刚完成一场知识对战 '+v.summary.mine+':'+v.summary.opponent,query:'battleShare='+encodeURIComponent(v.token)});else{detail='当前不支持微信分享';}}catch{if(run===nonce)detail='分享未完成，请重试';}finally{if(run===nonce){busy=false;paint();}}}
async function openShared(t=pendingShare){
 if(busy||!noticeAccepted||!config.endpoint||!validInvite(t))return;
 const run=++nonce;shareToken=t;sharePreview=null;shareState='loading';phase='shared';detail='';busy=true;paint();
 try{
  const v=await api('/shares/'+encodeURIComponent(t));
  if(run!==nonce||phase!=='shared'||shareToken!==t)return;
  const x=v?.summary;
  if(!x||!['win','draw','loss'].includes(x.outcome)||!['bot','random','friend'].includes(x.mode)||typeof x.topic!=='string'||!Number.isSafeInteger(x.mine)||x.mine<0||!Number.isSafeInteger(x.opponent)||x.opponent<0)throw Error('INVALID_SHARE_RESPONSE');
  sharePreview=v;shareState='ready';if(pendingShare===t)pendingShare=null;
 }catch(e){
  if(run!==nonce||phase!=='shared'||shareToken!==t)return;
  if(e.status===404&&e.message==='NOT_FOUND'){shareState='missing';if(pendingShare===t)pendingShare=null;}
  else {shareState='retry';}
 }finally{if(run===nonce&&phase==='shared'&&shareToken===t){busy=false;paint();}}
}
const privacyKind=k=>k==='access'?'查阅申请':'删除申请';
const privacyStatus=s=>({pending:'待处理',completed:'已完成',rejected:'已拒绝'}[s]||'状态未知');
async function openPrivacy(offset=0){if(busy)return;privacyOffset=offset;privacyData=null;centerData=null;const v=await centerLoad('privacy',()=>api('/me/privacy?offset='+offset+'&limit=4'));if(Array.isArray(v)&&phase==='privacy'){privacyData=v;paint();}}
async function openPrivacyDetail(id){if(busy)return;centerData=null;recordPage=0;const v=await centerLoad('privacy-detail',()=>api('/me/privacy/'+encodeURIComponent(id)));if(v&&phase==='privacy-detail'){centerData=v;paint();}}
async function copyPrivacy(id){
 if(busy||!identity||phase!=='privacy-detail')return;const run=nonce;busy=true;paint();
 try{const r=await api('/me/privacy/'+encodeURIComponent(id));if(run===nonce&&phase==='privacy-detail'){centerData=r;if(r?.result)copyText(JSON.stringify(r.result));else detail='当前没有可复制结果';}}
 catch{if(run===nonce){centerData=null;detail='记录已不可查阅，请刷新申请状态';}}finally{if(run===nonce){busy=false;paint();}}
}

async function sendPrivacy(kind){
 if(!identity||busy||phase!=='privacy')return;
 const run=nonce,owner=identity.playerId,previous=pendingPrivacy.get(kind);busy=true;paint();
 const reason=await promptText(kind==='delete'?'删除请求（需后台复核）':'查阅请求',previous?.reason||'','简要说明');
 if(run!==nonce||phase!=='privacy'||identity?.playerId!==owner)return;
 if(!reason){busy=false;paint();return;}
 if(previous&&reason!==previous.reason){privacyNotices.set(kind,privacyKind(kind)+'未确认，请先按原说明重试');busy=false;paint();return;}
 if(Array.from(reason).length>500){privacyNotices.set(kind,'说明请控制在500字以内');busy=false;paint();return;}
 const request=previous??{kind,reason,clientRef:newIntent()};pendingPrivacy.set(kind,request);
 try{
  const result=await api('/me/privacy',request);
  if(run!==nonce||identity?.playerId!==owner)return;
  if(typeof result?.id!=='string'||!['pending','completed','rejected'].includes(result.status))throw Error('INVALID_PRIVACY_RECEIPT');
  pendingPrivacy.delete(kind);privacyNotices.set(kind,privacyKind(kind)+'已确认 · '+privacyStatus(result.status));
  busy=false;await openPrivacy(0);
 }catch{
  if(run===nonce&&identity?.playerId===owner){privacyNotices.set(kind,privacyKind(kind)+'未确认；可按原说明安全重试');busy=false;paint();}
 }
}
function fullWaiting(){
 const w=waitState;
 text(phase==='connecting'?'正在登录与连接':phase==='queue'?'等待真人匹配':phase==='reconnecting'?'正在恢复原对局':modeName(),20,126,22);
 text(topicName(),20,156,15,'#a8bfd7');
 if(detail)textBlock(detail,20,188,14,'#e9c881',3);
 if(w?.mode==='friend'&&phase==='waiting'){
  const other=w.seats?.find(s=>!s.self);text('自己 '+(w.ready?'已准备':'未准备')+'   好友 '+(!other?'尚未加入':other.ready?'已准备':'未准备'),20,260,16);
  if(inviteCode){button('share-invite','邀请微信好友',281,shareInvite,!!w.reason);button('copy-invite','复制邀请码',337,()=>copyText(inviteCode),!!w.reason);}
  button('ready',w.ready?'取消准备':'我准备好了',393,()=>{if(connected(room)&&!w.reason)room.send('ready',{ready:!w.ready});},!!w.reason);
 }
 button('exit','取消 / 退出',548,()=>void exit());
}
function paint(){
 if(full){ads.sceneChanged();if(phase!=='friends'||appHidden)closeFriendView();}
 zones.begin();ctx.clearRect(0,0,width,height);ctx.fillStyle='#121c2f';ctx.fillRect(0,0,width,height);
 text(full?'知识对战':'知识对战 · M0',20,44,24);text(full?(identity?'已登录 · '+(config.mode==='local-test'?'隔离测试':'微信体验版'):'知识闯关与实时对战 · 免费'):(config.mode==='local-test'?'隔离合成身份测试':'微信体验验证 · 非生产'),20,70,12,'#a8bfd7');
 if(full&&!noticeAccepted){drawNotice();return;}
 if(full&&confirmingExit){text('确认退出本局？',20,150,22);textBlock('正在进行的对局可能中止，不会伪造比赛结果。',20,199,16,'#a8bfd7',3);button('confirm-exit','确认退出',270,()=>void exit());button('cancel-exit','继续对战',328,()=>{confirmingExit=false;paint();});return;}
 if(phase==='lobby'||phase==='error'){if(full){fullHome();return;}button('join','进入匹配',98,()=>void join(),busy||!config.endpoint);if(!config.endpoint)text('尚未配置授权测试服务',20,173,14);if(detail)text(detail,20,195,14);return}
 if(full&&phase==='profile'){drawProfile();return;}
 if(full&&['center','history-list','ranking','friends','settings','feedback-list','feedback-detail','shared','privacy','privacy-detail'].includes(phase)){drawCenter();return;}
 if(phase==='connecting'||phase==='queue'||phase==='waiting'||phase==='reconnecting'){
  if(full){fullWaiting();return;}
  text(phase==='connecting'?'正在连接':phase==='queue'?'等待真人匹配':phase==='reconnecting'?'正在重连':'等待开局',20,125,19);
  if(detail)text(detail,20,157,14);
  button('exit','取消 / 退出',430,()=>void exit());return;
 }
 if(current){
  const x=current;
  if(historyIndex!==null&&x.history?.length){
   const i=Math.min(historyIndex,x.history.length-1),h=x.history[i];
   if(full&&roundNeedsReader(h.question,h.reveal,h.ownChoice,true)){drawReader(x,h.question,h.reveal,h.ownChoice,h,i);return;}
   text('回看第 '+(h.roundNo+1)+' 题',20,118,19);if(full)textBlock(h.question.stem,20,151,16,'#e9edf9',3);else text(h.question.stem,20,159,16);
   const correct=h.question.options.find(o=>o.id===h.reveal.correctOptionId)?.text||'';
   const own=h.question.options.find(o=>o.id===h.ownChoice)?.text||'未作答';
   text('正确：'+correct,20,206,16);text('我的选择：'+own,20,240,16);
   if(full){textBlock(h.reveal.explanation,20,268,14,'#e9edf9',3);textBlock('来源：'+h.reveal.source,20,326,11,'#a8bfd7',2);}else{text(h.reveal.explanation,20,282,14);text('来源：'+h.reveal.source,20,312,12);}
   const other=x.participants?.find(p=>p.id!==playerId);
   text('本题得分：'+(h.points[playerId]??0)+' : '+(h.points[other?.id]??0),20,355,21);
   button('previous','上一道',390,()=>showHistory(i-1),i===0);
   button('next','下一道',445,()=>showHistory(i+1),i>=x.history.length-1);
   button('current','返回当前对局',500,showCurrent);
   if(full)button('correct','反馈本题错误',556,()=>void sendFeedback('correction',{matchId:x.matchId,roundNo:h.roundNo}),busy);
   if(full){const notice=feedbackNotice('correction',{matchId:x.matchId,roundNo:h.roundNo})||detail;if(notice)textBlock(notice,20,628,12,'#e9c881',2);}
   return;
  }
  if(feedback?.matchId===x.matchId)text('第 '+(feedback.roundNo+1)+' 题：'+feedback.label,20,92,13,'#e9c881');
  if(x.phase==='finished'){
   if(full&&!archive)checkAds(x);
   const other=x.participants?.find(p=>p.id!==playerId);const mine=x.result?.[playerId]??0,theirs=x.result?.[other?.id]??0;
   if(full){text(mine===theirs?'平局':mine>theirs?'获胜':'本局惜败',20,136,27);text(mine+'  :  '+theirs,20,184,36);text('我方  /  '+(other?.isBot?'电脑':other?.displayName||'对手'),20,224,15,'#a8bfd7');
    if(x.rematchStatus==='reconnecting')text('对手正在重连，原席仍保留',20,264,14,'#e9c881');
    const reportNotice=other&&!other.isBot&&feedbackNotice('report',{matchId:x.matchId,subjectId:other.id});if(reportNotice)textBlock(reportNotice,20,282,12,'#e9c881',1);
    const closed=x.rematchStatus==='closed',label=closed?(x.rematchReason==='PEER_LEFT'?'对手已退出 · 再战不可用':'再战不可用，请返回大厅'):x.myRematchReady?'等待对方确认 · 取消':'再来一局';
    button('rematch',label,298,()=>{ads.cancel();if(connected(room)&&!closed&&!x.rematchDispatched)room.send('rematch',{ready:!x.myRematchReady});},closed||archive||!connected(room)||x.rematchDispatched);}
   else{text('已结算',20,128,24);text('我方：'+mine,20,175,23);text('对方：'+theirs,20,211,23);}
   if(x.history?.length)button('history','回看已揭晓（'+x.history.length+'）',368,()=>showHistory(x.history.length-1));
   button('back','返回大厅',430,()=>void exit());
   if(full){button('share-result','分享本局成绩',486,()=>void shareResult(),busy);if(other&&!other.isBot&&x.mode!=='bot')button('report','举报同局对手',542,()=>void sendFeedback('report',{matchId:x.matchId,subjectId:other.id}),busy);if(adAvailable&&!archive&&(adAttempted!==x.matchId||ads.busy()))button('optional-ad',ads.busy()?'广告载入中…':config.mode==='local-test'?'可选合成广告测试':'可选广告（不影响成绩）',598,()=>{adAttempted=x.matchId;void ads.start(x.matchId).then(()=>paint());},ads.busy());else if(detail)textBlock(detail,20,621,12,'#e9c881',2);}return;
  }
  if(x.phase==='aborted'){
   text('本局已中止',20,128,20);
   if(x.history?.length)button('history','回看已揭晓（'+x.history.length+'）',368,()=>showHistory(x.history.length-1));
   button('exit','返回大厅',430,()=>void exit());return;
  }
  if(full&&x.question&&roundNeedsReader(x.question,x.reveal,x.ownChoice)){drawReader(x,x.question,x.reveal,x.ownChoice);return;}
  text('第 '+(x.roundNo+1)+' / '+x.questionCount+' 题',20,118,19);
  if(full)textBlock(x.question?.stem||'',20,146,16,'#e9edf9',3);else text(x.question?.stem||'',20,159,17);
  const remaining=x.phase==='open'?remainingMs():0;
  if(x.phase==='open')text(remaining===null?'同步服务器时间…':'剩余约：'+Math.ceil(remaining/1000)+'秒',20,full?211:190,14);
  const selected=x.ownChoice;
  (x.question?.options||[]).forEach((o,i)=>button('option-'+i,(i+1)+'. '+o.text+(selected===o.id?' · 已选':''),220+i*56,()=>choose(o.id),x.phase!=='open'||!!selected||answerPending(x)||!canRetry(x,o.id)||remaining===null||remaining<=0,selected===o.id));
  if(selected){const own=x.question?.options.find(o=>o.id===selected);if(own)text('我的选择：'+own.text,20,448,14,'#e9c881');}
  if(x.reveal){
   const label=x.question.options.find(o=>o.id===x.reveal.correctOptionId)?.text||'';
   text('正确：'+label,20,465,16);if(full){textBlock(x.reveal.explanation,20,484,13,'#e9edf9',2);textBlock('来源：'+x.reveal.source,20,518,11,'#a8bfd7',1);}else{text(x.reveal.explanation,20,490,14);text('来源：'+x.reveal.source,20,515,12);}
  }
  const a=x.participants?.find(p=>p.id===playerId),b=x.participants?.find(p=>p.id!==playerId);
  text('比分 '+(a?.score??0)+' : '+(b?.score??0),20,540,20);
  if(x.history?.length)button('history','回看已揭晓（'+x.history.length+'）',548,()=>showHistory(x.history.length-1));
  button('exit','退出本局',606,()=>{if(full&&(current?.phase==='open'||current?.phase==='reveal')){confirmingExit=true;paint();}else void exit();});
 }
}
function choose(optionId){
 if(full)audio.play('tap');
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
  if(v.phase==='waiting'){phase='waiting';waitState=v;const reasons={INSUFFICIENT_QUESTIONS:'可用题目不足，未开局',NO_RELEASE:'暂无可用题库，未开局',MATCH_EXPIRED:'等待超时，请重新进入',PLAYER_LEFT:'玩家已退出，请返回大厅',QUALIFICATION_UNKNOWN:'当前不可游玩，请稍后重试',SERVER_ERROR:'服务异常，请返回大厅'};detail=reasons[v.reason]||v.reason||'';paint();return;}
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
  if(full&&v.phase==='reveal'&&(!sameRound(current,v)||current.phase!=='reveal'))audio.play('reveal');
  if(full&&v.phase==='finished'&&v.rematchStatus==='closed')detail='';
  current=v;busy=false;phase='game';waitState=null;inviteCode=null;if(['finished','aborted'].includes(v.phase))confirmingExit=false;paint();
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
 if(full){
  r.onMessage('rematchSeat',async data=>{
   if(run!==nonce||room!==r||current?.phase!=='finished'||!data?.seat)return;
   const nextRun=++nonce;const previous=r;phase='connecting';busy=true;detail='正在连接新一局';paint();
   try{const fresh=await sdk.consumeSeatReservation(data.seat);if(nextRun!==nonce){void fresh.leave();return;}current=null;historyIndex=null;feedback=null;resetAnswerState();resetClock();attachRoom(fresh,nextRun);void previous.leave().catch(()=>{});}
   catch{if(nextRun===nonce){void previous.leave().catch(()=>{});room=null;phase='error';busy=false;detail='再来一局失败，请重新选择';paint();}}
  });
  r.onMessage('rematchError',()=>{if(run===nonce){detail='新一局暂不可用，请稍后再试';paint();}});
 }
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
async function platformLogin(run){
 if(full&&!noticeAccepted)throw Error('Please read the notice first');
 let auth;
 if(config.mode==='local-test'){
  const id=wx.getStorageSync('battle-m0-fixture-id')||('fixture-'+Math.random().toString(36).slice(2));wx.setStorageSync('battle-m0-fixture-id',id);
  auth=await postJson(config.endpoint,'/auth/test',{id,fixtureKey:config.fixtureKey});
 }else{const code=await loginCode();auth=await postJson(config.endpoint,'/auth/wechat',{code});}
 if(run!==nonce)throw Error('Operation cancelled');
 if(!auth?.token||!auth?.playerId||auth.environment!==config.mode||(full&&config.mode==='wx-experience'&&auth.appId!==config.appid))throw Error('身份返回不符');
 if(full){if(identity?.playerId!==auth.playerId||identity?.appId!==auth.appId||identity?.environment!==auth.environment){resetFriendOwner();resetListOwner();}bindPrivacyOwner(auth.playerId);}identity=auth;playerId=auth.playerId;sdk=new Client(config.endpoint,{fetchFn:wxFetch});sdk.auth.token=auth.token;if(full){const v=await api('/me/settings').catch(()=>null);if(run!==nonce)throw Error('Operation cancelled');if(v){settingsRevision=v.revision;audio.apply(v);}}return auth;
}
async function api(path,body,token=identity?.token){
 const response=await wxFetch(config.endpoint+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 // Preserve a non-success HTTP status even when an intermediary sends an
 // HTML/plain error body; an explicit denial must still invalidate the cache.
 let value;try{value=await response.json();}catch(e){if(response.ok)throw e;value=null;}
 if(!response.ok){const err=Error(value?.error||'REQUEST_FAILED');err.status=response.status;throw err;}return value;
}
const readableError=e=>({INVALID_TOPIC:'该专题暂无可用内容',QUALIFICATION_UNKNOWN:'当前不具备游玩资格',ALREADY_PLAYING:'已在对局中，请退出后重试',INVITE_EXPIRED:'好友邀请已过期',INVITE_FULL:'好友房已满或是自己的邀请',INVALID_INVITE:'邀请码格式不正确',INVITE_RATE_LIMIT:'尝试次数过多，请稍后',INVITE_UNAVAILABLE:'好友邀请已不可用',PROFILE_CHANGED:'资料已变更，请重新打开',PLAY_UNAVAILABLE:'暂无法创建对局'}[e?.message]||'登录或联机失败，请重试');
async function getCatalog(run){
 const data=await api('/catalog');if(run!==nonce)throw Error('Operation cancelled');
 if(!Array.isArray(data?.topics))throw Error('INVALID_CATALOG');
 catalogTopics=data.topics.filter(t=>typeof t?.topic==='string'&&typeof t.title==='string');
 const all=catalogTopics.filter(t=>t.available===true);
 if(!all.some(t=>t.topic===selectedTopic))selectedTopic=all[0]?.topic??null;
 catalogState='ready';catalogNotice=all.length?'':'暂无可用专题，请刷新题库';
}
async function refreshCatalog(){
 if(!full||!noticeAccepted||busy||!config.endpoint||!['lobby','error'].includes(phase))return;
 const run=++nonce;catalogState='loading';catalogNotice='';detail='';paint();
 try{
  if(!identity)await platformLogin(run);
  try{await getCatalog(run);}catch(e){if(e.status!==401||run!==nonce)throw e;await platformLogin(run);await getCatalog(run);}
 }catch(e){if(run===nonce){catalogTopics=[];selectedTopic=null;catalogState='error';catalogNotice=readableError(e)+'，请刷新题库';}}
 finally{if(run===nonce)paint();}
}

function newIntent(){return 'intent-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);}
async function joinProduct(kind,invite){
 if(busy||!config.endpoint)return;
 const requestedTopic=selectedTopic;if(kind!=='friend-join'&&(catalogState!=='ready'||!requestedTopic))return;const run=++nonce;playMode=kind.startsWith('friend')?'friend':kind;
 current=null;waitState=null;historyIndex=null;confirmingExit=false;inviteCode=null;resetAnswerState();feedback=null;resetClock();busy=true;phase='connecting';detail='';paint();
 try{
  const auth=await platformLogin(run);await getCatalog(run);
  if(kind!=='friend-join'&&!catalogTopics.some(t=>t.topic===requestedTopic&&t.available)){phase='lobby';busy=false;detail='原专题已撤回或不可用，请重新选择';paint();return;}if(kind!=='friend-join')selectedTopic=requestedTopic;
  if(kind==='random'){
   const q=await sdk.joinOrCreate('m0queue',{topic:selectedTopic});
   if(run!==nonce){void q.leave();return;}queue=q;phase='queue';busy=false;detail='等待真人，不会自动切换成电脑';paint();
   q.onMessage('clients',()=>{});
   q.onMessage('seat',async seat=>{if(run!==nonce||phase!=='queue')return;phase='waiting';busy=true;detail='';paint();try{const r=await sdk.consumeSeatReservation(seat);if(run!==nonce){void r.leave();return;}attachRoom(r,run);q.send('confirm');queue=null;busy=false;paint();}catch{if(run===nonce){phase='error';detail='加入对局失败';busy=false;void q.leave();queue=null;paint();}}});
   q.onLeave(()=>{if(run===nonce&&phase==='queue'){queue=null;phase='error';busy=false;detail='匹配结束，可返回重试';paint();}});
   return;
  }
  const intentId=newIntent();pendingDirect={intentId,run,token:auth.token};
  const path=kind==='bot'?'/play/bot':kind==='friend-create'?'/play/friend/create':'/play/friend/join';
  const body=kind==='friend-join'?{intentId,invite}:{intentId,topic:selectedTopic,...(kind==='bot'?{difficulty:selectedDifficulty}:{})};
  const reservation=await api(path,body,auth.token);
  if(run!==nonce){void api('/play/cancel',{intentId},auth.token).catch(()=>{});return;}
  selectedTopic=reservation.topic;inviteCode=reservation.invite??null;phase='waiting';detail='';paint();
  const r=await sdk.consumeSeatReservation(reservation.seat);
  if(run!==nonce){void r.leave();return;}
  pendingDirect=null;if(kind==='friend-join'&&pendingInvite===invite)pendingInvite=null;attachRoom(r,run);busy=false;paint();
 }catch(e){if(run===nonce){if(kind==='friend-join'&&pendingInvite===invite&&((e.status===404&&e.message==='INVITE_EXPIRED')||(e.status===400&&e.message==='INVALID_INVITE')))pendingInvite=null;const p=pendingDirect;if(p?.run===run){pendingDirect=null;void api('/play/cancel',{intentId:p.intentId},p.token).catch(()=>{});}phase='error';busy=false;detail=readableError(e);paint();}}
}
function promptText(title,value,placeholder){
 return new Promise(resolve=>{if(typeof wx.showModal!=='function'){detail='当前基础库不支持输入，请使用微信好友分享入口';paint();resolve(null);return;}
  try{wx.showModal({title,content:value||'',editable:true,placeholderText:placeholder,confirmText:'确定',success:r=>resolve(r.confirm?String(r.content??'').trim():null),fail:()=>resolve(null)});}catch{resolve(null);}
 });
}
async function joinFriendPrompt(usePending=false){
 if(busy)return;
 const before=nonce,code=usePending?pendingInvite:await promptText('加入好友房','','粘贴好友邀请码');
 if(before!==nonce||busy||code===null)return;if(!validInvite(code)){detail='请输入有效的好友邀请码';paint();return;}
 // Choosing a new code explicitly replaces the retry opportunity for the old one.
 // A transient network/error response does not consume the selected code.
 pendingInvite=code;await joinProduct('friend-join',code);
}
function shareInvite(){
 if(!inviteCode||waitState?.reason||phase!=='waiting')return;
 try{if(typeof wx.shareAppMessage==='function')wx.shareAppMessage({title:'来一场知识对战',query:'battleInvite='+encodeURIComponent(inviteCode)});else copyText(inviteCode);}catch{detail='无法分享，可复制邀请码';paint();}
}
function copyText(value){
 if(!value)return;if(typeof wx.setClipboardData!=='function'){detail='当前不支持复制';paint();return;}wx.setClipboardData({data:String(value),success:()=>{detail='已复制';paint();},fail:()=>{detail='复制失败，请重试';paint();}});
}
async function openProfile(){
 if(busy||!config.endpoint)return;const run=++nonce;phase='profile';busy=true;detail='';profile=null;profileDraft=null;paint();
 try{await platformLogin(run);const p=await api('/me/profile');if(run!==nonce)return;profile=p;profileDraft={displayName:p.displayName,avatar:p.avatar};busy=false;paint();}catch(e){if(run===nonce){phase='error';busy=false;detail=readableError(e);paint();}}
}
async function editProfileName(){const v=await promptText('修改昵称',profileDraft?.displayName||'','输入昵称，最多20字');if(v!==null&&phase==='profile'){if(!v||Array.from(v).length>20){detail='昵称需为1至20字';paint();return;}profileDraft.displayName=v;paint();}}
async function logout(){if(busy)return;busy=true;paint();try{if(identity)await api('/auth/logout',{});resetFriendOwner();resetListOwner();listView=null;activeListRead=null;identity=null;playerId=null;sdk=null;bindPrivacyOwner(null);profile=null;profileDraft=null;catalogState='idle';catalogTopics=[];selectedTopic=null;catalogNotice='';phase='lobby';detail='已退出登录';}catch{detail='退出登录失败，请重试';}finally{busy=false;paint();}}
async function saveProfile(){if(!profile||!profileDraft||busy)return;const run=nonce;busy=true;detail='';paint();try{const updated=await api('/me/profile',{...profileDraft,revision:profile.revision});if(run!==nonce)return;profile=updated;profileDraft={displayName:updated.displayName,avatar:updated.avatar};detail='资料已保存';}catch(e){detail=readableError(e);}finally{if(run===nonce){busy=false;paint();}}}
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
 if(full)ads.cancel();adAvailable=false;adChecked=null;adAttempted=null;nonce++;listView=null;activeListRead=null;archive=false;centerData=null;shareToken=null;sharePreview=null;shareState='idle';stopRecovery();const oldRoom=room,oldQueue=queue,direct=pendingDirect;pendingDirect=null;room=null;queue=null;current=null;waitState=null;inviteCode=null;confirmingExit=false;historyIndex=null;resetAnswerState();feedback=null;resetClock();busy=full&&(!!oldRoom||!!oldQueue||!!direct);if(full)catalogState=config.endpoint?'loading':'idle';phase='lobby';detail='';paint();
 if(full){const tasks=[];if(oldRoom)tasks.push(oldRoom.leave().catch(()=>{}));if(oldQueue)tasks.push(oldQueue.leave().catch(()=>{}));if(direct)tasks.push(api('/play/cancel',{intentId:direct.intentId},direct.token).catch(()=>{}));const run=nonce;await Promise.race([Promise.all(tasks),new Promise(resolve=>setTimeout(resolve,1800))]);if(run===nonce){busy=false;paint();void refreshCatalog();}}
 else{if(oldRoom)void oldRoom.leave().catch(()=>{});if(oldQueue)void oldQueue.leave().catch(()=>{});}
}
wx.onTouchEnd(e=>{const p=e.changedTouches?.[0];if(p){if(full&&noticeAccepted)audio.start();zones.dispatch(p.clientX,p.clientY)}});
wx.onHide(()=>{appHidden=true;if(full){audio.hide();ads.cancel();closeFriendView();}if(room&&current?.phase!=='finished'&&current?.phase!=='aborted'){phase='reconnecting';busy=true;resetClock();paint();}});
wx.onShow(o=>{
 const resumed=appHidden;appHidden=false;
 if(full){audio.show();captureInvite(o);if(phase==='lobby'||phase==='error'){paint();if(identity)void refreshCatalog();}else if(phase==='friends'&&!busy)void openFriends();
  // An actual hide/show invalidates an in-flight weekly request too. A
  // fresh server query replaces its run; duplicate onShow without an
  // intervening hide does not start another. Cached rows are labelled old
  // synchronously by readList before the network call.
  else if(resumed&&phase==='ranking'&&rankPeriod==='week')void openRanking('week',rankPage);
 }
 if(connected(room)&&(phase==='reconnecting'||phase==='game')){resetClock();requestClock();room.send('view');}
});
setInterval(()=>{
 // Also handle a player who stays on the ranking page at midnight. No
 // periodic network polling: revalidate once when a known server week may
 // have ended. On failure keep the previous status visibly old and allow
 // explicit retry; on success the next boundary is anchored anew.
 if(full&&!appHidden&&phase==='ranking'&&rankPeriod==='week'&&!busy){
  const state=listModel('ranking','week'),sample=state.weekSample,now=monotonic();
  if(state.status==='ready'&&sample&&(!Number.isFinite(now)||now<sample.sentAt||now>=sample.expiresAt))void openRanking('week',rankPage);
 }
 if(full&&!appHidden&&phase==='friends'&&friendCanvas&&!busy)paint();
 if(room&&phase==='game'&&current?.phase==='open'){
  const now=monotonic();if(!clockSample||now<clockSample.receivedAt||now-clockSample.receivedAt>=3500)requestClock();
  paint();
 }
},250);
paint();
