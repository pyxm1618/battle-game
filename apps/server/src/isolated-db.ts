// Validate before constructing any pool: no inherited/default DB or remote endpoint.
export function requireM0Database(value:unknown):string{
 if(typeof value!=='string'||!value)throw new Error('Explicit isolated M0 database URL required');
 let u:URL;
 try{u=new URL(value);}catch{throw new Error('Invalid isolated M0 database URL');}
 if(!['postgres:','postgresql:'].includes(u.protocol)||
    !['127.0.0.1','[::1]','localhost'].includes(u.hostname)||
    !/^\/battle_m0(?:_[a-zA-Z0-9_]+)?$/.test(u.pathname)||
    !u.port||Number(u.port)<1||Number(u.port)>65535||!u.username||!u.password||u.search||u.hash)
   throw new Error('Only explicit dedicated local battle_m0 database is permitted');
 return u.href;
}
export function requireM0TestDatabase():string{return requireM0Database(process.env.PG_TEST_URL);}

// Every public write-enabled test file owns a new namespace, including direct
// node --test and test:db on a preexisting authorized local M0 database.
// No unqualified query can resolve public application tables in this scope.
import pg from 'pg';
import {randomBytes} from 'node:crypto';
import {assertPinnedNodeVersion} from './runtime.ts';
export class M0TestScope {
 readonly connectionString:string;
 readonly schema:string;
 #control:pg.Pool;
 #closed=false;
 private constructor(connectionString:string,schema:string,control:pg.Pool){
  this.connectionString=connectionString;this.schema=schema;this.#control=control;
 }
 static async open():Promise<M0TestScope>{
  assertPinnedNodeVersion();
  const connectionString=requireM0TestDatabase();
  const schema='battle_m0_test_'+randomBytes(12).toString('hex');
  const control=new pg.Pool({connectionString});
  try{
   // Deliberately no IF NOT EXISTS: a collision must never reuse an older schema.
   await control.query('CREATE SCHEMA "'+schema+'"');
   return new M0TestScope(connectionString,schema,control);
  }catch(e){await control.end();throw new Error('Cannot create a fresh isolated M0 test schema; no existing data was migrated or cleared',{cause:e});}
 }
 async pool(expectedConnection=this.connectionString):Promise<pg.Pool>{
  if(this.#closed||requireM0Database(expectedConnection)!==this.connectionString)throw new Error('M0 test scope closed or database mismatch');
  // Explicit options override inherited PGOPTIONS. public is NOT in search_path.
  const pool=new pg.Pool({connectionString:this.connectionString,options:'-c search_path='+this.schema+',pg_catalog'});
  try{
   // Fail before handing out a write-capable pool unless the actual PG path is exactly ours.
   const r=await pool.query('select current_schema() as schema, array_to_json(current_schemas(false)) as schemas');
   const row=r.rows[0];
   if(row?.schema!==this.schema||JSON.stringify(row.schemas)!==JSON.stringify([this.schema,'pg_catalog']))throw new Error('M0 test scope search_path mismatch');
   return pool;
  }catch(e){await pool.end();throw e;}
 }
 async close(){
  if(this.#closed)return;
  this.#closed=true;
  // Only our freshly CREATEd namespace; never truncate, reset or migrate public data.
  try{await this.#control.query('DROP SCHEMA "'+this.schema+'" CASCADE');}
  finally{await this.#control.end();}
 }
}
