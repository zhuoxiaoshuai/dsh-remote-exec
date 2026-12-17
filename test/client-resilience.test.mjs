import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TerminalErrorBoundary } from '../src/client/error-boundary.ts'
import { safeAgentTraces, safeBatch, safeCommandRisk, safeHostKeyChange, safeRoster } from '../src/client/protocol-guard.ts'

test('client protocol guards accept documented frames and reject crash-shaped data', () => {
  assert.deepEqual(safeRoster([{ id: 'a', name: 'A' }]), [{ id: 'a', name: 'A' }])
  assert.equal(safeRoster([null]), undefined)
  assert.equal(safeRoster([{ id: 'a' }, { id: 'a' }]), undefined)
  assert.deepEqual(safeCommandRisk({ command: 'rm x', state: 'pending' }), { command: 'rm x', state: 'pending' })
  assert.equal(safeCommandRisk({ state: 'pending' }), undefined)
  assert.equal(safeBatch({ id: 'b', command: 'pwd', running: true }), undefined)
  assert.ok(safeBatch({ id: 'b', command: 'pwd', running: true, rows: [{ serviceId: 'a', state: 'queued' }] }))
  assert.ok(safeBatch({ id: 'b', command: 'pwd', running: false, rows: [{ serviceId: 'a', state: 'completed', runId: 'r-1', exitCode: 0, outputPreview: 'ok' }] }))
  assert.equal(safeBatch({ id: 'b', command: 'pwd', running: false, rows: [{ serviceId: 'a', state: 'completed', outputPreview: 42 }] }), undefined)
  assert.equal(safeBatch({ id: 'b', command: 'pwd', running: false, rows: [{ serviceId: 'a', state: 'completed', outputPreview: 'x'.repeat(2001) }] }), undefined)
  assert.equal(safeBatch({ id: 'b', command: 'pwd', running: false, rows: [{ serviceId: 'a', state: 'completed', runId: 7 }] }), undefined)
  const traces = safeAgentTraces({ a: [{ runId: 'r', purpose: 'why', command: 'pwd', status: 'running', time: 'now' }] })
  assert.equal(traces.a[0].purpose, 'why')
  assert.equal(safeAgentTraces({ a: [{ runId: 'r' }] }), undefined)
  assert.equal(safeAgentTraces({ a: Array.from({ length: 101 }, () => ({})) }), undefined)
  for (const row of [
    { id: 'a', status: { toString: () => 'online' } },
    { id: 'a', error: { text: 'bad' } },
    { id: 'a', port: '22' },
    { id: 'a', engine: 'true' },
    { id: 'a', shellGeneration: -1 },
    { id: 'a', authKind: 'agent' },
    { id: 'a', jump: { host: 'jump', port: '2222' } },
    { id: 'a', control: { mode: 'human', version: 1.5, needsRead: false } },
    { id: 'a', log: { active: true, state: 'streaming', error: 42 } },
    { id: 'a', forwards: [{ localPort: 1, targetHost: 'db', targetPort: '5432' }] },
    { id: 'a', commandRisk: { command: 'pwd', state: { text: 'pending' } } },
  ]) assert.equal(safeRoster([row]), undefined, JSON.stringify(row))
  const valid = {
    id: 'a', status: 'online', port: 2222, engine: false, shellGeneration: 3, authKind: 'publickey',
    jump: { host: 'jump', port: 22, user: 'ops', authKind: 'password', identityFile: '/key' },
    control: { mode: 'human', version: 2, needsRead: false },
    log: { active: true, state: 'streaming', error: '' },
    forwards: [{ localPort: 8080, targetHost: 'db', targetPort: 5432, error: '' }],
    commandRisk: { command: 'pwd', state: 'pending' },
  }
  assert.deepEqual(safeRoster([valid]), [valid])
})

test('host key changes need a complete identity and a received fingerprint before the form offers confirmation', () => {
  const known = 'SHA256:' + 'A'.repeat(43)
  const received = 'SHA256:' + 'B'.repeat(43)
  const change = { hop: 'jump', host: 'jump.test', port: 2222, user: 'jumper', known, received }
  assert.deepEqual(safeHostKeyChange(change), change)
  assert.equal(safeHostKeyChange({ ...change, hop: 'other' }), undefined)
  assert.equal(safeHostKeyChange({ ...change, port: '2222' }), undefined)
  assert.equal(safeHostKeyChange({ ...change, port: 0 }), undefined)
  assert.equal(safeHostKeyChange({ ...change, received: undefined }), undefined)
  assert.equal(safeHostKeyChange({ ...change, known: 'SHA256:short' }), undefined)
  assert.equal(safeHostKeyChange(null), undefined)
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
