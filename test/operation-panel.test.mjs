import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { OperationPanel } from '../src/client/operation-panel.ts'
import { ConnectionRepair } from '../src/client/connection-repair.ts'

test('operation history displays uncertainty and a storage retry without offering command replay', () => {
  const markup = renderToStaticMarkup(React.createElement(OperationPanel, { connected: true, request: async () => ({}), close() {}, records: {
    'run-a': { id: 'run-a', serviceId: 'ssh-a', generation: 2, revision: 4, kind: 'exec', createdAt: '2026-10-05T00:00:00Z', phase: 'settled', outcome: 'unknown', persistence: 'pending' },
  } }))
  assert.ok(markup.includes('结果未知'))
  assert.ok(markup.includes('重试保存记录'))
  assert.ok(markup.includes('请先核实远端状态'))
  assert.ok(!markup.includes('重新执行'))
})

test('a declined operation store offers no retry entry when nothing is pending', () => {
  const markup = renderToStaticMarkup(React.createElement(OperationPanel, { connected: true, request: async () => ({}), close() {}, records: {} }))
  assert.ok(markup.includes('当前工作空间尚无结构化操作记录'))
  assert.ok(!markup.includes('重试保存记录'))
})

test('SSH fingerprint recovery renders the exact challenge and requires human verification', () => {
  const markup = renderToStaticMarkup(React.createElement(ConnectionRepair, { connected: true, request: async () => ({}), close() {}, row: {
    id: 'ssh-a', type: 'ssh', status: 'error', trustChallenge: { challengeId: 'challenge-a', serviceId: 'ssh-a', fingerprint: 'SHA256:testkey', generation: 3, attempt: 3, hop: 'jump' },
  } }))
  assert.ok(markup.includes('跳板机指纹已变化'))
  assert.ok(markup.includes('SHA256:testkey'))
  assert.ok(markup.includes('已通过可信渠道核实此指纹'))
  assert.ok(markup.includes('disabled=""'))
  assert.ok(!markup.includes('恢复连接口令'))
})
