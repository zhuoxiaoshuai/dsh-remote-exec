import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {ConnectionStore} from '../src/connection-store.ts'
import {RemoteExecService} from '../src/service.ts'
import {createContext} from './helpers/context.mjs'
import {fakeSession} from './helpers/session.mjs'

const row = id => ({id,name:id,type:'ssh',host:'host.test',port:22,user:'ops',passwordAuth:false})
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'conversation-restore-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return id=>new ConnectionStore(id,dir)
}
async function until(check) { for(let i=0;i<200;i++){if(check())return;await delay(5)};assert.ok(check(),'expected state was not reached') }
function service(t,store,adapter,extra={}) { const s=new RemoteExecService(createContext(),{store,adapters:[adapter],...extra});t.after(()=>s.dispose());return s }

test('store whitelists fields, isolates conversations, preserves corrupt input',t=>{
  const store=fixture(t),a=store('a'),b=store('b')
  a.save([{...row('one'),password:'never-save',token:'never-save'}]); b.save([row('two')])
  assert.doesNotMatch(readFileSync(a.path,'utf8'),/never-save/)
  assert.deepEqual(store('a').load().map(r=>r.id),['one'])
  writeFileSync(a.path,'broken')
  assert.throws(()=>store('a').load())
  assert.throws(()=>{const copy=store('a');try{copy.load()}catch{};copy.save([])})
  assert.equal(readFileSync(a.path,'utf8'),'broken')
  a.remove();assert.equal(existsSync(a.path),false);assert.equal(b.load().length,1)
})

test('restart loads both lists without connecting; only displayed conversation restores once',async t=>{
  const store=fixture(t);let connects=0
  const adapter={kind:'ssh',async connect(){connects++;return fakeSession()}}
  const original=service(t,store('a'),adapter)
  const first=await original.createSsh({host:'host.test',user:'ops'})
  await original.createSsh({host:'host.test',user:'ops'})
  await original.dispose(); store('b').save([row('other')]); connects=0
  const a=service(t,store('a'),adapter),b=service(t,store('b'),adapter),viewer={}
  assert.equal(a.list().length,2);assert.equal(b.list().length,1);assert.equal(connects,0)
  a.activate(viewer,true); await delay(10); assert.equal(connects,0); await Promise.all(a.list().map(row=>a.connect(row.id)))
  assert.equal(connects,2);assert.equal(b.statusOf('other'),'offline')
  a.activate(viewer,false);a.activate(viewer,true);a.activate({},true);await delay(20);assert.equal(connects,2)
  await a.closeService(first.id);await a.dispose()
  // 关闭只结束会话：记录仍在，重启后按记录重建为离线条目（同 id，无重复无幽灵）。
  const restarted=service(t,store('a'),adapter);assert.equal(restarted.list().length,2)
  assert.equal(restarted.statusOf(first.id),'offline')
  const treeIds=[];const walkTree=nodes=>{for(const node of nodes)node.kind==='folder'?walkTree(node.children):treeIds.push(node.serviceId)}
  walkTree(restarted.treeSnapshot().tree.roots)
  assert.deepEqual(treeIds.slice().sort(),restarted.list().map(row=>row.id).sort())
})

test('should require an explicit first connect for restored connections', async t => {
  const store = fixture(t)
  store('a').save([row('one')])
  const s = service(t, store('a'), { kind: 'ssh', async connect() { return fakeSession() } })
  assert.equal(s.requiresManualConnect('one'), true, '恢复的连接首次必须手动发起')
  await s.connect('one')
  assert.equal(s.requiresManualConnect('one'), false, '连接成功后恢复自动恢复')
  await s.closeService('one')
  assert.equal(s.requiresManualConnect('one'), true, '手动断开后再次连接仍需显式发起')
  const created = await s.createSsh({ host: 'other.test', user: 'ops' })
  assert.equal(s.requiresManualConnect(created.id), false, '新建并成功的连接不额外要求手动标记')
})

test('missing password stays on same record and manual supply reconnects it; failure does not auto retry',async t=>{
  const store=fixture(t);store('a').save([{...row('one'),passwordAuth:true}]);let passwords=[]
  const s=service(t,store('a'),{kind:'ssh',async connect(_u,_s,options){passwords.push(options.password);return fakeSession()}}),viewer={}
  s.activate(viewer,true);await assert.rejects(s.connect('one'));await until(()=>s.statusOf('one')==='error')
  assert.equal(s.list()[0].recovery,'password');assert.equal(passwords.length,0)
  s.activate(viewer,false);s.activate(viewer,true);await delay(20);assert.equal(passwords.length,0)
  s.supplyConnection('one',{password:'private-password'});await s.connect('one')
  assert.equal(s.list().length,1);assert.deepEqual(passwords,['private-password'])
  assert.doesNotMatch(readFileSync(store('a').path,'utf8'),/private-password/)
})

test('clearing a recovery broadcasts it so the browser stops offering the same repair',async t=>{
  const store=fixture(t);store('a').save([{...row('one'),passwordAuth:true}])
  const ctx=createContext()
  const s=new RemoteExecService(ctx,{store:store('a'),adapters:[{kind:'ssh',async connect(){return fakeSession()}}]})
  t.after(()=>s.dispose())
  const rosters=[]
  ctx.on('remote-exec/roster',()=>rosters.push(s.list()[0]?.recovery))
  s.activate({},true);await assert.rejects(s.connect('one'));await until(()=>s.statusOf('one')==='error')
  assert.equal(rosters.at(-1),'password')
  s.supplyConnection('one',{password:'private-password'})
  assert.equal(rosters.at(-1),undefined)
  await s.connect('one')
  assert.equal(s.list()[0].recovery,undefined)
})

test('typing takes control before forwarding the first byte and invalidates the AI lease',async t=>{
  const store=fixture(t),shell=fakeSession()
  const inputs=[];shell.input=value=>inputs.push(value)
  const s=service(t,store('a'),{kind:'ssh',async connect(){return shell}})
  const r=await s.createSsh({host:'host.test'}),lease=s.acquire(r.id,{})
  s.input(r.id,'中');assert.equal(s.controlOf(r.id).mode,'human');assert.throws(()=>s.checkLease(r.id,lease),/taken over/)
  assert.deepEqual(inputs,['中'])
})
