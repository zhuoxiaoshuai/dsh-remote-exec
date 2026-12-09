import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectionStore } from '../src/connection-store.ts'
import { RemoteExecService } from '../src/service.ts'
import { fakeSession } from './helpers/session.mjs'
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

/** 树里的连接 id（按显示顺序展开文件夹）。 */
function treeConnectionIds(snapshot) {
  const out = []
  const walk = nodes => { for (const node of nodes) node.kind === 'folder' ? walk(node.children) : out.push(node.serviceId) }
  walk(snapshot.tree.roots)
  return out
}

function savedService(t, connects) {
  const directory = mkdtempSync(join(tmpdir(), 'close-keeps-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const service = new RemoteExecService({ emit() {} }, {
    store: new ConnectionStore('conversation', directory),
    adapters: [{ kind: 'ssh', async connect() { connects.count++; return fakeSession() } }],
  })
  t.after(() => service.dispose())
  return service
}

test('should keep a saved connection offline in the tree when it is closed', async t => {
  const connects = { count: 0 }
  const service = savedService(t, connects)
  const created = await service.createSsh({ host: 'host.test', user: 'ops' })
  await service.closeService(created.id)
  // 页签（roster 行）、树节点、保存记录都还在，状态回到离线。
  const rows = service.list().filter(row => row.id === created.id)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].status, 'offline')
  assert.deepEqual(treeConnectionIds(service.treeSnapshot()), [created.id])
  // 再次打开复用同一条 state 重连，不新增重复条目。
  const before = connects.count
  await service.connect(created.id)
  assert.equal(connects.count, before + 1)
  assert.equal(service.list().filter(row => row.id === created.id).length, 1)
  assert.deepEqual(treeConnectionIds(service.treeSnapshot()), [created.id])
})

test('should delete the record and offline state when a closed connection is removed', async t => {
  const connects = { count: 0 }
  const service = savedService(t, connects)
  const closed = await service.createSsh({ host: 'closed.test', user: 'ops' })
  const running = await service.createSsh({ host: 'running.test', user: 'ops' })
  await service.closeService(closed.id)
  await service.connect(running.id)
  await service.removeConnections([closed.id])
  // 离线残留页签随记录一起清掉，树节点消失。
  assert.equal(service.list().some(row => row.id === closed.id), false)
  assert.deepEqual(treeConnectionIds(service.treeSnapshot()), [running.id])
  // 运行中的终端不受影响：state 与页签都保留，只丢保存记录和树节点。
  await service.removeConnections([running.id])
  assert.equal(service.statusOf(running.id), 'online')
  assert.equal(service.list().some(row => row.id === running.id), true)
  assert.deepEqual(treeConnectionIds(service.treeSnapshot()), [])
})

test('should ignore unknown ids but reject empty and oversized removal batches', async t => {
  const connects = { count: 0 }
  const service = savedService(t, connects)
  const created = await service.createSsh({ host: 'host.test', user: 'ops' })
  await service.removeConnections(['missing'])
  assert.deepEqual(treeConnectionIds(service.treeSnapshot()), [created.id])
  await assert.rejects(service.removeConnections([]), /请选择要删除的连接/)
  await assert.rejects(service.removeConnections(Array.from({ length: 65 }, (_, index) => `id-${index}`)), /一次最多删除 64 个连接/)
})

test('should rebuild a closed connection as one offline row after a restart', async t => {
  let connects = 0
  const directory = mkdtempSync(join(tmpdir(), 'close-restart-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const options = () => ({
    store: new ConnectionStore('conversation', directory),
    adapters: [{ kind: 'ssh', async connect() { connects++; return fakeSession() } }],
  })
  const first = new RemoteExecService({ emit() {} }, options())
  const created = await first.createSsh({ host: 'host.test', user: 'ops' })
  await first.closeService(created.id)
  await first.dispose()
  connects = 0
  const restarted = new RemoteExecService({ emit() {} }, options())
  t.after(() => restarted.dispose())
  const rows = restarted.list().filter(row => row.id === created.id)
  // 记录驱动重建：只有一条、离线、没有幽灵或重复。
  assert.equal(rows.length, 1)
  assert.equal(rows[0].status, 'offline')
  assert.equal(connects, 0)
  assert.deepEqual(treeConnectionIds(restarted.treeSnapshot()), [created.id])
  await restarted.connect(created.id)
  assert.equal(connects, 1)
  assert.equal(restarted.list().filter(row => row.id === created.id).length, 1)
})
