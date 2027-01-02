// The published weekly ranking period is Beijing time, Monday 00:00. UTC
// milliseconds on the wire, shared by the authoritative query and validation.
const HOUR_MS=3600000, DAY_MS=24*HOUR_MS;
export const WEEK_MS=7*DAY_MS;
export function weekStart(now:number){
 const local=new Date(now+8*HOUR_MS);
 return Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate())-((local.getUTCDay()+6)%7)*DAY_MS-8*HOUR_MS;
}
