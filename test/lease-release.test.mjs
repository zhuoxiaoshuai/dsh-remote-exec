import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { TerminalControl } from '../src/terminal-control.ts'
import { fakeSession } from './helpers/session.mjs'

const agent = { id: 'host-agent' }
const settle = () => new Promise(resolve => setImmediate(resolve))

function fixture(t, options = {}) {
  const events = []
  const ctx = {
    emit(type, payload) { events.push([type, payload]) },
    get() { return { async request() { return 'allowed-once' } } },
    tools: { register() {} },
  }
  const adapter = { kind: 'lease', async connect() {
    let session
    session = fakeSession(options.exec ? (command, opts) => options.exec(session, command, opts) : undefined)
    return session
  } }
  const service = new RemoteExecService(ctx, { adapters: [adapter], ...options.config })
  service.ensureState({ id: 'a', endpoint: 'a', adapter: 'lease' })
  t.after(() => service.dispose())
  return { service, events, tools: createToolHandlers(ctx, service, compileCommandPolicy(options.policy ?? { policy: 'allow-all' })) }
}

test('a lease is an unforgeable one-shot handle and duplicate release cannot consume another lease', () => {
  const control = new TerminalControl(() => {})
  const owner = { id: 'agent' }
  const first = control.acquire(owner)
  const second = control.acquire(owner)
  assert.throws(() => control.check({ ...first }, false), /taken over/i)
  assert.equal(control.release(first), false)
  assert.equal(control.release(first), false)
  assert.equal(control.snapshot().mode, 'agent')
  assert.equal(control.release(second), true)
  assert.equal(control.snapshot().mode, 'idle')
  assert.equal(control.release(second), false)
})

test('batch execution releases its lease after success, denial and preparation failure', async t => {
  const f = fixture(t)
  const result = await f.tools.remote_exec_many({ commands: [{ service: 'a', command: 'pwd', purpose: 'test' }] }, { agent })
  assert.equal(result[0].ok, true)
  const other = { id: 'other-conversation' }
  const held = f.service.acquire('a', other)
  f.service.release('a', held)

  const denied = await f.tools.remote_exec_many({ commands: [{ service: 'a', command: 'rm -rf /', purpose: 'test' }] }, { agent })
  assert.equal(denied[0].ok, false)
  const afterDenial = f.service.acquire('a', other)
  f.service.release('a', afterDenial)

  const invalid = await f.tools.remote_exec_many({ commands: [
    { service: 'a', command: 'pwd', purpose: 'test' },
    { service: 'missing', command: 'pwd', purpose: 'test' },
  ] }, { agent })
  assert.equal(invalid[1].ok, false)
  const afterPreparationFailure = f.service.acquire('a', other)
  f.service.release('a', afterPreparationFailure)
})

test('interactive start releases its lease when approval transition, cancellation, or policy fails', async t => {
  const scenarios = [
    { name: 'entering approval fails', failAt: 1, expected: /approval transition 1 failed/ },
    { name: 'leaving approval fails', failAt: 2, expected: /approval transition 2 failed/ },
    { name: 'caller cancels during approval', cancel: true, expected: /cancelled by caller/ },
    { name: 'command policy denies start', command: 'rm -rf /', expected: /硬性拒绝/ },
  ]
  for (const scenario of scenarios) {
    await t.test(scenario.name, async t => {
      const f = fixture(t, { policy: scenario.command ? {} : { policy: 'allow-all' } })
      const controller = new AbortController()
      const operationApproval = f.service.operationApproval.bind(f.service)
      let transitions = 0
      f.service.operationApproval = async (runId, awaiting) => {
        transitions++
        if (transitions === scenario.failAt) throw new Error(`approval transition ${transitions} failed`)
        const record = await operationApproval(runId, awaiting)
        if (scenario.cancel) controller.abort(new Error('cancelled by caller'))
        return record
      }
      await assert.rejects(
        f.tools.remote_terminal({ service: 'a', action: 'start', command: scenario.command ?? 'pwd', purpose: 'test' }, { agent, signal: controller.signal }),
        scenario.expected,
      )
      const records = await f.service.operationRecords('a')
      assert.equal(records.length, 1)
      assert.equal(records[0].phase, 'settled')
      assert.equal(records[0].outcome, 'not-run')
      const other = f.service.acquire('a', { id: 'other-conversation' })
      f.service.release('a', other)
    })
  }
})

test('completed interactive reads report nonzero exits as failure', async t => {
  const f = fixture(t, { exec: async () => ({ output: 'failed', exitCode: 7 }) })
  const result = await f.tools.remote_terminal({ service: 'a', action: 'start', command: 'false', purpose: 'test' }, { agent })
  assert.equal(result.status, 'completed')
  assert.equal(result.exitCode, 7)
  assert.equal(result.ok, false)
})

test('should release the lease and broadcast idle control after a successful one-shot exec', async t => {
  const f = fixture(t)
  await f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test' }, { agent })
  const idle = f.events.filter(([type]) => type === 'remote-exec/control').map(([, payload]) => payload.control)
  assert.ok(idle.some(control => control.mode === 'idle'))
  const other = f.service.acquire('a', { id: 'other-conversation' })
  f.service.release('a', other)
})

test('should still release the lease when the exec fails with a timeout', async t => {
  const f = fixture(t, { config: { execTimeoutMs: 1_000 }, exec: () => new Promise(() => {}) })
  const result = await f.tools.remote_exec({ service: 'a', command: 'sleep 100', purpose: 'test' }, { agent })
  assert.equal(result.ok, false)
  const other = f.service.acquire('a', { id: 'other-conversation' })
  f.service.release('a', other)
})

test('should not fail or steal control when a takeover invalidates the lease mid-run', async t => {
  const f = fixture(t, { exec: () => new Promise(() => {}) })
  const running = f.tools.remote_exec({ service: 'a', command: 'sleep 100', purpose: 'test' }, { agent })
  await settle()
  f.service.takeover('a')
  await assert.rejects(running, /taken over/)
  await assert.rejects(async () => f.service.acquire('a', { id: 'other-conversation' }), /taken over/i)
  assert.equal(f.service.controlOf('a').mode, 'human')
})

test('should not take over a running interactive task when exec is rejected', async t => {
  const f = fixture(t, { exec: () => new Promise(() => {}) })
  const started = await f.tools.remote_terminal({ service: 'a', action: 'start', command: 'read x', purpose: 'test' }, { agent })
  assert.equal(started.status, 'running')
  await assert.rejects(f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test' }, { agent }), /Interactive task is running/)
  // 被拒的 exec 没有真正执行，绝不能把正在跑的交互任务接管掉。
  const after = await f.service.readTerminal('a', agent)
  assert.equal(after.status, 'running')
  assert.equal(f.service.controlOf('a').mode, 'agent')
})

test('should keep the second queued exec alive when the first one settles', async t => {
  let finishFirst
  const first = new Promise(resolve => { finishFirst = resolve })
  const f = fixture(t, {
    exec: async (_session, command) => {
      if (command === 'first') await first
      return { output: command, exitCode: 0 }
    },
  })
  const one = f.tools.remote_exec({ service: 'a', command: 'first', purpose: 'test' }, { agent })
  await settle()
  const two = f.tools.remote_exec({ service: 'a', command: 'second', purpose: 'test' }, { agent })
  await settle()
  finishFirst()
  const [a, b] = await Promise.all([one, two])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(b.output, 'second')
})
