import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { FILE_ROUTE, registerFileTransport } from '../src/files/transport.ts'
import { registerRemoteWindow, windowAdmission } from '../src/host/window.ts'
import { createContext } from './helpers/context.mjs'

const owner = { id: 'file-peer', principal: { kind: 'owner' } }

// The transport only consults these members before the scope gate rejects.
function service(metadata, lookedUp = () => {}) {
  return {
    fileTransferInfo: async () => { lookedUp(); return metadata },
    uploadFile: async () => {},
    async *downloadFile() { yield Buffer.from('x') },
    finishFileDownload: async () => {},
  }
}

async function fixture(t, metadata, allowWrites, options = {}) {
  const host = createServer()
  const target = service(metadata, options.lookedUp)
  let route
  const ctx = {
    connection: options.connection,
    // 真实 Host 上下文通过 ctx.get 读服务；假上下文缺了这个方法，transport 会在
    // upgrade 回调里抛错、握手永远不回，整个用例只能等到文件级超时。
    get: name => (name === 'connection' ? options.connection : undefined),
    webServer: {
      registerUpgrade(input) {
        route = input
        const upgrade = (req, socket, head) => input.handler(req, socket, head, options.peer)
        host.on('upgrade', upgrade)
        return () => host.off('upgrade', upgrade)
      },
    },
  }
  const dispose = registerFileTransport(ctx, { serviceFor: () => target, allowWrites, connection: options.connectionReader })
  host.listen(0, '127.0.0.1')
  await once(host, 'listening')
  t.after(async () => { dispose(); await new Promise(resolve => host.close(resolve)) })
  return { port: host.address().port, route }
}

async function upgradeStatus(port, query = 'ticket=ticket') {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${FILE_ROUTE}?${query}`)
  try {
    return await new Promise((resolve, reject) => {
      socket.once('open', () => reject(new Error('upgrade accepted instead of rejected')))
      socket.once('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode) })
      socket.once('error', reject)
    })
  } finally { socket.terminate() }
}

function windowSession(t) {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  t.after(dispose)
  const reply = { status: 0, body: '', writeHead(status) { this.status = status }, end(body) { this.body = body } }
  ctx.routes.get('/plugins/remote-exec/window-open').handler(
    { method: 'POST', headers: { host: '127.0.0.1:1234' }, url: '/plugins/remote-exec/window-open?urlOnly=1&conversationId=workspace' },
    reply,
    owner,
  )
  assert.equal(reply.status, 200)
  const url = new URL(JSON.parse(reply.body).url)
  const token = url.searchParams.get('rex_win')
  const windowId = url.searchParams.get('windowId')
  const auth = windowAdmission(undefined, {
    headers: {},
    url: `/plugins/remote-exec/window?rex_win=${token}&windowId=${windowId}&conversationId=workspace`,
  })
  assert.equal(auth.granted, true)
  return {
    windowId: auth.windowId,
    close() {
      const reply = { status: 0, writeHead(status) { this.status = status }, end() {} }
      ctx.routes.get('/plugins/remote-exec/window-return').handler(
        { method: 'POST', headers: {}, url: `/plugins/remote-exec/window-return?windowId=${auth.windowId}` },
        reply,
      )
      assert.equal(reply.status, 204)
    },
  }
}

test('file transport uses anonymous dual-track admission and still rejects agent tickets', async t => {
  const { port, route } = await fixture(t, { signal: new AbortController().signal, actorKey: 'agent:worker', direction: 'download', serviceId: 'service' }, true, { peer: owner })
  assert.equal(route.path, FILE_ROUTE)
  assert.equal(route.auth, 'anonymous', 'system-browser windows need handler-level dual-track admission')
  assert.equal(await upgradeStatus(port), 403)
})

test('read-only mode rejects a legitimate upload ticket at the upgrade boundary', async t => {
  const { port } = await fixture(t, { signal: new AbortController().signal, actorKey: 'host:user', direction: 'upload', serviceId: 'service' }, false, { peer: owner })
  assert.equal(await upgradeStatus(port), 403)
})

test('file transport rejects forged anonymous window credentials before ticket lookup', async t => {
  let lookups = 0
  const { port } = await fixture(t, { signal: new AbortController().signal, actorKey: 'host:user', direction: 'download', serviceId: 'service' }, true, {
    connection: { admit: () => ({ rejection: 401 }) },
    lookedUp: () => { lookups++ },
  })
  assert.equal(await upgradeStatus(port, 'ticket=ticket&windowId=missing&rex_win=forged'), 401)
  assert.equal(lookups, 0)
})

test('an independent window session can use the file transport without a DSH cookie', async t => {
  const { windowId, close } = windowSession(t)
  const { port } = await fixture(t, { signal: new AbortController().signal, actorKey: 'host:user', direction: 'download', serviceId: 'service' }, true)
  const socket = new WebSocket(`ws://127.0.0.1:${port}${FILE_ROUTE}?ticket=ticket&windowId=${windowId}`)
  t.after(() => socket.terminate())
  const [frame] = await once(socket, 'message')
  assert.equal(JSON.parse(String(frame)).type, 'ready')
  const closed = once(socket, 'close')
  close()
  await closed
  assert.equal(socket.readyState, WebSocket.CLOSED, '收回窗口必须终止既有文件 WS')
})

test('a different or unknown window cannot borrow a file ticket session', async t => {
  const { windowId } = windowSession(t)
  let lookups = 0
  const { port } = await fixture(t, { signal: new AbortController().signal, actorKey: 'host:user', direction: 'download', serviceId: 'service' }, true, {
    lookedUp: () => { lookups++ },
  })
  assert.equal(await upgradeStatus(port, `ticket=ticket&windowId=${'0'.repeat(48)}`), 401)
  assert.equal(await upgradeStatus(port, `ticket=ticket&windowId=${windowId}&conversationId=other`), 403)
  assert.equal(lookups, 0)
})

// 回归：宿主 connection 服务只能从注入过的 ctx 读。插件根 ctx 的 ctx.get('connection')
// 在服务由非 ACTIVE fiber 提供时（或 isolate 未建立时）返回 undefined，若文件路由只认
// ctx.get，准入就退化成 no-service → 401，客户端只能看到「文件传输通道连接失败」。
test('file transport reads the injected connection reader, not the bare context', async t => {
  const { port } = await fixture(t, { signal: new AbortController().signal, actorKey: 'host:user', direction: 'download', serviceId: 'service' }, true, {
    connection: undefined,
    connectionReader: () => ({ admit: () => ({ peer: owner }) }),
  })
  const socket = new WebSocket(`ws://127.0.0.1:${port}${FILE_ROUTE}?ticket=ticket`)
  t.after(() => socket.terminate())
  const [frame] = await once(socket, 'message')
  assert.equal(JSON.parse(String(frame)).type, 'ready')
})

test('file transport rejection carries a machine-readable detail header', async t => {
  const { port } = await fixture(t, { signal: new AbortController().signal, actorKey: 'host:user', direction: 'download', serviceId: 'service' }, true, {})
  const detail = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${FILE_ROUTE}?ticket=ticket`)
    socket.once('unexpected-response', (_request, response) => {
      response.resume()
      resolve({ status: response.statusCode, detail: response.headers['x-remote-exec-rejection'] })
    })
    socket.once('error', reject)
  })
  assert.equal(detail.status, 401)
  assert.equal(detail.detail, 'no-service|no-token', '拒绝原因必须能从头里读到')
})
