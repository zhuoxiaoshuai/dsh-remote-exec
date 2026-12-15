import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectionTreeStore } from '../src/workspace/connection-tree-store.ts'
import { connectionOrder } from '../src/workspace/connection-tree.ts'
import { RemoteExecService } from '../src/service.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'placement-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, path: join(dir, 'tree.json'), store: new ConnectionTreeStore(join(dir, 'tree.json')) }
}

function withFolder(store, name = '项目') {
  store.reconcile([])
  return store.mutate('createFolder', { expectedRevision: store.snapshot().tree.revision, parentId: null, name }).tree.roots[0]
}

test('a connection registered for a folder enters the tree there on the first reconcile', t => {
  const { store } = fixture(t)
  const folder = withFolder(store)
  const before = store.snapshot().tree.revision
  store.placeOnInsert('a', folder.id)
  store.reconcile(['a'])
  const tree = store.snapshot().tree
  // 只写一次：根目录从未出现这条连接，revision 只前进一格。
  assert.equal(tree.revision, before + 1)
  assert.deepEqual(connectionOrder(tree.roots), ['a'])
  assert.deepEqual(tree.roots.map(node => node.kind), ['folder'])
  assert.deepEqual(connectionOrder(tree.roots[0].children), ['a'])
})

test('a missing target folder falls back to the root without throwing', t => {
  const { store } = fixture(t)
  withFolder(store)
  store.placeOnInsert('b', 'folder-that-is-gone')
  store.reconcile(['b'])
  assert.deepEqual(connectionOrder(store.snapshot().tree.roots), ['b'])
})

test('placement never re-moves a connection that is already in the tree', t => {
  const { store } = fixture(t)
  withFolder(store)
  store.reconcile(['a'])
  const roots = store.snapshot().tree.roots
  store.placeOnInsert('a', 'whatever')
  store.reconcile(['a'])
  assert.deepEqual(store.snapshot().tree.roots, roots)
})

test('creating an ssh connection with parentId lands it in the folder in one write', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'placement-svc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const treePath = join(dir, 'connection-tree.json')
  const seeding = new ConnectionTreeStore(treePath)
  const folder = withFolder(seeding, '生产')
  const store = { path: join(dir, 'connections.json'), load: () => [], save: () => {} }
  const service = new RemoteExecService(createContext(), { store, adapters: [{ kind: 'ssh', async connect() { return fakeSession() } }] })
  t.after(() => service.dispose())
  const created = await service.createSsh({ host: 'fixture.test' }, undefined, false, undefined, undefined, undefined, folder.id)
  const snapshot = service.treeSnapshot()
  assert.ok(snapshot)
  assert.deepEqual(connectionOrder(snapshot.tree.roots), [created.id])
  const located = snapshot.tree.roots[0]
  assert.equal(located.kind, 'folder')
  assert.equal(located.id, folder.id)
  // 磁盘上也是同一结果：重开一份 store 读到的树里连接已在文件夹内。
  const reloaded = new ConnectionTreeStore(treePath)
  reloaded.reconcile([created.id])
  assert.deepEqual(connectionOrder(reloaded.snapshot().tree.roots), [created.id])
  assert.deepEqual(reloaded.snapshot().tree.roots.map(node => node.kind), ['folder'])
})

test('a connection still being created never reaches the browser roster before it is in the tree', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'placement-roster-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const seeding = new ConnectionTreeStore(join(dir, 'connection-tree.json'))
  const folder = withFolder(seeding, '生产')
  const store = { path: join(dir, 'connections.json'), load: () => [], save: () => {} }
  let release
  const gate = new Promise(resolve => { release = resolve })
  const ctx = createContext()
  const frames = []
  ctx.on('remote-exec/roster', () => {
    // 广播用的就是这一份名册：任何一帧里出现的连接都必须已经在树里。
    frames.push({
      roster: service.list().map(row => row.id),
      tree: connectionOrder(service.treeSnapshot().tree.roots),
    })
  })
  const service = new RemoteExecService(ctx, { store, adapters: [{ kind: 'ssh', async connect() { await gate; return fakeSession() } }] })
  t.after(() => service.dispose())
  const creating = service.createSsh({ host: 'slow.test' }, undefined, false, undefined, undefined, undefined, folder.id)
  // 让创建流程推进到 connect 那段窗口（此时状态与记录都已登记）。
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.deepEqual(service.list(), [], '创建中：名册与树都还没有它')
  assert.deepEqual(connectionOrder(service.treeSnapshot().tree.roots), [], '创建中：树里还没有它')
  release()
  const created = await creating
  assert.deepEqual(service.list().map(row => row.id), [created.id])
  assert.deepEqual(connectionOrder(service.treeSnapshot().tree.roots), [created.id])
  // 曾经出现的每一帧里，名册都没有「树里还没有」的连接。
  assert.ok(frames.length > 0)
  for (const frame of frames) assert.deepEqual(frame.roster.filter(id => !frame.tree.includes(id)), [], '每一帧名册都与树一致')
  // 一次到位：提交后这条连接直接出现在目标文件夹，根目录从未出现它。
  const roots = service.treeSnapshot().tree.roots
  assert.deepEqual(roots.map(node => node.kind), ['folder'])
  assert.deepEqual(connectionOrder(roots[0].children), [created.id])
})