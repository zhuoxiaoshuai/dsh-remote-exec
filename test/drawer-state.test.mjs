import test from 'node:test'
import assert from 'node:assert/strict'
import { createDrawerController, placeInFolder, takePendingFolder } from '../src/client/drawer-state.ts'

const snapshot = revision => ({ tree: { version: 1, revision, roots: [] }, writable: true })
/** 连接已在树里、但没有归属标记；用于验证移动仍然发生。 */
const plainTree = revision => ({ tree: { version: 1, revision, roots: [{ kind: 'connection', serviceId: 'svc' }] }, writable: true })
/** 连接在根、目标分组存在：正常走 move 的用例都用这棵树。 */
const treeWithFolder = (revision, folderId = 'folder-1') => ({
  tree: { version: 1, revision, roots: [{ kind: 'folder', id: folderId, name: '项目', children: [] }, { kind: 'connection', serviceId: 'svc' }] },
  writable: true,
})

test('takePendingFolder returns the target once and clears the ref', () => {
  const state = { current: 'folder-1' }
  assert.equal(takePendingFolder(state), 'folder-1')
  assert.equal(state.current, undefined)
  assert.equal(takePendingFolder(state), undefined)
})

test('placeInFolder skips all work when no folder was chosen', async () => {
  const calls = []
  await placeInFolder('svc', undefined, undefined, {
    read: async () => { calls.push('read'); return { snapshot: snapshot(0) } },
    move: async () => { calls.push('move'); return {} },
    notify: message => calls.push(message),
  })
  assert.deepEqual(calls, [])
})

test('placeInFolder retries revision conflicts and stops on success', async () => {
  const moves = []
  await placeInFolder('svc', 'folder-1', undefined, {
    read: async () => ({ snapshot: treeWithFolder(moves.length) }),
    move: async (id, folderId, revision) => {
      moves.push({ id, folderId, revision })
      return moves.length < 3 ? { error: 'TREE_REVISION_CONFLICT: 连接目录操作无效' } : {}
    },
    notify: () => assert.fail('success must not notify'),
  })
  assert.deepEqual(moves.map(call => call.revision), [0, 1, 2])
  assert.equal(moves.every(call => call.id === 'svc' && call.folderId === 'folder-1'), true)
})

test('placeInFolder reports exhaustion after three revision conflicts', async () => {
  const notices = []
  let moves = 0
  await placeInFolder('svc', 'folder-1', undefined, {
    read: async () => ({ snapshot: treeWithFolder(moves) }),
    move: async () => { moves++; return { error: 'TREE_REVISION_CONFLICT: 连接目录操作无效' } },
    notify: message => notices.push(message),
  })
  assert.equal(moves, 3)
  assert.deepEqual(notices, ['连接已创建，但目录正在被其他窗口修改，未能移入分组；可在终端列表中拖拽调整'])
})

test('placeInFolder reports a deleted target folder once and stops', async () => {
  const notices = []
  let moves = 0
  await placeInFolder('svc', 'folder-1', undefined, {
    read: async () => ({ snapshot: plainTree(0) }),
    move: async () => { moves++; return { error: 'TREE_PARENT_NOT_FOUND: 连接目录操作无效' } },
    notify: message => notices.push(message),
  })
  assert.equal(moves, 0, '目标分组已不存在时不必再发必败的移动')
  assert.deepEqual(notices, ['连接已创建，但目标分组已不存在，可在列表中拖拽调整'])
})

test('placeInFolder stops silently when the creation already landed in the clicked folder', async () => {
  let moves = 0
  await placeInFolder('svc', 'clicked', ['cl-1', 'ns-1'], {
    read: async () => ({ snapshot: { tree: { version: 1, revision: 3, roots: [{ kind: 'folder', id: 'clicked', name: '项目', children: [{ kind: 'connection', serviceId: 'svc' }] }] }, writable: true } }),
    move: async () => { moves++; return {} },
    notify: () => assert.fail('already placed must not notify'),
  })
  assert.equal(moves, 0, '创建时已落组，不应再发第二次移动')
})

test('placeInFolder waits when the connection has not reached the tree yet', async () => {
  const notices = []
  let moves = 0
  await placeInFolder('svc', 'clicked', ['cl-1', 'ns-1'], {
    read: async () => ({ snapshot: snapshot(0) }),
    move: async () => { moves++; return {} },
    notify: message => notices.push(message),
  })
  assert.equal(moves, 0, '同步未完成时移动必然失败，不应发起')
  assert.deepEqual(notices, ['分组同步尚未完成，已显示在根目录'])
})

test('placeInFolder does not promise sync when the tree is read-only', async () => {
  const notices = []
  let moves = 0
  await placeInFolder('svc', 'clicked', ['cl-1', 'ns-1'], {
    read: async () => ({ snapshot: { ...snapshot(0), writable: false } }),
    move: async () => { moves++; return {} },
    notify: message => notices.push(message),
  })
  assert.equal(moves, 0)
  assert.deepEqual(notices, ['连接已创建，但连接分组当前不可修改，请检查文件权限或等待连接恢复'])
})

test('placeInFolder surfaces read failures and other move errors', async () => {
  const readNotices = []
  await placeInFolder('svc', 'folder-1', undefined, {
    read: async () => ({ error: '与 DSH 的连接已断开，正在恢复' }),
    move: async () => assert.fail('must not move without a snapshot'),
    notify: message => readNotices.push(message),
  })
  assert.deepEqual(readNotices, ['连接已创建，但读取分组失败，请稍后重试'])

  const moveNotices = []
  await placeInFolder('svc', 'folder-1', undefined, {
    read: async () => ({ snapshot: treeWithFolder(0) }),
    move: async () => ({ error: 'TREE_READ_ONLY: 连接目录操作无效' }),
    notify: message => moveNotices.push(message),
  })
  assert.deepEqual(moveNotices, ['连接已创建，但移入分组失败：TREE_READ_ONLY: 连接目录操作无效'])
})

/** 记录浮层状态变更，便于断言「单一出口」确实收起了所有浮层。 */
const overlayHarness = () => {
  const calls = []
  const ui = { drawer: value => calls.push(['drawer', value]) }
  return { calls, ui }
}

test('drawer close is the single exit that clears the pending folder', () => {
  const state = { current: 'folder-1' }, { calls, ui } = overlayHarness()
  createDrawerController(state, ui).close()
  assert.equal(state.current, undefined)
  assert.deepEqual(calls, [['drawer', false]])
})

test('hiding overlays keeps the pending folder for the create flow', () => {
  const state = { current: 'folder-1' }, { ui } = overlayHarness()
  createDrawerController(state, ui).hideOverlays()
  assert.equal(state.current, 'folder-1')
})

test('toggling the drawer clears the pending folder in both directions', () => {
  const state = { current: 'folder-1' }, { ui } = overlayHarness()
  const controller = createDrawerController(state, ui)
  controller.toggle(true)
  assert.equal(state.current, undefined)
  state.current = 'folder-2'
  controller.toggle(false)
  assert.equal(state.current, undefined)
})

test('every close path clears the pending placement path while hideOverlays keeps it', () => {
  const state = { current: 'folder-1' }
  let path = ['cl-1', 'ns-1']
  const { ui } = overlayHarness()
  const controller = createDrawerController(state, ui, () => { path = undefined })
  controller.hideOverlays()
  assert.deepEqual(path, ['cl-1', 'ns-1'])
  state.current = 'folder-1'; path = ['cl-1', 'ns-1']
  controller.close()
  assert.equal(path, undefined)
  state.current = 'folder-1'; path = ['cl-1', 'ns-1']
  controller.toggle(true)
  assert.equal(path, undefined)
})

const autoTree = (folderPath, serviceId = 'svc') => ({
  tree: { version: 1, revision: 1, roots: [{
    kind: 'folder', id: 'cluster', name: '集群', group: { path: [folderPath[0]] },
    children: [{ kind: 'folder', id: 'ns', name: '命名空间', group: { path: folderPath }, children: [{ kind: 'connection', serviceId }] }],
  }, { kind: 'folder', id: 'clicked', name: '点击的分组', children: [] }] },
  writable: true,
})

test('placeInFolder moves a new connection into the clicked folder when the target was unchanged', async () => {
  const moves = []
  await placeInFolder('svc', 'clicked', ['cl-1', 'ns-1'], {
    read: async () => ({ snapshot: autoTree(['cl-1', 'ns-1']) }),
    move: async (id, folderId, revision) => { moves.push({ id, folderId, revision }); return {} },
    notify: () => assert.fail('unchanged target must not notify'),
  })
  assert.deepEqual(moves, [{ id: 'svc', folderId: 'clicked', revision: 1 }])
})

test('placeInFolder leaves the connection at its new automatic folder when the target changed', async () => {
  let moves = 0
  await placeInFolder('svc', 'clicked', ['cl-1', 'ns-1'], {
    read: async () => ({ snapshot: autoTree(['cl-2', 'ns-2']) }),
    move: async () => { moves++; return {} },
    notify: () => assert.fail('changed target must not notify'),
  })
  assert.equal(moves, 0, '新目标目录已由同步建好，不能再拉回点击位置')
})

test('placeInFolder still moves a connection that has no automatic placement', async () => {
  const moves = []
  await placeInFolder('svc', 'manual', ['cl-1', 'ns-1'], {
    read: async () => ({ snapshot: { tree: { version: 1, revision: 2, roots: [{ kind: 'folder', id: 'manual', name: '手工分组', children: [] }, { kind: 'connection', serviceId: 'svc' }] }, writable: true } }),
    move: async (id, folderId, revision) => { moves.push({ id, folderId, revision }); return {} },
    notify: () => assert.fail('plain connection must move silently'),
  })
  assert.deepEqual(moves, [{ id: 'svc', folderId: 'manual', revision: 2 }])
})

