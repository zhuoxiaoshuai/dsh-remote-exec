import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  CONNECTION_ROW_HEIGHT,
  DRAG_CARD_HEIGHT,
  DRAG_CARD_WIDTH,
  DRAG_THRESHOLD,
  GAP_INDICATOR_HEIGHT,
  ROW_GAP,
  ROW_HEIGHT,
  RowDragHold,
  gapLayout,
  dragHitRows,
  hitRowAt,
} from '../src/client/connection-tree-model.ts'
import { ConnectionTreeRow, InlineFolderEditRow } from '../src/client/connection-tree-row.ts'

/** 每个用例独立的会话与拿起计数。 */
function createHold() {
  const state = { begins: 0 }
  const hold = new RowDragHold(() => { state.begins++ })
  return { hold, state }
}

test('should keep the drag constants stable', () => {
  // 这些取值是交互契约的一部分，改坏阈值、行高或槽高时必须让用例变红。
  assert.equal(DRAG_THRESHOLD, 4)
  assert.equal(ROW_HEIGHT, 30)
  assert.equal(CONNECTION_ROW_HEIGHT, 38)
  assert.equal(GAP_INDICATOR_HEIGHT, 10, '落位槽压扁为固定 10px')
  assert.ok(GAP_INDICATOR_HEIGHT + ROW_GAP < CONNECTION_ROW_HEIGHT, '槽高加行距必须小于一行，避免遮挡下方分组')
  assert.equal(DRAG_CARD_WIDTH, 176, '卡片宽度压到 176')
  assert.equal(DRAG_CARD_HEIGHT, 34, '卡片高度压到 34，仍需容下 12px 名称与角标')
})

test('should lift as soon as the pointer moves 4px after the press', () => {
  // 真机回归：按下后立即拖动（几十毫秒内位移数十像素）必须拿起。
  // 这里不引入任何计时器；一旦要求原地长按，本用例会在 hold.active 处变红。
  const { hold, state } = createHold()
  hold.press(100, 100)

  assert.equal(hold.active, false, '仅按下不得进入拖拽，否则单击语义丢失')
  assert.equal(hold.move(100, 140), true, '按下后立即位移 40px 必须拿起')
  assert.equal(state.begins, 1, '拿起回调必须触发一次')
  assert.equal(hold.active, true)
})

test('should keep the press armed inside the 4px tolerance', () => {
  const { hold, state } = createHold()
  hold.press(100, 100)

  assert.equal(hold.move(102.4, 100), false, '位移未达阈值时仍按点击处理')
  assert.equal(hold.active, false)
  assert.equal(state.begins, 0)

  assert.equal(hold.move(104, 100), true, '达到阈值后立即拿起')
  assert.equal(state.begins, 1)
})

test('should lift only once while the pointer keeps moving', () => {
  const { hold, state } = createHold()
  hold.press(0, 0)

  assert.equal(hold.move(0, 5), true)
  for (const point of [[10, 10], [40, 90], [200, 300]]) {
    assert.equal(hold.move(...point), true, '拖拽期间的后续移动仍属于本次会话')
  }
  assert.equal(state.begins, 1, 'onBegin 只允许触发一次')
})

test('should not lift after any end path until the next press', () => {
  for (const path of ['pointerup', 'escape', 'pointercancel']) {
    const { hold, state } = createHold()
    hold.press(50, 50)
    assert.equal(hold.move(50, 54), true, `${path}：先确认已拿起`)

    hold.cancel()
    assert.equal(hold.active, false, `${path}：结束时必须退出拖拽态`)
    assert.equal(hold.move(90, 90), false, `${path}：结束后移动不应继续拖拽`)
    assert.equal(state.begins, 1, `${path}：结束后不得再次触发拿起`)

    hold.press(10, 10)
    assert.equal(hold.move(10, 16), true, `${path}：下一次按下必须重新可用`)
    assert.equal(state.begins, 2)
  }
})

test('should re-arm from the new origin when a press starts during a drag', () => {
  const { hold, state } = createHold()
  hold.press(0, 0)
  hold.move(0, 5)

  hold.press(100, 100)
  assert.equal(hold.active, false, '新按下必须先退出旧的拖拽态')
  assert.equal(hold.move(102.8, 100), false, '按新原点判定，2.8px 未达阈值')
  assert.equal(hold.move(104, 100), true, '距新原点满 4px 后拿起')
  assert.equal(state.begins, 2)
})

test('should keep click semantics when the press ends without moving', () => {
  const { hold, state } = createHold()
  hold.press(100, 100)
  hold.cancel()
  assert.equal(state.begins, 0, '没有位移的按下不得拿起')
  assert.equal(hold.active, false)
})

/** 行高取自行内联样式，用于把行位移常量与真实渲染行高绑在一起。 */
const rowHeightOf = html => Number(html.match(/(?:^|[;"])height:(\d+)px/)?.[1])

const renderRow = overrides => renderToStaticMarkup(React.createElement(ConnectionTreeRow, {
  rowKey: 'connection:c1',
  parentKey: '',
  depth: 0,
  folder: false,
  name: 'c1',
  fullPath: 'c1',
  known: true,
  canDrag: true,
  dropKey: '',
  onActivate() {},
  onCheck() {},
  onPointerDown() {},
  ...overrides,
}))

test('should keep the insertion indicator flat regardless of dragged row heights', () => {
  const folderHeight = rowHeightOf(renderRow({ folder: true, rowKey: 'folder:a', name: 'a' }))
  const connectionHeight = rowHeightOf(renderRow({ row: { id: 'c1', name: 'c1', status: 'online', type: 'ssh' } }))
  assert.equal(folderHeight, ROW_HEIGHT, '文件夹行渲染高度必须等于拖拽常量')
  assert.equal(connectionHeight, CONNECTION_ROW_HEIGHT, '连接行渲染高度必须等于拖拽常量')
  assert.equal(rowHeightOf(renderToStaticMarkup(React.createElement(InlineFolderEditRow, { depth: 0, value: 'a', busy: false, onChange() {}, onCommit() {}, onCancel() {} }))), ROW_HEIGHT)

  // 行高只用于行位移；槽高固定，多选 4 条与单条得到的是同一条扁槽。
  const heights = [CONNECTION_ROW_HEIGHT, CONNECTION_ROW_HEIGHT, CONNECTION_ROW_HEIGHT]
  const layout = gapLayout(heights, 1, GAP_INDICATOR_HEIGHT)
  assert.equal(layout.gapY, CONNECTION_ROW_HEIGHT + ROW_GAP, '槽顶紧贴上一行')
  assert.equal(layout.ys[1], layout.gapY + GAP_INDICATOR_HEIGHT + ROW_GAP, '下方行只让位一条扁槽')
  assert.equal(layout.ys[2], layout.ys[1] + CONNECTION_ROW_HEIGHT + ROW_GAP, '后续行按正常行高紧随其后')
  assert.equal(layout.total, heights.reduce((sum, height) => sum + height, 0) + heights.length * ROW_GAP + GAP_INDICATOR_HEIGHT + ROW_GAP, '总高只多出一条扁槽')
})

test('should leave no gap and keep every row when the drag is inactive', () => {
  const heights = [ROW_HEIGHT, CONNECTION_ROW_HEIGHT, CONNECTION_ROW_HEIGHT]
  const baseline = gapLayout(heights, -1, 0)
  const inactive = gapLayout(heights, 1, 0)

  assert.deepEqual(inactive, baseline, '未拖拽时即使带插入下标也不得撑开空隙')
  assert.equal(inactive.ys.length, heights.length, '所有行都必须保留在原位')
})

test('drag hit snapshots include rows inserted by hover expansion', () => {
  const collapsed = [
    { key: 'folder:a', kind: 'folder' },
    { key: 'connection:target', kind: 'connection' },
  ]
  const expanded = [
    collapsed[0],
    { key: 'connection:child', kind: 'connection' },
    collapsed[1],
  ]
  const before = dragHitRows(collapsed, new Set(['connection:dragged']))
  const after = dragHitRows(expanded, new Set(['connection:dragged']))
  assert.equal(hitRowAt(before, 31)?.key, 'connection:target')
  assert.equal(hitRowAt(after, 31)?.key, 'connection:child')
  assert.equal(hitRowAt(after, 70)?.key, 'connection:target')
  assert.equal(after.find(row => row.key === 'root').top, before.find(row => row.key === 'root').top + CONNECTION_ROW_HEIGHT + ROW_GAP)
})
