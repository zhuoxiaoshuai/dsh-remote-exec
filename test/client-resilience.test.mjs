import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TerminalErrorBoundary } from '../src/client/error-boundary.ts'
import { safeAgentTraces, safeBatch, safeCommandRisk, safeRoster } from '../src/client/protocol-guard.ts'

test('client protocol guards accept documented frames and reject crash-shaped data', () => {
  assert.deepEqual(safeRoster([{ id: 'a', name: 'A' }]), [{ id: 'a', name: 'A' }])
  assert.equal(safeRoster([null]), undefined)
  assert.equal(safeRoster([{ id: 'a' }, { id: 'a' }]), undefined)
  assert.deepEqual(safeCommandRisk({ command: 'rm x', state: 'pending' }), { command: 'rm x', state: 'pending' })
  assert.equal(safeCommandRisk({ state: 'pending' }), undefined)
  assert.equal(safeBatch({ id: 'b', command: 'pwd', running: true }), undefined)
  assert.ok(safeBatch({ id: 'b', command: 'pwd', running: true, rows: [{ serviceId: 'a', state: 'queued' }] }))
  const traces = safeAgentTraces({ a: [{ runId: 'r', purpose: 'why', command: 'pwd', status: 'running', time: 'now' }] })
  assert.equal(traces.a[0].purpose, 'why')
  assert.equal(safeAgentTraces({ a: [{ runId: 'r' }] }), undefined)
  assert.equal(safeAgentTraces({ a: Array.from({ length: 101 }, () => ({})) }), undefined)
})

test('terminal error boundary renders a visible, retryable fallback', () => {
  const boundary = new TerminalErrorBoundary({ label: 'SSH 连接', children: React.createElement('div') })
  boundary.state = { error: new Error('fixture render failure'), revision: 0 }
  const html = renderToStaticMarkup(boundary.render())
  assert.match(html, /role="alert"/)
  assert.match(html, /SSH 连接加载失败/)
  assert.match(html, /fixture render failure/)
  assert.match(html, /重试界面/)
})
