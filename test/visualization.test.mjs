import assert from 'node:assert/strict'
import { createContext, listen } from './helpers/context.mjs'
import test from 'node:test'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { compactOperation, registerVisualization } from '../src/visualization.ts'
import { registerRemoteWindow, registerWindowSocket, windowAdmission } from '../src/host/window.ts'
const mount = (ctx, service, extra = {}) => registerVisualization(ctx, { serviceFor: () => service, ...extra })

test('attaching an offline SSH view never reconnects, but explicit reconnect still works', async t => {
  const ctx = createContext()
  let connects = 0
  const service = { activate() {},
    list: () => [{ id: 'ssh-offline', type: 'ssh', status: 'offline' }],
    terminalTailOf: () => 'old shell output',
    statusOf: () => 'offline',
    async connect() { connects++ },
  }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'open', serviceId: 'ssh-offline' }))
  await waitFor(() => messages.some(m => m.type === 'status'))
  assert.equal(connects, 0)
  assert.equal(messages.find(m => m.type === 'status').status, 'offline')
  ws.send(JSON.stringify({ type: 'reconnect', requestId: 'retry', serviceId: 'ssh-offline' }))
  await waitFor(() => messages.some(m => m.type === 'reconnected'))
  assert.equal(connects, 1)
})

test('active-terminal only auto-connects connections that already had a session', async t => {
  const ctx = createContext()
  const connected = []
  const manual = new Set(['restored'])
  const service = { activate() {}, setActiveViewer() {}, list: () => [], statusOf: () => 'offline', terminalTailOf: () => '', requiresManualConnect: id => manual.has(id), async connect(id) { connected.push(id) } }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'active-terminal', serviceId: 'restored', visibleIds: ['restored', 'warm'] }))
  await waitFor(() => connected.length === 1)
  assert.deepEqual(connected, ['warm'], '首次连接必须由用户显式发起')
  manual.delete('restored')
  ws.send(JSON.stringify({ type: 'active-terminal', serviceId: 'restored', visibleIds: ['restored'] }))
  await waitFor(() => connected.length === 2)
  assert.deepEqual(connected, ['warm', 'restored'], '成功连接过后恢复视口激活即恢复')
})

test('SSH test replies without creating a terminal and failed duplicate add identifies its own terminal', async t => {
  const ctx = createContext()
  let tests = 0
  const service = { activate() {},
    list: () => [{ id: 'old-ssh', type: 'ssh', host: 'same.test', port: 22, user: 'root' }],
    async testSsh(target) { assert.equal(target.host, 'same.test'); tests++ },
    async createSsh() { throw Object.assign(new Error('HOST_KEY_UNTRUSTED: SHA256:sample'), { serviceId: 'new-ssh' }) },
  }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'test-ssh-connection', requestId: 'test', host: 'same.test', password: 'secret' }))
  await waitFor(() => messages.some(m => m.requestId === 'test'))
  assert.deepEqual(messages.find(m => m.requestId === 'test'), { type: 'ssh-test-result', requestId: 'test', success: true })
  assert.equal(tests, 1)
  ws.send(JSON.stringify({ type: 'create-ssh-session', requestId: 'add', host: 'same.test' }))
  await waitFor(() => messages.some(m => m.requestId === 'add'))
  assert.equal(messages.find(m => m.requestId === 'add').serviceId, 'new-ssh')
  assert.ok(!JSON.stringify(messages).includes('secret'))
})

test('terminal upgrade asks connection.admit and the route is anonymous for the browser window', async t => {
  // AGENTS.md 约定 2/3：终端 WS 系统浏览器可达（窗口页只有自签 token），路由
  // 匿名放行进 handler，由 admit（DSH 会话）或窗口 token 双轨把关。
  const ctx = createContext()
  await listen(ctx.host)
  const dispose = mount(ctx, { activate() {}, list: () => [] })
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  assert.equal(ws.readyState, WebSocket.OPEN)
  assert.equal(ctx.upgradeRoutes.get('/plugins/remote-exec')?.auth, 'anonymous')
})

test('a Host-admitted Peer upgrades without calling connection.admit again', async t => {
  const ctx = createContext({ admittedPeer: { id: 'host-peer', principal: { kind: 'owner' } } })
  let calls = 0
  ctx.connection.admit = () => { calls++; return { rejection: 401 } }
  await listen(ctx.host)
  const dispose = mount(ctx, { activate() {}, list: () => [] })
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  assert.equal(ws.readyState, WebSocket.OPEN)
  assert.equal(calls, 0)
})

test('the file upgrade is anonymous but still rejects callers without admission or a window session', async t => {
  const ctx = createContext()
  ctx.connection.admit = () => ({ rejection: 401 })
  await listen(ctx.host)
  const dispose = mount(ctx, { activate() {}, list: () => [] })
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec/files?ticket=ticket`)
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  const status = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for anonymous-admission rejection')), 2000)
    ws.on('unexpected-response', (_req, res) => { res.resume(); clearTimeout(timer); resolve(res.statusCode) })
    ws.on('open', () => { clearTimeout(timer); reject(new Error('upgrade was admitted without a Peer or window session')) })
    ws.on('error', () => {})
  })
  assert.equal(status, 401)
})

test('admission rejects when connection.admit refuses the request', async t => {
  for (const status of [401, 403]) {
    const ctx = createContext()
    let calls = 0
    ctx.connection.admit = () => { calls++; return { rejection: status } }
    await listen(ctx.host)
    const dispose = mount(ctx, { activate() {}, list: () => [] })
    const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for upgrade rejection')), 2000)
      ws.on('unexpected-response', (_req, res) => { res.resume(); clearTimeout(timer); resolve(res.statusCode) })
      ws.on('open', () => { clearTimeout(timer); reject(new Error('upgrade was admitted')) })
      ws.on('error', () => {})
    })
    ws.terminate()
    dispose()
    await new Promise(resolve => ctx.host.close(resolve))
    assert.equal(code, status)
    assert.equal(calls, 1)
  }
})

test('a redeemed window token admits the upgrade without a DSH session', async t => {
  // 窗口页场景：系统浏览器里没有 DSH 会话，admit 会拒；HTML 入口先兑换
  // 一次性 token，后续终端 WebSocket 只携带不可再兑换的 windowId。
  const ctx = createContext()
  ctx.connection.admit = () => ({ rejection: 401 })
  await listen(ctx.host)
  const dispose = mount(ctx, { activate() {}, list: () => [] })
  // 通过 window-open 签发一个真 token（urlOnly 避免真的拉起系统浏览器）。
  const windowCtx = createContext({ connection: false })
  const windowDispose = registerRemoteWindow(windowCtx)
  const reply = { status: 0, body: '', destroyed: false, writeHead(status) { reply.status = status }, end(body) { reply.body = body } }
  windowCtx.routes.get('/plugins/remote-exec/window-open').handler(
    { method: 'POST', headers: { host: '127.0.0.1:1234' }, url: '/plugins/remote-exec/window-open?urlOnly=1' },
    reply,
    { id: 'test-peer', principal: { kind: 'owner' } },
  )
  const issuedUrl = new URL(JSON.parse(reply.body).url)
  assert.ok(issuedUrl.searchParams.get('rex_win'), 'window-open 必须签发 token')
  const admitted = windowAdmission(undefined, {
    method: 'GET', headers: {}, socket: {}, url: `${issuedUrl.pathname}${issuedUrl.search}`,
  })
  assert.equal(admitted.granted, true)
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec?windowId=${admitted.windowId}`)
  t.after(async () => { ws.terminate(); dispose(); windowDispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  assert.equal(ws.readyState, WebSocket.OPEN)
})

test('returning a browser window terminates its established terminal socket only', { timeout: 5000 }, async t => {
  const ctx = createContext()
  ctx.connection.admit = () => ({ rejection: 401 })
  await listen(ctx.host)
  const dispose = mount(ctx, { activate() {}, list: () => [] })
  const windowCtx = createContext({ connection: false })
  const windowDispose = registerRemoteWindow(windowCtx)
  const reply = { status: 0, body: '', destroyed: false, writeHead(status) { this.status = status }, end(body) { this.body = body } }
  windowCtx.routes.get('/plugins/remote-exec/window-open').handler(
    { method: 'POST', headers: { host: '127.0.0.1:1234' }, url: '/plugins/remote-exec/window-open?urlOnly=1' },
    reply,
    { id: 'terminal-window-peer', principal: { kind: 'owner' } },
  )
  const issued = new URL(JSON.parse(reply.body).url)
  const first = windowAdmission(undefined, { method: 'GET', headers: {}, socket: {}, url: `${issued.pathname}${issued.search}` })
  assert.equal(first.granted, true)
  const secondReply = { ...reply, status: 0, body: '' }
  windowCtx.routes.get('/plugins/remote-exec/window-open').handler(
    { method: 'POST', headers: { host: '127.0.0.1:1234' }, url: '/plugins/remote-exec/window-open?urlOnly=1' },
    secondReply,
    { id: 'terminal-window-peer', principal: { kind: 'owner' } },
  )
  const secondIssued = new URL(JSON.parse(secondReply.body).url)
  const second = windowAdmission(undefined, { method: 'GET', headers: {}, socket: {}, url: `${secondIssued.pathname}${secondIssued.search}` })
  const terminal = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec?windowId=${first.windowId}`)
  const sibling = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec?windowId=${second.windowId}`)
  t.after(async () => {
    terminal.terminate()
    sibling.terminate()
    dispose()
    windowDispose()
    await new Promise(resolve => ctx.host.close(resolve))
  })
  await Promise.all([once(terminal, 'open'), once(sibling, 'open')])
  const closed = once(terminal, 'close')
  const returned = { ...reply, status: 0, body: '' }
  windowCtx.routes.get('/plugins/remote-exec/window-return').handler(
    { method: 'POST', headers: {}, url: `/plugins/remote-exec/window-return?windowId=${first.windowId}` },
    returned,
  )
  assert.equal(returned.status, 204)
  await closed
  assert.equal(terminal.readyState, WebSocket.CLOSED)
  assert.equal(sibling.readyState, WebSocket.OPEN, '其他窗口的终端连接不受影响')
})

test('window token and session maps evict oldest entries at their per-peer limits', async t => {
  const windowCtx = createContext({ connection: false })
  const windowDispose = registerRemoteWindow(windowCtx)
  t.after(() => windowDispose())
  const issue = () => {
    const reply = { status: 0, body: '', destroyed: false, writeHead(status) { reply.status = status }, end(body) { reply.body = body } }
    windowCtx.routes.get('/plugins/remote-exec/window-open').handler(
      { method: 'POST', headers: { host: '127.0.0.1:1234' }, url: '/plugins/remote-exec/window-open?urlOnly=1' },
      reply,
      { id: 'window-limits', principal: { kind: 'owner' } },
    )
    assert.equal(reply.status, 200)
    return new URL(JSON.parse(reply.body).url)
  }
  const redeem = url => windowAdmission(undefined, { method: 'GET', headers: {}, socket: {}, url: `${url.pathname}${url.search}` })
  const issued = Array.from({ length: 33 }, issue)
  assert.equal(redeem(issued[0]).granted, false)
  const first = redeem(issued.at(-1))
  assert.equal(first.granted, true)
  let evictedSocketClosed = 0
  registerWindowSocket(first.windowId, () => { evictedSocketClosed++ })
  for (let index = 0; index < 15; index++) assert.equal(redeem(issue()).granted, true)
  const pending = issue()
  assert.equal(windowAdmission(undefined, {
    method: 'GET', headers: {}, socket: {}, url: `/plugins/remote-exec?windowId=${first.windowId}`,
  }).granted, true, '只签发 token 不得驱逐活动 session')
  assert.equal(evictedSocketClosed, 0)
  assert.equal(redeem(pending).granted, true)
  assert.equal(windowAdmission(undefined, {
    method: 'GET', headers: {}, socket: {}, url: `/plugins/remote-exec?windowId=${first.windowId}`,
  }).granted, false)
  assert.equal(evictedSocketClosed, 1, 'session 驱逐必须关闭已注册 socket')
})

for (const allowTerminalInput of [true, false]) {
test(`host protocol relays state, output and validated input (input=${allowTerminalInput})`, async t => {
  const ctx = createContext()
  const inputs = []
  const resizes = []
  const service = { activate() {},
    list: () => [{ id: 'term', name: 'Demo', status: 'online' }],
    terminalTailOf: () => '/app # ',
    connect: async () => {},
    input: (id, data) => inputs.push([id, data]),
    resize: (id, cols, rows) => resizes.push([id, cols, rows]),
  }
  await listen(ctx.host)
  ctx.webServer.port = ctx.host.address().port
  const dispose = mount(ctx, service, { allowTerminalInput })
  t.after(async () => {
    dispose()
    await new Promise(resolve => ctx.host.close(resolve))
  })

  const ws = new WebSocket(`ws://127.0.0.1:${ctx.webServer.port}/plugins/remote-exec`, {
    origin: `http://127.0.0.1:${ctx.webServer.port}`,
  })
  t.after(() => ws.close())
  const messages = []
  ws.on('message', raw => messages.push(JSON.parse(String(raw))))
  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })

  // 1. greeting: attachable services + input policy
  await waitFor(() => messages.length >= 1)
  assert.deepEqual(messages[0], {
    type: 'hello',
    migration: [],
    services: [{ id: 'term', name: 'Demo', status: 'online' }],
    terminalInput: allowTerminalInput,
    traces: {},
  })

  // 2. attach: full transcript replay, not a capped snapshot
  ws.send(JSON.stringify({ type: 'open', serviceId: 'term', rows: 24, cols: 80 }))
  await waitFor(() => messages.length >= 3)
  assert.deepEqual(messages[1], {
    type: 'attached',
    serviceId: 'term',
    transcript: '/app # ',
  })
  assert.deepEqual(messages[2], { type: 'status', serviceId: 'term', status: 'online' })

  // 3. live PTY output for the attached service only
  ctx.emit('remote-exec/terminal', { serviceId: 'other', text: 'not for me' })
  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'hello' })
  await waitFor(() => messages.length >= 4)
  assert.deepEqual(messages[3], { type: 'output', data: 'hello' })

  ctx.emit('remote-exec/status', { serviceId: 'other', status: 'error' })
  for (const status of ['error', 'offline', 'connecting', 'online']) {
    ctx.emit('remote-exec/status', { serviceId: 'term', status })
  }
  await waitFor(() => messages.length >= 8)
  assert.deepEqual(messages.slice(4), ['error', 'offline', 'connecting', 'online'].map(status => ({ type: 'status', serviceId: 'term', status })))

  // 4. keystrokes reach the shared session
  ws.send(JSON.stringify({ type: 'input', serviceId: 'other', data: 'ls\n' }))
  ws.send('not json')
  ws.send(JSON.stringify({ type: 'input', data: '' }))
  ws.send(JSON.stringify({ type: 'resize', cols: 0, rows: -3 }))
  ws.send(JSON.stringify({ type: 'resize', serviceId: 'other', cols: 120, rows: 40 }))
  const pong = once(ws, 'pong')
  ws.ping()
  await pong
  assert.deepEqual(inputs, allowTerminalInput ? [['term', 'ls\n']] : [])
  assert.deepEqual(resizes, [['term', 120, 40]])

  ctx.emit('remote-exec/run-started', { serviceId: 'term', source: 'user' })
  ctx.emit('remote-exec/run-started', { serviceId: 'term', source: 'agent' })
  ctx.emit('remote-exec/status', { serviceId: 'term', status: 'online' })
  await waitFor(() => messages.length >= 9)
  assert.deepEqual(messages.slice(8), [{ type: 'status', serviceId: 'term', status: 'online' }])
  assert.equal(messages.some(message => message.type === 'open-request'), false)

  // A new viewer still gets a concrete failure if connect rejects before emitting status.
  service.connect = async () => { throw new Error('remote unavailable') }
  const failed = new WebSocket(`ws://127.0.0.1:${ctx.webServer.port}/plugins/remote-exec`)
  t.after(() => failed.close())
  const failures = []
  failed.on('message', raw => failures.push(JSON.parse(String(raw))))
  await new Promise((resolve, reject) => {
    failed.once('open', resolve)
    failed.once('error', reject)
  })
  failed.send(JSON.stringify({ type: 'open', serviceId: 'term' }))
  await waitFor(() => failures.some(message => message.type === 'attached'))
  assert.equal(failures.some(message => message.type === 'error'), false)
})

}

test('clone requests reach the control handler and answer with the created terminal', async t => {
  const ctx = createContext()
  const seen = []
  const service = { activate() {},
    list: () => [{ id: 'src-ssh', type: 'ssh', host: 'host.test', port: 22, user: 'root', status: 'online' }],
    statusOf: () => 'online',
    async cloneService(id) { seen.push(id); return { id: 'clone-1', type: 'ssh', host: 'host.test', port: 22, user: 'root', status: 'online' } },
  }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'clone-service', requestId: 'clone', serviceId: 'src-ssh' }))
  // Without routing, the frame is swallowed as terminal input and this times out.
  await waitFor(() => messages.some(m => m.requestId === 'clone'))
  assert.deepEqual(seen, ['src-ssh'])
  const reply = messages.find(m => m.requestId === 'clone')
  assert.equal(reply.type, 'created')
  assert.equal(reply.service.id, 'clone-1')
})

test('compacted operations report the true item total rather than the stored page size', () => {
  const record = { id: 'op', fileDetails: { items: Array.from({ length: 200 }, (_, index) => ({ path: `/f${index}` })), totalItems: 600 } }
  const compacted = compactOperation(record)
  assert.equal(compacted.id, 'op')
  assert.equal(compacted.fileDetails.items.length, 100)
  assert.equal(compacted.fileDetails.totalItems, 600)
  assert.equal(compactOperation({ id: 'legacy', fileDetails: { items: [{ path: '/a' }] } }).fileDetails.totalItems, 1)
})

test('terminal frames that throw reply with an error frame and keep the socket open', async t => {
  const ctx = createContext()
  const service = { activate() {},
    list: () => [{ id: 'term', type: 'ssh', status: 'online' }],
    terminalSnapshotOf() { throw new Error('Unknown or closed service: term') },
  }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  const warn = t.mock.method(console, 'warn')
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  let closed
  ws.on('close', code => { closed = code })
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'open', serviceId: 'term', streamVersion: 2 }))
  await waitFor(() => messages.some(message => message.type === 'error'))
  assert.match(messages.find(message => message.type === 'error').message, /Unknown or closed service/)
  ws.send(JSON.stringify({ type: 'stream-sync' }))
  await waitFor(() => messages.filter(message => message.type === 'error').length >= 2)
  assert.equal(ws.readyState, WebSocket.OPEN)
  assert.equal(closed, undefined)
  assert.ok(warn.mock.calls.some(call => String(call.arguments[0]).includes('stream-sync')))
})

test('live output degrades to a generation-less frame when the terminal snapshot is gone', async t => {
  const ctx = createContext()
  let fail = false
  const service = { activate() {},
    list: () => [{ id: 'term', type: 'ssh', status: 'online' }],
    terminalSnapshotOf() {
      if (fail) throw new Error('Unknown or closed service: term')
      return { generation: 3, cursor: 10, transcript: 'old shell output' }
    },
  }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  t.mock.method(console, 'warn')
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  let closed
  ws.on('close', code => { closed = code })
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'open', serviceId: 'term', streamVersion: 2 }))
  await waitFor(() => messages.some(message => message.type === 'attached'))
  fail = true
  ctx.emit('remote-exec/terminal', { serviceId: 'term', text: 'tail' })
  await waitFor(() => messages.some(message => message.type === 'output'))
  assert.deepEqual(messages.find(message => message.type === 'output'), { type: 'output', data: 'tail' })
  assert.equal(ws.readyState, WebSocket.OPEN)
  assert.equal(closed, undefined)
})

test('the v1 snapshot request degrades each field instead of failing the whole reply', async t => {
  const ctx = createContext()
  const service = { activate() {},
    list: () => [{ id: 'term', type: 'ssh', status: 'online' }],
    treeSnapshot() { throw new Error('EISDIR: connection-tree.json') },
    viewSnapshot() { throw new Error('EACCES: view-state.json') },
    migrationDetails: () => [],
    agentTraces: () => ({}),
    operationRecords: async () => { throw new Error('OPERATION_STORE_LOCKED: receipt file is held') },
    operationDegradation: () => '操作记录：历史记录暂不可用',
  }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  t.mock.method(console, 'warn')
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'conversation-snapshot', requestId: 'snap' }))
  await waitFor(() => messages.some(message => message.requestId === 'snap'))
  const hello = messages.find(message => message.requestId === 'snap')
  assert.equal(hello.type, 'hello')
  assert.deepEqual(hello.services, [{ id: 'term', type: 'ssh', status: 'online' }])
  assert.equal(Object.hasOwn(hello, 'connectionTree'), false)
  assert.equal(Object.hasOwn(hello, 'viewState'), false)
  assert.ok(hello.degraded.some(note => note.includes('view-state.json')))
  assert.ok(hello.degraded.includes('操作记录：历史记录暂不可用'))
  assert.equal(ws.readyState, WebSocket.OPEN)
})

test('a broken view state file is surfaced without hiding the rest of the snapshot', async t => {
  const ctx = createContext()
  const warning = '视图状态文件损坏或版本不支持，原文件已保留'
  const service = { activate() {}, list: () => [], viewSnapshot: () => ({ views: {}, warning }) }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec?controlVersion=2`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  await waitFor(() => messages.some(message => message.kind === 'snapshot'))
  const snapshot = messages.find(message => message.kind === 'snapshot').snapshot
  assert.equal(snapshot.viewState.warning, warning)
  assert.ok(snapshot.degraded.includes(warning))
  assert.equal(ws.readyState, WebSocket.OPEN)
})

async function waitFor(predicate) {
  const deadline = Date.now() + 2_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for WebSocket message')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('one unreadable state file degrades the first snapshot instead of closing the socket', async t => {
  const ctx = createContext()
  const service = { activate() {},
    list: () => [{ id: 'ssh-degraded', type: 'ssh', status: 'offline' }],
    async operationRecords() { throw new Error('OPERATION_STORE_LOCKED: receipt file is held by another process') },
    operationDegradation: () => '历史记录暂不可用：记录文件被其他进程占用',
    viewSnapshot() { throw new Error('EACCES: view-state.json') },
    treeSnapshot() { throw new Error('EISDIR: connection-tree.json') },
    persistenceWarning: undefined,
    batchSnapshot: undefined,
  }
  await listen(ctx.host)
  const dispose = mount(ctx, service, { overlay: { helloFields() { throw new Error('overlay handshake failed') } } })
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec?controlVersion=2`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  let closed
  ws.on('close', code => { closed = code })
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  await waitFor(() => messages.some(m => m.kind === 'snapshot'))
  const snapshot = messages.find(m => m.kind === 'snapshot').snapshot
  assert.equal(snapshot.type, 'hello')
  assert.deepEqual(snapshot.operations, [])
  assert.equal(snapshot.services.length, 1)
  assert.equal(snapshot.services[0].id, 'ssh-degraded')
  // 失败的视图/分组不下发，避免用空树覆盖客户端已有状态。
  assert.equal(Object.hasOwn(snapshot, 'viewState'), false)
  assert.equal(Object.hasOwn(snapshot, 'connectionTree'), false)
  assert.ok(snapshot.degraded.some(line => line.includes('operations.json')))
  assert.ok(snapshot.degraded.some(line => line.includes('view-state.json')))
  assert.ok(snapshot.degraded.some(line => line.includes('connection-tree.json')))
  assert.ok(snapshot.degraded.some(line => line.includes('历史记录暂不可用')))
  assert.ok(snapshot.degraded.some(line => line.includes('宿主浮层')))
  assert.equal(closed, undefined)
  assert.equal(ws.readyState, WebSocket.OPEN)
})

test('the legacy first frame degrades per field instead of dropping the connection', async t => {
  const ctx = createContext()
  const service = { activate() {},
    list: () => [{ id: 'ssh-legacy', type: 'ssh', status: 'offline' }],
    operationDegradation: () => '历史记录暂不可用：记录文件被其他进程占用',
    viewSnapshot() { throw new Error('EACCES: view-state.json') },
    persistenceWarning: undefined,
  }
  await listen(ctx.host)
  const dispose = mount(ctx, service)
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  let closed
  ws.on('close', code => { closed = code })
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  await waitFor(() => messages.some(m => m.type === 'hello'))
  const hello = messages.find(m => m.type === 'hello')
  assert.equal(hello.services.length, 1)
  assert.equal(hello.services[0].id, 'ssh-legacy')
  assert.equal(Object.hasOwn(hello, 'viewState'), false)
  assert.ok(hello.degraded.some(line => line.includes('历史记录暂不可用')))
  assert.ok(hello.degraded.some(line => line.includes('view-state.json')))
  assert.equal(closed, undefined)
  assert.equal(ws.readyState, WebSocket.OPEN)
})
