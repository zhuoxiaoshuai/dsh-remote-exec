import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConnectionHoverCard } from '../src/client/connection-tree-hover-card.ts'

test('connection hover card is an overlay tooltip and shows operator, type and connection details', () => {
  const html = renderToStaticMarkup(React.createElement(ConnectionHoverCard, {
    row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online', mode: 'agent', user: 'ops', host: '10.0.0.12', port: 2222 },
    name: 'kafka', fullPath: '生产环境 / kafka',
    rect: { left: 20, right: 180, top: 40, bottom: 78 },
  }))
  assert.match(html, /data-tree-hover-card/)
  assert.match(html, /role="tooltip"/)
  assert.match(html, /position:fixed/)
  assert.match(html, /pointer-events:none/)
  assert.match(html, /width:256px/)
  assert.match(html, /data-operator-badge="ai"/)
  assert.match(html, />AI</)
  assert.match(html, /已连接/)
  assert.match(html, /SSH/)
  assert.match(html, /ops@10\.0\.0\.12:2222/)
  assert.match(html, /生产环境 \/ kafka/)
  assert.doesNotMatch(html, /height:38px/)
})

test('connection hover card flips to the left of the anchor near the right viewport edge', () => {
  const html = renderToStaticMarkup(React.createElement(ConnectionHoverCard, {
    row: { id: 'svc-2', name: 'redis', type: 'docker', status: 'online', mode: 'human', engine: true, containerName: 'redis-main' },
    name: 'redis', fullPath: 'redis',
    rect: { left: 1300, right: 1400, top: 40, bottom: 78 },
  }))
  // 服务端渲染无 window 时按 1440 视口计算：右侧放不下 256px 卡片，应翻到锚点左侧。
  assert.match(html, /left:1034px/)
  assert.match(html, /data-operator-badge="human"/)
  assert.match(html, /人工接管/)
  assert.match(html, /本机 · redis-main/)
  assert.match(html, /本机 Engine/)
})