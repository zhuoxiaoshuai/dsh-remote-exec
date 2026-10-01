import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,readFileSync,writeFileSync,rmSync } from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {SshProfiles,windowsPasswordProtector} from '../src/ssh-profiles.ts'
const target = {host:'Example.Test',port:22,user:'user',name:'Test',password:'fixture-password',rememberPassword:true}
const protector = {available:true,async protect(value){return Buffer.from(value).toString('base64')},async unprotect(value){return Buffer.from(value,'base64').toString()}}
function fixture(t,p=protector) {const dir=mkdtempSync(join(tmpdir(),'ssh-history-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'profiles.json');return {path,store:new SshProfiles(path,p)}}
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
