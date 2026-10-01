import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
test('closing a service cancels queued work and releases its shell', async () => {
  let closed = false
  const calls = []
  const service = new RemoteExecService({ emit() {} }, { adapters: [{ kind: 'ssh', async connect() {
    return { exec(command) { calls.push(command); return new Promise(() => {}) }, input() {}, resize() {}, async close() { closed = true } }
  } }] })
  service.ensureState({ id: 'one', endpoint: 'unused', adapter: 'ssh' }); const row = { id: 'one' }
  await service.connect(row.id)
  const first = service.exec(row.id, 'pwd', { source: 'agent' })
  const second = service.exec(row.id, 'id', { source: 'agent' })
  const rejected = Promise.all([assert.rejects(first, /aborted/i), assert.rejects(second, /aborted/i)])
  await new Promise(resolve => setImmediate(resolve))
  await service.closeService(row.id)
  await rejected
  assert.deepEqual(calls, ['pwd'])
  assert.equal(closed, true)
  assert.equal(service.list().length, 0)
})

test('closing several services removes each connection in order', async () => {
  const closed = []
  const service = new RemoteExecService({ emit() {} }, { adapters: [{ kind: 'ssh', async connect() {
    return { exec() { return Promise.resolve({ output: '', exitCode: 0 }) }, input() {}, resize() {}, async close() { closed.push(true) } }
  } }] })
  service.ensureState({ id: 'one', endpoint: 'unused', adapter: 'ssh' })
  service.ensureState({ id: 'two', endpoint: 'unused', adapter: 'ssh' })
  await service.connect('one')
  await service.connect('two')
  await service.closeServices(['two', 'one', 'one'])
  assert.equal(closed.length, 2)
  assert.equal(service.list().length, 0)
  await assert.rejects(service.closeServices([]), /请选择要关闭的终端/)
  await assert.rejects(service.closeServices(['missing']), /Unknown or closed service/)
})
