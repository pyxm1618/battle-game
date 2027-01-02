import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

// Per-application pseudonymous values, not authentication credentials.
// Percent encoding yields the same ASCII bytes in Node and native open-data
// contexts which have no TextEncoder/WebCrypto. Never export friend openids.
function digest(parts:string[]):string{
 const ascii=encodeURIComponent(JSON.stringify(parts));
 return bytesToHex(sha256(Uint8Array.from(ascii,c=>c.charCodeAt(0))));
}
export function friendGeneration(environment:string,appId:string,playerId:string):string{
 return digest(['battle-rating-generation-v1',environment,appId,playerId]);
}
export function friendOwnerBinding(environment:string,appId:string,period:string,generation:string,openid:string):string{
 return digest(['battle-rating-owner-v1',environment,appId,period,generation,openid]);
}
export const isFriendBinding=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
