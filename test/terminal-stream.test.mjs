import test from 'node:test'
import assert from 'node:assert/strict'
import { TerminalStream, TerminalStreamPool } from '../src/client/terminal-stream.ts'

// 客户端 TerminalStream 通过全局 WebSocket 构造连接，测试注入假实现。
class FakeWebSocket {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  static instances = []
  static reset() { FakeWebSocket.instances = [] }
  constructor(url) {
    this.url = url
    this.readyState = FakeWebSocket.CONNECTING
    this.sent = []
    FakeWebSocket.instances.push(this)
  }
  send(data) { this.sent.push(JSON.parse(data)) }
  // 连接未完成（CONNECTING）时 close 也会进入 CLOSED，与真实 WebSocket 语义一致
  close() {
    if (this.readyState !== FakeWebSocket.CLOSED) {
      this.readyState = FakeWebSocket.CLOSED
      this.onclose?.({})
    }
  }
  // 测试辅助：模拟握手完成 / 服务端推送 / 链路断开
  open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.() }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }) }
  drop() { this.readyState = FakeWebSocket.CLOSED; this.onclose?.() }
}
// 注入假 WebSocket：模块在运行时通过全局符号解析连接构造
globalThis.WebSocket = FakeWebSocket
function viewer() {
  const v = { replayed: [], written: [], statuses: [] }
  v.replay = t => v.replayed.push(t)
  v.write = d => v.written.push(d)
  v.status = (s, e) => v.statuses.push([s, e])
  return v
}
const last = () => FakeWebSocket.instances.at(-1)

test('should replay the same transcript and live output to every viewer when multiple viewports attach', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const a = viewer(), b = viewer()
  stream.attach(a)
  stream.attach(b)
  last().open()
  assert.deepEqual(last().sent[0], { type: 'open', serviceId: 'svc-1' })
  last().message({ type: 'attached', serviceId: 'svc-1', transcript: 'hello' })
  assert.deepEqual(a.replayed, ['hello'])
  assert.deepEqual(b.replayed, ['hello'])
  last().message({ type: 'output', data: 'world' })
  assert.deepEqual(a.written, ['world'])
  assert.deepEqual(b.written, ['world'])
  // 晚到的第三个视口：立即回放既有 transcript（hello+world）
  const c = viewer()
  stream.attach(c)
  assert.deepEqual(c.replayed, ['helloworld'])
  // 输入从任一视口进入同一条连接
  stream.input('ls\r')
  assert.deepEqual(last().sent.at(-1), { type: 'input', data: 'ls\r' })
  stream.dispose()
})

test('a broken terminal viewer cannot stop sibling replay or output', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const errors = []
  const bad = { replay() { throw new Error('bad replay') }, write() { throw new Error('bad write') }, status() {}, error(message) { errors.push(message) } }
  const good = viewer()
  stream.attach(bad)
  stream.attach(good)
  last().open()
  assert.doesNotThrow(() => last().message({ type: 'attached', transcript: 'one' }))
  assert.deepEqual(good.replayed, ['one'])
  assert.doesNotThrow(() => last().message({ type: 'output', data: 'two' }))
  assert.deepEqual(good.written, ['two'])
  assert.deepEqual(errors, ['bad replay', 'bad write'])
  stream.dispose()
})

test('malformed terminal frames become visible renderer errors', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const errors = []
  const row = viewer(); row.error = message => errors.push(message)
  stream.attach(row)
  last().open()
  last().message({ type: 'attached', transcript: 42 })
  last().message({ type: 'output', data: { text: 'bad' } })
  assert.deepEqual(errors, ['终端回放数据格式无效', '终端输出数据格式无效'])
  stream.dispose()
})

test('should let only the focused viewport resize the PTY when several viewports render one stream', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const a = viewer(), b = viewer()
  stream.attach(a)
  stream.attach(b)
  last().open()
  // 首个 viewer 是默认权威
  stream.requestResize(a, 80, 24)
  assert.deepEqual(last().sent.at(-1), { type: 'resize', cols: 80, rows: 24 })
  // 非权威 viewer 的 resize 被拒绝
  stream.requestResize(b, 120, 40)
  assert.equal(last().sent.some(f => f.type === 'resize' && f.cols === 120), false)
  // 焦点切换：B 成为权威并立即上报自己的尺寸
  stream.focus(b, 120, 40)
  assert.deepEqual(last().sent.at(-1), { type: 'resize', cols: 120, rows: 40 })
  // 焦点来回切换会各上报一次自己的尺寸；相同尺寸不重复发送
  stream.focus(a, 80, 24)
  stream.focus(b, 120, 40)
  const resizes = last().sent.filter(f => f.type === 'resize')
  assert.equal(resizes.length, 4)
  // detach 权威 viewer 后自动移交
  stream.detach(a)
  stream.detach(b)
  const c = viewer()
  stream.attach(c)
  stream.requestResize(c, 64, 20)
  assert.deepEqual(last().sent.at(-1), { type: 'resize', cols: 64, rows: 20 })
  stream.dispose()
})

test('should surface status and error lines in the transcript and replay fresh history after reconnect', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const a = viewer()
  stream.attach(a)
  last().open()
  last().message({ type: 'status', serviceId: 'svc-1', status: 'offline' })
  assert.deepEqual(a.statuses, [['offline', undefined]])
  assert.equal(a.written.at(-1), '\r\n[remote-exec] Remote session disconnected\r\n')
  last().message({ type: 'error', message: 'boom' })
  assert.deepEqual(a.statuses.at(-1), ['error', 'boom'])
  // 手动重连：旧连接关闭、立即建新连接并全量回放新 transcript
  const before = FakeWebSocket.instances.length
  stream.reconnect()
  assert.equal(FakeWebSocket.instances.length, before + 1)
  const fresh = last()
  fresh.open()
  fresh.message({ type: 'attached', serviceId: 'svc-1', transcript: 'fresh-history' })
  assert.deepEqual(a.replayed.at(-1), 'fresh-history')
  stream.dispose()
  assert.equal(last().readyState, FakeWebSocket.CLOSED)
})

test('should close streams removed from the roster and keep pool reuse per conversation', () => {
  FakeWebSocket.reset()
  const pool = new TerminalStreamPool(conversationId => `ws://x/${conversationId}`)
  const a = pool.stream('conv-1', 'svc-a')
  const aAgain = pool.stream('conv-1', 'svc-a')
  pool.stream('conv-1', 'svc-b')
  const other = pool.stream('conv-2', 'svc-b')
  assert.equal(a, aAgain)
  assert.equal(FakeWebSocket.instances.length, 3)
  // instances 顺序：[svc-a@conv-1, svc-b@conv-1, svc-b@conv-2]
  const [, closed, otherSocket] = FakeWebSocket.instances
  pool.retain('conv-1', ['svc-a'])
  // conv-1 的 svc-b 被关闭，conv-2 不受影响
  assert.equal(closed.readyState, FakeWebSocket.CLOSED)
  assert.equal(otherSocket.readyState, FakeWebSocket.CONNECTING)
  assert.equal(a.socket.readyState, FakeWebSocket.CONNECTING)
  pool.retain('conv-2', ['svc-b'])
  assert.equal(otherSocket.readyState, FakeWebSocket.CONNECTING)
  pool.disposeAll()
  assert.equal(closed.readyState, FakeWebSocket.CLOSED)
  assert.equal(otherSocket.readyState, FakeWebSocket.CLOSED)
})
