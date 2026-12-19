import test from 'node:test'
import assert from 'node:assert/strict'
import { TerminalStream, TerminalStreamPool, STREAM_ATTACHMENT_TIMEOUT_MS, STREAM_PENDING_INPUT_BYTES, STREAM_SNAPSHOT_TIMEOUT_MS, terminalStreamKey } from '../src/client/terminal-stream.ts'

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
const resizesSent = () => FakeWebSocket.instances.flatMap(socket => socket.sent.filter(frame => frame.type === 'resize'))

/** 模拟浏览器文档焦点：后台窗口/iframe 不应推动 PTY 尺寸。 */
function setDocumentFocus(focused) {
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document')
  const previous = globalThis.document
  globalThis.document = { hasFocus: () => focused }
  return () => {
    if (hadDocument) globalThis.document = previous
    else delete globalThis.document
  }
}

test('v2 stream drops old generations, recovers cursor gaps, and binds input to the current shell', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1'), a = viewer(), errors = []
  a.error = text => errors.push(text)
  stream.attach(a); last().open()
  last().message({ type: 'attached', streamVersion: 2, transcript: 'abc', generation: 3, cursor: 3 })
  last().message({ type: 'output', data: 'd', generation: 3, cursor: 4 })
  last().message({ type: 'output', data: 'stale', generation: 2, cursor: 9 })
  assert.deepEqual(a.written, ['d'])
  stream.input('ls\r')
  assert.equal(last().sent.at(-1).generation, 3)
  last().message({ type: 'output', data: 'gap', generation: 3, cursor: 8 })
  assert.equal(last().sent.at(-1).type, 'stream-sync')
  const pending = last().sent.length
  stream.input('danger\r')
  last().message({ type: 'output', data: 'later', generation: 3, cursor: 13 })
  assert.equal(last().sent.length, pending)
  last().message({ type: 'attached', streamVersion: 2, transcript: 'abcdefghijklm', generation: 3, cursor: 13 })
  assert.equal(stream.transcript(), 'abcdefghijklm')
  last().message({ type: 'output', data: 'new shell', generation: 4, cursor: 9 })
  assert.equal(last().sent.at(-1).type, 'stream-sync')
  last().message({ type: 'attached', streamVersion: 2, transcript: 'new shell', generation: 4, cursor: 9 })
  stream.input('pwd\r')
  assert.equal(last().sent.at(-1).generation, 4)
  assert.equal(errors.length, 2)
  stream.dispose()
})

test('v2 reconnect replays a bounded tail and reapplies the preferred geometry even at the same size', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1'), a = viewer()
  stream.attach(a); last().open()
  last().message({ type: 'attached', streamVersion: 2, transcript: 'one', generation: 3, cursor: 3 })
  stream.requestResize(a, 80, 24)
  const old = last()
  stream.reconnect(); last().open()
  last().message({ type: 'attached', streamVersion: 2, transcript: 'tail', generation: 1, cursor: 100, startCursor: 96, truncated: true })
  assert.ok(stream.transcript().includes('Earlier output was truncated'))
  assert.equal(last().sent.at(-1).type, 'resize')
  assert.equal(last().sent.at(-1).generation, 1, 'Host restart establishes a new baseline on a new socket')
  old.message({ type: 'output', data: 'stale', generation: 3, cursor: 8 })
  assert.ok(!stream.transcript().includes('stale'))
  stream.dispose()
})

test('should replay the same transcript and live output to every viewer when multiple viewports attach', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const a = viewer(), b = viewer()
  stream.attach(a)
  stream.attach(b)
  last().open()
  assert.deepEqual(last().sent[0], { type: 'open', serviceId: 'svc-1', streamVersion: 2 })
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

test('malformed terminal frames become visible renderer errors and trigger recovery', () => {
  for (const [frame, message] of [
    [{ type: 'attached', transcript: 42 }, '终端回放数据格式无效'],
    [{ type: 'output', data: { text: 'bad' } }, '终端输出数据格式无效'],
    [{ type: 'status', status: 'error', error: { text: 'bad' } }, '终端状态数据格式无效'],
    [{ type: 'error', message: 42 }, '终端错误数据格式无效'],
  ]) {
    FakeWebSocket.reset()
    const stream = new TerminalStream('ws://x', 'svc-1')
    const errors = []
    const row = viewer(); row.error = text => errors.push(text)
    stream.attach(row)
    last().open()
    const broken = last()
    broken.message(frame)
    assert.equal(errors[0], message)
    assert.equal(errors.at(-1), '终端显示连接已断开，正在恢复回放')
    assert.equal(broken.readyState, FakeWebSocket.CLOSED)
    stream.dispose()
  }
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

test('should force one resize when a viewport gains focus even at an unchanged size', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const a = viewer()
  stream.attach(a)
  last().open()
  last().message({ type: 'attached', transcript: '' })
  stream.focus(a, 80, 24)
  assert.equal(resizesSent().length, 1)
  // 真实焦点/点击：同样尺寸也要再发一次，让服务端记录到最新的活跃连接。
  stream.focus(a, 80, 24, true)
  assert.equal(resizesSent().length, 2)
  assert.deepEqual(resizesSent().at(-1), { type: 'resize', cols: 80, rows: 24 })
  // 普通打字只声明权威，不重复发送未变化的尺寸。
  stream.focus(a, 80, 24)
  assert.equal(resizesSent().length, 2)
  stream.dispose()
})

test('should let only the current authoritative viewport reassert geometry when the window refocuses', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const a = viewer(), b = viewer()
  a.visible = () => true
  b.visible = () => true
  stream.attach(a)
  stream.attach(b)
  last().open()
  last().message({ type: 'attached', transcript: '' })
  stream.focus(b, 120, 40)
  const before = resizesSent().length
  // 窗口重新聚焦：两个可见视口都会收到事件，但只有当前权威视口重发。
  stream.reassert(a, 80, 24)
  stream.reassert(b, 120, 40)
  assert.deepEqual(resizesSent().slice(before), [{ type: 'resize', cols: 120, rows: 40 }])
  stream.dispose()
})

test('should not let a hidden viewport steal resize authority when it is focused', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const visible = viewer(), hidden = viewer()
  visible.visible = () => true
  hidden.visible = () => false
  stream.attach(visible)
  stream.attach(hidden)
  last().open()
  last().message({ type: 'attached', transcript: '' })
  stream.focus(visible, 80, 24)
  // 隐藏视口即使拿到真实焦点/点击，也不能 promote 或发送尺寸。
  stream.focus(hidden, 200, 60, true)
  stream.reassert(hidden, 200, 60)
  assert.deepEqual(resizesSent().at(-1), { type: 'resize', cols: 80, rows: 24 })
  stream.dispose()
})

test('should keep a background document from overriding or replaying its narrow geometry', () => {
  FakeWebSocket.reset()
  const restoreFocus = setDocumentFocus(false)
  const stream = new TerminalStream('ws://x', 'svc-1')
  const a = viewer()
  try {
    stream.attach(a)
    last().open()
    last().message({ type: 'attached', transcript: '' })
    // 后台文档里的 fit/点击都不推送尺寸，但保留为重新聚焦时的目标尺寸。
    stream.requestResize(a, 40, 12)
    stream.focus(a, 40, 12, true)
    assert.deepEqual(resizesSent(), [])
    // 重连后的 attached 同样不能把窄尺寸覆盖回活跃窗口。
    stream.reconnect()
    last().open()
    last().message({ type: 'attached', transcript: '' })
    assert.deepEqual(resizesSent(), [])
    // 文档重新获得焦点后才补发自己的尺寸。
    restoreFocus()
    stream.focus(a, 40, 12, true)
    assert.deepEqual(last().sent.at(-1), { type: 'resize', cols: 40, rows: 12 })
  } finally {
    restoreFocus()
    stream.dispose()
  }
})

test('should fall back to the most recently active remaining viewport when the active one detaches', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const a = viewer(), b = viewer(), c = viewer()
  a.size = () => ({ cols: 64, rows: 20 })
  b.size = () => ({ cols: 120, rows: 40 })
  c.size = () => ({ cols: 90, rows: 25 })
  stream.attach(a)
  stream.attach(b)
  stream.attach(c)
  last().open()
  last().message({ type: 'attached', transcript: '' })
  stream.focus(b, 120, 40)
  // 非权威视口断开不影响当前权威尺寸。
  stream.detach(a)
  assert.deepEqual(last().sent.at(-1), { type: 'resize', cols: 120, rows: 40 })
  // 权威视口断开：回退到剩余最近活跃视口并重新上报它的尺寸。
  stream.detach(b)
  assert.deepEqual(last().sent.at(-1), { type: 'resize', cols: 90, rows: 25 })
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

test('buffers input in order until the current socket is attached', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  stream.input('before-open')
  last().open()
  stream.input('before-attached')
  assert.equal(last().sent.some(frame => frame.type === 'input'), false)
  last().message({ type: 'attached', streamVersion: 2, transcript: '', generation: 7, cursor: 0 })
  assert.deepEqual(last().sent.filter(frame => frame.type === 'input'), [
    { type: 'input', data: 'before-open', generation: 7 },
    { type: 'input', data: 'before-attached', generation: 7 },
  ])
  stream.input('after-attached')
  assert.deepEqual(last().sent.at(-1), { type: 'input', data: 'after-attached', generation: 7 })
  stream.dispose()
})

test('a failed initial handshake discards buffered input and does not replay it into a later socket', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1'), errors = []
  const row = viewer(); row.error = message => errors.push(message)
  stream.attach(row)
  stream.input('old-shell-command\r')
  const first = last(); first.open(); first.drop()
  assert.ok(errors.includes('终端连接已断开，未发送的输入已丢弃；请重连后重新输入'))
  stream.input('between-sockets')
  assert.match(errors.at(-1), /输入已丢弃/)
  t.mock.timers.tick(2000)
  const second = last(); second.open()
  second.message({ type: 'attached', streamVersion: 2, transcript: '', generation: 8, cursor: 0 })
  assert.deepEqual(second.sent.filter(frame => frame.type === 'input'), [])
  stream.dispose()
})

test('reconnect after the first attachment never buffers input for the new shell generation', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1'), errors = []
  const row = viewer(); row.error = message => errors.push(message)
  stream.attach(row)
  last().open()
  last().message({ type: 'attached', streamVersion: 2, transcript: '', generation: 1, cursor: 0 })
  stream.reconnect()
  const second = last(); second.open()
  stream.input('must-not-replay\r')
  assert.match(errors.at(-1), /输入已丢弃/)
  second.message({ type: 'attached', streamVersion: 2, transcript: '', generation: 2, cursor: 0 })
  assert.deepEqual(second.sent.filter(frame => frame.type === 'input'), [])
  stream.input('fresh\r')
  assert.deepEqual(second.sent.at(-1), { type: 'input', data: 'fresh\r', generation: 2 })
  stream.dispose()
})

test('bounds pending input by UTF-8 bytes and keeps the oldest complete inputs', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1'), errors = []
  const row = viewer(); row.error = message => errors.push(message)
  stream.attach(row)
  const accepted = '界'.repeat(Math.floor(STREAM_PENDING_INPUT_BYTES / 3)) + 'a'.repeat(STREAM_PENDING_INPUT_BYTES % 3)
  stream.input(accepted)
  stream.input('dropped')
  assert.equal(errors.length, 1)
  last().open()
  last().message({ type: 'attached', transcript: '' })
  assert.deepEqual(last().sent.filter(frame => frame.type === 'input').map(frame => frame.data), [accepted])
  stream.dispose()
})

test('times out missing attachment and only resets backoff after attached', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const first = last(); first.open()
  t.mock.timers.tick(STREAM_ATTACHMENT_TIMEOUT_MS)
  assert.equal(first.readyState, FakeWebSocket.CLOSED)
  t.mock.timers.tick(1999)
  assert.equal(FakeWebSocket.instances.length, 1)
  t.mock.timers.tick(1)
  const second = last(); second.open()
  t.mock.timers.tick(STREAM_ATTACHMENT_TIMEOUT_MS)
  assert.equal(second.readyState, FakeWebSocket.CLOSED)
  t.mock.timers.tick(3999)
  assert.equal(FakeWebSocket.instances.length, 2)
  t.mock.timers.tick(1)
  const third = last(); third.open()
  third.message({ type: 'attached', transcript: '' })
  t.mock.timers.tick(STREAM_ATTACHMENT_TIMEOUT_MS * 2)
  assert.equal(third.readyState, FakeWebSocket.OPEN)
  third.drop()
  t.mock.timers.tick(2000)
  assert.notEqual(last(), third, 'a previously attached stream resumes at the initial retry delay')
  stream.dispose()
})

test('retries missing stream snapshots and reconnects after the retry budget', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1'), errors = []
  const row = viewer(); row.error = message => errors.push(message)
  stream.attach(row)
  const first = last(); first.open()
  first.message({ type: 'attached', streamVersion: 2, transcript: '', generation: 1, cursor: 0 })
  first.message({ type: 'output', data: 'gap', generation: 1, cursor: 4 })
  assert.equal(first.sent.filter(frame => frame.type === 'stream-sync').length, 1)
  t.mock.timers.tick(STREAM_SNAPSHOT_TIMEOUT_MS)
  assert.equal(first.sent.filter(frame => frame.type === 'stream-sync').length, 2)
  t.mock.timers.tick(STREAM_SNAPSHOT_TIMEOUT_MS)
  assert.equal(first.sent.filter(frame => frame.type === 'stream-sync').length, 3)
  t.mock.timers.tick(STREAM_SNAPSHOT_TIMEOUT_MS)
  assert.equal(first.readyState, FakeWebSocket.CLOSED)
  assert.ok(errors.some(message => message.includes('多次超时')))
  t.mock.timers.tick(2000)
  const second = last()
  assert.notEqual(second, first)
  second.open()
  second.message({ type: 'attached', streamVersion: 2, transcript: 'recovered', generation: 2, cursor: 9 })
  assert.equal(stream.transcript(), 'recovered')
  stream.dispose()
})

test('snapshot retries stop as soon as an attached frame recovers the stream', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  stream.attach(viewer())
  const socket = last(); socket.open()
  socket.message({ type: 'attached', streamVersion: 2, transcript: '', generation: 1, cursor: 0 })
  socket.message({ type: 'output', data: 'gap', generation: 1, cursor: 4 })
  t.mock.timers.tick(STREAM_SNAPSHOT_TIMEOUT_MS)
  assert.equal(socket.sent.filter(frame => frame.type === 'stream-sync').length, 2)
  socket.message({ type: 'attached', streamVersion: 2, transcript: 'complete', generation: 1, cursor: 8 })
  t.mock.timers.tick(STREAM_SNAPSHOT_TIMEOUT_MS * 4)
  assert.equal(socket.sent.filter(frame => frame.type === 'stream-sync').length, 2)
  assert.equal(socket.readyState, FakeWebSocket.OPEN)
  stream.dispose()
})

test('resync asks the host for one fresh snapshot while already synchronizing', () => {
  FakeWebSocket.reset()
  const stream = new TerminalStream('ws://x', 'svc-1')
  const row = viewer()
  stream.attach(row)
  const socket = last()
  socket.open()
  socket.message({ type: 'attached', streamVersion: 2, transcript: 'old', generation: 1, cursor: 3 })
  stream.resync()
  assert.deepEqual(socket.sent.at(-1), { type: 'stream-sync' })
  stream.resync()
  assert.equal(socket.sent.filter(frame => frame.type === 'stream-sync').length, 1)
  socket.message({ type: 'attached', streamVersion: 2, transcript: 'fresh tail', generation: 1, cursor: 10 })
  assert.equal(row.replayed.at(-1), 'fresh tail')
  stream.dispose()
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

test('retain uses the same workspace keys and disposal clears transcript and snapshot timers', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  FakeWebSocket.reset()
  assert.equal(terminalStreamKey('workspace', 'svc-a'), 'workspace\u0000svc-a')
  const pool = new TerminalStreamPool(() => 'ws://x')
  const kept = pool.stream('workspace', 'kept'), removed = pool.stream('workspace', 'removed')
  const socket = last()
  removed.attach(viewer()); kept.attach(viewer())
  socket.open()
  socket.message({ type: 'attached', streamVersion: 2, transcript: 'history', generation: 1, cursor: 7 })
  socket.message({ type: 'output', data: 'gap', generation: 1, cursor: 11 })
  assert.ok(removed.transcript().includes('history'))
  pool.retain('workspace', ['kept'])
  assert.equal(removed.transcript(), '')
  assert.equal(socket.readyState, FakeWebSocket.CLOSED)
  t.mock.timers.tick(STREAM_SNAPSHOT_TIMEOUT_MS * 4)
  assert.equal(FakeWebSocket.instances.length, 2, 'disposed snapshot/backoff timers must not reconnect')
  assert.equal(kept.transcript(), '')
  pool.disposeAll()
})
