import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cardPlacement,
  dragActivated,
  gapLayout,
  hitRowAt,
  dropLabel,
  dropTargetFrom,
  dropZone,
  editDecision,
  confirmDrop,
  clampName,
  escapeTarget,
  menuTarget,
  normalizeName,
  operatorMatches,
  pickConnections,
  rowCanDisconnect,
  rowIndent,
  rowOpenResumes,
  shouldCommitOnBlur,
  treeErrorText,
} from '../src/client/connection-tree-model.ts'

test('should keep the drawer open when Escape only exits moving mode', () => {
  const base = { dragging: false, editing: false, moving: true, docked: false }
  assert.equal(escapeTarget(base), 'moving', '移动态按 Esc 只退出移动模式，不关闭抽屉')
  assert.equal(escapeTarget({ ...base, editing: true }), 'edit')
  assert.equal(escapeTarget({ ...base, dragging: true }), 'drag')
  assert.equal(escapeTarget({ ...base, moving: false }), 'drawer', '所有层级为空才关闭抽屉')
  assert.equal(escapeTarget({ ...base, moving: false, docked: true }), undefined, '展示态常驻左栏，不随 Esc 收起')
})

test('row indent grows by one uniform step per depth', () => {
  const step = rowIndent(1) - rowIndent(0)
  assert.ok(step > 0)
  assert.equal(rowIndent(2) - rowIndent(1), step)
  assert.equal(rowIndent(-1), rowIndent(0))
})

test('drop zone uses the middle 50% of folders and splits other rows at half', () => {
  assert.equal(dropZone(0, true), 'before')
  assert.equal(dropZone(0.24, true), 'before')
  assert.equal(dropZone(0.25, true), 'into')
  assert.equal(dropZone(0.5, true), 'into')
  assert.equal(dropZone(0.75, true), 'into')
  assert.equal(dropZone(0.76, true), 'after')
  assert.equal(dropZone(0.24, false), 'before')
  assert.equal(dropZone(0.5, false), 'after')
  assert.equal(dropZone(0.76, false), 'after')
})

test('drag starts only after the 4px threshold', () => {
  assert.equal(dragActivated(3, 0), false)
  assert.equal(dragActivated(2, 3), false)
  assert.equal(dragActivated(4, 0), true)
  assert.equal(dragActivated(3, 3), true)
})

test('tree errors map to readable text without the Error prefix', () => {
  assert.deepEqual(treeErrorText('Error: TREE_NAME_CONFLICT: 连接目录操作无效'), { text: '已有同名文件夹，请换一个名称', input: true })
  assert.deepEqual(treeErrorText('TREE_INVALID_NAME: bad'), { text: '名称不合法', input: true })
  assert.deepEqual(treeErrorText('TREE_PARENT_NOT_FOUND: gone'), { text: '目标文件夹已不存在', input: false })
  assert.deepEqual(treeErrorText('TREE_NODE_NOT_FOUND: gone'), { text: '连接或分组已不存在，请刷新后重试', input: false })
  assert.deepEqual(treeErrorText('Error: TREE_REVISION_CONFLICT: retry'), { text: '连接分组已被其他窗口修改，请重试', input: false })
  assert.deepEqual(treeErrorText('TREE_READ_ONLY: 连接分组不可用'), { text: '连接分组当前不可修改，请检查文件权限或等待连接恢复', input: false })
  // 未知错误码保留原始信息，但不带 Error: 前缀。
  assert.deepEqual(treeErrorText('Error: TREE_UNKNOWN_CODE: x'), { text: 'TREE_UNKNOWN_CODE: x', input: false })
  assert.deepEqual(treeErrorText('EACCES: denied'), { text: 'EACCES: denied', input: false })
})

test('drop labels match the resolved zone', () => {
  assert.equal(dropLabel('into', 'aaa'), '移入 aaa')
  assert.equal(dropLabel('before', 'aaa'), '放到 aaa 前')
  assert.equal(dropLabel('after', 'aaa'), '放到 aaa 后')
})

/** 构造命中元素替身，closest 只认带 data 属性的行/根投放区。 */
const anchor = (attrs, top = 100, height = 30) => {
  const element = {
    getAttribute: name => attrs[name] ?? null,
    hasAttribute: name => name in attrs,
    getBoundingClientRect: () => ({ top, height }),
    closest: () => element,
  }
  return element
}

test('drop target is resolved from pointer position, not the source row', () => {
  const folder = anchor({ 'data-tree-row': 'folder:a', 'data-parent': '' })
  assert.deepEqual(dropTargetFrom(folder, 102), { key: 'folder:a', zone: 'before' })
  assert.deepEqual(dropTargetFrom(folder, 115), { key: 'folder:a', zone: 'into' })
  assert.deepEqual(dropTargetFrom(folder, 129), { key: 'folder:a', zone: 'after' })
  const nested = anchor({ 'data-tree-row': 'connection:x', 'data-parent': 'a' })
  assert.equal(dropTargetFrom(nested, 114).zone, 'before')
  assert.equal(dropTargetFrom(nested, 116).zone, 'after')
  assert.equal(dropTargetFrom(anchor({ 'data-tree-root-drop': true }), 500).key, 'root')
})

test('release rechecks both the row and drop zone, and cancels outside targets', () => {
  const blank = { closest: () => null }
  assert.equal(dropTargetFrom(blank, 100), undefined)
  assert.equal(dropTargetFrom(null, 100), undefined)
  assert.equal(dropTargetFrom(anchor({ 'data-tree-row': '' }), 100), undefined)
  const target = { key: 'folder:a', zone: 'into' }
  const drop = { key: 'folder:a', zone: 'into' }
  assert.equal(confirmDrop(drop, target), drop, '行与分区都一致才返回原落点')
  assert.equal(confirmDrop({ ...drop, zone: 'before' }, target), undefined, '同一行落入不同分区必须取消')
  assert.equal(confirmDrop({ ...drop, zone: 'after' }, target), undefined)
  assert.equal(confirmDrop({ key: 'folder:b', zone: 'into' }, target), undefined)
  assert.equal(confirmDrop(drop, undefined), undefined)
  assert.equal(confirmDrop(undefined, target), undefined)
})

test('menu keyboard navigation skips disabled items and wraps', () => {
  const disabled = [false, true, false, false]
  assert.equal(menuTarget('ArrowDown', 0, disabled), 2)
  assert.equal(menuTarget('ArrowDown', 3, disabled), 0)
  assert.equal(menuTarget('ArrowUp', 2, disabled), 0)
  assert.equal(menuTarget('ArrowUp', -1, disabled), 3)
  assert.equal(menuTarget('Home', 2, disabled), 0)
  assert.equal(menuTarget('End', 0, disabled), 3)
  assert.equal(menuTarget('Enter', 0, disabled), undefined)
  assert.equal(menuTarget('ArrowDown', 0, [true, true]), undefined)
  assert.equal(menuTarget('ArrowDown', 0, []), undefined)
})

test('inline edit submits on Enter only when the name is usable', () => {
  const base = { value: '新建文件夹', composing: false, submitting: false, cancelled: false }
  assert.equal(editDecision({ ...base, key: 'Enter' }), 'submit')
  assert.equal(editDecision({ ...base, key: 'Enter', value: '   ' }), 'cancel')
  assert.equal(editDecision({ ...base, key: 'Enter', value: '' }), 'cancel')
  assert.equal(editDecision({ ...base, key: 'Enter', composing: true }), 'ignore')
  assert.equal(editDecision({ ...base, key: 'Escape' }), 'cancel')
  assert.equal(editDecision({ ...base, key: 'a' }), 'ignore')
  assert.equal(editDecision({ ...base, key: 'Enter', submitting: true }), 'ignore')
  assert.equal(editDecision({ ...base, key: 'Escape', cancelled: true }), 'ignore')
})

test('blur never resubmits after cancel or during submit', () => {
  assert.equal(shouldCommitOnBlur({ cancelled: true, submitting: false }), false)
  assert.equal(shouldCommitOnBlur({ cancelled: false, submitting: true }), false)
  assert.equal(shouldCommitOnBlur({ cancelled: false, submitting: false }), true)
})

test('should only offer row disconnect while the session exists', () => {
  assert.equal(rowCanDisconnect('online'), true)
  assert.equal(rowCanDisconnect('connecting'), true)
  for (const status of ['offline', 'error', undefined]) assert.equal(rowCanDisconnect(status), false, `${status} 不应提供断开`)
})

test('should resume a connection only when double-clicking a non-live row', () => {
  for (const status of ['offline', 'error', undefined]) assert.equal(rowOpenResumes(status), true, `${status} 双击应发起恢复`)
  assert.equal(rowOpenResumes('online'), false)
  assert.equal(rowOpenResumes('connecting'), false)
})

test('ctrl toggles one connection without dropping the rest', () => {
  const picked = pickConnections({ order: ['a', 'b', 'c'], selected: ['a', 'c'], anchor: 'c', target: 'b', range: false, additive: true })
  assert.deepEqual(picked, { selected: ['a', 'c', 'b'], anchor: 'b' })
  const removed = pickConnections({ order: ['a', 'b', 'c'], selected: ['a', 'c', 'b'], anchor: 'b', target: 'c', range: false, additive: true })
  assert.deepEqual(removed, { selected: ['a', 'b'], anchor: 'c' })
})

test('shift selects the visible range from the anchor in either direction', () => {
  const down = pickConnections({ order: ['a', 'b', 'c', 'd'], selected: ['a'], anchor: 'a', target: 'c', range: true, additive: false })
  assert.deepEqual(down, { selected: ['a', 'b', 'c'], anchor: 'a' }, '范围替换旧勾选并包含两端')
  const up = pickConnections({ order: ['a', 'b', 'c', 'd'], selected: ['d'], anchor: 'd', target: 'b', range: true, additive: false })
  assert.deepEqual(up, { selected: ['b', 'c', 'd'], anchor: 'd' }, '向上连选同样包含锚点与目标')
  const additive = pickConnections({ order: ['a', 'b', 'c', 'd'], selected: ['x', 'c'], anchor: 'b', target: 'd', range: true, additive: true })
  assert.deepEqual(additive, { selected: ['x', 'b', 'c', 'd'], anchor: 'b' }, 'Ctrl+Shift 并入已有勾选且不重复')
})

test('shift without a visible anchor falls back to toggling the target', () => {
  const picked = pickConnections({ order: ['a', 'b'], selected: ['a'], anchor: 'gone', target: 'b', range: true, additive: false })
  assert.deepEqual(picked, { selected: ['a', 'b'], anchor: 'b' })
})

test('targets outside the selectable order never enter the selection', () => {
  const picked = pickConnections({ order: ['a'], selected: ['a'], anchor: 'a', target: 'folder:1', range: false, additive: true })
  assert.deepEqual(picked, { selected: ['a'], anchor: 'a' })
})

test('should treat every non-human mode as AI when filtering by operator', () => {
  assert.equal(operatorMatches('human', 'all'), true)
  assert.equal(operatorMatches('human', 'human'), true)
  assert.equal(operatorMatches('human', 'ai'), false)
  for (const mode of ['agent', 'idle', undefined]) {
    assert.equal(operatorMatches(mode, 'ai'), true, `${mode} 应归入 AI`)
    assert.equal(operatorMatches(mode, 'human'), false, `${mode} 不应归入人工`)
    assert.equal(operatorMatches(mode, 'all'), true)
  }
})

test('folder names are normalized to NFC and limited to 80 code points', () => {
  assert.equal(normalizeName('  项目  '), '项目')
  assert.equal(normalizeName('e\u0301'), '\u00e9')
  assert.deepEqual(clampName('a'.repeat(80)), { name: 'a'.repeat(80), truncated: false })
  assert.deepEqual(clampName('a'.repeat(81)), { name: 'a'.repeat(80), truncated: true })
  assert.deepEqual(clampName('😀'.repeat(81)), { name: '😀'.repeat(80), truncated: true })
  // NFC 先于截断：80 个组合形式的 é 归一化后仍是 80 个码点，不应误判超长。
  assert.deepEqual(clampName('e\u0301'.repeat(80)), { name: '\u00e9'.repeat(80), truncated: false })
})

test('should shift every row after the gap by the gap height when the gap is inserted', () => {
  const heights = [30, 38, 38]
  const base = gapLayout(heights, -1, 0)
  assert.deepEqual(base.ys, [0, 31, 70])
  assert.equal(base.total, 109)

  const layout = gapLayout(heights, 1, 38)
  assert.deepEqual(layout.ys, [0, 70, 109])
  assert.equal(layout.gapY, 31)
  assert.equal(layout.total, 148)

  const tail = gapLayout([30], 1, 38)
  assert.deepEqual(tail.ys, [0])
  assert.equal(tail.gapY, 31)
  assert.equal(tail.total, 70)
})

test('should hit the nearest cached row when the pointer sits on the row gap', () => {
  const rows = [
    { key: 'folder:a', top: 0, height: 30, folder: true },
    { key: 'connection:b', top: 31, height: 38, folder: false },
  ]
  assert.equal(hitRowAt(rows, 0)?.key, 'folder:a')
  assert.equal(hitRowAt(rows, 29)?.key, 'folder:a')
  assert.equal(hitRowAt(rows, 30)?.key, 'folder:a')
  assert.equal(hitRowAt(rows, 31)?.key, 'connection:b')
  assert.equal(hitRowAt(rows, 68)?.key, 'connection:b')
  assert.equal(hitRowAt(rows, 70), undefined)
})

test('should keep the drag card inside the panel and above the pointer when placing it', () => {
  // 卡片尺寸 200×46 → 176×34（拖拽视觉压扁），左边取 x-14 与面板右界的较小值。
  const wide = cardPlacement({ x: 150, y: 200 }, { left: 100, width: 240 })
  assert.deepEqual(wide, { left: 136, top: 160 })
  // 面板比卡片还窄时退到最小左边距，不出现负值。
  const narrow = cardPlacement({ x: 20, y: 200 }, { left: 0, width: 120 })
  assert.deepEqual(narrow, { left: 8, top: 160 })
})
