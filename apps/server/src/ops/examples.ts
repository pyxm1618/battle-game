import type {ContentRow} from './content.ts';
// Original wording based on the factual references, not imported copyrighted quiz packs.
// These examples are drafts; importing or loading a template never activates a topic.
type Example=[string,string,string,string,string,string,'A'|'B'|'C'|'D',string,string];
const nasa='https://science.nasa.gov/solar-system/planets/';
const jupiter='https://science.nasa.gov/jupiter/jupiter-facts/';
const lantern='https://www.dpm.org.cn/court/culture/156216.html';
const folk='https://www.dpm.org.cn/lemmas/240155.html';
const laba='https://www.dpm.org.cn/lemmas/239851.html';
const bank:Record<string,Example[]>={
 general:[
 ['orbit','从太阳往外数，地球排在第几位？','第一','第二','第三','第四','C','水星、金星之后才是地球，火星位于地球之外。',nasa],
 ['largest','太阳系八颗行星中，个头最大的是哪颗？','木星','土星','天王星','海王星','A','比较行星的直径，木星排第一。',nasa],
 ['ring','把行星从近到远排队，土星的后面紧接着是谁？','木星','金星','火星','天王星','D','土星排第六位；第七位是天王星。',nasa],
 ['spin','若在木星上用自转计一昼夜，它比地球的一天怎样？','更长','更短','恰好一样','没有自转','B','木星自转一周约需十个地球小时。',jupiter],
 ['outer','下列哪一颗不是太阳系的内行星？','地球','火星','木星','金星','C','最靠近太阳的四颗行星是水星、金星、地球和火星。',nasa]],
 spring:[
 ['dpm-lantern','元宵节的另一个传统名称是哪一个？','上元节','端阳节','寒食节','重阳节','A','正月十五也称上元，灯会是其代表性活动。',lantern],
 ['dpm-calendar','想在农历元宵节当晚去赏灯，应圈出哪一天？','腊月初八','正月十五','二月初二','正月初七','B','元宵节在农历正月十五。',lantern],
 ['dpm-renri','故宫博物院《民间庆正月》介绍的旧京年俗中，“人日”是哪天？','初二','初五','初七','十五','C','正月初七称作人日，有剪彩纸人的风俗。',folk],
 ['dpm-paper','在《民间庆正月》所述旧俗中，初七剪成什么形状贴在屏风或窗上？','麦穗','梅花','鱼','人形','D','在这则旧京记载中，剪彩色纸人是人日的做法，并非各地都相同。',folk],
 ['dpm-laba','故宫博物院《腊日承应》介绍的清宫腊日传统与哪种食物有关？','青团','腊八粥','粽子','月饼','B','清宫腊日记录中有煮粥、供粥与分赠的安排。',laba]]
};
export function example(topic:string):ContentRow[]|null{return bank[topic]?.map(([id,stem,A,B,C,D,correct,explanation,source])=>({id,version:'v1',category:topic==='spring'?'folk':'science',difficulty:'easy',stem,A,B,C,D,correct,explanation,source}))??null;}
