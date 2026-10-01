import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {WebSocket} from 'ws'
import {SshProfiles} from '../src/ssh-profiles.ts'
import {registerVisualization} from '../src/visualization.ts'
import {createContext,listen} from './helpers/context.mjs'

test('SSH host protocol resolves saved passwords, saves only successes, and redacts failed credentials',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ssh-profile-host-'))
  const profiles=new SshProfiles(join(dir,'history.json'),{available:true,async protect(v){return Buffer.from(v).toString('base64')},async unprotect(v){return Buffer.from(v,'base64').toString()}})
  const ctx=createContext(), calls=[]
  const service={activate(){},list:()=>[],setActiveViewer(){},async createSsh(target){calls.push(target);if(target.password==='failed-secret')throw Error('failed-secret failed');return{id:'created',type:'ssh',status:'online'}},async testSsh(target){calls.push(target)}}
  await listen(ctx.host)
  const dispose=registerVisualization(ctx,{serviceFor:()=>service,sshProfiles:profiles})
  const ws=new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`),messages=[]
  ws.on('message',raw=>messages.push(JSON.parse(String(raw))))
  t.after(async()=>{ws.terminate();dispose();await new Promise(resolve=>ctx.host.close(resolve));rmSync(dir,{recursive:true,force:true})})
  await once(ws,'open')
  let seq=0
  const request=async(type,args={})=>{
    const requestId=String(++seq);ws.send(JSON.stringify({type,requestId,...args}))
    for(let i=0;i<300;i++){const result=messages.find(row=>row.requestId===requestId);if(result)return result;await new Promise(resolve=>setTimeout(resolve,5))}
    assert.fail('no response')
  }
  const input={host:'example.test',user:'user',port:22,password:'saved-fixture-secret',rememberPassword:true}
  assert.equal((await request('create-ssh-session',input)).type,'created')
  const history=await request('ssh-history'),row=history.sshProfiles[0]
  assert.equal(row.hasPassword,true)
  const saved={host:row.host,user:row.user,port:row.port,profileId:row.id,useSavedPassword:true,rememberPassword:true}
  assert.equal((await request('test-ssh-connection',saved)).type,'ssh-test-result')
  assert.equal(calls.at(-1).password,input.password)
  assert.equal((await request('create-ssh-session',{...input,password:'failed-secret'})).type,'request-error')
  assert.equal((await profiles.resolve(saved)).password,input.password)
  assert.equal((await request('create-ssh-session',{...saved,host:'another.test'})).type,'request-error')
  assert.equal(JSON.stringify(messages).includes('saved-fixture-secret'),false)
  assert.equal(JSON.stringify(messages).includes('failed-secret'),false)
  assert.equal((await request('ssh-password-forget',{profileId:row.id})).sshProfiles[0].hasPassword,false)
  assert.deepEqual((await request('ssh-history-delete',{profileId:row.id})).sshProfiles,[])
  const order=[]
  service.statusOf=()=> 'error'
  service.supplyConnection=()=>order.push('supply')
  service.connect=async()=>order.push('connect')
  service.rememberSshPassword=async()=>{order.push('save');return {passwordSaved:true}}
  const recovered=await request('reconnect',{serviceId:'created',password:'repair-secret',rememberPassword:true})
  assert.equal(recovered.type,'reconnected');assert.equal(recovered.passwordSaved,true)
  assert.deepEqual(order,['supply','connect','save'])
  assert.equal(JSON.stringify(messages).includes('repair-secret'),false)
  order.length=0
  await request('reconnect',{serviceId:'created',password:'repair-secret'})
  assert.deepEqual(order,['supply','connect'],'no preference never persists')
  service.connect=async()=>{order.push('failed');throw Error('repair-secret rejected')}
  order.length=0
  const failed=await request('reconnect',{serviceId:'created',password:'repair-secret',rememberPassword:true})
  assert.equal(failed.type,'request-error');assert.deepEqual(order,['supply','failed'])
  assert.equal(JSON.stringify(messages).includes('repair-secret'),false)
})
