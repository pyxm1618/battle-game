import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {requireM0Database} from '../apps/server/src/isolated-db.ts';
import {assertPinnedNodeVersion} from '../apps/server/src/runtime.ts';
test('PG preflight rejects ambiguous or non-dedicated addresses without any connection',()=>{
 const bad=[undefined,'','postgresql://u:p@db.invalid:5432/battle_m0','postgresql://u:p@127.0.0.1:5432/postgres','postgresql://u:p@127.0.0.1/battle_m0','postgresql://127.0.0.1:5432/battle_m0','postgresql://u:p@127.0.0.1:5432/battle_m0?host=elsewhere','postgresql://u:p@127.0.0.1:5432/battle_m0#suffix','file:///battle_m0'];
 for(const value of bad)assert.throws(()=>requireM0Database(value),/isolated M0 database URL|dedicated local battle_m0/);
 const good='postgresql://battle_test:local-fixture@127.0.0.1:54321/battle_m0_check';assert.equal(requireM0Database(good),good);
 const env={...process.env};delete env.PG_TEST_URL;delete env.NODE_TEST_CONTEXT;
 const run=spawnSync(process.execPath,['scripts/test-existing-pg.mjs'],{env,encoding:'utf8',timeout:3000});
 assert.notEqual(run.status,0);assert.match(run.stderr,/Explicit isolated M0 database URL required/);
 for(const path of ['auth','server','store','wechat','fairness']){
  const direct=spawnSync(process.execPath,['--test','tests/'+path+'.test.ts'],{env,encoding:'utf8',timeout:3000});
  assert.notEqual(direct.status,0);assert.match(direct.stderr+direct.stdout,/Explicit isolated M0 database URL required/);
 }
});

test('runtime patch selector refuses another patch without network or database access',()=>{
 const expected=assertPinnedNodeVersion();assert.equal(expected,process.versions.node);
 const parts=expected.split('.');const other=parts[0]+'.'+parts[1]+'.'+(Number(parts[2])+1);
 assert.throws(()=>assertPinnedNodeVersion(other),/Node version mismatch/);
 const actual=spawnSync(process.execPath,['scripts/check-node-version.mjs'],{encoding:'utf8'});
 assert.equal(actual.status,0);assert.ok(actual.stdout.includes(expected));
});
