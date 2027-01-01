import {spawnSync} from 'node:child_process';
import {assertPinnedNodeVersion} from '../apps/server/src/runtime.ts';
import {requireM0TestDatabase} from '../apps/server/src/isolated-db.ts';
// Fail before spawning tests or touching a database.
assertPinnedNodeVersion();
requireM0TestDatabase();
const result=spawnSync(process.execPath,['--test','--test-concurrency=1','tests/*.test.ts'],{env:process.env,stdio:'inherit'});
process.exitCode=result.status??1;
