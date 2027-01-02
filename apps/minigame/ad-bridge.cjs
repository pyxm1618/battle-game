// The platform bridge is deliberately independent of the game and scoring state.
function createAdBridge({api,scene,mode,appId,makeNative,onChange=()=>{},now=Date.now,timeoutMs=8000,allowSimulation=false}){
 let active=null;
 const valid=(a)=>active===a&&scene()===a.scene;
 const emit=(a,event)=>{if(a.permit){const id=a.permit.id;a.events=(a.events||Promise.resolve()).then(()=>api('/ads/events',{id,event})).catch(()=>{});}};
 const stop=(a,event)=>{if(active!==a)return;active=null;clearTimeout(a.timer);try{a.native?.destroy?.();}catch{}if(event)emit(a,event);onChange();};
 const cancel=()=>{if(active)stop(active,'cancel');};
 async function start(id){
  if(active||!id||scene()!==id)return false;
  const a={scene:id,permit:null,native:null,timer:null,showing:false};active=a;onChange();
  a.timer=setTimeout(()=>stop(a,'error'),timeoutMs);
  try{
   const reply=await api('/ads/opportunity',{matchId:id});
   const p=reply?.permit;
   if(!valid(a)){if(p)void api('/ads/events',{id:p.id,event:'cancel'}).catch(()=>{});stop(a);return false;}
   if(!p||p.matchId!==id||p.environment!==mode||p.appId!==(typeof appId==='function'?appId():appId)||p.expiresMs<=now()||p.simulation!== (mode==='local-test')||(p.simulation&&!allowSimulation)||!p.unit){stop(a);return false;}
   a.permit=p;const native=makeNative(p.unit,p.simulation);if(!native){stop(a,'error');return false;}a.native=native;
   native.onClose?.(()=>{if(valid(a))stop(a,'close');});native.onError?.(()=>{if(valid(a))stop(a,'error');});
   await native.load();if(!valid(a))return false;
   emit(a,'load');
   if(p.expiresMs<=now()){stop(a,'cancel');return false;}
   const answer=await api('/ads/validate',{id:p.id});
   if(!valid(a)||!answer?.allowed||p.expiresMs<=now()){stop(a,'cancel');return false;}
   a.showing=true;await native.show();if(!valid(a))return false;
   emit(a,'show');clearTimeout(a.timer);
   // No automatic second ad. Close/error/background destroys the single active bridge.
   a.timer=setTimeout(()=>stop(a,'error'),60000);
   return true;
  }catch{stop(a,'error');return false;}
 }
 return {start,cancel,busy:()=>!!active,sceneChanged:()=>{if(active&&!valid(active))cancel();}};
}
module.exports={createAdBridge};
