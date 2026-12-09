import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {RemoteExecService} from '../src/service.ts'
import {ConnectionStore} from '../src/connection-store.ts'
import {SshProfiles} from '../src/ssh-profiles.ts'
import {createToolHandlers} from '../src/tools.ts'
import {createContext} from './helpers/context.mjs'
import {fakeSession} from './helpers/session.mjs'

test('AI opt-in and remembering an existing connection persist for restart without returning secrets',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'remember-password-'))
  const vault=new Map()
  const protector={available:true,async protect(v){const key=String(vault.size);vault.set(key,v);return key},async unprotect(v){return vault.get(v)}}
  const profiles=()=>new SshProfiles(join(dir,'profiles.json'),protector)
  const credentials=[]
  const adapter={kind:'ssh',async connect(_url,_signal,options){credentials.push(options.password);return fakeSession()}}
  const make=()=>new RemoteExecService(createContext(),{store:new ConnectionStore('conversation',dir),sshProfiles:profiles(),adapters:[adapter]})
  const service=make(),tools=createToolHandlers({},service,{})
  let restored
  t.after(async()=>{await service.dispose();await restored?.dispose();rmSync(dir,{recursive:true,force:true})})
  const first=await tools.remote_connect({host:'first.test',password:'fixture-first'},{agent:{}})
  assert.equal(profiles().list().sshProfiles.length,0,'unspecified preference never saves')
  const saved=await tools.remote_remember_password({serviceId:first.id},{agent:{}})
  assert.equal(saved.passwordSaved,true);assert.equal(credentials.length,1,'remembering does not reconnect')
  const second=await tools.remote_connect({host:'second.test',password:'fixture-second',rememberPassword:true},{agent:{}})
  assert.equal(second.passwordSaved,true)
  assert.doesNotMatch(JSON.stringify([first,second,saved]),/fixture-first|fixture-second/)
  assert.doesNotMatch(readFileSync(join(dir,'profiles.json'),'utf8'),/fixture-first|fixture-second/)
  await service.dispose();restored=make();restored.activate({},true);await Promise.all(restored.list().map(row=>restored.connect(row.id)))
  for(let i=0;i<200&&restored.list().some(r=>r.status!=='online');i++)await delay(5)
  assert.ok(restored.list().every(r=>r.status==='online'))
  assert.deepEqual(credentials.sort(),['fixture-first','fixture-first','fixture-second','fixture-second'])
})

test('invalid preference and failed login never save; failed storage reports a warning without recreating',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'remember-failure-'))
  const profiles=new SshProfiles(join(dir,'profiles.json'),{available:false,async protect(){throw Error('unavailable')},async unprotect(){throw Error('unavailable')}})
  let connects=0
  const service=new RemoteExecService(createContext(),{sshProfiles:profiles,adapters:[{kind:'ssh',async connect(_url,_signal,options){connects++;if(options.password==='bad')throw Error('authentication failed');return fakeSession()}}]})
  t.after(async()=>{await service.dispose();rmSync(dir,{recursive:true,force:true})})
  const tools=createToolHandlers({},service,{})
  await assert.rejects(tools.remote_connect({host:'host.test',rememberPassword:'true'},{agent:{}}),/boolean/)
  await assert.rejects(tools.remote_connect({host:'host.test',rememberPassword:true},{agent:{}}),/密码认证/)
  assert.equal(connects,0)
  await assert.rejects(tools.remote_connect({host:'host.test',password:'bad',rememberPassword:true},{agent:{}}),/authentication/)
  assert.equal(profiles.list().sshProfiles.length,0)
  const row=await tools.remote_connect({host:'host.test',password:'good',rememberPassword:true},{agent:{}})
  assert.equal(row.passwordSaved,false);assert.ok(row.warning);assert.equal(service.statusOf(row.id),'online')
  assert.equal(connects,2)
})
