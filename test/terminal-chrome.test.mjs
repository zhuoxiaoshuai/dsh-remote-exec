import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { nextActive, nextVisibleTerminal, cycleTerminalId, terminalSwitchDelta, TerminalPaneChrome, CloseTerminalDialog, serviceTooltip, controlActionLabel } from '../src/client/terminal-chrome.ts'

const rows = ids => ids.map(id => ({ id }))
test('closing tabs retains selection or selects right then left, including empty roster', () => {
  assert.equal(nextActive(rows(['a','b','c']), rows(['a','c']), 'a'), 'a')
  assert.equal(nextActive(rows(['a','b','c']), rows(['a','c']), 'b'), 'c')
  assert.equal(nextActive(rows(['a','b','c']), rows(['a','b']), 'c'), 'b')
  assert.equal(nextActive(rows(['a']), [], 'a'), undefined)
})
test('keyboard cycling wraps the roster and only replaces the focused split pane', () => {
  assert.equal(cycleTerminalId(['a','b','c'], 'b', 1), 'c')
  assert.equal(cycleTerminalId(['a','b','c'], 'c', 1), 'a')
  assert.equal(cycleTerminalId(['a','b','c'], 'a', -1), 'c')
  assert.equal(cycleTerminalId(['only'], 'only', 1), 'only')
  assert.deepEqual(nextVisibleTerminal({ ids: ['a','b','c'], current: 'a', active: 'a', delta: 1 }), { focus: 'b', active: 'b' })
  assert.deepEqual(nextVisibleTerminal({ ids: ['a','b','c'], current: 'a', active: 'a', secondary: 'b', delta: 1 }), { focus: 'b' })
  assert.deepEqual(nextVisibleTerminal({ ids: ['a','b','c'], current: 'b', active: 'a', secondary: 'b', delta: 1 }), { focus: 'c', split: 'c' })
  assert.equal(terminalSwitchDelta({ ctrlKey: false, altKey: true, shiftKey: false, code: 'Backquote' }), 1)
  assert.equal(terminalSwitchDelta({ ctrlKey: false, altKey: true, shiftKey: true, code: 'Backquote' }), -1)
  assert.equal(terminalSwitchDelta({ ctrlKey: true, altKey: false, shiftKey: false, code: 'Tab' }), undefined)
  assert.equal(terminalSwitchDelta({ ctrlKey: false, altKey: true, shiftKey: false, code: 'Tab' }), undefined)
  assert.equal(terminalSwitchDelta({ ctrlKey: true, altKey: true, shiftKey: false, code: 'Backquote' }), undefined)
})
test('pane chrome offers takeover when input is allowed and hand-back in human mode', () => {
  const props = {
    service: { id: 'a', name: 'Redis', type: 'ssh', host: 'host.test', user: 'ops', port: 22 },
    focused: true, status: 'online', mode: 'agent', connected: true, terminalInput: true,
    split: false, traces: [], pendingTakeover: false, onFocus() {}, onOpenList() {}, onControl() {}, onCopy() {},
  }
  const html = renderToStaticMarkup(React.createElement(TerminalPaneChrome, props))
  assert.match(html, /接管终端/)
  assert.match(html, /复制信息/)
  assert.doesNotMatch(html, /交还 AI/)
  assert.equal(controlActionLabel('agent', true), '处理中…')
  assert.match(serviceTooltip(props.service), /ops@host\.test:22/)
  const human = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, mode: 'human' }))
  assert.match(human, /交还 AI/)
  const readonly = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, terminalInput: false }))
  assert.doesNotMatch(readonly, /接管终端/)
  const clone = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, canClone: true, onClone() {} }))
  assert.match(clone, /克隆终端/)
  assert.doesNotMatch(clone, /复制连接/)
})
test('close confirmation identifies the shared shell impact and exposes cancellation', () => {
  const html = renderToStaticMarkup(React.createElement(CloseTerminalDialog, { rows: [{ id: 'x', name: 'extra', type:'custom' }], busy: false, cancel() {}, confirm() {} }))
  assert.match(html, /role="dialog"/)
  assert.match(html, /Shell/)
  assert.match(html, /其他浏览器/)
  assert.match(html, /取消/)
})

import { filterTerminals, TerminalDrawer, TerminalMore } from '../src/client/terminal-drawer.ts'
test('terminal search is case insensitive and matches names with an id fallback', () => {
  const entries = [{ id: 'a', name: 'app-redis' }, { id: 'b', name: 'Milvus' }, { id: 'redis-extra' }]
  assert.deepEqual(filterTerminals(entries, ' REDIS ').map(row => row.id), ['a', 'redis-extra'])
  assert.equal(filterTerminals(entries, 'absent').length, 0)
})
test('drawer exposes searchable list, per-terminal close and split controls', () => {
  const html = renderToStaticMarkup(React.createElement(TerminalDrawer, { rows: [{ id: 'a', name: 'Redis', status: 'online', mode: 'human' }, { id: 'b', name: 'Milvus' }], active: 'a', connected: true, busy: false, select() {}, closeTerminals() {}, split() {}, create() {}, dismiss() {} }))
  for (const text of ['搜索终端', '关闭 Redis', '分屏打开 Milvus', '新建终端', '你正在操作', '关闭选中', '全选']) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /role="tab"/)
})
test('more panel includes bounded font controls and split toggle without duplicate reconnect', () => {
  const html = renderToStaticMarkup(React.createElement(TerminalMore, { refreshing: false, connected: true, hasActive: true, split: true, fontSize: 12, refresh() {}, font() {}, toggleSplit() {}, close() {} }))
  for (const text of ['缩小字号', '放大字号', '取消上下分屏']) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /刷新重连/)
})

test('terminal search includes SSH address, username and port', () => {
  const rows = [{id:'one',name:'Production',host:'prod.test',user:'admin',port:2222}]
  for (const query of ['prod.test','ADMIN','2222']) assert.equal(filterTerminals(rows,query).length,1)
})
test('rows with a namespace show it in the list and search matches it', () => {
  const rows = [{ id: 'cloud', name: 'app@pod', type: 'custom', namespace: 'demo-ns' }, { id: 'shell', name: 'ops', type: 'ssh' }]
  const html = renderToStaticMarkup(React.createElement(TerminalDrawer, { rows, active: 'cloud', connected: true, busy: false, select() {}, closeTerminals() {}, split() {}, create() {}, dismiss() {} }))
  assert.match(html, /data-terminal-namespace="demo-ns"/)
  assert.equal((html.match(/data-terminal-namespace/g) || []).length, 1)
  assert.deepEqual(filterTerminals(rows, 'DEMO').map(row => row.id), ['cloud'])
})
test('SSH close confirmation never implies a container is involved', () => {
  const html = renderToStaticMarkup(React.createElement(CloseTerminalDialog, {rows:[{id:'p',type:'ssh',name:'Production'}],busy:false,cancel(){},confirm(){}}))
  assert.match(html,/断开 SSH/)
  assert.doesNotMatch(html,/容器/)
})

test('batch close keeps SSH-only copy free of containers and names the count', () => {
  const html = renderToStaticMarkup(React.createElement(CloseTerminalDialog, { rows: [{ id: 'a', name: 'alpha', type: 'ssh' }, { id: 'b', name: 'beta', type: 'ssh' }], busy: false, cancel() {}, confirm() {} }))
  assert.match(html, /关闭 2 个终端/)
  assert.match(html, /alpha/)
  assert.match(html, /beta/)
  assert.doesNotMatch(html, /容器/)
})


import { Feedback, errorSummary } from '../src/client/ui.ts'
test('error feedback maps known prefixes and separates unknown details from success', () => {
  assert.match(errorSummary('AUTH_FAILED: permission denied'), /认证失败/)
  assert.match(errorSummary('Unexpected transport failure'), /连接失败/)
  const timeout='等待响应超时，请先检查终端列表'
  const html=renderToStaticMarkup(React.createElement(Feedback,{message:timeout}))
  assert.doesNotMatch(html, /<details/)
  const unknown=renderToStaticMarkup(React.createElement(Feedback,{message:'Unexpected transport failure'}))
  assert.match(unknown, /技术详情/)
  assert.doesNotMatch(unknown, /连接正常/)
})
