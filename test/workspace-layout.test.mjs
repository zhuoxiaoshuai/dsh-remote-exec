import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BatchPanel } from '../src/client/batch-panel.ts'
import { OperationPanel } from '../src/client/operation-panel.ts'

const rootStyle = html => html.match(/<section[^>]*style="([^"]*)"/)?.[1] ?? ''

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

test('batch panel stretches: terminal list grows and the command box reaches the bottom', () => {
  const batch = renderToStaticMarkup(React.createElement(BatchPanel, {
    services: [
      { id: 'svc-1', name: 'oracle19' },
      { id: 'svc-2', name: 'nacos' },
    ],
    connected: true, snapshot: undefined, request: async () => ({}), close() {},
  }))
  const style = rootStyle(batch)
  // 根容器改为 flex column：列表与命令框分摊剩余高度，底部不再留白。
  assert.match(style, /display:flex/)
  assert.match(style, /flex-direction:column/)
  // 目标终端列表不再被 maxHeight:140 压扁，改为 flex 伸展 + minHeight 保底。
  assert.doesNotMatch(batch, /max-height:140px/)
  assert.match(batch, /flex:1 1 auto;min-height:140px/)
  // 命令框填满其容器的剩余高度，flex 接管高度后不再手动 resize。
  const textarea = batch.match(/<textarea[^>]*style="([^"]*)"/)?.[1] ?? ''
  assert.match(textarea, /flex:1/)
  assert.match(textarea, /resize:none/)
  assert.doesNotMatch(batch, /rows=/)
})

test('should render terminal, batch and operations through the same main-area wrapper', () => {
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  for (const name of ['terminal', 'batch', 'operations']) {
    assert.match(index, new RegExp(`'data-workspace-main': '${name}'`), `缺少 ${name} 主区容器`)
  }
  assert.match(index, /'data-tree-panes': true, 'data-workspace-view': workspaceView/)
  assert.match(index, /useState<'terminal' \| 'files' \| 'batch' \| 'operations'>/)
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
