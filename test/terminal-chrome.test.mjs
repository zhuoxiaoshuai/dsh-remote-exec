import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { nextActive, nextVisibleTerminal, cycleTerminalId, terminalSwitchDelta, TerminalPaneChrome, CopyInfoPopover, CloseTerminalDialog, DeleteConnectionDialog, deleteConnectionMessage, serviceTooltip, controlActionLabel, TerminalIdentity } from '../src/client/terminal-chrome.ts'
import { filterTerminals } from '../src/client/terminal-drawer.ts'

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
  assert.match(html, /title="接管终端"/)
  assert.match(html, /复制信息：Redis/)
  // 连接名按内容自适应、最多 240px；AI 记录入口改为按钮触发器，记录数量在触发器内展示。
  assert.match(html, /max-width:min\(240px, 100%\)/)
  assert.match(html, /data-terminal-icon="ssh"/)
  assert.doesNotMatch(html, />SSH</, '标题栏只显示类型图标，不再重复类型文字')
  assert.match(html, /data-agent-trace-trigger/)
  assert.match(html, /AI 执行/)
  // 操作区整体右对齐：接管按钮白底描边自适应宽度，复制/日志/克隆收进图标簇。
  assert.match(html, /data-terminal-actions/)
  assert.match(html, /class="re-term-ctrl"/)
  assert.match(html, /data-terminal-icon-cluster/)
  assert.doesNotMatch(html, /width:72px/)
  assert.match(html, /data-connection-state="online" style="[^"]*height:22px/)
  assert.doesNotMatch(html, /交还 AI/)
  const pending = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, pendingTakeover: true }))
  assert.match(pending, /aria-busy="true"/)
  assert.match(pending, />接管</)
  assert.doesNotMatch(pending, /处理中/)
  assert.doesNotMatch(pending, /disabled=""/, 'pending 期间不切成原生 disabled，避免悬停高亮消失造成闪烁')
  assert.doesNotMatch(pending, /opacity:0\.6/)
  assert.equal(controlActionLabel('agent', true), '处理中…')
  assert.match(serviceTooltip(props.service), /ops@host\.test:22/)
  const human = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, mode: 'human' }))
  assert.match(human, /归还/)
  assert.match(human, /data-connection-state="online"/)
  assert.match(human, /data-control-state="human"/)
  assert.match(human, />人工</)
  assert.doesNotMatch(human, /你正在操作/)
  const readonly = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, terminalInput: false }))
  assert.doesNotMatch(readonly, /接管终端/)
  assert.doesNotMatch(html, /克隆终端/, '连接行不再提供克隆入口')
  assert.doesNotMatch(html, /复制连接/)
  const cloned = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, onClone() {} }))
  assert.match(cloned, /aria-label="克隆终端 Redis"/)
})

test('pane chrome exposes the log toggle only when the overlay supports it', () => {
  const props = {
    service: { id: 'a', name: 'j-service-0', type: 'finos' },
    focused: true, status: 'online', mode: 'idle', connected: true, terminalInput: true,
    split: false, traces: [], onFocus() {}, onOpenList() {}, onControl() {}, onCopy() {},
  }
  // 没有 overlay 支持时老行为不变：不渲染日志按钮。
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(TerminalPaneChrome, props)), /data-terminal-log/)
  const idle = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, onToggleLog() {} }))
  assert.match(idle, /data-terminal-log="idle"/)
  assert.match(idle, /width:24px/)
  assert.match(idle, /aria-label="查看日志 j-service-0"/)
  assert.doesNotMatch(idle, />日志</, '日志入口与复制/克隆统一为图标按钮')
  const live = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, onToggleLog() {}, log: { active: true, state: 'streaming' } }))
  assert.match(live, /data-terminal-log="streaming"/)
  assert.match(live, /aria-pressed="true"/)
  assert.match(live, /Ctrl\+C 退出/)
  const failed = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, onToggleLog() {}, log: { active: false, state: 'error', error: '登录已失效' } }))
  assert.match(failed, /data-terminal-log="error"/)
  assert.match(failed, /登录已失效/)
})

test('should show connection text with copy and close actions when the info popover renders', () => {
  const html = renderToStaticMarkup(React.createElement(CopyInfoPopover, { text: '名称: Redis\n主机: host.test', onCopy() {}, onClose() {} }))
  assert.match(html, /名称: Redis/)
  assert.match(html, />复制</)
  assert.match(html, />关闭</)
})

test('should offer reconnect in the pane header only while the session is down', () => {
  const props = {
    service: { id: 'a', name: 'Redis', type: 'ssh' },
    focused: true, status: 'offline', mode: 'idle', connected: true, terminalInput: true,
    split: false, traces: [], pendingTakeover: false, onFocus() {}, onOpenList() {}, onControl() {}, onCopy() {}, onReconnect() {},
  }
  const offline = renderToStaticMarkup(React.createElement(TerminalPaneChrome, props))
  assert.match(offline, /重新连接/)
  assert.match(offline, /aria-label="重新连接 Redis"/)
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, status: 'online' })), /重新连接/)
  assert.match(renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, status: 'error' })), /重新连接/)
  const hostDown = renderToStaticMarkup(React.createElement(TerminalPaneChrome, { ...props, connected: false }))
  assert.match(hostDown, /重新连接 Redis[^>]*disabled=""|disabled=""[^>]*重新连接 Redis/)
})
test('close confirmation identifies the shared shell impact and exposes cancellation', () => {
  const html = renderToStaticMarkup(React.createElement(CloseTerminalDialog, { rows: [{ id: 'x', name: 'extra', type:'custom' }], busy: false, cancel() {}, confirm() {} }))
  assert.match(html, /role="dialog"/)
  assert.match(html, /data-shell="floating"/)
  assert.match(html, /re-btn-solid re-btn-danger/)
  assert.match(html, /re-btn re-btn-tonal/)
  assert.match(html, /Shell/)
  assert.match(html, /保存的连接仍保留/)
  assert.match(html, /取消/)
})
test('should promise that deleting removes records only when the delete dialog renders', () => {
  const single = renderToStaticMarkup(React.createElement(DeleteConnectionDialog, { names: ['生产垃圾'], busy: false, cancel() {}, confirm() {} }))
  assert.match(single, /role="dialog"/)
  assert.match(single, /data-shell="floating"/)
  assert.match(single, /re-btn-solid re-btn-danger/)
  assert.match(single, /re-btn re-btn-tonal/)
  assert.match(single, /操作不可撤销/)
  assert.match(single, /已打开的终端不受影响/)
  assert.match(single, /删除连接记录/)
  assert.doesNotMatch(single, /删除中/)
  // 关闭文案只承诺保留连接，绝不能声称删记录。
  const closing = renderToStaticMarkup(React.createElement(CloseTerminalDialog, { rows: [{ id: 'x', name: 'extra' }], busy: false, cancel() {}, confirm() {} }))
  assert.match(closing, /保存的连接仍保留/)
  assert.doesNotMatch(closing, /移除.*保存记录|操作不可撤销/)
})
test('delete message counts every record without naming them all', () => {
  assert.equal(deleteConnectionMessage(['生产']), '移除“生产”的保存记录，操作不可撤销；已打开的终端不受影响。')
  const many = deleteConnectionMessage(Array.from({ length: 12 }, (_, index) => `连接${index}`))
  assert.match(many, /移除这 12 条保存的连接记录/)
  assert.match(many, /等 12 个/)
})

test('terminal search is case insensitive and matches names with an id fallback', () => {
  const entries = [{ id: 'a', name: 'app-redis' }, { id: 'b', name: 'Milvus' }, { id: 'redis-extra' }]
  assert.deepEqual(filterTerminals(entries, ' REDIS ').map(row => row.id), ['a', 'redis-extra'])
  assert.equal(filterTerminals(entries, 'absent').length, 0)
})

test('terminal search includes SSH address, username and port', () => {
  const rows = [{id:'one',name:'Production',host:'prod.test',user:'admin',port:2222}]
  for (const query of ['prod.test','ADMIN','2222']) assert.equal(filterTerminals(rows,query).length,1)
})
test('rows with a namespace show it in the list and search matches it', () => {
  const rows = [{ id: 'cloud', name: 'app@pod', type: 'custom', namespace: 'demo-ns' }, { id: 'shell', name: 'ops', type: 'ssh' }]
  const html = renderToStaticMarkup(React.createElement(TerminalIdentity, rows[0]))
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
