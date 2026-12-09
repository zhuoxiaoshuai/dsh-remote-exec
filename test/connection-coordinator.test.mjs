import test from 'node:test'
import assert from 'node:assert/strict'
import { ConnectionCoordinator } from '../src/foundation/connection-coordinator.ts'

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
function fixture() {
  const state = { spec: { id: 'target' }, status: 'offline', generation: 0, shellGeneration: 0, queueGeneration: 0, lifetime: new AbortController() }
  const coordinator = new ConnectionCoordinator(() => {})
  let closed = 0, output, lifecycle
  const session = { setOutputHandler(fn) { output = fn }, setLifecycleHandler(fn) { lifecycle = fn }, async close() { closed++ } }
  const hooks = { async open() { return session }, async ready() {}, output() {}, async lost() {} }
  return { state, coordinator, session, hooks, closed: () => closed, output: () => output, lifecycle: () => lifecycle }
}
test('connection requests share one attempt and stale output is ignored after close', async () => {
  const f = fixture(), gate = deferred()
  let opens = 0, outputs = 0
  f.hooks.open = async () => { opens++; await gate.promise; return f.session }
  f.hooks.output = () => { outputs++ }
  const first = f.coordinator.connect(f.state, f.hooks)
  assert.equal(f.coordinator.connect(f.state, f.hooks), first)
  gate.resolve(); await first
  f.output()({ text: 'before' }); assert.equal(outputs, 1)
  await f.coordinator.close(f.state, async () => {})
  f.output()({ text: 'after' }); assert.equal(outputs, 1)
  assert.equal(opens, 1); assert.equal(f.closed(), 1)
})
test('close detaches the old single flight so an immediate reconnect starts a new attempt', async () => {
  const f = fixture(), firstGate = deferred(), secondGate = deferred()
  let opens = 0
  f.hooks.open = async () => ++opens === 1 ? firstGate.promise.then(() => f.session) : secondGate.promise.then(() => f.session)
  const first = f.coordinator.connect(f.state, f.hooks)
  await Promise.resolve()
  const closing = f.coordinator.close(f.state, async () => {})
  const second = f.coordinator.connect(f.state, f.hooks)
  assert.notEqual(second, first)
  firstGate.resolve()
  await assert.rejects(first, /aborted/)
  await closing
  assert.equal(f.state.connectPromise, second, '旧任务的 finally 不能清掉新任务')
  secondGate.resolve()
  await second
  assert.equal(opens, 2)
  assert.equal(f.state.status, 'online')
})

test('a caller aborted synchronously during connection publication rejects without waiting', async () => {
  const caller = new AbortController(), reason = new Error('caller aborted during publish')
  const coordinator = new ConnectionCoordinator((_state, status) => {
    if (status === 'connecting') caller.abort(reason)
  })
  const f = fixture()
  await assert.rejects(coordinator.connect(f.state, f.hooks, caller.signal), error => error === reason)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.state.status, 'online')
  await coordinator.close(f.state, async () => {})
})

test('one caller cancellation does not abort the shared connection attempt', async () => {
  const f = fixture(), gate = deferred(), caller = new AbortController()
  f.hooks.open = async () => { await gate.promise; return f.session }
  const first = f.coordinator.connect(f.state, f.hooks, caller.signal)
  const second = f.coordinator.connect(f.state, f.hooks)
  caller.abort(new Error('caller left'))
  await assert.rejects(first, /caller left/)
  assert.equal(f.state.status, 'connecting')
  gate.resolve()
  await second
  assert.equal(f.state.status, 'online')
  assert.equal(f.state.session, f.session)
})

test('late adapter completion after cancellation closes its session without publishing online', async () => {
  const f = fixture(), gate = deferred()
  f.hooks.open = async () => { await gate.promise; return f.session }
  const first = f.coordinator.connect(f.state, f.hooks)
  await Promise.resolve()
  await f.coordinator.close(f.state, async () => {})
  gate.resolve()
  await assert.rejects(first, /aborted/)
  assert.equal(f.state.status, 'offline'); assert.equal(f.state.session, undefined); assert.equal(f.closed(), 1)
})
test('release failure still closes the owned transport', async () => {
  const f = fixture()
  await f.coordinator.connect(f.state, f.hooks)
  await assert.rejects(f.coordinator.close(f.state, async () => { throw new Error('release failed') }), /release failed/)
  assert.equal(f.closed(), 1)
})
