import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectionStore } from '../src/connection-store.ts'
import { RemoteExecService } from '../src/service.ts'
import { createContext } from './helpers/context.mjs'

const saved = { id: 'one', name: 'one', type: 'ssh', host: 'host.test', port: 22, user: 'ops', passwordAuth: false }

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'connection-rename-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ConnectionStore('workspace', dir)
  store.save([saved])
  const ctx = createContext()
  const service = new RemoteExecService(ctx, { store })
  t.after(() => service.dispose())
  return { ctx, service, store, revision: () => service.treeSnapshot().tree.revision }
}

test('should rename the saved connection and roster name together when the name is unused', t => {
  const { ctx, service, store, revision } = fixture(t)
  service.treeRequest('renameConnection', { expectedRevision: revision(), id: 'one', name: '  生产 Kafka  ' })
  assert.equal(service.connectionOf('one').name, '生产 Kafka')
  assert.equal(service.list().find(row => row.id === 'one').name, '生产 Kafka')
  assert.equal(store.load()[0].name, '生产 Kafka')
  assert.equal(store.load()[0].baseName, '生产 Kafka')
  assert.ok(ctx.events.some(event => event.name === 'remote-exec/roster'))
})

test('should normalize NFC and accept 80 code points when renaming a connection', t => {
  const { service, revision } = fixture(t)
  service.treeRequest('renameConnection', { expectedRevision: revision(), id: 'one', name: 'e\u0301' })
  assert.equal(service.connectionOf('one').name, '\u00e9')
  const emoji = '😀'.repeat(80)
  service.treeRequest('renameConnection', { expectedRevision: revision(), id: 'one', name: emoji })
  assert.equal(service.connectionOf('one').name, emoji)
})

test('should apply consecutive renames at the same stale revision when two windows overwrite each other', t => {
  const { service, revision } = fixture(t)
  const stale = revision() - 1
  // 后写覆盖：即使两个窗口都拿着过期 revision，后一次改名也生效，且不推进树 revision。
  service.treeRequest('renameConnection', { expectedRevision: stale, id: 'one', name: '窗口 A' })
  assert.equal(service.connectionOf('one').name, '窗口 A')
  const afterFirst = revision()
  service.treeRequest('renameConnection', { expectedRevision: stale, id: 'one', name: '窗口 B' })
  assert.equal(service.connectionOf('one').name, '窗口 B')
  assert.equal(revision(), afterFirst, '改名不应改变树 revision')
})

test('should skip the roster broadcast when workspace.tree.get only reads the tree', t => {
  const { ctx, service } = fixture(t)
  const before = ctx.events.filter(event => event.name === 'remote-exec/roster').length
  const snapshot = service.treeRequest('get', {})
  assert.ok(snapshot?.tree, 'get 仍应返回树快照')
  assert.equal(ctx.events.filter(event => event.name === 'remote-exec/roster').length, before, 'get 不应触发 roster 广播')
})

test('should reject empty, overlong and unknown ids when renaming a connection', t => {
  const { service, revision } = fixture(t)
  assert.throws(() => service.treeRequest('renameConnection', { expectedRevision: revision(), id: 'one', name: '   ' }), /TREE_INVALID_NAME/)
  assert.throws(() => service.treeRequest('renameConnection', { expectedRevision: revision(), id: 'one', name: 'a'.repeat(81) }), /TREE_INVALID_NAME/)
  assert.throws(() => service.treeRequest('renameConnection', { expectedRevision: revision(), id: 'missing', name: 'x' }), /TREE_NODE_NOT_FOUND/)
  assert.equal(service.connectionOf('one').name, 'one')
})
