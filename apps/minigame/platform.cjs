// Thin, limited wx adapter for the pinned Colyseus SDK HTTP and WebSocket contract.
// It is not a DOM/browser emulator or transport protocol implementation.
const {MATCH_RETRY_CONNECT_TIMEOUT_MS}=require('../../packages/rules/recovery.ts');
// SDK Room.send forwards synchronously to WebSocket.send when connected.
// Bind a native failure callback to that one send, not a generic room error;
// the asynchronous callback captures the original caller even across rounds.
let sendFailureObserver=null;
function observeSocketSend(send,onFailure){
 const previous=sendFailureObserver;sendFailureObserver=onFailure;
 try{return send();}finally{sendFailureObserver=previous;}
}
function fromHeaders(value){
 const out={};if(value&&typeof value.forEach==='function')value.forEach((v,k)=>{out[k]=String(v)});
 else if(Array.isArray(value))for(const [k,v] of value)out[k]=String(v);
 else for(const [k,v] of Object.entries(value||{}))out[k]=String(v);return out;
}
function installPlatform(){
 if(typeof globalThis.URL==='undefined'||typeof globalThis.URLSearchParams==='undefined'){
  const impl=require('whatwg-url-without-unicode');
  globalThis.URL=impl.URL;globalThis.URLSearchParams=impl.URLSearchParams;
 }
 if(typeof globalThis.Headers==='undefined'){
  globalThis.Headers=class Headers {
   constructor(value){this.values=new Map();for(const [k,v] of Object.entries(fromHeaders(value)))this.set(k,v)}
   set(k,v){this.values.set(String(k).toLowerCase(),String(v))}
   has(k){return this.values.has(String(k).toLowerCase())}
   get(k){return this.values.get(String(k).toLowerCase())??null}
   forEach(fn){for(const [k,v] of this.values)fn(v,k,this)}
  };
 }
 // M0 only: do not persist the SDK's opaque auth token on a shared device.
 if(typeof globalThis.localStorage==='undefined'){
  const data=new Map();globalThis.localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};
 }
 class WxSocket{
  static CONNECTING=0;static OPEN=1;static CLOSING=2;static CLOSED=3;
  constructor(url,protocols){
   this.readyState=0;this.binaryType='arraybuffer';
   if(protocols&&typeof protocols==='object'&&!Array.isArray(protocols))protocols=protocols.protocols;
   const task=wx.connectSocket({url:String(url),protocols:typeof protocols==='string'?[protocols]:protocols||[]});
   this.task=task;
   const finishClose=e=>{if(this.readyState===3)return;clearTimeout(this.connectTimer);this.readyState=3;this.onclose?.({code:e.code??1006,reason:e.reason||''})};
   // The pinned SDK's native WS reconnection URL includes reconnectionToken.
   // If the native task never opens or reports an error, give the next SDK
   // attempt a chance within the server's grace. Do not alter normal joins.
   if(new URL(String(url)).searchParams.has('reconnectionToken'))this.connectTimer=setTimeout(()=>{
    if(this.readyState!==0)return;
    try{finishClose({code:1006,reason:'reconnect attempt timed out'});}
    finally{try{task.close({code:1000,reason:'connection attempt ended'})}catch{}}
   },MATCH_RETRY_CONNECT_TIMEOUT_MS);
   task.onOpen(e=>{if(this.readyState!==0)return;clearTimeout(this.connectTimer);this.readyState=1;this.onopen?.(e||{})});
   task.onMessage(e=>{if(this.readyState===1)this.onmessage?.({data:e.data})});
   task.onClose(finishClose);
   task.onError(e=>{if(this.readyState!==3)this.onerror?.(e);});
  }
  send(value){
   if(this.readyState!==1)throw new Error('Socket is not open');
   const data=ArrayBuffer.isView(value)?value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength):Array.isArray(value)?new Uint8Array(value).buffer:value;
   if(typeof data!=='string'&&!(data instanceof ArrayBuffer))throw new Error('wx socket unsupported data');
   const originalObserver=sendFailureObserver;
   this.task.send({data,fail:e=>{try{originalObserver?.();}finally{this.onerror?.(e)}}});
  }
  close(code=1000,reason=''){
   if(this.readyState===3||this.readyState===2)return;
   clearTimeout(this.connectTimer);this.readyState=2;this.task.close({code,reason});
  }
 }
 // Native wx transport rather than a possibly incomplete global WebSocket.
 globalThis.WebSocket=WxSocket;
}
function wxFetch(url,init={}){
 return new Promise((resolve,reject)=>{
  let settled=false,task;
  const abort=()=>{const error=new Error('Aborted');error.name='AbortError';finish(error);task?.abort?.()};
  const finish=(error,result)=>{if(settled)return;settled=true;init.signal?.removeEventListener?.('abort',abort);error?reject(error):resolve(result)};
  if(init.signal?.aborted){abort();return;}
  init.signal?.addEventListener?.('abort',abort,{once:true});
  task=wx.request({url:String(url),method:init.method||'GET',header:fromHeaders(init.headers),data:init.body,
    dataType:'text',timeout:6000,
    success:r=>{const headers=new Headers(r.header||{});const body=typeof r.data==='string'?r.data:JSON.stringify(r.data);
     finish(null,{ok:r.statusCode>=200&&r.statusCode<300,status:r.statusCode,statusText:'HTTP '+r.statusCode,headers,
       text:async()=>body,json:async()=>JSON.parse(body),blob:async()=>body});},
    fail:e=>finish(new Error(e?.errMsg||'wx.request failed'))
  });
 });
}
function loginCode(){
 return new Promise((resolve,reject)=>wx.login({timeout:6000,success:r=>r?.code?resolve(r.code):reject(new Error('No WeChat code')),fail:()=>reject(new Error('WeChat login failed'))}));
}
async function postJson(base,path,body){
 const response=await wxFetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 if(!response.ok)throw new Error('Login rejected');
 return response.json();
}
module.exports={installPlatform,wxFetch,loginCode,postJson,observeSocketSend};
