import assert from 'node:assert/strict'
import test from 'node:test'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'
import { RemoteExecService } from '../src/service.ts'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

test('an exec waits for the single in-flight connection', async () => {
  let connects = 0
  const adapter = {
    kind: 'slow',
    async connect() { connects++; await delay(30); return fakeSession() },
  }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  service.ensureState({ id: 'x', endpoint: 'mock://x', adapter: 'slow' })
  const connecting = service.connect('x')
  const outcome = await service.exec('x', 'pwd', { source: 'agent' })
  await connecting
  assert.equal(outcome.output, 'ok')
  assert.equal(connects, 1)
  assert.equal(service.statusOf('x'), 'online')
})

test('an exec announces its service before running the command', async () => {
  const ctx = createContext()
  const adapter = { kind: 'events', async connect() { return fakeSession(async () => {
    assert.deepEqual(ctx.events.at(-1), { name: 'remote-exec/run-started', payload: { serviceId: 'x', source: 'agent' } })
    return { output: 'ok', exitCode: 0 }
  }) } }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'x', endpoint: 'ws://x', adapter: 'events' })
  assert.equal((await service.exec('x', 'pwd', { source: 'agent' })).exitCode, 0)
})

test('execs serialize per service', async () => {
  let active = 0
  let maxActive = 0
  const adapter = {
    kind: 'serial', async connect() {
      return fakeSession(async () => {
        active++
        maxActive = Math.max(maxActive, active)
        await delay(15)
        active--
        return { output: 'ok', exitCode: 0 }
      })
    },
  }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  service.ensureState({ id: 'x', endpoint: 'mock://x', adapter: 'serial' })
  await Promise.all([
    service.exec('x', 'pwd', { source: 'agent' }),
    service.exec('x', 'pwd', { source: 'agent' }),
  ])
  assert.equal(maxActive, 1)
})

test('a cancelled queued command never reaches the session or emits a wake event', async () => {
  let release
  const blocked = new Promise(resolve => { release = resolve })
  const calls = []
  const ctx = createContext()
  const adapter = { kind: 'cancel', async connect() { return fakeSession(async command => {
    calls.push(command)
    await blocked
    return { output: 'ok', exitCode: 0 }
  }) } }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'x', endpoint: 'ws://x', adapter: 'cancel' })
  const first = service.exec('x', 'pwd', { source: 'agent' })
  const controller = new AbortController()
  const second = service.exec('x', 'id', { source: 'agent', signal: controller.signal })
  const rejected = assert.rejects(second, /aborted/i)
  controller.abort()
  release()
  await first
  await rejected
  assert.deepEqual(calls, ['pwd'])
  assert.equal(ctx.events.filter(event => event.name === 'remote-exec/run-started').length, 1)
  assert.equal(service.statusOf('x'), 'online')
  await service.dispose()
})

test('transport close changes status and the next exec reconnects', async () => {
  const sessions = []
  const adapter = {
    kind: 'reconnect', async connect() {
      const next = fakeSession()
      sessions.push(next)
      return next
    },
  }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  service.ensureState({ id: 'x', endpoint: 'mock://x', adapter: 'reconnect' })
  await service.exec('x', 'pwd', { source: 'agent' })
  sessions[0].emitLifecycle({ type: 'closed', error: new Error('lost') })
  assert.equal(service.statusOf('x'), 'offline')
  await service.exec('x', 'pwd', { source: 'agent' })
  assert.equal(sessions.length, 2)
  assert.equal(service.statusOf('x'), 'online')
})

test('returned output obey the configured cap', async () => {
  const adapter = {
    kind: 'large', async connect() {
      return fakeSession(async () => ({ output: 'x'.repeat(10_000), exitCode: 0 }))
    },
  }
  const service = new RemoteExecService(createContext(), { adapters: [adapter], maxOutputChars: 1_000 })
  service.ensureState({ id: 'x', endpoint: 'mock://x', adapter: 'large' })
  const outcome = await service.exec('x', 'pwd', { source: 'agent' })
  assert.ok(outcome.output.length <= 1_000)
  assert.match(outcome.output, /truncated/)
})

test('invalid or excessive timeouts fail before connecting', async () => {
  let connects = 0
  const adapter = { kind: 'unused', async connect() { connects++; return fakeSession() } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter], execTimeoutMs: 2_000 })
  service.ensureState({ id: 'x', endpoint: 'mock://x', adapter: 'unused' })
  await assert.rejects(service.exec('x', 'pwd', { source: 'agent', timeoutMs: 2_001 }), /between 1000 and 2000/)
  assert.equal(connects, 0)
})

test('service timeout rejects and invalidates the session', async () => {
  let closed = false
  const hanging = fakeSession(() => new Promise(() => {}))
  hanging.close = async () => { closed = true }
  const adapter = { kind: 'hang', async connect() { return hanging } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter], execTimeoutMs: 1_000 })
  service.ensureState({ id: 'x', endpoint: 'mock://x', adapter: 'hang' })
  await assert.rejects(service.exec('x', 'pwd', { source: 'agent' }), /timed out/)
  assert.equal(closed, true)
  assert.equal(service.statusOf('x'), 'error')
})

test('same SSH target creates independent shells on every add', async t => {
  let connects = 0
  const adapter = { kind: 'ssh', async connect() { connects++; return fakeSession() } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  const [a, b] = await Promise.all([
    service.createSsh({ host: 'Example.TEST', user: 'root', password: 'secret' }),
    service.createSsh({ host: 'example.test', user: 'root', password: 'different' }),
  ])
  assert.notEqual(a.id, b.id)
  assert.equal(a.type, 'ssh')
  assert.equal(a.host, 'example.test')
  assert.equal(connects, 2)
  assert.notEqual(a.name, b.name)
  await service.closeService(a.id)
  assert.equal(service.statusOf(b.id), 'online')
})

test('queued SSH work is rejected after its shell disconnects', async t => {
  let release
  const blocked = new Promise(resolve => { release = resolve })
  const calls = []
  let session
  const adapter = { kind: 'ssh', async connect() {
    session = fakeSession(async command => { calls.push(command); await blocked; return { output: 'ok', exitCode: 0 } })
    return session
  } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  const row = await service.createSsh({ host: 'host.test', password: 'secret' })
  const first = service.exec(row.id, 'first', { source: 'agent' })
  const second = service.exec(row.id, 'second', { source: 'agent' })
  await new Promise(resolve => setImmediate(resolve))
  session.emitLifecycle({ type: 'closed', error: new Error('lost') })
  release()
  await first
  await assert.rejects(second, /SESSION_RESET/)
  assert.deepEqual(calls, ['first'])
})
