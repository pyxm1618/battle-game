import {mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync} from 'node:fs';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import net from 'node:net';
import {assertPinnedNodeVersion} from '../apps/server/src/runtime.ts';
import {createIsolationSentinel} from './test-isolation-sentinel.mjs';
assertPinnedNodeVersion();
const bin=process.env.PG_BIN||'';
const command=n=>bin?path.join(bin,n):n;
const root=path.resolve('.m0-local');mkdirSync(root,{recursive:true});const dir=mkdtempSync(path.join(root,'pg-'));
const data=path.join(dir,'data'),pw=path.join(dir,'pw'),log=path.join(dir,'postgres.log');
const password=randomBytes(24).toString('hex'),limitedPassword=randomBytes(24).toString('hex');writeFileSync(pw,password+'\n');chmodSync(pw,0o600);
const s=net.createServer();await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)});const port=s.address().port;await new Promise(resolve=>s.close(resolve));
let started=false,passed=false,control;
try{
 execFileSync(command('initdb'),['-D',data,'-U','battle_admin','--auth-host=scram-sha-256','--auth-local=trust','--pwfile='+pw,'--no-locale','--encoding=UTF8'],{stdio:'ignore'});
 execFileSync(command('pg_ctl'),['-D',data,'-l',log,'-o',`-h 127.0.0.1 -p ${port} -k ''`,'-w','start'],{stdio:'inherit',timeout:30000});started=true;
 const adminEnv={...process.env,PGPASSWORD:password};
 execFileSync(command('psql'),['-h','127.0.0.1','-p',String(port),'-U','battle_admin','-d','postgres','-v','ON_ERROR_STOP=1','-c',`CREATE ROLE battle_test LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE`],{env:adminEnv,stdio:'ignore'});
 execFileSync(command('psql'),['-h','127.0.0.1','-p',String(port),'-U','battle_admin','-d','postgres','-v','ON_ERROR_STOP=1','-c',`CREATE ROLE battle_no_schema LOGIN PASSWORD '${limitedPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE`],{env:adminEnv,stdio:'ignore'});
 execFileSync(command('createdb'),['-h','127.0.0.1','-p',String(port),'-U','battle_admin','-O','battle_test','battle_m0'],{env:adminEnv,stdio:'ignore'});
 const url=`postgresql://battle_test:${password}@127.0.0.1:${port}/battle_m0`;
 control=await createIsolationSentinel(url);
 const run=spawnSync(process.execPath,['scripts/test-existing-pg.mjs'],{env:{...process.env,PG_TEST_URL:url},stdio:'inherit'});
 if(run.status!==0)throw new Error('M0 tests failed, status '+run.status);
 await control.check('complete test:db suite against existing synthetic public data');
 for(let attempt=1;attempt<=2;attempt++){
  const again=spawnSync(process.execPath,['--test','tests/store.test.ts'],{env:{...process.env,PG_TEST_URL:url},stdio:'inherit'});
  if(again.status!==0)throw new Error('Repeated direct store test failed, attempt '+attempt+', status '+again.status);
  await control.check('direct store repeat '+attempt);
 }
 const limitedUrl=`postgresql://battle_no_schema:${limitedPassword}@127.0.0.1:${port}/battle_m0`;
 const limited=spawnSync(process.execPath,['--test','tests/store.test.ts'],{env:{...process.env,PG_TEST_URL:limitedUrl},encoding:'utf8'});
 if(limited.status===0||!String(limited.stdout+limited.stderr).includes('Cannot create a fresh isolated M0 test schema'))throw new Error('A role without CREATE SCHEMA must refuse before product migration');
 await control.check('direct test with unprivileged schema creation rejected');
 passed=true;
}finally{
 try{if(control)await control.close();}
 finally{if(started){execFileSync(command('pg_ctl'),['-D',data,'-m','fast','-w','stop'],{stdio:'inherit',timeout:30000});}
 if(passed)rmSync(dir,{recursive:true,force:true});else {try{rmSync(pw,{force:true});}catch{}console.error('Isolated cluster stopped; failure log: '+log);}}
}
