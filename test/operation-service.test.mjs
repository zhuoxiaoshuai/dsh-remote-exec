import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RemoteExecService } from '../src/service.ts'
import { OperationStore } from '../src/foundation/operation-store.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'
import { runBatch } from '../src/batch-execution.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
test('concurrent cancellation converges to one receipt without overwriting a settled result', async t => {
  const service = serviceWith(async () => ({ output: '', exitCode: 0 }))
  t.after(() => service.dispose())
  const prepared = await service.prepareExecution('x', 'pwd', { source: 'agent' })
  const rows = await Promise.all([service.rejectOperation(prepared.record.id, 'first', 'cancelled'), service.rejectOperation(prepared.record.id, 'second')])
  assert.equal(rows[0].id, rows[1].id)
  assert.equal(rows[0].outcome, 'cancelled')
  assert.equal(rows[1].outcome, 'cancelled')
})
function serviceWith(run, options = {}) {
  const service = new RemoteExecService(createContext(), { ...options, adapters: [{ kind: 'fake', async connect() { return fakeSession(run) } }] })
  service.ensureState({ id: 'x', endpoint: 'mock://x', adapter: 'fake' })
  return service
}

test('production service uses one receipt for execution, history, and repeated requests after takeover', async t => {
  let calls = 0
  const service = serviceWith(async () => { calls++; return { output: 'ok', exitCode: 3 } })
  t.after(() => service.dispose())
  const first = await service.exec('x', 'false', { source: 'agent', requestKey: 'same', purpose: 'check' })
  assert.equal(first.outcome, 'failed')
  assert.equal(first.runId, first.operation.id)
  service.takeover('x')
  const duplicate = await service.exec('x', 'false', { source: 'agent', requestKey: 'same', purpose: 'check' })
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.outcome, 'failed')
  assert.equal(calls, 1)
  const owner = {}
  const history = service.historyOf('x', owner).entries.filter(row => row.runId === first.runId)
  assert.equal(history.at(-1).outcome, 'failed')
  await assert.rejects(service.exec('x', 'changed', { source: 'agent', requestKey: 'same', purpose: 'check' }), /REQUEST_CONFLICT/)
})

test('explicit approved operation is single dispatch when submitted concurrently', async t => {
  let calls = 0, finish
  const service = serviceWith(async () => { calls++; return new Promise(resolve => { finish = () => resolve({ output: 'ok', exitCode: 0 }) }) })
  t.after(() => service.dispose())
  const lease = service.acquire('x', {})
  const prepared = await service.prepareExecution('x', 'pwd', { source: 'agent', lease })
  await service.operationApproval(prepared.record.id, true)
  await service.operationApproval(prepared.record.id, false)
  const first = service.exec('x', 'pwd', { source: 'agent', lease, operationId: prepared.record.id })
  await tick()
  let secondResolved = false
  const second = service.exec('x', 'pwd', { source: 'agent', lease, operationId: prepared.record.id }).then(result => {
    secondResolved = true
    return result
  })
  await tick()
  const resolvedBeforeFinish = secondResolved
  finish()
  const [firstResult, duplicate] = await Promise.all([first, second])
  assert.equal(resolvedBeforeFinish, false)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.runId, firstResult.runId)
  assert.equal(duplicate.output, 'ok')
  assert.equal(duplicate.outcome, 'succeeded')
  assert.equal(calls, 1)
})

test('a concurrent interactive start settles its receipt when another job wins after preparation', async t => {
  let calls = 0, finish, markStarted
  const running = new Promise(resolve => { finish = resolve })
  const started = new Promise(resolve => { markStarted = resolve })
  const service = serviceWith(async () => {
    calls++
    markStarted()
    await running
    return { output: 'done', exitCode: 0 }
  })
  t.after(() => service.dispose())
  const prepareExecution = service.prepareExecution.bind(service)
  let releaseSecond, secondPrepared
  const secondGate = new Promise(resolve => { releaseSecond = resolve })
  service.prepareExecution = async (id, command, opts) => {
    const prepared = await prepareExecution(id, command, opts)
    if (command === 'second') {
      secondPrepared = prepared.record
      await secondGate
    }
    return prepared
  }
  const owner = {}
  const firstLease = service.acquire('x', owner)
  const secondLease = service.acquire('x', owner)
  const first = service.startInteractive('x', 'first', firstLease, 'test', undefined, { requestKey: 'first' })
  const second = service.startInteractive('x', 'second', secondLease, 'test', undefined, { requestKey: 'second' })
  const rejected = assert.rejects(second, /Interactive task is running/)
  await started
  releaseSecond()
  try {
    await rejected
    const record = await service.operationRecord(secondPrepared.id)
    assert.equal(record.phase, 'settled')
    assert.equal(record.outcome, 'not-run')
    assert.equal(record.dispatch, 'not-started')
    assert.equal(calls, 1)
  } finally {
    finish()
    await first
    service.release('x', secondLease)
  }
})

test('concurrent interactive starts for one operation share the active job without settling its receipt', async t => {
  let calls = 0, finish, markStarted
  const running = new Promise(resolve => { finish = resolve })
  const started = new Promise(resolve => { markStarted = resolve })
  const service = serviceWith(async () => {
    calls++
    markStarted()
    await running
    return { output: 'done', exitCode: 0 }
  })
  t.after(() => service.dispose())
  const owner = {}
  const firstLease = service.acquire('x', owner)
  const secondLease = service.acquire('x', owner)
  const prepared = await service.prepareExecution('x', 'same', { source: 'agent', lease: firstLease, interactive: true, requestKey: 'same', purpose: 'test' })
  await service.operationApproval(prepared.record.id, true)
  await service.operationApproval(prepared.record.id, false)
  const prepareExecution = service.prepareExecution.bind(service)
  let releaseSecond, operationPreparations = 0
  const secondGate = new Promise(resolve => { releaseSecond = resolve })
  service.prepareExecution = async (id, command, opts) => {
    if (opts.operationId && ++operationPreparations === 2) await secondGate
    return prepareExecution(id, command, opts)
  }
  const execution = { operationId: prepared.record.id, requestKey: 'same' }
  const first = service.startInteractive('x', 'same', firstLease, 'test', undefined, execution)
  const second = service.startInteractive('x', 'same', secondLease, 'test', undefined, execution)
  await started
  releaseSecond()
  try {
    const duplicate = await second
    assert.equal(duplicate.duplicate, true)
    assert.equal(duplicate.runId, prepared.record.id)
    assert.equal(calls, 1)
  } finally {
    finish()
    await first
    service.release('x', secondLease)
  }
  const record = await service.operationRecord(prepared.record.id)
  assert.equal(record.phase, 'settled')
  assert.equal(record.outcome, 'succeeded')
})

test('approved execution generation stays frozen across reconnect and never dispatches', async t => {
  let calls = 0
  const service = serviceWith(async () => { calls++; return { output: '', exitCode: 0 } })
  t.after(() => service.dispose())
  await service.connect('x')
  const lease = service.acquire('x', {})
  const prepared = await service.prepareExecution('x', 'pwd', { source: 'agent', lease })
  await service.close('x')
  await service.connect('x')
  await assert.rejects(service.exec('x', 'pwd', { source: 'agent', lease, operationId: prepared.record.id }), /SESSION_RESET/)
  assert.equal((await service.operationRecord(prepared.record.id)).outcome, 'not-run')
  assert.equal(calls, 0)
})

test('lost dispatched command becomes unknown and restart duplicate never replays', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-service-operations-'))
  const firstStore = new OperationStore('conversation', { directory })
  let calls = 0
  const first = serviceWith(async () => { calls++; throw new Error('connection lost after write') }, { operations: firstStore })
  await assert.rejects(first.exec('x', 'touch file', { source: 'agent', requestKey: 'write' }), error => {
    assert.equal(error.outcome, 'unknown')
    assert.ok(error.runId)
    return true
  })
  await first.dispose()
  const second = serviceWith(async () => { calls++; return { output: '', exitCode: 0 } }, { operations: new OperationStore('conversation', { directory }) })
  t.after(async () => { await second.dispose(); await rm(directory, { recursive: true, force: true }) })
  const restored = await second.operationRecords()
  assert.equal(restored[0].outcome, 'unknown')
  const duplicate = await second.exec('x', 'touch file', { source: 'agent', requestKey: 'write' })
  assert.equal(duplicate.outcome, 'unknown')
  assert.equal(duplicate.duplicate, true)
  assert.equal(calls, 1)
})

test('failed dispatch persistence causes no adapter exec and keeps live connection usable', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-service-save-'))
  let writes = 0, calls = 0
  const store = new OperationStore('conversation', { directory, writer: async (path, contents) => {
    writes++
    if (writes === 3) throw new Error('controlled attempted save failure')
    await writeFile(path, contents)
  } })
  const service = serviceWith(async () => { calls++; return { output: '', exitCode: 0 } }, { operations: store })
  t.after(async () => { await service.dispose(); await rm(directory, { recursive: true, force: true }) })
  await assert.rejects(service.exec('x', 'touch file', { source: 'agent' }), /controlled attempted save failure/)
  assert.equal(calls, 0)
  assert.equal(service.statusOf('x'), 'online')
  assert.equal((await service.operationRecords())[0].outcome, 'not-run')
})

test('direct commands and batch callbacks across conversations share four Host slots without tail deadlock', async t => {
  let active = 0, maximum = 0, calls = 0
  const run = async () => {
    active++; calls++; maximum = Math.max(maximum, active)
    await tick()
    active--
    return { output: '', exitCode: 0 }
  }
  const services = Array.from({ length: 8 }, () => serviceWith(run))
  t.after(async () => { await Promise.all(services.map(service => service.dispose())) })
  const direct = services.map(service => service.exec('x', 'first', { source: 'agent' }))
  const batches = Array.from({ length: 3 }, (_, batch) => runBatch(services, async service => { await service.exec('x', `batch-${batch}`, { source: 'agent' }) }))
  await Promise.all([...direct, ...batches])
  assert.equal(calls, 32)
  assert.equal(maximum, 4)
})

test('Host actor identities isolate equal request keys and opaque owners cannot impersonate each other', async t => {
  let calls = 0
  const service = serviceWith(async () => { calls++; return { output: '', exitCode: 0 } })
  t.after(() => service.dispose())
  const ownerA = { id: 'agent-a' }, ownerB = { id: 'agent-b' }
  const a = await service.exec('x', 'pwd', { source: 'agent', actorKey: service.actorKeyFor(ownerA), requestKey: 'same-key' })
  const b = await service.exec('x', 'pwd', { source: 'agent', actorKey: service.actorKeyFor(ownerB), requestKey: 'same-key' })
  assert.notEqual(a.runId, b.runId)
  assert.equal(calls, 2)
  assert.notEqual(service.actorKeyFor({ session: { id: 'agent-a' } }), service.actorKeyFor(ownerA))
  assert.notEqual(service.actorKeyFor({}), service.actorKeyFor({}))
  const opaque = {}
  assert.equal(service.actorKeyFor(opaque), service.actorKeyFor(opaque))
  await assert.rejects(service.exec('x', 'pwd', { source: 'agent', actorKey: service.actorKeyFor(ownerB), operationId: a.runId }), /SCOPE_MISMATCH/)
})

test('display name changes preserve an approved target revision', async t => {
  const service = serviceWith(async () => ({ output: '', exitCode: 0 }))
  t.after(() => service.dispose())
  service.putConnection({ id: 'x', type: 'fake', name: 'before', target: { host: 'same' } })
  const lease = service.acquire('x', {})
  const prepared = await service.prepareExecution('x', 'pwd', { source: 'agent', lease })
  service.putConnection({ id: 'x', type: 'fake', name: 'after', target: { host: 'same' } })
  const result = await service.exec('x', 'pwd', { source: 'agent', lease, operationId: prepared.record.id })
  assert.equal(result.outcome, 'succeeded')
})
