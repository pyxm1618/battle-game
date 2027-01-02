import {createBattleServer} from './server.ts';
import {assertPinnedNodeVersion} from './runtime.ts';
assertPinnedNodeVersion();
import {requireM0Database} from './isolated-db.ts';
import {wxCodeExchange,type AuthConfig} from './auth.ts';
const {BG_MODE,BG_DATABASE_URL,BG_TEST_KEY,BG_WX_APPID,BG_WX_SECRET,BG_AUTHORIZED_WX_TEST}=process.env;
const connectionString=requireM0Database(BG_DATABASE_URL);
let auth:AuthConfig;
if(BG_MODE==='local-test'&&BG_TEST_KEY){auth={mode:'local-test',appId:'local-m0',fixtureKey:BG_TEST_KEY};}
else if(BG_MODE==='wx-experience'&&BG_AUTHORIZED_WX_TEST==='yes'&&BG_WX_APPID&&BG_WX_SECRET){
 auth={mode:'wx-experience',appId:BG_WX_APPID,exchange:wxCodeExchange(BG_WX_APPID,BG_WX_SECRET),allowIsolatedExperience:true};
}else{throw new Error('Only explicit isolated game modes; formal production and user payment disabled');}
const ops=process.env.BG_OPS_STAFF_JSON?{staff:JSON.parse(process.env.BG_OPS_STAFF_JSON)}:undefined;
const server=await createBattleServer({connectionString,auth,ops,port:Number(process.env.PORT??2567),seed:auth.mode==='local-test'&&process.env.BG_SAMPLE_CONTENT==='yes'});
console.log('Isolated Battle Game listening on loopback: '+server.url+' ('+auth.mode+')');
for(const sig of ['SIGINT','SIGTERM'] as const)process.once(sig,()=>{void server.stop().then(()=>process.exit(0));});
