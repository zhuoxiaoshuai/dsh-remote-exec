import test from 'node:test'
import assert from 'node:assert/strict'
import { beginBodyDrag } from '../src/client/body-drag.ts'

// body-drag 只碰 document.body.style，用最小假 document 就够，不需要 jsdom。
const fakeDocument = () => {
  const style = { cursor: '', userSelect: '' }
  globalThis.document = { body: { style } }
  return style
}

test('拖拽结束恢复 body 原始内联样式', () => {
  const style = fakeDocument()
  style.cursor = 'pointer'
  const drag = beginBodyDrag('col-resize')
  assert.equal(style.cursor, 'col-resize')
  assert.equal(style.userSelect, 'none')
  drag.release()
  assert.equal(style.cursor, 'pointer')
  assert.equal(style.userSelect, '')
})

test('引用计数：最后一个句柄释放才恢复', () => {
  const style = fakeDocument()
  const first = beginBodyDrag('col-resize')
  const second = beginBodyDrag('col-resize')
  first.release()
  assert.equal(style.cursor, 'col-resize')
  second.release()
  assert.equal(style.cursor, '')
})

test('重复 release 幂等，不会把计数减成负数', () => {
  const style = fakeDocument()
  const drag = beginBodyDrag('col-resize')
  drag.release()
  drag.release()
  assert.equal(style.cursor, '')
  const next = beginBodyDrag('col-resize')
  next.release()
  assert.equal(style.cursor, '')
})

test('组件先卸载、指针后抬起（释放顺序相反）也能恢复', () => {
  const style = fakeDocument()
  const first = beginBodyDrag('col-resize')
  const second = beginBodyDrag('col-resize')
  second.release()
  first.release()
  assert.equal(style.cursor, '')
  assert.equal(style.userSelect, '')
})