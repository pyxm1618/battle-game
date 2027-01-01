import type {Rule,Question} from './db.ts';
export const m0Rule:Rule={version:'m0-isolated-5',questionCount:5,questionMs:12000,revealMs:1500,correctPoints:1};
const opts=(a:string,b:string,c:string,d:string)=>[{id:'a',text:a},{id:'b',text:b},{id:'c',text:c},{id:'d',text:d}];
export const fixtureQuestions:Question[]=[
 {id:'general-1',version:'m0-v1',stem:'太阳系中，地球是第几颗行星？',options:opts('第三颗','第一颗','第五颗','第七颗'),correctOptionId:'a',explanation:'地球距离太阳的顺序为第三颗。',source:'NASA Solar System: https://science.nasa.gov/earth/facts/'},
 {id:'general-2',version:'m0-v1',stem:'一个标准公历闰年有多少天？',options:opts('366天','365天','360天','367天'),correctOptionId:'a',explanation:'闰年二月有29天，一年366天。',source:'公历历法（公历基础规则）'},
 {id:'general-3',version:'m0-v1',stem:'以下哪项是海洋？',options:opts('太平洋','撒哈拉','珠穆朗玛峰','长江'),correctOptionId:'a',explanation:'太平洋为全球五大洋之一。',source:'世界地理基础事实'},
 {id:'festival-1',version:'m0-v1',stem:'农历正月十五通常是哪一个中国传统节日？',options:opts('元宵节','端午节','中秋节','重阳节'),correctOptionId:'a',explanation:'元宵节是农历正月十五。',source:'农历传统节日通识'},
 {id:'festival-2',version:'m0-v1',stem:'农历新年通常从正月哪一天开始？',options:opts('初一','初五','十五','廿三'),correctOptionId:'a',explanation:'农历新年正月初一为春节。',source:'农历传统节日通识'}
];
// Explicitly isolated five-question fixture, not an approved production bank.
