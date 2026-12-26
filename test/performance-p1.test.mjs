import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { createContext, listen } from './helpers/context.mjs'
import {
  latestAiExecution, shouldLocateAiExecution, aiFocusViewKey, seenAiExecutionAt, rememberAiExecutionSeen, resetAiExecutionSeen,
} from '../src/client/ai-focus.ts'
import { TerminalStreamPool } from '../src/client/terminal-stream.ts'
import { TerminalWritePump, TERMINAL_WRITE_FRAME_BUDGET_MS } from '../src/client/terminal-write-pump.ts'
import { registerVisualization, OUTPUT_BATCH_CHARS, OUTPUT_BATCH_MS } from '../src/visualization.ts'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(predicate, timeout = 2_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('timed out waiting for condition')
    await delay(5)
  }
}

test('latest AI execution ignores human work and stale services, and only locates newer runs per view', () => {
  resetAiExecutionSeen()
  const services = [{ id: 'a' }, { id: 'b' }]
  const operations = {
    human: { serviceId: 'a', actorKey: 'host:user', createdAt: '2026-12-25T10:00:00.000Z' },
    stale: { serviceId: 'gone', actorKey: 'host:agent:s1:x', createdAt: '2026-12-25T10:05:00.000Z' },
    ai: { serviceId: 'a', actorKey: 'host:agent:s1:x', createdAt: '2026-12-25T10:01:00.000Z' },
  }
  const latest = latestAiExecution(operations, services, {})
  assert.deepEqual(latest, { serviceId: 'a', at: Date.parse('2026-12-25T10:01:00.000Z') })
  assert.equal(latestAiExecution({}, [], { a: [{ time: '2026-12-25T10:01:00.000Z' }] }), undefined)
  assert.equal(shouldLocateAiExecution(latest, undefined), true)
  assert.equal(shouldLocateAiExecution(latest, latest.at), false)
  assert.equal(shouldLocateAiExecution(latest, latest.at - 1), true)
  const key = aiFocusViewKey('conv-1', 'win-1')
  rememberAiExecutionSeen(key, 100)
  rememberAiExecutionSeen(key, 50)
  assert.equal(seenAiExecutionAt(key), 100)
  rememberAiExecutionSeen(key, 200)
  assert.equal(seenAiExecutionAt(key), 200)
  assert.equal(seenAiExecutionAt(aiFocusViewKey('conv-2', 'win-1')), undefined)
  resetAiExecutionSeen()
  assert.equal(seenAiExecutionAt(key), undefined)
})

class FakeWebSocket {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  static instances = []
  constructor(url) {
    this.url = url
    this.readyState = FakeWebSocket.CONNECTING
    this.sent = []
    FakeWebSocket.instances.push(this)
  }
  send(data) { this.sent.push(JSON.parse(data)) }
  close() {
    if (this.readyState !== FakeWebSocket.CLOSED) {
      this.readyState = FakeWebSocket.CLOSED
      this.onclose?.({})
    }
  }
  open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.() }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }) }
}
globalThis.WebSocket = FakeWebSocket
const viewer = () => ({ replayed: [], written: [], replay(text) { this.replayed.push(text) }, write(text) { this.written.push(text) }, status() {} })

test('terminal stream suspend drops the socket and buffer, and resume reattaches with a fresh bounded replay', () => {
  FakeWebSocket.instances = []
  const pool = new TerminalStreamPool(conversationId => `ws://x/${conversationId}`)
  const stream = pool.stream('conv', 'a')
  const view = viewer()
  stream.attach(view)
  const first = FakeWebSocket.instances[0]
  first.open()
  first.message({ type: 'attached', streamVersion: 2, transcript: 'old', generation: 1, cursor: 3 })
  stream.input('echo hi\r')
  assert.equal(first.sent.at(-1).type, 'input')

  stream.suspend()
  assert.equal(first.readyState, FakeWebSocket.CLOSED)
  assert.equal(stream.transcript(), '', 'hidden stream releases its local transcript buffer')
  stream.input('ignored\r')
  assert.equal(FakeWebSocket.instances.length, 1, 'input while suspended neither sends nor schedules a reconnect')
  stream.suspend()
  assert.equal(FakeWebSocket.instances.length, 1, 'suspend is idempotent')

  stream.resume()
  assert.equal(FakeWebSocket.instances.length, 2, 'resume reconnects instead of reusing the destroyed socket')
  const second = FakeWebSocket.instances[1]
  second.open()
  assert.deepEqual(second.sent[0], { type: 'open', serviceId: 'a', streamVersion: 2 })
  second.message({ type: 'attached', streamVersion: 2, transcript: 'fresh tail', generation: 2, cursor: 100 })
  assert.deepEqual(view.replayed.at(-1), 'fresh tail')
  second.message({ type: 'output', data: '!', generation: 2, cursor: 101 })
  assert.deepEqual(view.written, ['!'], 'the original viewer becomes active again without rebinding')
  stream.dispose()
})

test('pool suspendInactive keeps only the visible terminal streams connected', () => {
  FakeWebSocket.instances = []
  const pool = new TerminalStreamPool(conversationId => `ws://x/${conversationId}`)
  const a = pool.stream('conv', 'a')
  const b = pool.stream('conv', 'b')
  const other = pool.stream('other', 'a')
  const live = () => FakeWebSocket.instances.filter(socket => socket.readyState !== FakeWebSocket.CLOSED)
  assert.equal(live().length, 3)
  pool.suspendInactive('conv', ['a'])
  assert.equal(live().length, 2, 'inactive same-conversation stream is suspended; other conversation is untouched')
  assert.equal(live().some(socket => socket.readyState === FakeWebSocket.OPEN || socket.readyState === FakeWebSocket.CONNECTING), true)
  assert.equal(a.transcript(), '')
  assert.equal(b.transcript(), '')
  const before = FakeWebSocket.instances.length
  pool.suspendInactive('conv', ['b'])
  assert.equal(FakeWebSocket.instances.length, before + 1, 'switching visible terminal resumes only the newly active stream')
  pool.suspendInactive('conv', [])
  assert.equal(live().length, 1, 'only the other conversation remains connected')
  assert.ok(other)
  pool.disposeAll()
  assert.equal(live().length, 0)
})

test('write pump default scheduler yields slices across animation frames under the frame budget', () => {
  const previousRaf = globalThis.requestAnimationFrame
  const frames = []
  globalThis.requestAnimationFrame = run => { frames.push(run); return frames.length }
  const writes = []
  const pump = new TerminalWritePump({
    write(data, callback) { writes.push(data); callback?.() },
    reset() {},
  }, { sliceChars: 4, maxBacklogChars: 32 })
  try {
    assert.ok(TERMINAL_WRITE_FRAME_BUDGET_MS > 0)
    pump.write('abcdefghij')
    assert.deepEqual(writes, ['abcd'], 'first slice starts immediately')
    assert.equal(frames.length, 1, 'continuation is scheduled through requestAnimationFrame')
    frames.shift()(0)
    assert.deepEqual(writes, ['abcd', 'efgh'], 'one frame runs a bounded slice batch')
    assert.equal(frames.length, 1, 'expired frame budget requeues the remaining slice for the next frame')
    frames.shift()(0)
    assert.deepEqual(writes, ['abcd', 'efgh', 'ij'], 'remaining slice drains on the following frame')
    assert.equal(frames.length, 0)
  } finally {
    pump.dispose()
    globalThis.requestAnimationFrame = previousRaf
  }
})

test('host v2 output coalesces contiguous chunks, flushes on gaps, limits, stream-sync and socket close', async t => {
  FakeWebSocket.instances = []
  const ctx = createContext()
  const service = {
    activate() {},
    list: () => [{ id: 'term', name: 'Demo', type: 'ssh', status: 'online' }],
    terminalSnapshotOf: () => ({ generation: 3, cursor: 0, transcript: '' }),
  }
  await listen(ctx.host)
  const dispose = registerVisualization(ctx, { serviceFor: () => service })
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  t.after(async () => {
    ws.terminate()
    dispose()
    await new Promise(resolve => ctx.host.close(resolve))
  })
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'open', serviceId: 'term', streamVersion: 2 }))
  await waitFor(() => messages.some(message => message.type === 'attached'))
  messages.length = 0

  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'a', generation: 3, cursor: 1 })
  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'b', generation: 3, cursor: 2 })
  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'c', generation: 3, cursor: 3 })
  await waitFor(() => messages.some(message => message.type === 'output'))
  const firstOutputs = messages.filter(message => message.type === 'output')
  assert.equal(firstOutputs.length, 1)
  assert.deepEqual(firstOutputs[0], { type: 'output', data: 'abc', generation: 3, cursor: 3 })
  await delay(OUTPUT_BATCH_MS + 15)
  assert.equal(messages.filter(message => message.type === 'output').length, 1, 'coalesced chunks produce a single frame')

  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'x', generation: 3, cursor: 8 })
  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'y', generation: 3, cursor: 9 })
  await waitFor(() => messages.filter(message => message.type === 'output').length >= 2)
  assert.deepEqual(messages.filter(message => message.type === 'output').at(-1), { type: 'output', data: 'xy', generation: 3, cursor: 9 })

  const big = 'z'.repeat(OUTPUT_BATCH_CHARS)
  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: big, generation: 3, cursor: 9 + big.length })
  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'tail', generation: 3, cursor: 9 + big.length + 4 })
  await waitFor(() => messages.filter(message => message.type === 'output').length >= 4)
  const largeOutputs = messages.filter(message => message.type === 'output').slice(-2)
  assert.equal(largeOutputs[0].data.length, OUTPUT_BATCH_CHARS)
  assert.equal(largeOutputs[0].data, big)
  assert.deepEqual(largeOutputs[1], { type: 'output', data: 'tail', generation: 3, cursor: 9 + big.length + 4 })

  messages.length = 0
  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'pre', generation: 3, cursor: 9 + big.length + 7 })
  ws.send(JSON.stringify({ type: 'stream-sync' }))
  await waitFor(() => messages.some(message => message.type === 'attached'))
  const outputIndex = messages.findIndex(message => message.type === 'output')
  const attachedIndex = messages.findIndex(message => message.type === 'attached')
  assert.ok(outputIndex >= 0 && attachedIndex > outputIndex, 'stream-sync flushes pending output before the snapshot reply')
  assert.equal(messages[outputIndex].data, 'pre')

  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'lost', generation: 3, cursor: 9 + big.length + 11 })
  ws.terminate()
  await delay(OUTPUT_BATCH_MS + 20)
})