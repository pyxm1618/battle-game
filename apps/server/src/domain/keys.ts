// Topic keys are scoped by the same identity environment and application.
export function bankTopicKey(environment:string,appId:string,topic:string):string{return JSON.stringify([environment,appId,topic]);}
export function bankTopicPrefix(environment:string,appId:string):string{return JSON.stringify([environment,appId]).slice(0,-1)+',';}
export const validTopic=(v:unknown):v is string=>typeof v==='string'&&/^[a-z0-9][a-z0-9_-]{0,47}$/.test(v);
export const topicTitle=(topic:string)=>topic==='general'?'通识':topic==='spring'?'春节专题':topic==='m0'?'测试题':topic;
