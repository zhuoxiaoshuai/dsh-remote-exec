import assert from 'node:assert/strict'
import test from 'node:test'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { createConnectionRuntime } from '../src/ssh-transport.ts'

const abortedError = () => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })

function runtimeFixture(options = {}) {
  const sharedCalls = []
  const channels = []
  const base = fakeSession(options.exec ?? (async command => {
    sharedCalls.push(command)
    return { output: `shared:${command}`, exitCode: 0 }
  }))
  const runtime = {
    terminalReady: true,
    async ensureTerminal() {},
    async openFiles() { throw new Error('unused') },
    exec: base.exec,
    input() {},
    resize() {},
    async close() {},
    setOutputHandler(handler) { base.setOutputHandler(handler) },
    setLifecycleHandler(handler) { base.setLifecycleHandler(handler) },
    push: text => base.push(text),
    emitLifecycle: event => base.emitLifecycle(event),
    async openChannel(signal) {
      if (signal?.aborted) throw abortedError()
      const entry = { closed: 0, calls: [], signal }
      const exec = options.channelExec ?? (async command => {
        entry.calls.push(command)
        return { output: `temp:${command}`, exitCode: 0 }
      })
      const session = fakeSession(async (command, opts) => exec(command, opts, entry))
      const close = session.close
      session.close = async () => { entry.closed++; await close() }
      entry.session = session
      channels.push(entry)
      return session
    },
  }
  return { runtime, channels, sharedCalls }
}

function setup(options = {}) {
  const ctx = createContext()
  const fixtures = new Map()
  const adapter = {
    kind: 'tmp',
    async connect(endpoint) {
      const id = String(endpoint).replace('fixture://', '')
      const fixture = runtimeFixture(options[id] ?? {})
      fixtures.set(id, fixture)
      return fixture.runtime
    },
  }
  const service = new RemoteExecService(ctx, { adapters: [adapter], ...(options.service ?? {}) })
  return { ctx, service, fixtures, adapter }
}

const agentA = { id: 'agent-a', session: { id: 'session-a' } }
const agentB = { id: 'agent-b', session: { id: 'session-b' } }

test('executionLane only chooses a temporary channel when the online source shell is occupied and supported', async t => {
  const { service } = setup()
  service.ensureState({ id: 's1', adapter: 'tmp', endpoint: 'fixture://s1' })
  t.after(() => service.dispose())
  assert.deepEqual(service.executionLane('s1', agentA), { temporary: false }, 'offline connection never counts as occupied')
  await service.connect('s1')
  assert.deepEqual(service.executionLane('s1', agentA), { temporary: false })
  service.takeover('s1')
  assert.deepEqual(service.executionLane('s1', agentA), { temporary: true, reason: '人工已接管该终端' })
  service.handBack('s1')
  const held = service.acquire('s1', agentA)
  assert.deepEqual(service.executionLane('s1', agentB), { temporary: true, reason: '另一个 AI 会话正在使用该终端' })
  assert.deepEqual(service.executionLane('s1', agentA), { temporary: false }, 'same AI session keeps serializing on the shared shell')
  service.release('s1', held)
  const st = service.sessions.states.get('s1')
  st.job = { id: 'job-1', status: 'running' }
  assert.deepEqual(service.executionLane('s1', agentA), { temporary: true, reason: '该终端有交互任务正在运行或排队' })
  st.job = undefined

  const plain = setup()
  plain.service.ensureState({ id: 'plain', adapter: 'tmp', endpoint: 'fixture://plain' })
  t.after(() => plain.service.dispose())
  const originalConnect = plain.adapter.connect
  plain.adapter.connect = async () => {
    const session = fakeSession()
    return { ...session, terminalReady: true, async ensureTerminal() {} }
  }
  await plain.service.connect('plain')
  plain.service.takeover('plain')
  assert.deepEqual(plain.service.executionLane('plain', agentA), { temporary: false }, 'adapters without openChannel keep the existing occupied error')
  plain.adapter.connect = originalConnect
})

test('temporary execution uses and closes a detached channel, leaving the shared terminal and control untouched', async t => {
  const { ctx, service, fixtures } = setup()
  service.ensureState({ id: 's1', adapter: 'tmp', endpoint: 'fixture://s1' })
  t.after(() => service.dispose())
  await service.connect('s1')
  service.takeover('s1')
  const before = service.terminalSnapshotOf('s1')
  const beforeHistory = service.historyOf('s1', agentA, {})
  const options = { source: 'agent', purpose: 'check host', requestKey: 'temp-1', actorKey: service.actorKeyFor(agentA, 'agent') }
  const result = await service.exec('s1', 'uname -a', { ...options, temporary: true })
  const fixture = fixtures.get('s1')
  assert.equal(result.via, 'temporary')
  assert.equal(result.output, 'temp:uname -a')
  assert.equal(fixture.channels.length, 1)
  assert.equal(fixture.channels[0].closed, 1, 'per-command channel is closed on success')
  assert.equal(fixture.sharedCalls.length, 0, 'occupied shared shell is never used')
  assert.equal(service.sessions.states.get('s1').control.snapshot().mode, 'human', 'control ownership is untouched')
  assert.deepEqual(service.terminalSnapshotOf('s1'), before, 'shared transcript and cursor are untouched')
  assert.deepEqual(service.historyOf('s1', agentA, {}), beforeHistory, 'shared command history is untouched')
  assert.equal(ctx.events.some(event => event.name === 'remote-exec/run-started'), false, 'temporary commands never drive UI focus events')

  const record = await service.operationRecord(result.runId)
  assert.equal(record.serviceId, 's1')
  assert.equal(record.via, 'temporary')
  assert.equal(record.outputPreview, 'temp:uname -a')
  assert.equal(record.outputStart, undefined)
  assert.equal(record.outputEnd, undefined)

  const duplicate = await service.exec('s1', 'uname -a', { ...options, temporary: true })
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.via, 'temporary')
  assert.equal(duplicate.output, 'temp:uname -a')
  assert.equal(fixture.channels.length, 1, 'requestKey replay returns the saved preview without opening a new channel')
})

test('temporary execution closes its channel on failure and exposes partial output', async t => {
  const { service, fixtures } = setup({
    s1: {
      channelExec: async (_command, _opts, entry) => {
        entry.session.push('half output')
        throw new Error('CHANNEL_LOST: channel closed')
      },
    },
  })
  service.ensureState({ id: 's1', adapter: 'tmp', endpoint: 'fixture://s1' })
  t.after(() => service.dispose())
  await service.connect('s1')
  service.takeover('s1')
  const error = await service.exec('s1', 'sleep 100', { source: 'agent', purpose: 'long task', requestKey: 'temp-fail', temporary: true }).then(() => undefined, failure => failure)
  assert.ok(error instanceof Error)
  assert.match(error.message, /CHANNEL_LOST/)
  assert.match(error.partialOutput, /half output/)
  const fixture = fixtures.get('s1')
  assert.equal(fixture.channels[0].closed, 1, 'channel closes on failure')
  const record = await service.operationRecord(error.runId)
  assert.equal(record.outcome, 'unknown')
  assert.equal(record.via, 'temporary')
})

test('temporary execution without support keeps the existing taken-over error', async t => {
  const plain = setup()
  let runtime
  plain.adapter.connect = async () => {
    const session = fakeSession()
    runtime = { ...session, terminalReady: true, async ensureTerminal() {} }
    return runtime
  }
  plain.service.ensureState({ id: 's1', adapter: 'tmp', endpoint: 'fixture://s1' })
  t.after(() => plain.service.dispose())
  await plain.service.connect('s1')
  plain.service.takeover('s1')
  const tools = createToolHandlers(plain.ctx, plain.service, compileCommandPolicy({ policy: 'auto' }))
  await assert.rejects(async () => tools.remote_exec({ service: 's1', command: 'whoami', purpose: 'check user', timeout_ms: 2000 }, { agent: agentA }), /taken over|Terminal/i)
  assert.equal(await plain.service.operationRecords().then(rows => rows.filter(row => row.via === 'temporary').length), 0)
})

test('AI tools run on a temporary channel when another AI session holds the shared shell', async t => {
  const { ctx, service, fixtures } = setup()
  service.ensureState({ id: 's1', adapter: 'tmp', endpoint: 'fixture://s1' })
  service.ensureState({ id: 's2', adapter: 'tmp', endpoint: 'fixture://s2' })
  t.after(() => service.dispose())
  await service.connect('s1')
  await service.connect('s2')
  const held = service.acquire('s1', agentA)
  const before = service.terminalSnapshotOf('s1')
  const tools = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'auto' }))

  const result = await tools.remote_exec({ service: 's1', command: 'whoami', purpose: 'check user', timeout_ms: 2000, requestKey: 'ai-temp-1' }, { agent: agentB })
  assert.equal(result.ok, true)
  assert.equal(result.via, 'temporary')
  assert.equal(result.serviceId, 's1')
  assert.equal(result.temporaryReason, '另一个 AI 会话正在使用该终端')
  assert.match(result.instruction, /临时会话执行/)
  assert.match(result.instruction, /默认目录/)
  assert.equal(fixtures.get('s1').channels.length, 1)
  assert.equal(fixtures.get('s1').channels[0].closed, 1)
  assert.equal(fixtures.get('s1').sharedCalls.length, 0)
  assert.equal(service.sessions.states.get('s1').control.holder(), agentA, 'the first AI session keeps its control')
  assert.deepEqual(service.terminalSnapshotOf('s1'), before)

  const many = await tools.remote_exec_many({
    commands: [
      { service: 's1', command: 'hostname', purpose: 'check host', timeout_ms: 2000 },
      { service: 's2', command: 'date', purpose: 'check time', timeout_ms: 2000 },
    ],
  }, { agent: agentB })
  assert.equal(many[0].via, 'temporary')
  assert.equal(many[0].ok, true)
  assert.equal(many[1].via, undefined)
  assert.equal(many[1].ok, true)
  assert.equal(fixtures.get('s1').channels.length, 2, 'batch occupied row opens its own one-shot channel')
  assert.equal(fixtures.get('s2').sharedCalls.includes('date'), true, 'free row keeps using the shared shell')
  service.release('s1', held)
})

test('connection runtime tracks auxiliary channels and closes them with the source transport', async () => {
  let ends = 0
  const source = fakeSession()
  source.close = async () => {}
  const rawChannels = []
  const runtime = createConnectionRuntime(
    async () => source,
    async () => ({ close: async () => {} }),
    () => { ends++ },
    undefined,
    undefined,
    async signal => {
      if (signal?.aborted) throw abortedError()
      const channel = fakeSession()
      let closed = 0
      channel.close = async () => { closed++ }
      rawChannels.push({ channel, closeCount: () => closed })
      return channel
    },
  )
  await runtime.ensureTerminal()
  const first = await runtime.openChannel()
  const second = await runtime.openChannel()
  assert.ok(first && second)
  await first.close()
  assert.equal(rawChannels[0].closeCount(), 1)
  await runtime.close()
  assert.equal(ends, 1)
  assert.equal(rawChannels[1].closeCount(), 1, 'closing the runtime also closes still-open auxiliary channels')
  await assert.rejects(runtime.openChannel(), /CONNECTION_LOST/)
  const aborted = new AbortController()
  aborted.abort(abortedError())
  await assert.rejects(runtime.openChannel(aborted.signal), /CONNECTION_LOST|aborted/i)
})