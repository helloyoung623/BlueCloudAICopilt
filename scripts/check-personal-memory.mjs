// Disposable Unix socket-only database; never reads application environment.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import pg from 'pg'
import { createMemoryState, applyMemoryCommand } from '../server/memory-contract.mjs'
const dir=mkdtempSync('/tmp/personal-memory-'),db=dir+'/db',port=54892
const pool=new pg.Pool({host:dir,port,database:'postgres',user:'postgres',ssl:false})
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const a=id(1),b=id(2),scope=subjectId=>({mode:'account',subjectId,kind:'personal'})
let started=false
try{
  execFileSync('initdb',['-U','postgres','-A','trust','--no-locale','-E','UTF8','-D',db])
  execFileSync('pg_ctl',['-D',db,'-l',dir+'/log','-o',"-h '' -k "+dir+' -p '+port,'-w','start']);started=true
  await pool.query('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key)')
  await pool.query(readFileSync(new URL('../supabase/migrations/20261227121856_personal_memory.sql',import.meta.url),'utf8'))
  await pool.query('insert into auth.users values($1),($2)',[a,b]);
  for(const role of ['anon','authenticated']){const c=await pool.connect();try{await c.query('set role '+role);await assert.rejects(c.query('select * from bluecloud_personal_memory'),{code:'42501'});await assert.rejects(c.query('update bluecloud_personal_memory set revision=2'),{code:'42501'})}finally{c.release(true)}}
  const {rows:[meta]}=await pool.query("select relrowsecurity from pg_class where relname='bluecloud_personal_memory'");assert.equal(meta.relrowsecurity,true)
  const enable=owner=>applyMemoryCommand(createMemoryState(scope(owner)).state,scope(owner),{command:'enable',expectedRevision:0,confirmationId:id(10),newId:id(20)}).state
  const initial=enable(a),initialB=enable(b)
  const c=await pool.connect();try{await c.query('set role service_role');await c.query('insert into bluecloud_personal_memory values($1,$2,$3)',[a,initial.revision,initial]);await c.query('insert into bluecloud_personal_memory values($1,$2,$3)',[b,initialB.revision,initialB]);await assert.rejects(c.query('insert into bluecloud_personal_memory values($1,$2,$3)',[a,initial.revision,initial]),{code:'23505'});
    const next=applyMemoryCommand(initial,scope(a),{command:'记住回答要简洁',expectedRevision:1,confirmationId:id(11),newId:id(21)}).state;
    const write=async()=>c.query('update bluecloud_personal_memory set revision=$3,payload=$4 where owner_id=$1 and revision=$2 returning revision',[a,1,next.revision,next]);assert.equal((await write()).rowCount,1);assert.equal((await write()).rowCount,0);
    const read=async owner=>(await c.query('select payload from bluecloud_personal_memory where owner_id=$1',[owner])).rows[0].payload;assert.equal((await read(a)).records[0].value,'concise');assert.deepEqual((await read(b)).records,[]);
    await assert.rejects(c.query('update bluecloud_personal_memory set payload=$2 where owner_id=$1',[b,next]),{code:'23514'});
    const forgotten=applyMemoryCommand(next,scope(a),{command:'忘记回答长度',expectedRevision:2,confirmationId:id(12),newId:id(22)}).state;await c.query('update bluecloud_personal_memory set revision=$3,payload=$4 where owner_id=$1 and revision=$2',[a,2,forgotten.revision,forgotten]);assert.deepEqual((await read(a)).records,[]);assert.equal(JSON.stringify(await read(a)).includes('concise'),false)
  } finally {c.release(true)}
  await pool.query('delete from auth.users where id=$1',[a]);assert.equal((await pool.query('select owner_id from bluecloud_personal_memory where owner_id=$1',[a])).rowCount,0)
  console.log('personal memory disposable SQL: grants/RLS, account separation, CAS, owner-payload validation, forget and account cascade passed')
}finally{await pool.end();if(started)execFileSync('pg_ctl',['-D',db,'-m','immediate','-w','stop']);rmSync(dir,{recursive:true,force:true})}
