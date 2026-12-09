import assert from 'node:assert/strict'
import test from 'node:test'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'
import { RemoteExecService } from '../src/service.ts'
import { ConnectionStore } from '../src/connection-store.ts'
import { ViewStateStore } from '../src/workspace/view-state.ts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

test('one malformed connection record does not prevent later records from loading', t => {
  const valid = { id: 'good', name: 'good', type: 'ssh', host: 'good.test', port: 22, user: 'root', passwordAuth: false }
  const service = new RemoteExecService(createContext(), {
    store: { load: () => [{ ...valid, id: 'bad', user: '' }, valid], migrationWarnings: [], save() {} },
    adapters: [{ kind: 'ssh', async connect() { throw new Error('unexpected connect') } }],
  })
  t.after(() => service.dispose())
  assert.deepEqual(service.list().map(row => row.id), ['good'])
  assert.match(service.persistenceWarning, /有 1 条连接记录未能加载/)
  assert.match(service.persistenceWarning, /Invalid SSH user/)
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

test('timeout invalidation binds new work to an online-edited target without bypassing target checks', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'service-timeout-edit-'))
  const store = new ConnectionStore('conversation', directory)
  store.save([{ id: 'x', name: 'x', type: 'ssh', host: 'old.test', port: 22, user: 'root', passwordAuth: false }])
  const endpoints = []
  let calls = 0, markStarted
  const started = new Promise(resolve => { markStarted = resolve })
  const adapter = { kind: 'ssh', async connect(endpoint) {
    endpoints.push(new URL(endpoint).hostname)
    return fakeSession(async () => {
      if (++calls === 1) { markStarted(); return new Promise(() => {}) }
      return { output: 'ok', exitCode: 0 }
    })
  } }
  const service = new RemoteExecService(createContext(), { store, adapters: [adapter], execTimeoutMs: 1_000 })
  t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }) })

  const first = service.exec('x', 'hang', { source: 'agent' })
  await started
  service.treeRequest('updateConnection', { id: 'x', name: 'x', host: 'new.test', port: 22, user: 'root', authKind: 'default' })
  await assert.rejects(first, /timed out/)
  const next = await service.exec('x', 'pwd', { source: 'agent' })
  assert.equal(next.outcome, 'succeeded')
  assert.deepEqual(endpoints, ['old.test', 'new.test'])

  await service.closeService('x')
  const lease = service.acquire('x', {})
  const approved = await service.prepareExecution('x', 'pwd', { source: 'agent', lease })
  service.treeRequest('updateConnection', { id: 'x', name: 'x', host: 'third.test', port: 22, user: 'root', authKind: 'default' })
  await assert.rejects(service.exec('x', 'pwd', { source: 'agent', lease, operationId: approved.record.id }), /TARGET_CHANGED/)
  // 离线编辑不自动重连；third.test 只来自 exec 自身派发前的连接尝试，命令仍未落到新目标。
  assert.deepEqual(endpoints, ['old.test', 'new.test', 'third.test'])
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

test('creation request keys share in-flight work and replay the settled receipt', async t => {
  let connects = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  const adapter = { kind: 'ssh', async connect() { connects++; await gate; return fakeSession() } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  const target = { host: 'host.test', user: 'ops', password: 'secret' }
  const first = service.createSsh(target, undefined, false, undefined, 'create-1', 'host:agent:test')
  while (connects === 0) await new Promise(resolve => setImmediate(resolve))
  const second = service.createSsh(target, undefined, false, undefined, 'create-1', 'host:agent:test')
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.id, b.id)
  assert.equal(a.operation.id, b.operation.id)
  assert.equal(a.operation.outcome, 'succeeded')
  assert.equal(connects, 1)
  assert.equal((await service.operationRecords()).length, 1)
  const replay = await service.createSsh(target, undefined, false, undefined, 'create-1', 'host:agent:test')
  assert.equal(replay.id, a.id)
  assert.equal(connects, 1)
  await assert.rejects(service.createSsh({ ...target, host: 'other.test' }, undefined, false, undefined, 'create-1', 'host:agent:test'), /REQUEST_CONFLICT/)
})

test('failed creation settles its receipt and removes the temporary service', async t => {
  const adapter = { kind: 'ssh', async connect() { throw new Error('login failed') } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  await assert.rejects(service.createSsh({ host: 'bad.test' }, undefined, false, undefined, 'create-failed'), error => {
    assert.equal(error.outcome, 'failed')
    assert.equal(error.operation.resourceId, undefined)
    return error.message === 'login failed'
  })
  assert.deepEqual(service.list(), [])
  const records = await service.operationRecords()
  assert.equal(records.length, 1)
  assert.equal(records[0].phase, 'settled')
  assert.equal(records[0].outcome, 'failed')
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

test('dispose records a failing step and still releases the rest', async t => {
  const logged = []
  const original = console.error
  console.error = (...args) => logged.push(args.join(' '))
  t.after(() => { console.error = original })
  const service = new RemoteExecService(createContext(), { adapters: [] })
  service.fileFacadeInstance = { close: async () => { throw new Error('files boom') } }
  let operationsClosed = false
  service.operations.close = async () => { operationsClosed = true }
  await service.dispose()
  assert.equal(service.disposed, true)
  assert.equal(operationsClosed, true, '前一项失败不能让后续释放步骤被跳过')
  assert.ok(logged.some(line => line.includes('files boom')), '失败必须留痕')
})

const savedRow = { id: 'one', name: 'one', type: 'ssh', host: 'host.test', port: 22, user: 'root', passwordAuth: false }
function folderFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'service-folder-delete-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new ConnectionStore('conversation', directory)
  store.save([savedRow])
  const service = new RemoteExecService(createContext(), { store })
  t.after(() => service.dispose())
  service.treeRequest('createFolder', { expectedRevision: service.treeSnapshot().tree.revision, parentId: null, name: 'folder' })
  const folder = service.treeSnapshot().tree.roots.find(node => node.kind === 'folder')
  service.treeRequest('move', { expectedRevision: service.treeSnapshot().tree.revision, nodes: [{ kind: 'connection', serviceId: 'one' }], parentId: folder.id, before: null })
  return { directory, store, service, folder }
}

test('deleteFolder validates revision before deleting records', t => {
  const { store, service, folder } = folderFixture(t)
  assert.throws(() => service.treeRequest('deleteFolder', { expectedRevision: 0, id: folder.id, withChildren: true }), /TREE_REVISION_CONFLICT/)
  assert.equal(store.load().length, 1)
  assert.throws(() => service.treeRequest('deleteFolder', { expectedRevision: service.treeSnapshot().tree.revision, id: 'missing', withChildren: true }), /TREE_NODE_NOT_FOUND/)
  assert.equal(store.load().length, 1)
})

test('deleteFolder persists records before the tree and recovery before tree deletion keeps the connection', async t => {
  const { directory, store, service, folder } = folderFixture(t)
  let release, started
  const gate = new Promise(resolve => { release = resolve }), ready = new Promise(resolve => { started = resolve })
  service.close = async () => { started(); await gate }
  const deleting = service.treeRequest('deleteFolder', { expectedRevision: service.treeSnapshot().tree.revision, id: folder.id, withChildren: true })
  await ready
  assert.equal(store.load().length, 1, '异步运行态清理期间记录尚未落盘删除')
  assert.equal(service.treeSnapshot().tree.roots[0].kind, 'folder')
  const recovered = new RemoteExecService(createContext(), { store: new ConnectionStore('conversation', directory) })
  t.after(() => recovered.dispose())
  assert.deepEqual(recovered.list().map(row => row.id), ['one'])
  release()
  await deleting
  assert.equal(store.load().length, 0)
  assert.deepEqual(service.treeSnapshot().tree.roots, [])
})

test('a crash after record deletion cannot reconcile children back into root', async t => {
  const { directory, store, service, folder } = folderFixture(t)
  const mutate = service.treeStore.mutate.bind(service.treeStore)
  service.treeStore.mutate = (action, params) => {
    if (action === 'deleteFolder') throw new Error('fixture crash before tree deletion')
    return mutate(action, params)
  }
  await assert.rejects(service.treeRequest('deleteFolder', { expectedRevision: service.treeSnapshot().tree.revision, id: folder.id, withChildren: true }), /fixture crash/)
  assert.equal(store.load().length, 0)
  const recovered = new RemoteExecService(createContext(), { store: new ConnectionStore('conversation', directory) })
  t.after(() => recovered.dispose())
  assert.deepEqual(recovered.list(), [])
  assert.deepEqual(recovered.treeSnapshot().tree.roots[0].children, [])
  assert.deepEqual(recovered.treeSnapshot().tree.roots.flatMap(node => node.kind === 'connection' ? [node.serviceId] : node.children.map(child => child.serviceId)), [])
})

test('deleteFolder does not remove a concurrent replacement record with the same id', async t => {
  const { store, service, folder } = folderFixture(t)
  let release, started
  const gate = new Promise(resolve => { release = resolve }), ready = new Promise(resolve => { started = resolve })
  service.close = async () => { started(); await gate }
  const deleting = service.treeRequest('deleteFolder', { expectedRevision: service.treeSnapshot().tree.revision, id: folder.id, withChildren: true })
  await ready
  service.putConnection({ ...savedRow, name: 'concurrent replacement' })
  release()
  await deleting
  assert.equal(store.load()[0].name, 'concurrent replacement')
  assert.deepEqual(service.treeSnapshot().tree.roots, [{ kind: 'connection', serviceId: 'one' }])
})

test('view conflicts are rejected and exposed through the service warning', t => {
  const directory = mkdtempSync(join(tmpdir(), 'service-view-conflict-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'view-state.json'), seed = new ViewStateStore(path)
  seed.update('one', { primary: 'a' }, ['a'])
  const service = new RemoteExecService(createContext(), { viewState: new ViewStateStore(path) })
  const winner = new ViewStateStore(path)
  t.after(() => service.dispose())
  winner.update('one', { primary: 'b' }, ['a', 'b'])
  assert.throws(() => service.saveView('one', { primary: 'a' }), /VIEW_STATE_CHANGED/)
  assert.match(service.persistenceWarning, /VIEW_STATE_CHANGED/)
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).views.one.primary, 'b')
})
