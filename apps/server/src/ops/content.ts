import type {Question} from '../db.ts';
export const opsBankTopicKey=(environment:string,appId:string,topic:string)=>JSON.stringify([environment,appId,topic]);
export const code=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s);
export const bounded=(s:unknown,max:number):s is string=>typeof s==='string'&&s.trim().length>0&&s.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s);
export const columns=['id','version','category','difficulty','stem','A','B','C','D','correct','explanation','source'] as const;
export type ContentRow=Record<typeof columns[number],string>;
export class Problem extends Error {status:number;constructor(status:number,message:string){super(message);this.status=status;}}
export function expect(ok:unknown,status:number,msg:string):asserts ok{if(!ok)throw new Problem(status,msg);}
// Strict delimited CSV: quoted fields may contain commas, quotes (""), or newlines.
function csv(input:string):string[][]{
 const out:string[][]=[];let line:string[]=[],s='',quoted=false,closed=false;input=input.replace(/^\uFEFF/,'');
 for(let i=0;i<input.length;i++){const ch=input[i]!;
  if(quoted){if(ch==='"'){if(input[i+1]==='"'){s+='"';i++;}else{quoted=false;closed=true;}}else s+=ch;continue;}
  if(ch===','||ch==='\r'||ch==='\n'){line.push(s);s='';closed=false;if(ch!==','){if(ch==='\r'&&input[i+1]==='\n')i++;out.push(line);line=[];}continue;}
  if(ch==='"'&&!s&&!closed){quoted=true;continue;}
  expect(!closed&&ch!=='"',422,'CSV 引号或分隔符不合法');s+=ch;
 }
 expect(!quoted,422,'CSV 引号未结束');if(s||closed||line.length)out.push([...line,s]);return out;
}
export function parseImport(format:unknown,data:unknown):unknown[]{
 if(format==='json'){expect(Array.isArray(data),422,'JSON 必须是题目数组');return data;}
 expect(format==='csv'&&typeof data==='string',422,'请选择 CSV 或 JSON');
 const [header,...rows]=csv(data);
 expect(header?.length===columns.length&&columns.every(k=>header.includes(k)),422,'CSV 必须有完整且唯一的表头：'+columns.join(','));
 return rows.map(r=>r.length===header.length?Object.fromEntries(header.map((k,i)=>[k,r[i]])):null);
}
function citable(source:string){
 if(!bounded(source,500))return false;
 if(source.startsWith('书目：')){const parts=source.slice(3).split('｜');return parts.length===3&&parts.every(x=>bounded(x,160));}
 try{const u=new URL(source);return u.protocol==='https:'&&!u.username&&!u.password&&u.hostname.includes('.')&&!/\s/.test(source);}
 catch{return false;}
}
export function preview(raw:unknown[],categories:Set<string>){
 expect(raw.length>0&&raw.length<=100,422,'每批限 1 到 100 道题');
 const result=raw.map((item,i)=>{
  const errors:string[]=[];const row={} as ContentRow;
  const source=item&&typeof item==='object'&&!Array.isArray(item)?item as Record<string,unknown>:null;
  if(!source||Object.keys(source).some(k=>!(columns as readonly string[]).includes(k))) errors.push('列数或字段名无效');
  for(const col of columns){const v=source?.[col];row[col]=typeof v==='string'?v.trim():'';}
  if(!code(row.id)||!code(row.version))errors.push('题目标识/版本无效');
  if(!categories.has(row.category))errors.push('分类未登记');
  if(!['easy','normal','hard'].includes(row.difficulty))errors.push('难度须为 easy/normal/hard');
  if(!bounded(row.stem,240))errors.push('题干为空或过长');
  const answers=[row.A,row.B,row.C,row.D];if(answers.some(x=>!bounded(x,120))||new Set(answers).size!==4)errors.push('需要四个互异选项');
  if(!['A','B','C','D'].includes(row.correct))errors.push('须且仅须一个正确选项 A–D');
  if(!bounded(row.explanation,800))errors.push('缺少解析或过长');
  if(!citable(row.source))errors.push('来源须为可核查 HTTPS 资料链接，或书目：作者｜书名｜版次/卷页');
  return {row:i+1,value:row,errors};
 });
 for(const key of ['id','stem'] as const){const counts=new Map<string,number>();for(const x of result)counts.set(x.value[key],(counts.get(x.value[key])??0)+1);
  for(const x of result)if(x.value[key]&&(counts.get(x.value[key])??0)>1)x.errors.push(key==='id'?'批内题目标识重复':'批内题干重复');}
 return {valid:result.every(r=>!r.errors.length),rows:result};
}
export function toQuestion(x:ContentRow):Question{return {id:x.id,version:x.version,stem:x.stem,options:['A','B','C','D'].map(id=>({id,text:x[id as keyof ContentRow]})),correctOptionId:x.correct,explanation:x.explanation,source:x.source};}
