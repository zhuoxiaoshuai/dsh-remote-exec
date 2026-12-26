import test from 'node:test'
import assert from 'node:assert/strict'
import { ClientRequests } from '../src/client/client-requests.ts'
import { ConversationControl } from '../src/client/conversation-control.ts'
import { createRequestGateway } from '../src/client/request-gateway.ts'

function fixture(options = {}) {
  const sockets = []
  const pool = {
    channels: new Map(),
    channel(id) {
      if (!this.channels.has(id)) this.channels.set(id, new ConversationControl(() => {
        const socket = { id, readyState: 0, sent: [], close() {}, send(text) { this.sent.push(JSON.parse(text)) } }
        sockets.push(socket)
        return socket
      }, () => {}, [], options))
      return this.channels.get(id)
    },
    dispose() { for (const channel of this.channels.values()) channel.dispose(); this.channels.clear() },
  }
  return {
    pool, sockets,
    open: socket => { socket.readyState = 1; socket.onopen() },
    frame: (socket, message) => socket.onmessage({ data: JSON.stringify(message) }),
  }
}

function fakeChannel() {
  let ready = false
  const listeners = new Set()
  const sent = []
  const cleanups = []
  const channel = {
    isReady: () => ready,
    onStateChange(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    sendRequest(invocation) {
      sent.push(invocation)
      return () => { cleanups.push(invocation.meta.requestId) }
    },
  }
  return {
    channel, sent, cleanups, listeners,
    setReady(value) { ready = value; if (value) for (const listener of [...listeners]) listener() },
  }
}

test('request gateway waits for the control handshake and flushes queued requests on hello', async () => {
  const f = fixture()
  const channel = f.pool.channel('gateway')
  const release = channel.retain()
  const requests = new ClientRequests()
  const gateway = createRequestGateway(channel, () => requests)
  const stopReceive = channel.receiveControl(reply => requests.receive(reply))
  let stateEvents = 0
  const stopState = channel.onStateChange(() => { stateEvents++ })

  const pending = gateway.send('profiles.list', {})
  await Promise.resolve()
  assert.equal(channel.isReady(), false)
  assert.equal(f.sockets[0].sent.filter(frame => frame.type === 'ssh-history').length, 0, '握手前不发送业务请求')

  f.open(f.sockets[0])
  assert.equal(channel.isReady(), false, 'socket OPEN 但协议未确认时仍未就绪')
  assert.equal(f.sockets[0].sent.filter(frame => frame.type === 'ssh-history').length, 0, '协议确认前不发送业务请求')

  f.frame(f.sockets[0], { type: 'hello', services: [] })
  assert.equal(channel.isReady(), true)
  assert.ok(stateEvents > 0)
  const sent = f.sockets[0].sent.filter(frame => frame.type === 'ssh-history')
  assert.equal(sent.length, 1, '收到 hello 后立即冲刷排队请求')

  f.frame(f.sockets[0], { type: 'ssh-history-result', requestId: sent[0].requestId, sshProfiles: [], passwordStorage: false })
  const reply = await pending
  assert.deepEqual(reply.sshProfiles, [])
  assert.equal(reply.passwordStorage, false)

  stopState()
  stopReceive()
  release()
  f.pool.dispose()
})

test('request gateway keeps queued order, cancels cleared scopes, and releases the state listener', async () => {
  const fake = fakeChannel()
  const requests = new ClientRequests()
  const gateway = createRequestGateway(fake.channel, () => requests)

  const form = gateway.send('profiles.list', {}, { scope: 'form' })
  const panel = gateway.send('operations.list', {})
  assert.equal(fake.sent.length, 0)
  assert.equal(fake.listeners.size, 1, '排队期间订阅一次状态变化')

  requests.clear('页面已关闭', 'form')
  assert.equal((await form).error, '页面已关闭')
  assert.equal(fake.listeners.size, 1, '仍有排队请求时保持订阅')

  fake.setReady(true)
  assert.equal(fake.sent.length, 1, '已取消的排队请求不会发送')
  assert.equal(fake.sent[0].meta.method, 'operations.list')
  assert.equal(fake.listeners.size, 0, '队列清空后取消状态订阅')

  requests.receive({ meta: fake.sent[0].meta, kind: 'response', data: { operations: [] } })
  assert.deepEqual(await panel, { operations: [] })
})

test('request gateway converges queued requests on timeout, clear, and asynchronous send failure', async t => {
  const fake = fakeChannel()
  const requests = new ClientRequests()
  const gateway = createRequestGateway(fake.channel, () => requests)
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const timed = gateway.send('profiles.list', {}, { timeout: 1000 })
  t.mock.timers.tick(1000)
  assert.equal((await timed).error, '请求等待超时，请重试当前步骤')
  assert.equal(fake.listeners.size, 0, '超时后取消排队订阅')
  assert.equal(fake.sent.length, 0)

  fake.channel.sendRequest = () => { throw new Error('与 DSH 的连接已断开，正在恢复') }
  const failed = gateway.send('profiles.list', {})
  fake.setReady(true)
  assert.match((await failed).error, /与 DSH 的连接已断开，正在恢复/)
  assert.equal(fake.listeners.size, 0)

  fake.setReady(false)
  const cleared = gateway.send('profiles.list', {})
  requests.clear('已取消')
  assert.equal((await cleared).error, '已取消')
  assert.equal(fake.listeners.size, 0)
})

test('request gateway forwards direct sends and their cleanup when already ready', async () => {
  const fake = fakeChannel()
  const requests = new ClientRequests()
  const gateway = createRequestGateway(fake.channel, () => requests)
  fake.setReady(true)

  const pending = gateway.send('profiles.list', {})
  assert.equal(fake.sent.length, 1)
  assert.equal(fake.listeners.size, 0)
  requests.clear('已取消')
  assert.equal((await pending).error, '已取消')
  assert.deepEqual(fake.cleanups, [fake.sent[0].meta.requestId])
})