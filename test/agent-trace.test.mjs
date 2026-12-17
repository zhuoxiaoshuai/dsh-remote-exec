import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { WebSocket } from 'ws'
import { once } from 'node:events'
import { AgentTraceStore, AGENT_TRACE_LIMIT, parsePurpose } from '../src/agent-trace-store.ts'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { prepareBatchTarget, executeBatchTarget } from '../src/batch-execution.ts'
import { AgentTracePanel, AgentTraceTrigger } from '../src/client/terminal-chrome.ts'
import { createContext, listen } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'
import { registerVisualization } from '../src/visualization.ts'

function tracesDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-traces-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function row(over = {}) {
  return { runId: 'run-1', purpose: 'look around', command: 'pwd', status: 'running', time: '2026-09-20T00:00:00.000Z', ...over }
}

test('purpose is required, trimmed, and capped at 200 characters', () => {
  assert.throws(() => parsePurpose(undefined), /purpose is required/)
  assert.throws(() => parsePurpose('  '), /purpose is required/)
  assert.throws(() => parsePurpose('x'.repeat(201)), /200/)
  assert.equal(parsePurpose('  check disk  '), 'check disk')
})

test('each terminal keeps 100 latest agent traces and drops a service on close', async t => {
  const dir = tracesDir(t)
  const store = new AgentTraceStore('conversation-a', dir)
  store.load()
  for (let i = 0; i < AGENT_TRACE_LIMIT + 5; i++) {
    store.record('term-a', row({ runId: `run-${i}`, command: `cmd-${i}`, purpose: `why ${i}` }))
  }
  store.record('term-a', row({ runId: 'run-5', status: 'completed', exitCode: 0, command: 'cmd-5', purpose: 'why 5' }))
  store.record('term-b', row({ runId: 'other', command: 'id', purpose: 'other term' }))
  assert.equal(store.list('term-a').length, AGENT_TRACE_LIMIT)
  assert.equal(store.list('term-a')[0].runId, 'run-5')
  assert.equal(store.list('term-a').find(item => item.runId === 'run-5').status, 'completed')
  assert.ok(!store.list('term-a').some(item => item.runId === 'run-0'))
  await store.flush()
  const file = readFileSync(store.path, 'utf8')
  assert.doesNotMatch(file, /password|output/)
  store.record('term-a', { ...row({ runId: 'secret' }), password: 'hunter2', output: 'should not persist' })
  await store.flush()
  assert.doesNotMatch(readFileSync(store.path, 'utf8'), /hunter2|should not persist/)

  const resumed = new AgentTraceStore('conversation-a', dir)
  resumed.load()
  assert.equal(resumed.list('term-a').length, AGENT_TRACE_LIMIT)
  assert.equal(resumed.list('term-b')[0].purpose, 'other term')

  const ctx = createContext()
  const service = new RemoteExecService(ctx, {
    traces: store,
    adapters: [{ kind: 'test', async connect() { return fakeSession() } }],
  })
  t.after(() => service.dispose())
  service.ensureState({ id: 'term-a', endpoint: 'a', adapter: 'test' })
  service.ensureState({ id: 'term-b', endpoint: 'b', adapter: 'test' })
  await service.connect('term-a')
  await service.closeService('term-a')
  await store.flush()
  const afterClose = new AgentTraceStore('conversation-a', dir)
  afterClose.load()
  assert.equal(afterClose.snapshot()['term-a'], undefined)
  assert.ok(afterClose.snapshot()['term-b'])
})

test('trace writes coalesce: one file write for a burst of records', async t => {
  const dir = tracesDir(t)
  const store = new AgentTraceStore('burst', dir)
  store.load()
  for (let i = 0; i < 5; i++) store.record('term', row({ runId: `run-${i}` }))
  // 同一轮里的 5 次 record 只排一次写：写入前文件还不存在，且不是每次 record 都同步落盘。
  assert.equal(existsSync(store.path), false)
  await store.flush()
  assert.equal(existsSync(store.path), true)
  const resumed = new AgentTraceStore('burst', dir)
  resumed.load()
  assert.equal(resumed.list('term').length, 5)
})

test('a failed trace write keeps the old file and records the reason without failing the command', async t => {
  const dir = tracesDir(t)
  const store = new AgentTraceStore('stuck', dir)
  store.load()
  // 让最终 rename 的目标被目录占住：写临时文件成功，但换不上正式文件。
  mkdirSync(store.path)
  store.record('term', row({ runId: 'run-1' }))
  await store.flush()
  assert.ok(store.persistenceError())
  assert.equal(statSync(store.path).isDirectory(), true)
  assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.tmp')), [])
  assert.equal(store.list('term').length, 1)
})

test('agent commands need purpose and appear in traces; human and user batch do not', async t => {
  const dir = tracesDir(t)
  const ctx = createContext()
  const traces = new AgentTraceStore('conv', dir)
  const service = new RemoteExecService(ctx, {
    traces,
    adapters: [{ kind: 'test', async connect() { return fakeSession(async command => ({ output: command, exitCode: 0 })) } }],
  })
  t.after(() => service.dispose())
  service.ensureState({ id: 'a', endpoint: 'a', adapter: 'test' })
  const tools = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'allow-all' }))
  const agent = { id: 'host-agent' }
  await assert.rejects(tools.remote_exec({ service: 'a', command: 'pwd' }, { agent }), /purpose is required/)
  await assert.rejects(tools.remote_exec_many({ serviceIds: ['a'], command: 'pwd' }, { agent }), /purpose is required/)
  await assert.rejects(tools.remote_terminal({ action: 'start', service: 'a', command: 'read x' }, { agent }), /purpose is required/)
  const result = await tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'check cwd' }, { agent })
  assert.equal(result.serviceId, 'a')
  assert.match(result.output, /pwd/)
  assert.equal(typeof result.runId, 'string')
  const listed = service.agentTraces().a
  assert.equal(listed.length, 1)
  assert.equal(listed[0].purpose, 'check cwd')
  assert.equal(listed[0].command, 'pwd')
  assert.equal(listed[0].status, 'completed')
  assert.equal(listed[0].exitCode, 0)
  const saved = await tools.remote_trace_summary({ service: 'a', runId: listed[0].runId, summary: '当前目录可正常读取，没有发现异常。' }, { agent })
  assert.equal(saved.saved, true)
  assert.equal(service.agentTraces().a[0].summary, '当前目录可正常读取，没有发现异常。')
  await traces.flush()
  assert.match(readFileSync(traces.path, 'utf8'), /当前目录可正常读取/)
  await assert.rejects(tools.remote_trace_summary({ service: 'a', runId: 'missing', summary: 'none' }, { agent }), /not found/)
  service.takeover('a')
  service.handBack('a')
  const batch = prepareBatchTarget(service, 'a', {})
  await service.readTerminal('a', batch.lease.owner)
  service.historyOf('a', batch.lease.owner)
  await executeBatchTarget(service, batch, 'ls', { source: 'user', focus: false })
  service.input('a', 'echo human\r')
  assert.equal(service.agentTraces().a.length, 1)
  assert.ok(service.historyOf('a', agent).entries.some(row => row.source === 'human'))
})

test('hello restores traces and agent-trace frames update the same terminal', async t => {
  const dir = tracesDir(t)
  const traces = new AgentTraceStore('conv', dir)
  traces.load()
  traces.record('term', row({ status: 'completed', exitCode: 0 }))
  const ctx = createContext()
  const service = new RemoteExecService(ctx, {
    traces,
    adapters: [{ kind: 'test', async connect() { return fakeSession() } }],
  })
  t.after(() => service.dispose())
  service.ensureState({ id: 'term', endpoint: 'unused', adapter: 'test' })
  await listen(ctx.host)
  const dispose = registerVisualization(ctx, { serviceFor: () => service })
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  const hello = await new Promise(resolve => {
    const timer = setInterval(() => { if (messages[0]) { clearInterval(timer); resolve(messages[0]) } }, 5)
  })
  assert.equal(hello.type, 'hello')
  assert.equal(hello.traces.term[0].purpose, 'look around')
  ctx.emit('remote-exec/agent-trace', { serviceId: 'term', entries: [{ ...row({ status: 'failed' }) }] })
  await new Promise((resolve, reject) => {
    const start = Date.now()
    const timer = setInterval(() => {
      if (messages.some(m => m.type === 'agent-trace' && m.entries[0]?.status === 'failed')) { clearInterval(timer); resolve() }
      else if (Date.now() - start > 2000) { clearInterval(timer); reject(new Error('missing agent-trace')) }
    }, 5)
  })
})

test('status updates keep an existing summary and failed exec still returns runId', async t => {
  const dir = tracesDir(t)
  const store = new AgentTraceStore('conv', dir)
  store.load()
  store.record('term-a', row({ status: 'running' }))
  store.summarize('term-a', 'run-1', 'still investigating')
  store.record('term-a', row({ status: 'completed', exitCode: 0 }))
  assert.equal(store.list('term-a')[0].status, 'completed')
  assert.equal(store.list('term-a')[0].summary, 'still investigating')

  const ctx = createContext()
  const service = new RemoteExecService(ctx, {
    traces: new AgentTraceStore('fail-conv', dir),
    adapters: [{ kind: 'test', async connect() { return fakeSession(async () => { throw new Error('boom') }) } }],
  })
  t.after(() => service.dispose())
  service.ensureState({ id: 'fail', endpoint: 'fail', adapter: 'test' })
  const agent = {}
  await assert.rejects(service.exec('fail', 'false', { source: 'agent', lease: service.acquire('fail', agent), purpose: 'see failure' }), error => {
    assert.match(error.message, /boom/)
    assert.equal(typeof error.runId, 'string')
    assert.equal(service.agentTraces().fail[0].runId, error.runId)
    assert.equal(service.agentTraces().fail[0].status, 'failed')
    return true
  })
})

test('AI 执行 trigger is the single entry and the panel header keeps stats without a summary bar', () => {
  const source = readFileSync(new URL('../src/client/terminal-chrome.ts', import.meta.url), 'utf8')
  const trigger = renderToStaticMarkup(React.createElement(AgentTraceTrigger, { entries: [] }))
  assert.match(trigger, /data-agent-trace-trigger/)
  assert.match(trigger, /AI 执行/)
  assert.match(trigger, />0</)
  assert.match(trigger, /aria-expanded="false"/)
  assert.doesNotMatch(trigger, /<details/)
  assert.equal(renderToStaticMarkup(React.createElement(AgentTracePanel, { entries: [], open: false })), '')
  // 独立概述条与「展开详情」重复入口已移除，统计收进浮层头部。
  assert.doesNotMatch(source, /AgentTraceSummaryBar|data-agent-trace-summary|展开详情|收起详情/)
  assert.equal((source.match(/h\('button', copyAction,/g) ?? []).length, 1, '头部只保留一颗复制按钮')

  const entries = [
    row({ runId: 'old', purpose: 'first', command: 'pwd', time: '2026-09-20T00:00:00.000Z' }),
    row({ runId: 'new', purpose: 'second', command: 'id', status: 'completed', time: '2026-09-20T00:01:00.000Z' }),
  ]
  const openTrigger = renderToStaticMarkup(React.createElement(AgentTraceTrigger, { entries, open: true }))
  assert.match(openTrigger, /aria-expanded="true"/)
  assert.match(openTrigger, />2</)

  const open = renderToStaticMarkup(React.createElement(AgentTracePanel, { entries, open: true }))
  assert.match(open, /role="dialog"/)
  assert.match(open, /data-agent-trace-panel/)
  assert.match(open, /data-agent-trace-list/)
  assert.match(open, /data-agent-trace-stats/)
  assert.match(open, /position:absolute/)
  assert.match(open, /max-height:min\(560px, 70vh\)/)
  assert.ok(open.indexOf('second') < open.indexOf('first'))
  assert.match(open, /成功 1/)
  assert.match(open, /执行中 1/)
  assert.match(open, /最近 \d{2}:\d{2} 成功 · second/)
  // 浮层记录默认只显示概述，不直接展开命令与输出块。
  assert.doesNotMatch(open, /data-output-block/)
  assert.doesNotMatch(open, /class="re-ws-cmd"/)
  assert.doesNotMatch(open, />id</)
  assert.equal((open.match(/aria-expanded="false"/g) || []).length, 2)

  const emptyOpen = renderToStaticMarkup(React.createElement(AgentTracePanel, { entries: [], open: true }))
  assert.match(emptyOpen, /还没有 AI 代发记录/)
  assert.doesNotMatch(emptyOpen, /data-agent-trace-stats/)
  assert.match(source, /isOpen \? h\('div'/)
  assert.match(source, /CommandBlock, \{ command: row\.command/)
  assert.match(source, /OutputBlock, \{ text: summaryText/)
})
