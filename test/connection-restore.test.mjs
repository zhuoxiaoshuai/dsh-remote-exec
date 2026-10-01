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
  a.activate(viewer,true); await until(()=>a.list().every(r=>r.status==='online'))
  assert.equal(connects,2);assert.equal(b.statusOf('other'),'offline')
  a.activate(viewer,false);a.activate(viewer,true);a.activate({},true);await delay(20);assert.equal(connects,2)
  await a.closeService(first.id);await a.dispose()
  const restarted=service(t,store('a'),adapter);assert.equal(restarted.list().length,1)
})

test('switch cancels pending connects, resumes only cancelled work, and multi-window activation is retained',async t=>{
  const store=fixture(t);store('a').save([row('one'),row('two')]);let starts=0,aborts=0,allow=false
  const adapter={kind:'ssh',async connect(_url,signal){starts++;if(allow)return fakeSession();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborts++;reject(signal.reason)},{once:true}))}}
  const s=service(t,store('a'),adapter),one={},two={}
  s.activate(one,true);s.activate(two,true);await until(()=>starts===2)
  s.activate(one,false);await delay(10);assert.equal(aborts,0)
  s.activate(two,false);await until(()=>aborts===2)
  allow=true;s.activate(one,true);await until(()=>s.list().every(r=>r.status==='online'))
  assert.equal(starts,4)
})

test('missing password stays on same record and manual supply reconnects it; failure does not auto retry',async t=>{
  const store=fixture(t);store('a').save([{...row('one'),passwordAuth:true}]);let passwords=[]
  const s=service(t,store('a'),{kind:'ssh',async connect(_u,_s,options){passwords.push(options.password);return fakeSession()}}),viewer={}
  s.activate(viewer,true);await until(()=>s.statusOf('one')==='error')
  assert.equal(s.list()[0].recovery,'password');assert.equal(passwords.length,0)
  s.activate(viewer,false);s.activate(viewer,true);await delay(20);assert.equal(passwords.length,0)
  s.supplyConnection('one',{password:'private-password'});await s.connect('one')
  assert.equal(s.list().length,1);assert.deepEqual(passwords,['private-password'])
  assert.doesNotMatch(readFileSync(store('a').path,'utf8'),/private-password/)
})

test('typing takes control before forwarding the first byte and invalidates the AI lease',async t=>{
  const store=fixture(t),shell=fakeSession()
  const inputs=[];shell.input=value=>inputs.push(value)
  const s=service(t,store('a'),{kind:'ssh',async connect(){return shell}})
  const r=await s.createSsh({host:'host.test'}),lease=s.acquire(r.id,{})
  s.input(r.id,'中');assert.equal(s.controlOf(r.id).mode,'human');assert.throws(()=>s.checkLease(r.id,lease),/taken over/)
  assert.deepEqual(inputs,['中'])
})
