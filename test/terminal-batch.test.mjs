import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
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
test('batch snapshot keeps a clipped output preview for each completed target', async () => {
  const service = {
    executionGeneration: () => 0, checkLease() {}, statusOf: () => 'online', controlOf: () => ({ mode: 'idle' }),
    acquire: () => ({}), readTerminal() {}, historyOf() {}, release() {}, exec: async () => ({ exitCode: 0, output: 'x'.repeat(2100) }),
    async prepareExecution(id) { return { record: { id: `run-${id}` }, duplicate: false } }, async operationRecord() { return { phase: 'checking' } }, async rejectOperation() {},
  }
  const runner = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {})
  const batch = runner.start(['a'], 'pwd', 'preview')
  await waitFor(() => !batch.running)
  assert.equal(batch.rows[0].state, 'completed')
  assert.equal(batch.rows[0].outputPreview.length, 2000)
  assert.ok(batch.rows[0].outputPreview.endsWith('…'))
})
test('batch fills outputPreview from the operation receipt when the exec result omits output', async () => {
  let recordCalls = 0
  const service = {
    executionGeneration: () => 0, checkLease() {}, statusOf: () => 'online', controlOf: () => ({ mode: 'idle' }),
    acquire: () => ({}), readTerminal() {}, historyOf() {}, release() {},
    exec: async () => ({ exitCode: 0, output: '' }),
    async prepareExecution() { return { record: { id: 'run-fallback' }, duplicate: false } },
    async operationRecord(id) { recordCalls++; return { id, phase: 'settled', dispatch: 'dispatched', outputPreview: 'total 4\n-rw-r--r-- 1 root root 12 demo.txt' } },
    async rejectOperation() {},
  }
  const runner = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {})
  const batch = runner.start(['a'], 'ls -l', 'fallback-receipt')
  await waitFor(() => !batch.running)
  assert.equal(batch.rows[0].state, 'completed')
  assert.equal(recordCalls, 1)
  assert.match(batch.rows[0].outputPreview, /demo\.txt/)
})

test('batch prefers an outputPreview already attached to the exec result over another receipt read', async () => {
  let recordCalls = 0
  const service = {
    executionGeneration: () => 0, checkLease() {}, statusOf: () => 'online', controlOf: () => ({ mode: 'idle' }),
    acquire: () => ({}), readTerminal() {}, historyOf() {}, release() {},
    exec: async () => ({ exitCode: 0, output: '', operation: { outputPreview: 'attached preview' } }),
    async prepareExecution() { return { record: { id: 'run-attached' }, duplicate: false } },
    async operationRecord(id) { recordCalls++; return { id, phase: 'settled', outputPreview: 'should not be needed' } },
    async rejectOperation() {},
  }
  const runner = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {})
  const batch = runner.start(['a'], 'whoami', 'fallback-attached')
  await waitFor(() => !batch.running)
  assert.equal(batch.rows[0].outputPreview, 'attached preview')
  assert.equal(recordCalls, 0)
})

test('batch can run again after completion without losing per-run output', async () => {
  let runSeq = 0
  const released = []
  const service = {
    executionGeneration: () => 0, checkLease() {}, statusOf: () => 'online', controlOf: () => ({ mode: 'idle' }),
    acquire: () => ({}), readTerminal() {}, historyOf() {}, release(id) { released.push(id) },
    exec: async (_id, command) => ({ exitCode: 0, output: `out:${command}` }),
    async prepareExecution() { return { record: { id: `run-${++runSeq}` }, duplicate: false } },
    async operationRecord(id) { return { id, phase: 'checking' } },
    async rejectOperation() {},
  }
  const runner = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {})
  const first = runner.start(['a'], 'echo one', 'first-run')
  await waitFor(() => !first.running)
  assert.equal(first.rows[0].outputPreview, 'out:echo one')
  const second = runner.start(['a'], 'echo two', 'second-run')
  assert.notEqual(second.id, first.id)
  await waitFor(() => !second.running)
  assert.equal(second.rows[0].state, 'completed')
  assert.equal(second.rows[0].outputPreview, 'out:echo two')
  assert.equal(released.length, 2)
})

test('batch settles the row even when reading the receipt fails during an exec error', async () => {
  const released = []
  const service = {
    executionGeneration: () => 0, checkLease() {}, statusOf: () => 'online', controlOf: () => ({ mode: 'idle' }),
    acquire: () => ({}), readTerminal() {}, historyOf() {}, release(id) { released.push(id) },
    exec: async () => { throw new Error('boom') },
    async prepareExecution() { return { record: { id: 'run-broken' }, duplicate: false } },
    async operationRecord() { throw new Error('store unavailable') },
    async rejectOperation() {},
  }
  const runner = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {})
  const batch = runner.start(['a'], 'pwd', 'receipt-error')
  await waitFor(() => !batch.running)
  assert.equal(batch.rows[0].state, 'not-run')
  assert.match(batch.rows[0].error, /boom/)
  assert.deepEqual(released, ['a'])
})

test('batch rejects dangerous commands and does not take over or reconnect',async()=>{
  let acquired=0
  const service={statusOf:id=>id==='offline'?'offline':'online',controlOf:()=>({mode:'human'}),acquire(){acquired++}}
  const runner=new TerminalBatch(service,compileCommandPolicy({policy:'allow-all'}),()=>{})
  assert.throws(()=>runner.start(['a'],'rm -rf /','deny'),/拒绝/)
  const batch=runner.start(['offline','human'],'pwd','valid');await waitFor(()=>!batch.running)
  assert.deepEqual(batch.rows.map(r=>r.state),['failed','failed']);assert.equal(acquired,0)
})

test('batch keeps the latest 100 records, deletes finished ones and clears history while a batch runs', async () => {
  const service = {
    executionGeneration: () => 0, checkLease() {}, statusOf: () => 'online', controlOf: () => ({ mode: 'idle' }),
    acquire: () => ({}), readTerminal() {}, historyOf() {}, release() {},
    exec: async (_id, command) => ({ exitCode: 0, output: command }),
    async prepareExecution(id) { return { record: { id: `run-${id}` }, duplicate: false } },
    async operationRecord(id) { return { id, phase: 'checking' } }, async rejectOperation() {},
  }
  const runner = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {})
  for (let index = 0; index < 102; index++) {
    const batch = runner.start(['a'], `echo ${index}`, `history-${index}`)
    await waitFor(() => !batch.running)
  }
  assert.equal(runner.history.length, 100)
  assert.equal(runner.history[0].id, 'history-101')
  assert.equal(runner.history[99].id, 'history-2')
  assert.ok(runner.history.every(item => typeof item.startedAt === 'string' && item.startedAt.length > 0))
  assert.equal(runner.deleteBatch('history-101'), true)
  assert.equal(runner.snapshot.id, 'history-100', '删除最新记录后仍保留最近一条')
  assert.equal(runner.history.length, 99)
  assert.equal(runner.deleteBatch('missing'), false)

  let finish
  const running = new TerminalBatch({
    ...service,
    exec: () => new Promise(resolve => { finish = () => resolve({ exitCode: 0, output: 'slow' }) }),
  }, compileCommandPolicy({ policy: 'auto' }), () => {})
  const active = running.start(['a'], 'sleep 1', 'running-batch')
  assert.equal(running.deleteBatch(active.id), false, '运行中的批次不可删除')
  await waitFor(() => typeof finish === 'function')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(running.clearHistory(), 0, '只有运行中的批次时清空不删除它')
  assert.equal(running.snapshot.id, active.id)
  finish()
  await waitFor(() => !active.running)
  assert.equal(running.clearHistory(), 1)
  assert.equal(running.history.length, 0)
  assert.equal(running.snapshot, undefined)
})

test('batch history persists newest-first, reloads after restart and recovers interrupted runs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-batch-history-'))
  const file = path.join(dir, 'batch-history.json')
  try {
    const service = {
      executionGeneration: () => 0, checkLease() {}, statusOf: () => 'online', controlOf: () => ({ mode: 'idle' }),
      acquire: () => ({}), readTerminal() {}, historyOf() {}, release() {},
      exec: async () => ({ exitCode: 0, output: 'ok' }),
      async prepareExecution(id) { return { record: { id: `run-${id}` }, duplicate: false } },
      async operationRecord(id) { return { id, phase: 'checking' } }, async rejectOperation() {},
    }
    const runner = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {}, { historyFile: file })
    await runner.load()
    const first = runner.start(['a'], 'echo first', 'persist-1')
    await waitFor(() => !first.running)
    const second = runner.start(['a'], 'echo second', 'persist-2')
    await waitFor(() => !second.running)
    await runner.flush()
    const stored = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(stored.version, 1)
    assert.deepEqual(stored.items.map(item => item.id), ['persist-2', 'persist-1'])

    const reloaded = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {}, { historyFile: file })
    await reloaded.load()
    assert.deepEqual(reloaded.history.map(item => item.id), ['persist-2', 'persist-1'])
    assert.equal(reloaded.snapshot.id, 'persist-2')
    assert.equal(reloaded.snapshot.running, false)

    // 上次插件退出时仍在运行/排队的批次，重载后不能继续冒充运行中。
    await writeFile(file, JSON.stringify({ version: 1, items: [
      { id: 'interrupted', command: 'uptime', running: true, startedAt: '2026-12-17T01:02:03.000Z', rows: [
        { serviceId: 'a', state: 'running' }, { serviceId: 'b', state: 'queued' }, { serviceId: 'c', state: 'completed', exitCode: 0 },
      ] },
      { id: 'bad', command: 42, running: false, rows: [] },
    ] }))
    const recovered = new TerminalBatch(service, compileCommandPolicy({ policy: 'auto' }), () => {}, { historyFile: file })
    await recovered.load()
    assert.deepEqual(recovered.history.map(item => item.id), ['interrupted'])
    assert.equal(recovered.snapshot.running, false)
    assert.deepEqual(recovered.snapshot.rows.map(row => row.state), ['unknown', 'unknown', 'completed'])
    assert.match(recovered.snapshot.rows[0].error, /状态未知/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
