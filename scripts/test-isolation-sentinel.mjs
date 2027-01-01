// The auto-cluster runner calls this only after creating its own disposable DB.
// Merely importing this file never connects or writes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {BattleStore} from '../apps/server/src/db.ts';
import {requireM0Database} from '../apps/server/src/isolated-db.ts';
import {fixtureQuestions,m0Rule} from '../apps/server/src/fixtures.ts';
const tables=['bg_bank','bg_release','bg_player','bg_session','bg_match','bg_answer','bg_result'];
export async function createIsolationSentinel(connectionString){
 const pool=new pg.Pool({connectionString:requireM0Database(connectionString),options:'-c search_path=public,pg_catalog'});
 const store=new BattleStore(pool);
 const release='m0-a4-manual-existing';
 async function fingerprint(){
  const all={};
  for(const table of tables){
   const rows=await pool.query('select row_to_json(t)::text as row from public.'+table+' t order by row_to_json(t)::text');
   all[table]=rows.rows.map(r=>r.row);
  }
  return createHash('sha256').update(JSON.stringify(all)).digest('hex');
 }
 try{
  await store.migrate();await store.publish('m0',release,fixtureQuestions);
  const a=await store.loginIdentity('local-test','a4-sentinel','sentinel-a');
  const b=await store.loginIdentity('local-test','a4-sentinel','sentinel-b');
  await store.saveSession('sentinel-digest',a,'local-test','a4-sentinel',Date.now()+3600000);
  const started=await store.startMatch('sentinel-m0-room','m0',[a,b],m0Rule,Date.now());
  assert.ok(started.ok);assert.equal((await store.answer(started.match.id,0,a,'a',started.match.openedAt+1)).status,'accepted');
  const expected=await fingerprint();
  return {
   async check(label){
    const bank=await pool.query("select active_release_id from public.bg_bank where topic='m0'");
    const observed=await fingerprint();
    assert.equal(bank.rows[0]?.active_release_id,release,'existing active release must not change');
    assert.equal(observed,expected,'existing public fixture records must remain byte-equivalent');
    assert.equal((await pool.query("select count(*)::int n from pg_namespace where nspname ~ '^battle_m0_test_[0-9a-f]+$'")).rows[0].n,0,'test-owned schemas must be cleaned up at completion');
    console.log('A4_ISOLATION_CONTROL '+JSON.stringify({label,activeRelease:release,publicRecordsSha256:observed,unchanged:true}));
   },
   async close(){await pool.end();}
  };
 }catch(e){await pool.end();throw e;}
}
