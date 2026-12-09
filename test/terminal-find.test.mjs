import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { FindBar, createFindKeyDown, terminalShortcutAllowed, toHalfWidth, updateFindOptions } from '../src/client/terminal-find.ts'

test('should convert fullwidth ASCII and space to halfwidth when ignore-width search is on', () => {
  assert.equal(toHalfWidth('Ｒｅｄｉｓ ８０８０'), 'Redis 8080')
  assert.equal(toHalfWidth('Ａ　Ｂ'), 'A B')
})

test('should keep CJK characters unchanged when converting width', () => {
  assert.equal(toHalfWidth('数据库'), '数据库')
  assert.equal(toHalfWidth('容器 Redis ＄'), '容器 Redis $')
})

test('should return empty string when query is empty', () => {
  assert.equal(toHalfWidth(''), '')
})

test('should trigger next on Enter and prev on Shift+Enter in find bar', () => {
  const calls = []
  const handler = createFindKeyDown({ onNext: () => calls.push('next'), onPrev: () => calls.push('prev'), onClose: () => calls.push('close') })
  const make = (key, shiftKey = false) => ({ key, shiftKey, preventDefault() {}, stopPropagation() {} })
  handler(make('Enter'))
  handler(make('Enter', true))
  assert.deepEqual(calls, ['next', 'prev'])
})

test('should close on Escape and ignore other keys in find bar', () => {
  const calls = []
  const handler = createFindKeyDown({ onNext: () => calls.push('next'), onPrev: () => calls.push('prev'), onClose: () => calls.push('close') })
  const make = key => ({ key, shiftKey: false, preventDefault() {}, stopPropagation() {} })
  handler(make('Escape'))
  handler(make('a'))
  handler(make('ArrowDown'))
  assert.deepEqual(calls, ['close'])
})

test('should render find bar with navigation, options and close controls', () => {
  const html = renderToStaticMarkup(React.createElement(FindBar, {
    query: 'redis', result: { index: 3, count: 12 }, caseSensitive: false, ignoreWidth: true, wrapHint: false,
    onQuery() {}, onCaseSensitive() {}, onIgnoreWidth() {}, onNext() {}, onPrev() {}, onClose() {},
  }))
  for (const text of ['终端查找', '查找上一个', '查找下一个', '区分大小写', '忽略全半角', '关闭查找', '3/12']) assert.ok(html.includes(text), text)
})

test('should show no-match feedback when result is missing for a non-empty query', () => {
  const html = renderToStaticMarkup(React.createElement(FindBar, {
    query: 'absent', result: undefined, caseSensitive: false, ignoreWidth: true, wrapHint: false,
    onQuery() {}, onCaseSensitive() {}, onIgnoreWidth() {}, onNext() {}, onPrev() {}, onClose() {},
  }))
  assert.match(html, /未找到匹配项/)
  assert.doesNotMatch(html, /\d+\/\d+/)
})

test('should show wrap hint when search reaches the end and restarts', () => {
  const html = renderToStaticMarkup(React.createElement(FindBar, {
    query: 'redis', result: { index: 1, count: 12 }, caseSensitive: false, ignoreWidth: true, wrapHint: true,
    onQuery() {}, onCaseSensitive() {}, onIgnoreWidth() {}, onNext() {}, onPrev() {}, onClose() {},
  }))
  assert.match(html, /已到达末尾，从头开始/)
})

test('find option changes compose before the next search reads them', () => {
  const original = { caseSensitive: false, ignoreWidth: true }
  const sensitive = updateFindOptions(original, { caseSensitive: true })
  const exactWidth = updateFindOptions(sensitive, { ignoreWidth: false })
  assert.deepEqual(original, { caseSensitive: false, ignoreWidth: true })
  assert.deepEqual(sensitive, { caseSensitive: true, ignoreWidth: true })
  assert.deepEqual(exactWidth, { caseSensitive: true, ignoreWidth: false })
})

test('terminal shortcuts ignore editing surfaces and overlays but allow the xterm helper textarea', () => {
  const element = (kind, className = '') => ({
    classList: { contains: value => value === className },
    closest(selector) {
      if (kind === 'field' && selector.includes('input')) return this
      if (kind === 'editing' && selector.includes('contenteditable')) return this
      if (kind === 'overlay' && selector.includes('re-dialog-overlay')) return this
      if (kind === 'menu' && selector.includes('role="menu"')) return this
      return null
    },
  })
  assert.equal(terminalShortcutAllowed(element('field', 'xterm-helper-textarea')), true)
  assert.equal(terminalShortcutAllowed(element('field')), false)
  assert.equal(terminalShortcutAllowed(element('editing')), false)
  assert.equal(terminalShortcutAllowed(element('overlay')), false)
  assert.equal(terminalShortcutAllowed(element('menu')), false)
  assert.equal(terminalShortcutAllowed(element('plain'), { newMenu: true }), false)
  assert.equal(terminalShortcutAllowed(element('plain'), { editing: true }), false)
  assert.equal(terminalShortcutAllowed(element('plain')), true)
})

test('should show empty status without any query', () => {
  const html = renderToStaticMarkup(React.createElement(FindBar, {
    query: '', result: undefined, caseSensitive: false, ignoreWidth: true, wrapHint: false,
    onQuery() {}, onCaseSensitive() {}, onIgnoreWidth() {}, onNext() {}, onPrev() {}, onClose() {},
  }))
  assert.doesNotMatch(html, /未找到匹配项/)
  assert.doesNotMatch(html, /已到达末尾/)
})
