import test from 'node:test'
import assert from 'node:assert/strict'
import {TerminalBatch} from '../src/terminal-batch.ts'
import {compileCommandPolicy} from '../src/command-policy.ts'
const waitFor=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,5))}assert.fail('batch timeout')}
test('batch freezes targets, caps concurrency at four and cancels queued work only',async()=>{
  const calls=[],done=[],released=[];let running=0,max=0
  const service={executionGeneration:()=>0,checkLease(){},statusOf:()=> 'online',controlOf:()=>({mode:'idle'}),acquire:()=>({}),readTerminal(){},historyOf(){},release(id){released.push(id)},exec(id,command,opts){calls.push({id,command,opts});running++;max=Math.max(max,running);return new Promise(resolve=>done.push(()=>{running--;resolve({exitCode:0})}))}}
  Object.assign(service, { async prepareExecution(id) { return { record: { id: `run-${id}` }, duplicate: false } }, async operationRecord() { return { phase: 'checking' } }, async rejectOperation() {} })
  const runner=new TerminalBatch(service,compileCommandPolicy({policy:'auto'}),()=>{})
  const ids=['a','b','c','d','e','f'], batch=runner.start(ids,'pwd','one');ids[0]='changed'
  await waitFor(()=>calls.length===4);assert.equal(max,4)
  assert.equal(runner.start(ids,'different','one'),batch)
  assert.throws(()=>runner.start(ids,'pwd','two'),/已有/)
  runner.cancel(batch.id);assert.deepEqual(released,['e','f']);done.forEach(fn=>fn());await waitFor(()=>!batch.running)
  assert.deepEqual(calls.map(c=>c.id),['a','b','c','d']);assert.equal(released.length,6)
  assert.deepEqual(batch.rows.map(r=>r.state),['completed','completed','completed','completed','cancelled','cancelled'])
})
test('batch rejects dangerous commands and does not take over or reconnect',async()=>{
  let acquired=0
  const service={statusOf:id=>id==='offline'?'offline':'online',controlOf:()=>({mode:'human'}),acquire(){acquired++}}
  const runner=new TerminalBatch(service,compileCommandPolicy({policy:'allow-all'}),()=>{})
  assert.throws(()=>runner.start(['a'],'rm -rf /','deny'),/拒绝/)
  const batch=runner.start(['offline','human'],'pwd','valid');await waitFor(()=>!batch.running)
  assert.deepEqual(batch.rows.map(r=>r.state),['failed','failed']);assert.equal(acquired,0)
})
