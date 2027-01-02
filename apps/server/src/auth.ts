import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import type {BattleStore} from './db.ts';

export type Exchange=(code:string)=>Promise<{openid:string}>;
export type AuthConfig={mode:'local-test';appId:string;fixtureKey:string}|{mode:'wx-experience';appId:string;exchange:Exchange;allowIsolatedExperience:boolean};
export interface Principal{playerId:string;environment:'local-test'|'wx-experience';appId:string;token:string}
function digest(token:string){return createHash('sha256').update(token).digest('hex');}
function equal(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
function validCode(s:unknown):s is string{return typeof s==='string'&&s.length>0&&s.length<=256}
export function wxCodeExchange(appId:string,appSecret:string,fetcher:typeof fetch=fetch):Exchange{
 if(!appId||!appSecret)throw new Error('wx experience credentials required');
 return async code=>{
  if(!validCode(code))throw new Error('Invalid WeChat code');
  const url=new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.searchParams.set('appid',appId);url.searchParams.set('secret',appSecret);url.searchParams.set('js_code',code);url.searchParams.set('grant_type','authorization_code');
  try{
   const res=await fetcher(url,{signal:AbortSignal.timeout(6000)});
   const v=await res.json() as {openid?:unknown;errcode?:unknown};
   if(!res.ok||(v.errcode!==undefined&&v.errcode!==0)||typeof v.openid!=='string'||!v.openid||v.openid.length>128)throw new Error();
   return {openid:v.openid};
  }catch{throw new Error('WeChat official exchange failed');} // Never log secret/code or provider body.
 };
}
export function createAuthService(db:BattleStore,config:AuthConfig){
 if(config.mode==='wx-experience'&&!config.allowIsolatedExperience)throw new Error('Explicit isolated WeChat experience authorization required');
 const issue=async(subject:string):Promise<Principal>=>{
  const playerId=await db.loginIdentity(config.mode,config.appId,subject);
  const token=randomBytes(32).toString('base64url');await db.saveSession(digest(token),playerId,config.mode,config.appId,Date.now()+30*60*1000);
  return {playerId,environment:config.mode,appId:config.appId,token};
 };
 return {
  mode:config.mode,appId:config.appId,
  async loginTest(id:string,key:string){if(config.mode!=='local-test'||!validCode(id)||id.startsWith('__bg_bot__:')||typeof key!=='string'||!equal(key,config.fixtureKey))throw new Error('Test identity not permitted');return issue(id);},
  async loginWechat(code:string){if(config.mode!=='wx-experience'||!validCode(code))throw new Error('WeChat login not enabled');const result=await config.exchange(code);return issue(result.openid);},
  async logout(token:unknown){if(typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(token))await db.revokeSession(digest(token),config.mode,config.appId);},
  async authenticate(token:unknown):Promise<Principal|null>{
   if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
   const playerId=await db.session(digest(token),config.mode,config.appId,Date.now());
   return playerId?{playerId,environment:config.mode,appId:config.appId,token}:null;
  }
 };
}
