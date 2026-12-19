import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BatchPanel } from '../src/client/batch-panel.ts'
import { OperationPanel } from '../src/client/operation-panel.ts'

const rootStyle = html => html.match(/<section[^>]*style="([^"]*)"/)?.[1] ?? ''
const textOf = html => html
  .replace(/<style[^>]*>[\s\S]*?<\/style>/g, '')
  .replace(/<[^>]*>/g, '')
  .replace(/&amp;/g, '&')

test('should keep batch and operation panels in normal flow without their own frame', () => {
  const batch = renderToStaticMarkup(React.createElement(BatchPanel, {
    services: [], connected: true, snapshot: undefined, request: async () => ({}), close() {},
  }))
  const operations = renderToStaticMarkup(React.createElement(OperationPanel, {
    records: {}, connected: true, request: async () => ({}), close() {},
  }))
  for (const html of [batch, operations]) {
    const style = rootStyle(html)
    assert.doesNotMatch(style, /position:absolute/)
    assert.doesNotMatch(style, /inset:0/)
    assert.doesNotMatch(style, /z-index/)
    assert.doesNotMatch(style, /background:/)
    assert.match(style, /height:100%/)
  }
  assert.match(batch, /data-workspace-view="batch"/)
  assert.match(operations, /data-workspace-view="operations"/)
})

test('batch panel stretches with a grouped target list, dark command editor and no empty progress placeholder', () => {
  const batch = renderToStaticMarkup(React.createElement(BatchPanel, {
    services: [
      { id: 'svc-1', name: 'oracle19' },
      { id: 'svc-2', name: 'nacos' },
    ],
    connected: true, snapshot: undefined, request: async () => ({}), close() {},
  }))
  const text = textOf(batch)
  const style = rootStyle(batch)
  assert.match(style, /display:flex/)
  assert.match(style, /flex-direction:column/)
  assert.match(batch, /data-batch-group="终端"/)
  assert.match(batch, /data-batch-target="svc-1"/)
  assert.match(batch, /data-batch-workbench/)
  assert.match(batch, /data-batch-back/)
  assert.match(batch, /data-batch-help-toggle/)
  assert.match(batch, /data-batch-history-toggle/)
  assert.match(text, /已选\s*0\s*\/\s*2/)
  // 无当前查看批次时不渲染进度结果区，也不输出旧占位文案。
  assert.doesNotMatch(batch, /data-batch-results/)
  assert.doesNotMatch(text, /尚未开始批量执行/)
  const textarea = batch.match(/<textarea[^>]*style="([^"]*)"/)?.[1] ?? ''
  assert.match(textarea, /flex:1/)
  assert.match(textarea, /resize:none/)
  assert.doesNotMatch(batch, /rows=/)
})

test('batch targets use backgroundless operator marks and result rows no longer duplicate the command chip', () => {
  const services = [
    { id: 'svc-1', name: 'oracle19', type: 'ssh', status: 'online', control: { mode: 'agent' } },
    { id: 'svc-2', name: 'nacos', type: 'docker', status: 'online', control: { mode: 'human' } },
  ]
  const running = renderToStaticMarkup(React.createElement(BatchPanel, {
    services, connected: true, request: async () => ({}), close() {},
    snapshot: { id: 'b1', running: true, command: 'ls -la', rows: [
      { serviceId: 'svc-1', state: 'running', runId: 'r1' },
      { serviceId: 'svc-2', state: 'queued', runId: 'r2' },
    ] },
  }))
  const runningText = textOf(running)
  // 正在运行批次占用的目标不再显示「AI 执行中」阻塞标签，勾选区仍使用无背景纵向前缀。
  assert.doesNotMatch(running, /AI 执行中/)
  assert.doesNotMatch(running, /data-operator-badge/)
  assert.match(running, /data-batch-prefix="operator-slot"/)
  assert.match(running, /data-operator-mark="ai"/)
  assert.match(running, /data-operator-mark="human"/)
  assert.match(runningText, /取消未开始 \(1\)/)
  assert.match(runningText, /执行中…/)
  assert.doesNotMatch(runningText, /执行中… \(/)
  assert.doesNotMatch(running, /data-output-block/)
  assert.match(running, /data-batch-results/)

  const completed = renderToStaticMarkup(React.createElement(BatchPanel, {
    services: services.map(row => ({ ...row, control: { mode: 'idle' } })),
    connected: true, request: async () => ({}), close() {},
    snapshot: { id: 'b2', running: false, command: 'ls -la', rows: [
      { serviceId: 'svc-1', state: 'completed', exitCode: 0, runId: 'r1', outputPreview: 'total 12\ndrwxr-xr-x 2 root root 4096 .' },
      { serviceId: 'svc-2', state: 'failed', exitCode: 1, runId: 'r2', outputPreview: 'ls: cannot open directory: Permission denied' },
    ] },
  }))
  const completedText = textOf(completed)
  assert.match(completedText, /执行进度/)
  assert.match(completedText, /2 \/ 2/)
  assert.match(completedText, /100%/)
  assert.match(completedText, /执行 \(0\)/)
  // 结果行不再重复命令 chip；命令保留在命令区编辑器与历史记录中。
  assert.doesNotMatch(completed, /data-batch-command-chip/)
  assert.doesNotMatch(completedText, /\$ ls -la/)
  assert.doesNotMatch(completed, /data-output-block/)
  assert.doesNotMatch(completed, /CommandBlock/)
  assert.doesNotMatch(completedText, /点击目标行展开输出|尚未开始批量执行/)
})

test('should render terminal, batch and operations through the same main-area wrapper', () => {
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  for (const name of ['terminal', 'batch', 'operations', 'hosts']) {
    assert.match(index, new RegExp(`'data-workspace-main': '${name}'`), `缺少 ${name} 主区容器`)
  }
  assert.match(index, /'data-tree-panes': true, 'data-workspace-view': workspaceView/)
  assert.match(index, /useState<'terminal' \| 'files' \| 'batch' \| 'operations' \| 'hosts'>/)
  // 主区不再叠第二层背景，外框只由根容器提供。
  assert.doesNotMatch(index, /termHost:[^\n]*background:/)
  // 打开批量/记录不再关闭抽屉；左树与主区共用根容器。
  assert.doesNotMatch(index, /setWorkspaceView\('batch'\)[^\n]*drawerController\.close/)
  assert.doesNotMatch(index, /setWorkspaceView\('operations'\)[^\n]*drawerController\.close/)
})

test('源码回归：激活分屏副终端时清除 splitId', () => {
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(index, /if \(id === splitId\) setSplitId\(undefined\)/)
  assert.match(index, /setActiveId\(id\); setFocusedId\(id\); focusTerminal\(id\); drawerController\.close\(\)/)
})

test('源码回归：布局保存按版本回包，旧成功与旧错误均不能覆盖新状态', () => {
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(index, /const viewSaveVersion = useRef\(0\)/)
  assert.match(index, /const version = \+\+viewSaveVersion\.current/)
  assert.match(index, /if \(serialized === lastSavedView\.current\) return[\s\S]*?const timer = setTimeout/)
  assert.match(index, /if \(version !== viewSaveVersion\.current\) return\r?\n\s*if \(reply\.error\) setNotice/)
  assert.match(index, /else lastSavedView\.current = serialized/)
  assert.match(index, /return \(\) => clearTimeout\(timer\)/)
})
