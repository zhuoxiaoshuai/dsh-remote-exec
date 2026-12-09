import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,mkdirSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {migrateStorage,rollbackStorage,inspectStorageMigration,inspectStorageMigrationLock,recoverStorageMigrationLock} from '../src/foundation/storage-migration.ts'

const original=name=>JSON.stringify({version:1,rows:[{id:name,password:'fixture-not-a-user-secret'}]})
function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'storage-migration-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  for(const name of ['a','b'])writeFileSync(join(directory,`${name}.json`),original(name))
  return directory
}
function recipe(directory,extra={}){
  return {directory,id:'v1-v2',fromVersion:1,toVersion:2,files:[{source:'a.json',target:'a.json'},{source:'b.json',target:'b.json'}],
    validate(bytes,{version}){const data=JSON.parse(bytes.toString());assert.equal(data.version,version);assert.ok(Array.isArray(data.rows));if(version===2)assert.ok(data.rows.every(row=>Object.keys(row).every(key=>key==='id')))},
    transform(bytes){const data=JSON.parse(bytes.toString());return JSON.stringify({version:2,rows:data.rows.map(row=>({id:row.id}))})},...extra}
}

test('explicit multi-file migration keeps exact originals, hashes staged data and resumes an interrupted apply',async t=>{
  const directory=fixture(t)
  await assert.rejects(migrateStorage(recipe(directory,{checkpoint(phase){if(phase==='applied:a.json')throw new Error('fixture interruption')}})),/interruption/)
  assert.equal(JSON.parse(readFileSync(join(directory,'a.json'))).version,2)
  assert.equal(readFileSync(join(directory,'b.json'),'utf8'),original('b'))
  const interrupted=inspectStorageMigration(directory,'v1-v2')
  assert.equal(interrupted.status,'applying')
  for(const [index,entry] of interrupted.files.entries()) assert.equal(readFileSync(join(directory,entry.sourceBackup),'utf8'),original(['a','b'][index]))
  const committed=await migrateStorage(recipe(directory))
  assert.equal(committed.status,'committed');assert.ok(committed.files.every(entry=>entry.applied))
  assert.equal(JSON.parse(readFileSync(join(directory,'b.json'))).version,2)
  assert.deepEqual(await migrateStorage(recipe(directory)),committed)
  assert.equal(inspectStorageMigrationLock(directory,'v1-v2'),undefined)
})

test('preparation failures never change a target and staged recipes resume',async t=>{
  const directory=fixture(t)
  await assert.rejects(migrateStorage(recipe(directory,{checkpoint(phase){if(phase==='prepared')throw new Error('fixture staged interruption')}})),/interruption/)
  assert.equal(readFileSync(join(directory,'a.json'),'utf8'),original('a'))
  assert.equal(readFileSync(join(directory,'b.json'),'utf8'),original('b'))
  assert.equal((await migrateStorage(recipe(directory))).status,'committed')
})

test('both source and transformed schema validation are mandatory before any writes',async t=>{
  const directory=fixture(t)
  await assert.rejects(migrateStorage(recipe(directory,{transform:()=>JSON.stringify({version:2,rows:[{password:'unsafe-output'}]})})))
  assert.equal(readFileSync(join(directory,'a.json'),'utf8'),original('a'))
  writeFileSync(join(directory,'a.json'),'{invalid')
  await assert.rejects(migrateStorage(recipe(directory,{id:'bad-source'})))
  assert.equal(readFileSync(join(directory,'b.json'),'utf8'),original('b'))
})

test('rollback archives newer affected data before restoring originals and removes newly created output only after archive',async t=>{
  const directory=fixture(t)
  const options=recipe(directory,{files:[{source:'a.json',target:'a.json'},{source:'b.json',target:'new.json'}]})
  await migrateStorage(options)
  const newer=JSON.stringify({version:2,rows:[{id:'new-operation'}]})
  writeFileSync(join(directory,'a.json'),newer);writeFileSync(join(directory,'new.json'),newer)
  writeFileSync(join(directory,'unrelated-new.json'),'preserve-unrelated')
  const rolled=await rollbackStorage({directory,id:'v1-v2'})
  assert.equal(rolled.status,'rolled-back')
  assert.equal(readFileSync(join(directory,'a.json'),'utf8'),original('a'))
  assert.equal(existsSync(join(directory,'new.json')),false)
  for(const entry of rolled.files)assert.equal(readFileSync(join(directory,entry.archive),'utf8'),newer)
  assert.equal(readFileSync(join(directory,'unrelated-new.json'),'utf8'),'preserve-unrelated')
  assert.deepEqual(await rollbackStorage({directory,id:'v1-v2'}),rolled)
  await assert.rejects(migrateStorage(options),/rollback/)
})

test('rollback interrupted after one restoration resumes without replacing the pre-rollback archive',async t=>{
  const directory=fixture(t)
  await migrateStorage(recipe(directory))
  const newer=JSON.stringify({version:2,rows:[{id:'later'}]})
  writeFileSync(join(directory,'a.json'),newer)
  await assert.rejects(rollbackStorage({directory,id:'v1-v2',checkpoint(phase){if(phase==='restored:a.json')throw new Error('rollback interruption')}}),/interruption/)
  const rolled=await rollbackStorage({directory,id:'v1-v2'})
  assert.equal(readFileSync(join(directory,rolled.files[0].archive),'utf8'),newer)
  assert.equal(readFileSync(join(directory,'a.json'),'utf8'),original('a'))
  assert.equal(readFileSync(join(directory,'b.json'),'utf8'),original('b'))
})

test('damaged backups or markers block resume and rollback without overwriting current data',async t=>{
  const directory=fixture(t),committed=await migrateStorage(recipe(directory))
  const current=readFileSync(join(directory,'a.json'),'utf8')
  writeFileSync(join(directory,committed.files[0].sourceBackup),'damaged-original')
  await assert.rejects(rollbackStorage({directory,id:'v1-v2'}),/integrity/)
  await assert.rejects(migrateStorage(recipe(directory)),/integrity/)
  assert.equal(readFileSync(join(directory,'a.json'),'utf8'),current)
  writeFileSync(join(directory,'.remote-migrations/v1-v2/manifest.json'),'{}')
  assert.throws(()=>inspectStorageMigration(directory,'v1-v2'),/integrity/)
})

test('a structurally valid manifest with a stale checksum still fails integrity',async t=>{
  const directory=fixture(t)
  await migrateStorage(recipe(directory))
  const path=join(directory,'.remote-migrations/v1-v2/manifest.json')
  const envelope=JSON.parse(readFileSync(path,'utf8'))
  assert.ok(Array.isArray(envelope.manifest?.files),'fixture must keep the manifest structurally valid')
  envelope.manifest.revision++
  writeFileSync(path,JSON.stringify(envelope))
  assert.throws(()=>inspectStorageMigration(directory,'v1-v2'),/integrity/)
})

test('a target changed after archiving blocks rollback before it can overwrite the change',async t=>{
  const directory=fixture(t)
  await migrateStorage(recipe(directory))
  const intruder=JSON.stringify({version:2,rows:[{id:'intruder'}]})
  await assert.rejects(rollbackStorage({directory,id:'v1-v2',checkpoint(phase){if(phase==='archived')writeFileSync(join(directory,'a.json'),intruder)}}),/Rollback target changed/)
  assert.equal(readFileSync(join(directory,'a.json'),'utf8'),intruder)
})

test('outside paths, artifacts and symbolic links are rejected before data access',async t=>{
  const directory=fixture(t)
  for(const target of ['../outside.json','a/../../outside.json',join(directory,'absolute.json'),'.remote-migrations/self.json','a.json:stream'])await assert.rejects(migrateStorage(recipe(directory,{files:[{source:'a.json',target}]})),/path|artifact/i)
  const outside=mkdtempSync(join(tmpdir(),'migration-outside-'))
  t.after(()=>rmSync(outside,{recursive:true,force:true}))
  writeFileSync(join(outside,'outside.json'),original('outside'))
  symlinkSync(outside,join(directory,'linked'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(migrateStorage(recipe(directory,{files:[{source:'linked/outside.json',target:'a.json'}]})),/symbolic/)
  assert.equal(readFileSync(join(outside,'outside.json'),'utf8'),original('outside'))
})

test('target changes during apply and recipe changes on resume fail visibly',async t=>{
  const directory=fixture(t),changed=original('concurrent-writer')
  await assert.rejects(migrateStorage(recipe(directory,{checkpoint(phase){if(phase==='prepared')writeFileSync(join(directory,'a.json'),changed)}})),/target changed/)
  assert.equal(readFileSync(join(directory,'a.json'),'utf8'),changed)
  await assert.rejects(migrateStorage(recipe(directory,{toVersion:3})),/recipe differs/)
})

test('directory-wide migration lock excludes a concurrent recipe and a live owner cannot be recovered',async t=>{
  const directory=fixture(t)
  let release,started
  const waiting=new Promise(resolve=>{release=resolve}),ready=new Promise(resolve=>{started=resolve})
  const first=migrateStorage(recipe(directory,{async transform(bytes){started();await waiting;return recipe(directory).transform(bytes)}}))
  await ready
  const lock=inspectStorageMigrationLock(directory,'v1-v2')
  assert.equal(lock.pid,process.pid)
  assert.throws(()=>recoverStorageMigrationLock(directory,'v1-v2',lock.checksum),/still running/)
  await assert.rejects(migrateStorage(recipe(directory,{id:'other-recipe'})),/locked/)
  release();await first
  assert.equal(inspectStorageMigrationLock(directory,'v1-v2'),undefined)
})

test('dead-owner lock recovery verifies the inspected checksum and archives the lock',async t=>{
  const directory=fixture(t),child=spawn(process.execPath,['-e','process.exit(0)'],{stdio:'ignore',windowsHide:true}),pid=child.pid
  await once(child,'exit')
  mkdirSync(join(directory,'.remote-migrations'))
  const lockPath=join(directory,'.remote-migrations/migration.lock')
  writeFileSync(lockPath,JSON.stringify({pid,id:'v1-v2',nonce:'fixture'}))
  const lock=inspectStorageMigrationLock(directory,'v1-v2')
  assert.throws(()=>recoverStorageMigrationLock(directory,'v1-v2','wrong-checksum'),/changed/)
  recoverStorageMigrationLock(directory,'v1-v2',lock.checksum)
  assert.equal(existsSync(lockPath),false)
  assert.equal((await migrateStorage(recipe(directory))).status,'committed')
})

test('case-insensitive target deduplication applies only on win32',async t=>{
 const directory=fixture(t),descriptor=Object.getOwnPropertyDescriptor(process,'platform')
 t.after(()=>Object.defineProperty(process,'platform',descriptor))
 Object.defineProperty(process,'platform',{value:'linux'})
 const options=recipe(directory,{id:'case-sensitive',files:[{source:'a.json',target:'A.json'},{source:'b.json',target:'b.json'}]})
 assert.equal((await migrateStorage(options)).status,'committed')
 Object.defineProperty(process,'platform',{value:'win32'})
 await assert.rejects(migrateStorage(recipe(directory,{id:'case-insensitive',files:[{source:'a.json',target:'A.json'},{source:'b.json',target:'a.JSON'}]})),/Duplicate migration target/)
})

test('staging verifies source hashes without repeating source schema validation',async t=>{
 const directory=fixture(t),calls=[]
 const options=recipe(directory,{id:'validate-once',files:[{source:'a.json',target:'a-next.json'},{source:'b.json',target:'b-next.json'}],validate(bytes,context){calls.push(`${context.phase}:${context.path}`);recipe(directory).validate(bytes,context)}})
 await migrateStorage(options)
 assert.deepEqual(calls,['source:a.json','source:b.json','target:a-next.json','target:b-next.json'])
 calls.length=0
 await migrateStorage(options)
 assert.deepEqual(calls,[])
})
