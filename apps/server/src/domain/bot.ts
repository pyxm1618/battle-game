import {createHash} from 'node:crypto';
export type BotDifficulty='easy'|'normal'|'hard';
export type BotAction={optionId:string;delayMs:number}|null;
const difficultyProbability:Record<BotDifficulty,number>={easy:0.5,normal:0.7,hard:0.85};
// Seed stored with the room only, deterministic inputs for tests; no opponent/profile access.
export function botAction(seed:string,round:number,questionMs:number,correctOptionId:string,optionIds:readonly string[],difficulty:BotDifficulty):BotAction{
 if(!Number.isInteger(round)||round<0||questionMs<100||optionIds.length!==4||!optionIds.includes(correctOptionId)||new Set(optionIds).size!==4)throw Error('Invalid bot action inputs');
 const digest=createHash('sha256').update(seed).update(':').update(String(round)).digest();
 const u=(i:number)=>(digest.readUInt32BE(i)/2**32);
 if(u(0)<0.05)return null;
 const wrong=optionIds.filter(x=>x!==correctOptionId);
 const optionId=u(4)<difficultyProbability[difficulty]?correctOptionId:wrong[Math.floor(u(8)*wrong.length)]!;
 const delayMs=Math.min(questionMs-10,Math.max(20,Math.floor(questionMs*(0.25+u(12)*0.5))));
 return {optionId,delayMs};
}
export const validDifficulty=(v:unknown):v is BotDifficulty=>v==='easy'||v==='normal'||v==='hard';
