import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers, toExecResult } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

const agent = { id: 'host-agent' }

function fixture(t, options = {}) {
  const sessions = []
  const ctx = {
    emit() {},
    get(name) { return name === 'jobs' ? options.jobs : { async request() { return options.verdict ?? 'allowed-once' } } },
    tools: { register() {} },
  }
  const adapter = {
    kind: 'result',
    async connect() {
      let session
      session = fakeSession(options.exec ? () => options.exec(session) : undefined)
      sessions.push(session)
      return session
    },
  }
  const service = new RemoteExecService(ctx, { adapters: [adapter], ...options.config })
  service.ensureState({ id: 'a', endpoint: 'a', adapter: 'result' })
  t.after(() => service.dispose())
  return { service, sessions, tools: createToolHandlers(ctx, service, compileCommandPolicy(options.policy)) }
}

test('should shape a successful one-shot result with ok and exitCode when the command exits 0', () => {
  const result = toExecResult('a', { output: 'ok', exitCode: 0, truncated: false, runId: 'run-1' })
  assert.equal(result.serviceId, 'a')
  assert.equal(result.ok, true)
  assert.equal(result.exitCode, 0)
  assert.equal(result.output, 'ok')
  assert.equal('error' in result, false)
})

test('should shape a non-zero exit as ok:false without inventing an error when exitCode is 2', () => {
  const result = toExecResult('a', { output: 'bad', exitCode: 2 })
  assert.equal(result.ok, false)
  assert.equal(result.exitCode, 2)
  assert.equal('error' in result, false)
  assert.match(result.instruction, /退出码 2/)
})

test('should return ok:false with partial output instead of throwing when the command times out', async t => {
  const f = fixture(t, {
    config: { execTimeoutMs: 1_000 },
    exec(session) { session.push('partial-line\r\n'); return new Promise(() => {}) },
  })
  const result = await f.tools.remote_exec({ service: 'a', command: 'sleep 100', purpose: 'test' }, { agent })
  assert.equal(result.ok, false)
  assert.equal(result.exitCode, null)
  assert.match(result.output, /partial-line/)
  assert.match(result.error, /timed out/)
  assert.match(result.instruction, /核实/)
  assert.equal(result.outcome, 'unknown')
})

test('should report truncated:true on a failed exec when the partial output was clipped', async t => {
  const f = fixture(t, {
    config: { execTimeoutMs: 1_000, maxOutputChars: 100 },
    // 失败时截断落在 partialOutput 上，只查 output 会漏掉标记。
    exec(session) { session.push('x'.repeat(500)); return new Promise(() => {}) },
  })
  const result = await f.tools.remote_exec({ service: 'a', command: 'sleep 100', purpose: 'test' }, { agent })
  assert.equal(result.ok, false)
  assert.equal(result.truncated, true)
  assert.match(result.output, /truncated/)
})

test('should return ok:true from the real tool entry when the command succeeds', async t => {
  const f = fixture(t)
  const result = await f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test' }, { agent })
  assert.equal(result.ok, true)
  assert.equal(result.exitCode, 0)
  assert.equal(result.output, 'ok')
  assert.equal(result.truncated, false)
})

test('should keep ok:true on a duplicate request without running the command twice', async t => {
  let runs = 0
  const f = fixture(t, { exec: async () => { runs++; return { output: 'ok', exitCode: 0 } } })
  const first = await f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test', requestKey: 'once' }, { agent })
  const second = await f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test', requestKey: 'once' }, { agent })
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(second.duplicate, true)
  assert.equal(runs, 1)
})

test('explicit background command uses the original one-shot route when its controller is absent', async t => {
  let registrations = 0
  let commands = 0
  const f = fixture(t, {
    jobs: { start() { registrations++; throw Object.assign(new Error('unavailable'), { code: 'JOB_CONTROLLER_UNAVAILABLE' }) } },
    exec: async () => { commands++; return { output: 'fixture output', exitCode: 0 } },
  })
  const reply = await f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test', background: true }, {
    agent, callId: 'command-call', rootCallId: 'command-root',
  })
  assert.equal(registrations, 1)
  assert.equal(commands, 1)
  assert.equal(reply.ok, true)
  assert.equal(reply.output, 'fixture output')
  assert.equal(reply.jobId, undefined)
})

test('a denied background command never dispatches and keeps the original operation record', async t => {
  let hook
  let commands = 0
  const f = fixture(t, {
    policy: { denyPatterns: ['fixture-deny'] },
    jobs: { start(spec) { hook = spec.run({ id: 'remote-command-policy', updateProgress() {} }); return 'remote-command-policy' } },
    exec: async () => { commands++; return { output: 'must not execute', exitCode: 0 } },
  })
  const reply = await f.tools.remote_exec({ service: 'a', command: 'echo fixture-deny', purpose: 'test', background: true }, {
    agent, callId: 'command-call', rootCallId: 'command-root',
  })
  assert.equal(reply.jobId, 'remote-command-policy')
  const terminal = await hook.done
  assert.equal(terminal.status, 'failed')
  const result = JSON.parse(terminal.result)
  assert.equal(result.outcome, 'not-run')
  const operation = await f.service.operationRecord(result.runId)
  assert.equal(operation.dispatch, 'not-started')
  assert.equal(commands, 0)
})

test('should report truncated:true from the real tool entry when the output was clipped', async t => {
  const text = 'x'.repeat(500)
  // 真实 PTY 适配器先推送输出到终端缓冲，再以同一份输出结算；duplicate 回放走的就是缓冲切片。
  const f = fixture(t, { config: { maxOutputChars: 100 }, exec(session) { session.push(text); return Promise.resolve({ output: text, exitCode: 0 }) } })
  const result = await f.tools.remote_exec({ service: 'a', command: 'seq', purpose: 'test', requestKey: 'clip' }, { agent })
  assert.equal(result.ok, true)
  assert.equal(result.truncated, true)
  assert.match(result.output, /truncated/)
  // 重复请求拿回的是缓存输出，也必须带上 truncated，否则 AI 会把半截结果当完整。
  const duplicate = await f.tools.remote_exec({ service: 'a', command: 'seq', purpose: 'test', requestKey: 'clip' }, { agent })
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.truncated, true)
})

test('should enforce the default output budget when no config is supplied', async t => {
  const text = 'x'.repeat(10_000)
  // 不传 maxOutputChars：走的就是默认预算，防止有人把默认值改回 40k 而测试仍全绿。
  const f = fixture(t, { exec() { return Promise.resolve({ output: text, exitCode: 0 }) } })
  const result = await f.tools.remote_exec({ service: 'a', command: 'cat huge.log', purpose: 'test' }, { agent })
  assert.equal(result.truncated, true)
  assert.ok(result.output.length <= 4_000, `output ${result.output.length}`)
  assert.ok(result.omittedChars >= 6_000, `omitted ${result.omittedChars}`)
})

test('should report how much output was dropped when the result is clipped', async t => {
  const text = 'x'.repeat(500)
  const f = fixture(t, { config: { maxOutputChars: 100 }, exec() { return Promise.resolve({ output: text, exitCode: 0 }) } })
  const result = await f.tools.remote_exec({ service: 'a', command: 'seq', purpose: 'test' }, { agent })
  assert.equal(result.truncated, true)
  assert.equal(typeof result.omittedChars, 'number')
  assert.ok(result.omittedChars > 0)
  // 截断必须给出下一步，而不是让模型原样重跑同一条命令。
  assert.match(result.instruction, /remote_log|收窄/)
})

test('should pass omittedChars through toExecResult and keep the verification instruction', () => {
  const result = toExecResult('a', { output: 'head…tail', exitCode: 0, truncated: true, omittedChars: 812 })
  assert.equal(result.truncated, true)
  assert.equal(result.omittedChars, 812)
  assert.match(result.instruction, /812/)
})

test('should give interactive start the same ok and instruction envelope as read', async t => {
  const f = fixture(t, { exec: () => new Promise(() => {}) })
  const started = await f.tools.remote_terminal({ service: 'a', action: 'start', command: 'read x', purpose: 'test' }, { agent })
  assert.equal(started.ok, true)
  assert.match(started.instruction, /read/)
})

test('should still reject when a command is denied by policy', async t => {
  const f = fixture(t)
  await assert.rejects(f.tools.remote_exec({ service: 'a', command: 'rm -rf /', purpose: 'test' }, { agent }), /硬性拒绝/)
})

test('should give every batch row the same shape when one row is denied', async t => {
  const f = fixture(t)
  const rows = await f.tools.remote_exec_many({ commands: [
    { service: 'a', command: 'pwd', purpose: 'ok' },
    { service: 'a', command: 'rm -rf /', purpose: 'denied' },
  ] }, { agent })
  assert.equal(rows.length, 2)
  assert.equal(rows[0].ok, true)
  assert.equal(rows[0].exitCode, 0)
  assert.equal(rows[0].output, 'ok')
  assert.equal(rows[1].ok, false)
  assert.equal(rows[1].exitCode, null)
  assert.equal(rows[1].output, '')
  assert.match(rows[1].error, /硬性拒绝/)
})
