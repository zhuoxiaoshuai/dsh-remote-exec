import assert from 'node:assert/strict'
import { createContext, listen } from './helpers/context.mjs'
import test from 'node:test'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { registerVisualization } from '../src/visualization.ts'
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

test('upgrade admission uses connection.requestRejection', async t => {
  for (const status of [401, 403]) {
    const ctx = createContext()
    let calls = 0
    ctx.connection.requestRejection = () => { calls++; return status }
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
  await waitFor(() => messages.length >= 9)
  assert.deepEqual(messages.slice(8), [{ type: 'open-request', serviceId: 'term' }])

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
  await waitFor(() => failures.some(message => message.type === 'error'))
  assert.deepEqual(failures.at(-1), { type: 'error', message: 'remote unavailable' })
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

async function waitFor(predicate) {
  const deadline = Date.now() + 2_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for WebSocket message')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
