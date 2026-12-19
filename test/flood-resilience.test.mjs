import assert from 'node:assert/strict'
import test from 'node:test'
import { TerminalTranscript, TERMINAL_TRANSCRIPT_CAP } from '../src/terminal-transcript.ts'
import { CommandHistory } from '../src/command-history.ts'
import { attachPtyStream } from '../src/pty-stream.ts'
import { RemoteExecService } from '../src/service.ts'
import { createConnectionRuntime } from '../src/ssh-transport.ts'
import { ConnectionCoordinator } from '../src/foundation/connection-coordinator.ts'
import { sendBounded } from '../src/visualization.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

test('chunked terminal transcript matches a rolled string and keeps tail/slice bounded', () => {
  const small = new TerminalTranscript(32)
  let reference = ''
  const chunks = ['ab', 'cdefgh', 'ijklmnopqrs', 'tuvwxyz0123456789', '\n', '0123456789abcdefghijklmnopqrstuvwxyz']
  for (let round = 0; round < 40; round++) {
    for (const chunk of chunks) {
      small.append(chunk)
      reference = (reference + chunk).slice(-32)
      assert.equal(small.length, reference.length)
      assert.equal(small.tail(10), reference.slice(-10))
      assert.equal(small.slice(3, 20), reference.slice(3, 20))
      assert.equal(small.toString(), reference)
    }
  }

  const transcript = new TerminalTranscript()
  const start = performance.now()
  let last = ''
  for (let index = 0; index < 5000; index++) {
    const chunk = `${String(index).padStart(8, '0')}-${'x'.repeat(90)}\n`
    transcript.append(chunk)
    last = (last + chunk).slice(-TERMINAL_TRANSCRIPT_CAP)
  }
  const elapsed = performance.now() - start
  assert.equal(transcript.length, TERMINAL_TRANSCRIPT_CAP)
  assert.equal(transcript.tail(16_000), last.slice(-16_000))
  assert.ok(elapsed < 1000, `transcript flood took ${elapsed.toFixed(1)}ms`)
})

test('command history batches echo under a log flood and preserves overwrite semantics', () => {
  const history = new CommandHistory()
  history.input('', 0, 'human')
  history.output('ab\bX\n', 6)
  history.input('\r', 6, 'human')
  assert.equal(history.read().entries.at(-1).text, 'aX')

  const flooded = new CommandHistory()
  flooded.input('', 0, 'human')
  const payload = 'x'.repeat(100_000) + '\n' + 'y'.repeat(100_000)
  const start = performance.now()
  flooded.output(payload, payload.length + 1)
  const elapsed = performance.now() - start
  flooded.input('\r', payload.length + 1, 'human')
  const row = flooded.read().entries.at(-1)
  // read() caps each row to the reply budget; the flood echo itself is the x run.
  assert.ok(row.text.length > 10_000)
  assert.ok(row.text.startsWith('x'.repeat(1000)))
  assert.equal(row.text.includes('y'), false)
  assert.ok(elapsed < 1000, `echo flood took ${elapsed.toFixed(1)}ms`)
})

test('PTY listener failures stay inside the connection instead of escaping to the process', t => {
  t.mock.method(console, 'warn', () => {})
  let listener
  let closes = 0
  const stream = {
    write() {},
    onStdout(fn) { listener = fn },
    onEnd() {},
    resize() {},
    close() { closes++ },
  }
  const session = attachPtyStream(stream)
  listener(Buffer.from('before handler\r\n'))
  assert.doesNotThrow(() => session.setOutputHandler(() => { throw new Error('renderer exploded') }))
  assert.doesNotThrow(() => listener(Buffer.from('during flood\r\n')))
  assert.doesNotThrow(() => listener(Buffer.from('more flood\r\n')))
  assert.doesNotThrow(() => listener(Buffer.from('after flood\r\n')))
  assert.equal(closes, 0)
  return session.close().then(() => assert.equal(closes, 1))
})

test('service output listener failure does not break transcript updates for later chunks', async t => {
  t.mock.method(console, 'warn', () => {})
  const ctx = createContext()
  ctx.on('remote-exec/terminal', () => { throw new Error('listener failed') })
  let created
  const adapter = { kind: 'stream', async connect() { created = fakeSession(); return created } }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'term', endpoint: 'ws://x', adapter: 'stream' })
  await service.connect('term')
  assert.doesNotThrow(() => created.push('tick'))
  assert.equal(service.terminalTailOf('term'), 'tick')
  assert.doesNotThrow(() => created.push('tock'))
  assert.equal(service.terminalTailOf('term'), 'ticktock')
  await service.close('term')
})

test('bounded socket send swallows transport exceptions', t => {
  t.mock.method(console, 'warn', () => {})
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send() { throw new Error('socket gone') },
    terminate() { throw new Error('already gone') },
  }
  assert.equal(sendBounded(ws, { type: 'output', data: 'x' }), false)
})

test('coordinator close starts transport teardown even when tunnel release hangs', async () => {
  const state = { spec: { id: 'target' }, status: 'online', generation: 0, shellGeneration: 0, queueGeneration: 0, lifetime: new AbortController(), session: undefined }
  let closed = 0
  state.session = { async close() { closed++ } }
  const coordinator = new ConnectionCoordinator(() => {})
  let release
  const closing = coordinator.close(state, () => new Promise(resolve => { release = resolve }))
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(closed, 1)
  release()
  await closing
})

test('runtime close ends the transport before awaiting handle cleanup', async () => {
  let ended = 0
  let finishHandle
  let handleClosed = false
  const session = {
    exec: async () => ({ output: '', exitCode: 0 }),
    input() {}, resize() {},
    async close() {},
    setOutputHandler() {}, setLifecycleHandler() {},
  }
  const runtime = createConnectionRuntime(
    async () => session,
    async () => ({ close() { handleClosed = true; return new Promise(resolve => { finishHandle = resolve }) } }),
    () => { ended++ },
  )
  await runtime.openFiles()
  const closing = runtime.close()
  assert.equal(ended, 1)
  await Promise.resolve()
  assert.equal(handleClosed, true)
  finishHandle()
  await closing
})

test('service close returns bounded even when the session close promise never settles', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(console, 'warn', () => {})
  const ctx = createContext()
  let closeCalls = 0
  const adapter = {
    kind: 'stream',
    async connect() {
      return {
        exec: async () => ({ output: '', exitCode: 0 }),
        input() {}, resize() {},
        close() { closeCalls++; return new Promise(() => {}) },
        setOutputHandler() {}, setLifecycleHandler() {},
      }
    },
  }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'term', endpoint: 'ws://x', adapter: 'stream' })
  await service.connect('term')
  const closing = service.close('term')
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(closeCalls, 1)
  assert.equal(service.statusOf('term'), 'offline')
  t.mock.timers.tick(2000)
  await closing
  assert.equal(service.statusOf('term'), 'offline')
})