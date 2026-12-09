import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,readFileSync,writeFileSync,rmSync } from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {SshProfiles,windowsPasswordProtector,sshProfileIdentity} from '../src/ssh-profiles.ts'
import {applySshConfig} from '../src/ssh-config.ts'
import {createHash} from 'node:crypto'
const target = {host:'Example.Test',port:22,user:'user',name:'Test',password:'fixture-password',rememberPassword:true}
const protector = {available:true,async protect(value){return Buffer.from(value).toString('base64')},async unprotect(value){return Buffer.from(value,'base64').toString()}}
function fixture(t,p=protector) {const dir=mkdtempSync(join(tmpdir(),'ssh-history-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'profiles.json');return {path,store:new SshProfiles(path,p,input=>applySshConfig(input,''))}}
test('SSH history persists, deduplicates, never lists secrets, and binds secrets to target identity',async t=>{
  const {store,path}=fixture(t)
  await store.save(target)
  const row=store.list().sshProfiles[0]
  assert.equal(row.hasPassword,true)
  assert.equal(JSON.stringify(store.list()).includes(target.password),false)
  assert.equal(readFileSync(path,'utf8').includes(target.password),false)
  const restored=new SshProfiles(path,protector)
  assert.equal((await restored.resolve({...row,profileId:row.id,useSavedPassword:true})).password,target.password)
  await assert.rejects(restored.resolve({...row,host:'other.test',profileId:row.id,useSavedPassword:true}))
  await store.save({...target,name:'Updated'})
  assert.equal(store.list().sshProfiles.length,1)
  assert.equal(store.list().sshProfiles[0].name,'Updated')
  await store.forget(row.id,true)
  assert.equal(store.list().sshProfiles[0].hasPassword,false)
  await assert.rejects(store.resolve({...row,profileId:row.id,useSavedPassword:true}))
  await store.forget(row.id)
  assert.deepEqual(new SshProfiles(path,protector).list().sshProfiles,[])
})
test('SSH remember is opt-in; encryption failure retains only metadata; corrupt history is preserved',async t=>{
  const {store,path}=fixture(t)
  await store.save({...target,rememberPassword:false})
  assert.equal(store.list().sshProfiles[0].hasPassword,false)
  const unavailable=new SshProfiles(path,{available:false,async protect(){throw Error('secret error')},async unprotect(){throw Error('no')}})
  assert.ok(await unavailable.save(target))
  assert.equal(unavailable.list().sshProfiles[0].hasPassword,false)
  writeFileSync(path,'invalid')
  const broken=new SshProfiles(path,protector)
  assert.ok(broken.list().warning)
  await assert.rejects(broken.save(target))
  assert.equal(readFileSync(path,'utf8'),'invalid')
})
test('SSH concurrent writes preserve records and history caps at 50',async t=>{
  const {store}=fixture(t)
  await Promise.all(Array.from({length:55},(_,i)=>store.save({...target,host:`host${i}`,rememberPassword:false})))
  assert.equal(store.list().sshProfiles.length,50)
  assert.equal(store.list().sshProfiles[0].host,'host54')
})
test('Windows DPAPI survives store reconstruction and handles unicode without plaintext storage',{skip:process.platform!=='win32'},async t=>{
  const {store,path}=fixture(t,windowsPasswordProtector)
  const password='isolated-test-中文-🔐-$`'
  await store.save({...target,password})
  assert.equal(store.list().sshProfiles[0].hasPassword,true)
  const restored=new SshProfiles(path,windowsPasswordProtector),row=restored.list().sshProfiles[0]
  assert.equal((await restored.resolve({...row,profileId:row.id,useSavedPassword:true})).password,password)
  assert.equal(readFileSync(path,'utf8').includes(password),false)
})

test('SSH aliases save the resolved identity and recover with the resolved runtime target', async t => {
  const {path}=fixture(t)
  const resolve=input=>applySshConfig(input,'Host dev\n  HostName 10.0.0.8\n  User admin\n  Port 2202\n')
  const store=new SshProfiles(path,protector,resolve)
  await store.save({host:'dev',password:'alias-secret',rememberPassword:true})
  const row=store.list().sshProfiles[0]
  assert.equal(row.host,'10.0.0.8');assert.equal(row.user,'admin');assert.equal(row.port,2202)
  assert.equal(store.find({host:row.host,port:row.port,user:row.user,authKind:row.authKind}).id,row.id)
  assert.equal((await store.resolve({...row,profileId:row.id,useSavedPassword:true})).password,'alias-secret')
})

test('SSH credentials are bound to jump address, user, auth kind and key as well as target', async t => {
  const {store}=fixture(t)
  const jump={host:'jump.test',port:2222,user:'jumper',authKind:'password',password:'jump-secret'}
  await store.save({...target,jump})
  const row=store.list().sshProfiles[0], input={...row,profileId:row.id,useSavedPassword:true}
  assert.equal((await store.resolve(input)).jump.password,'jump-secret')
  for(const patch of [{host:'other.test'},{user:'other'},{port:22},{authKind:'publickey',identityFile:'/test/key'}]) {
    await assert.rejects(store.resolve({...input,jump:{...row.jump,...patch}}),/不可用/)
  }
  await assert.rejects(store.resolve({...input,jump:undefined}),/不可用/)
  await assert.rejects(store.resolve({...input,authKind:'keyboard-interactive'}),/不可用/)
  await store.save({...target,jump:{...jump,user:'other'}})
  assert.equal(store.list().sshProfiles.length,2)
  assert.notEqual(sshProfileIdentity(target).id,sshProfileIdentity({...target,authKind:'publickey',identityFile:'/key'}).id)
})

test('a jump-only password preserves default-key target authentication through reconstruction',async t=>{
  const {store,path}=fixture(t)
  await store.save({host:'target.test',port:22,user:'admin',jump:{host:'jump.test',password:'only-jump-secret'},rememberPassword:true})
  const restored=new SshProfiles(path,protector,input=>input),row=restored.list().sshProfiles[0]
  assert.equal(row.authKind,undefined)
  assert.equal(row.jump.authKind,'password')
  const material=await restored.resolve({...row,profileId:row.id,useSavedPassword:true})
  assert.equal(material.password,undefined)
  assert.equal(material.authKind,undefined)
  assert.equal(material.jump.password,'only-jump-secret')
  assert.equal(JSON.stringify(restored.list()).includes('only-jump-secret'),false)
})

test('legacy direct password migration preserves its credential envelope but ambiguous hop secrets require repair', async t => {
  const {path}=fixture(t), legacyId=createHash('sha256').update(JSON.stringify(['example.test',22,'user'])).digest('hex')
  const protectedPassword=await protector.protect(JSON.stringify({id:legacyId,password:'legacy-secret'}))
  writeFileSync(path,JSON.stringify({version:1,profiles:[{id:legacyId,host:'example.test',port:22,user:'user',name:'legacy',lastUsed:1,protectedPassword}]}))
  const store=new SshProfiles(path,protector,input=>input), row=store.list().sshProfiles[0]
  assert.equal((await store.resolve({...row,profileId:row.id,useSavedPassword:true})).password,'legacy-secret')
  await store.save({...target,host:'new.test',rememberPassword:false})
  const restored=new SshProfiles(path,protector,input=>input)
  assert.equal((await restored.resolve({...row,profileId:row.id,useSavedPassword:true})).password,'legacy-secret')
  assert.equal(JSON.parse(readFileSync(path,'utf8')).version,2)
  const jump={host:'jump.test',port:22,user:'jump'}
  writeFileSync(path,JSON.stringify({version:1,profiles:[{id:legacyId,host:'example.test',port:22,user:'user',name:'legacy',lastUsed:1,jump,protectedPassword}]}))
  const ambiguous=new SshProfiles(path,protector,input=>input), old=ambiguous.list().sshProfiles[0]
  await assert.rejects(ambiguous.resolve({...old,profileId:old.id,useSavedPassword:true}),/重新输入/)
})
