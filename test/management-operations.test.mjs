import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { RemoteExecService } from '../src/service.ts'
import { ConnectionStore } from '../src/connection-store.ts'
import { OperationStore } from '../src/foundation/operation-store.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

/** 树节点键与浏览器行键一致（connection:<id>），用于断言节点仍在 / 已消失。 */
function treeKeys(service) {
  const keys = []
  const walk = nodes => {
    for (const node of nodes) node.kind === 'folder' ? walk(node.children) : keys.push(`connection:${node.serviceId}`)
  }
  walk(service.treeSnapshot().tree.roots)
  return keys
}

/** 带真实 ConnectionStore 的服务：treeStore 才能随记录增删建立 / 清理节点。 */
function closeFixtures(t) {
  const directory = mkdtempSync(join(tmpdir(), 'management-close-'))
  const store = new ConnectionStore('conversation', join(directory, 'connections'))
  let connects = 0
  const service = new RemoteExecService(createContext(), { store, adapters: [{ kind: 'ssh', async connect() { connects++; return fakeSession() } }] })
  t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }) })
  return { service, store, connects: () => connects }
}

test('clone receipts survive reconstruction and deleted resources are never recreated by a duplicate', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'management-operations-'))
  let connects = 0
  const options = () => ({ store: new ConnectionStore('conversation', join(directory, 'connections')), operations: new OperationStore('conversation', { directory: join(directory, 'operations') }), adapters: [{ kind: 'ssh', async connect() { connects++; return fakeSession() } }] })
  const first = new RemoteExecService(createContext(), options())
  const original = await first.createSsh({ host: '127.0.0.1', user: 'fixture', skipConfig: true })
  const copied = await first.cloneService(original.id, undefined, undefined, 'clone-once')
  assert.equal(connects, 2)
  await first.dispose()
  const restored = new RemoteExecService(createContext(), options())
  t.after(async () => { await restored.dispose(); rmSync(directory, { recursive: true, force: true }) })
  const duplicate = await restored.cloneService(original.id, undefined, undefined, 'clone-once')
  assert.equal(duplicate.id, copied.id)
  assert.equal(duplicate.operation.id, copied.operation.id)
  assert.equal(connects, 2)
  // 关闭不再删记录；真正的删除走 removeConnections，重复 clone 仍不得复活 shell。
  await restored.removeConnections([copied.id])
  await assert.rejects(restored.cloneService(original.id, undefined, undefined, 'clone-once'), /RESOURCE_GONE/)
  assert.equal(connects, 2)
})

test('unknown clone dispatch recovered from disk cannot create another shell', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'management-unknown-'))
  const store = new OperationStore('conversation', { directory })
  await store.load()
  const { record } = await store.create({ actorKey: 'host:user', entrypoint: 'services.clone', requestKey: 'unknown-clone', serviceId: 'source', generation: 0, targetRevision: 'fixture', kind: 'services.clone', payload: { sourceServiceId: 'source' } })
  await store.transition(record.id, 'checking'); await store.beginDispatch(record.id); await store.close()
  let connects = 0
  const service = new RemoteExecService(createContext(), { operations: new OperationStore('conversation', { directory }), adapters: [{ kind: 'ssh', async connect() { connects++; return fakeSession() } }] })
  service.ensureState({ id: 'source', endpoint: 'ssh://fixture@127.0.0.1:22', adapter: 'ssh' })
  t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }) })
  await assert.rejects(service.cloneService('source', undefined, undefined, 'unknown-clone'), error => error.outcome === 'unknown' && /OPERATION_UNKNOWN/.test(error.message))
  assert.equal(connects, 0)
})

test('automatic tunnel port is recorded and a repeated request cannot reopen a stopped listener', async t => {
  const service = new RemoteExecService(createContext(), { adapters: [{ kind: 'ssh', async connect() { const session = fakeSession(); session.openForward = async () => new PassThrough(); return session } }] })
  t.after(() => service.dispose())
  const source = await service.createSsh({ host: '127.0.0.1', user: 'fixture', skipConfig: true })
  const spec = { localPort: 0, targetHost: 'internal.test', targetPort: 8080 }
  const rows = await service.startSshForward(source.id, spec, 'tunnel-once')
  assert.ok(rows[0].localPort > 0)
  assert.equal((await service.startSshForward(source.id, spec, 'tunnel-once'))[0].localPort, rows[0].localPort)
  await service.stopSshForward(source.id, rows[0].localPort)
  await assert.rejects(service.startSshForward(source.id, spec, 'tunnel-once'), /RESOURCE_GONE/)
})

test('should keep the record, tree node and offline state when a saved connection closes', async t => {
  const { service, store } = closeFixtures(t)
  const created = await service.createSsh({ host: '127.0.0.1', user: 'fixture', skipConfig: true })
  await service.closeService(created.id)
  // list() 同时是 roster 与页签的数据源：行仍在，状态退回离线。
  assert.deepEqual(service.list().map(row => row.id), [created.id])
  assert.equal(service.statusOf(created.id), 'offline')
  assert.ok(service.connectionOf(created.id), '关闭后保存记录仍在')
  assert.deepEqual(store.load().map(row => row.id), [created.id])
  assert.deepEqual(treeKeys(service), [`connection:${created.id}`])
})

test('should reopen the same record without adding a second entry when a closed connection opens again', async t => {
  const { service, store, connects } = closeFixtures(t)
  const created = await service.createSsh({ host: '127.0.0.1', user: 'fixture', skipConfig: true })
  assert.equal(connects(), 1)
  await service.closeService(created.id)
  await service.connect(created.id)
  assert.equal(connects(), 2, '再次打开只应重连一次')
  assert.deepEqual(service.list().map(row => row.id), [created.id], '复用同一条 id')
  assert.equal(service.statusOf(created.id), 'online')
  assert.deepEqual(store.load().map(row => row.id), [created.id])
  assert.deepEqual(treeKeys(service), [`connection:${created.id}`])
})

test('should delete the record and tree node when a failed creation is discarded', async t => {
  const { service, store } = closeFixtures(t)
  const created = await service.createSsh({ host: '127.0.0.1', user: 'fixture', skipConfig: true })
  await service.closeService(created.id, { discard: true })
  assert.deepEqual(service.list(), [])
  assert.equal(service.connectionOf(created.id), undefined)
  assert.deepEqual(store.load(), [])
  assert.deepEqual(treeKeys(service), [])
})

test('should delete records and offline leftovers but keep a running session when connections are removed', async t => {
  const { service, store } = closeFixtures(t)
  const running = await service.createSsh({ host: '127.0.0.1', user: 'fixture', skipConfig: true })
  const stale = await service.createSsh({ host: '127.0.0.2', user: 'fixture', skipConfig: true })
  await service.closeService(stale.id)
  await service.removeConnections([running.id, stale.id])
  assert.deepEqual(store.load(), [])
  assert.deepEqual(treeKeys(service), [])
  // 运行中的会话不受影响：记录删了，state 仍在线；离线残留则一并拆掉。
  assert.equal(service.connectionOf(running.id), undefined)
  assert.equal(service.statusOf(running.id), 'online')
  assert.deepEqual(service.list().map(row => row.id), [running.id])
})

test('should delete through the tree control operation without touching a running session', async t => {
  const { service, store } = closeFixtures(t)
  const running = await service.createSsh({ host: '127.0.0.1', user: 'fixture', skipConfig: true })
  const stale = await service.createSsh({ host: '127.0.0.2', user: 'fixture', skipConfig: true })
  await service.closeService(stale.id)
  const snapshot = await service.treeRequest('removeConnection', { ids: [stale.id] })
  assert.deepEqual(snapshot.tree.roots.map(node => node.serviceId), [running.id])
  assert.deepEqual(treeKeys(service), [`connection:${running.id}`])
  assert.deepEqual(store.load().map(row => row.id), [running.id])
  assert.equal(service.statusOf(running.id), 'online')
})
