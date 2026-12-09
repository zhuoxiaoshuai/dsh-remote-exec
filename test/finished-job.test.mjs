import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

const agent = { id: 'host-agent' }
const settle = () => new Promise(resolve => setImmediate(resolve))

function toolFixture(t) {
  const sessions = new Map()
  const ctx = { emit() {}, get() { return { async request() { return 'allowed-once' } } }, tools: { register() {} } }
  const service = new RemoteExecService(ctx, { adapters: [{ kind: 'test', async connect(id) {
    let resolve, reject
    const session = {
      inputs: [], closed: false,
      setOutputHandler() {},
      exec() { return new Promise((yes, no) => { resolve = yes; reject = no }) },
      finish(output = 'ok', exitCode = 0) { resolve?.({ output, exitCode }) },
      detachExec(error) { reject?.(error ?? new Error('detached')) },
      input(data) { this.inputs.push(data) }, resize() {},
      async close() { this.closed = true; reject?.(new Error('closed')) },
    }
    sessions.set(id, session); return session
  } }] })
  service.ensureState({ id: 'a', endpoint: 'a', adapter: 'test' })
  t.after(() => service.dispose())
  return { service, sessions, tools: createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'allow-all' })) }
}

test('should report idle after a one-shot exec clears the completed interactive task', async t => {
  const f = toolFixture(t)
  await f.tools.remote_terminal({ action: 'start', service: 'a', command: 'read x', purpose: 'test' }, { agent })
  f.sessions.get('a').finish('done', 0)
  await settle()
  // 没有新动作时仍能看到上一轮结果
  const kept = await f.tools.remote_terminal({ action: 'read', service: 'a' }, { agent })
  assert.equal(kept.status, 'completed')
  const run = f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test' }, { agent })
  await settle()
  f.sessions.get('a').finish('one-shot', 0)
  await run
  const after = await f.tools.remote_terminal({ action: 'read', service: 'a' }, { agent })
  assert.equal(after.status, 'idle')
  assert.equal(after.ok, true)
  assert.equal(after.instruction, '当前没有进行中的交互任务。')
  assert.equal(after.runId, undefined)
  assert.equal(after.error, undefined)
})

test('should not leak the previous interactive error into the next exec', async t => {
  const f = toolFixture(t)
  await f.tools.remote_terminal({ action: 'start', service: 'a', command: 'read x', purpose: 'test' }, { agent })
  f.sessions.get('a').detachExec(new Error('transport lost'))
  await settle()
  assert.equal((await f.tools.remote_terminal({ action: 'read', service: 'a' }, { agent })).status, 'failed')
  const run = f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test' }, { agent })
  await settle()
  f.sessions.get('a').finish('one-shot', 0)
  await run
  const after = await f.tools.remote_terminal({ action: 'read', service: 'a' }, { agent })
  assert.equal(after.status, 'idle')
  assert.equal(after.error, undefined)
})

test('should record a non-zero exit as failed with a single history row', async t => {
  let connects = 0
  const adapter = { kind: 'exit', async connect() { connects++; return fakeSession(async () => ({ output: 'bad', exitCode: 2 })) } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  service.ensureState({ id: 'a', endpoint: 'a', adapter: 'exit' })
  t.after(() => service.dispose())
  await service.connect('a')
  const outcome = await service.exec('a', 'false', { source: 'agent' })
  assert.equal(outcome.exitCode, 2)
  const history = service.historyOf('a', agent).entries.filter(entry => entry.runId === outcome.runId)
  assert.equal(history.length, 1)
  assert.equal(history[0].status, 'failed')
  assert.equal(history[0].exitCode, 2)
  assert.equal(connects, 1)
})

test('should drop a finished interactive job when a reconnect attaches a new shell', async t => {
  let connects = 0
  const sessions = []
  const service = new RemoteExecService(createContext(), { adapters: [{ kind: 'reset', async connect() {
    connects++
    const session = fakeSession(async () => ({ output: `shell-${connects}`, exitCode: 0 }))
    sessions.push(session)
    return session
  } }] })
  service.ensureState({ id: 'a', endpoint: 'a', adapter: 'reset' })
  t.after(() => service.dispose())
  await service.connect('a')
  const lease = service.acquire('a', agent)
  await service.startInteractive('a', 'cat', lease, 'test')
  service.release('a', lease)
  sessions[0].emitLifecycle({ type: 'closed', error: new Error('lost') })
  await service.exec('a', 'pwd', { source: 'agent' })
  const read = await service.readTerminal('a', agent)
  assert.equal(read.status, 'idle')
  assert.equal(read.runId, undefined)
  assert.equal(connects, 2)
})
