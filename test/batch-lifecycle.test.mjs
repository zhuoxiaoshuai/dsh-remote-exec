import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

const policy = compileCommandPolicy()
const waitFor = async predicate => {
  for (let i=0;i<100;i++) { if (predicate()) return; await new Promise(resolve=>setTimeout(resolve,5)) }
  assert.fail('batch did not progress')
}
function fixture(t) {
  const calls=[], finish=[], generations=new Map(), agent={}
  let approvals=0
  const ctx={emit(){},get(){return {async request(){approvals++;return 'allowed-once'}}}}
  const service=new RemoteExecService(ctx,{adapters:[{kind:'ssh',async connect(id){
    const generation=(generations.get(id)||0)+1; generations.set(id,generation)
    return {async exec(command){calls.push({id,generation,command});if(id!=='e')await new Promise(resolve=>finish.push(resolve));return {output:'ok',exitCode:0}},input(){},resize(){},async close(){}}
  }}]})
  t.after(()=>service.dispose())
  return {service,calls,finish,agent,tools:createToolHandlers(ctx,service,policy),approvals:()=>approvals}
}

for (const mode of ['AI','page']) for (const mutation of ['takeover','reconnect']) test(`${mode} queued batch fails after ${mutation}, even after control is returned`,async t=>{
  const f=fixture(t), ids=['a','b','c','d','e']
  for(const id of ids){f.service.ensureState({id,adapter:'ssh',endpoint:id});await f.service.connect(id)}
  const batch = mode==='page' ? f.service.getBatch(policy) : undefined
  const snapshot = batch?.start(ids,'touch marker','one')
  const result = mode==='AI' ? f.tools.remote_exec_many({serviceIds:ids,command:'touch marker',purpose:'test'},{agent:f.agent}) : undefined
  await waitFor(()=>f.calls.length===4)
  if(mutation==='takeover') {
    f.service.takeover('e'); f.service.handBack('e')
    await f.service.readTerminal('e',f.agent); f.service.historyOf('e',f.agent)
  } else {await f.service.close('e');await f.service.connect('e')}
  f.finish.forEach(resolve=>resolve())
  if(result){const rows=await result;assert.ok(rows[4].error || rows[4].status==='human_control');assert.equal(f.approvals(),0)}
  else {await waitFor(()=>!snapshot.running);assert.equal(snapshot.rows[4].state,'not-run')}
  assert.equal(f.calls.some(row=>row.id==='e'),false)
  const receipts = await f.service.operationRecords('e')
  assert.equal(receipts.length,1)
  assert.equal(receipts[0].outcome,'not-run')
})

test('service disposal cancels and releases batch without any browser socket',async t=>{
  const f=fixture(t),ids=['a','b','c','d','e']
  for(const id of ids){f.service.ensureState({id,adapter:'ssh',endpoint:id});await f.service.connect(id)}
  const snapshot=f.service.getBatch(policy).start(ids,'pwd','one')
  await waitFor(()=>f.calls.length===4)
  await f.service.dispose()
  await waitFor(()=>!snapshot.running)
  assert.equal(f.service.batchSnapshot,undefined)
  assert.equal(snapshot.rows[4].state,'cancelled')
  assert.equal(f.calls.some(row=>row.id==='e'),false)
})
