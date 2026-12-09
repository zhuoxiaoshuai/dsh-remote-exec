import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { registerRemoteWindow, registerWindowSocket, windowAdmission, windowPageDocument, isRemoteWindowToken } from '../src/host/window.ts'
import { installWindowCompat } from '../src/window/compat.ts'
import { createContext } from './helpers/context.mjs'

const owner = { id: 'peer-a', principal: { kind: 'owner' } }
const other = { id: 'peer-b', principal: { kind: 'owner' } }
const rejected = { admit: () => ({ rejection: 401 }) }
const tick = () => new Promise(resolve => setTimeout(resolve, 10))

// 浏览器页签图标是纯前端表现，回归只能靠文档结构断言：图标丢了用户看到的就是空白页签。
test('window document carries an inline terminal favicon', () => {
  const html = windowPageDocument('abc123')
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/)
  assert.match(html, /%3Csvg /, '图标是内联 SVG，不依赖额外路由')
  assert.match(html, /%3Crect /, '图标带深色圆角底，浅色标签栏也可见')
  assert.match(html, /stroke='%237fe3c0'/, '提示符使用亮青色描边')
  assert.ok(!html.includes('href=""'), '图标地址不能为空')
})

test('window document keeps title and versioned entry bundle', () => {
  const html = windowPageDocument('v-42')
  assert.match(html, /<title>远程终端<\/title>/)
  assert.match(html, /<meta name="theme-color" content="#171c24">/)
  assert.match(html, /src="\/plugins\/remote-exec\/window\/page\.js\?v=v-42"/)
  assert.match(html, /<html lang="zh-CN">/)
})

test('window document passes only the redeemed session to the entry bundle', () => {
  const html = windowPageDocument('v-42', 'window-id', 'conversation id')
  assert.match(html, /src="\/plugins\/remote-exec\/window\/page\.js\?v=v-42&windowId=window-id&conversationId=conversation%20id"/)
  assert.equal(html.includes('rex_win='), false)
})

/** Minimal ServerResponse stand-in with the events used by long polling. */
function fakeResponse() {
  const emitter = new EventEmitter()
  const out = { status: 0, headers: {}, body: undefined, destroyed: false }
  let resolveFinished = () => {}
  const finished = new Promise(resolve => { resolveFinished = resolve })
  return Object.assign(emitter, {
    out,
    finished,
    writeHead(status, headers = {}) { out.status = status; out.headers = headers },
    end(body) { out.body = body; emitter.emit('finish'); resolveFinished() },
  })
}

function issueWindow(ctx, conversationId = 'workspace', peer = owner) {
  const res = fakeResponse()
  ctx.routes.get('/plugins/remote-exec/window-open').handler(
    { method: 'POST', headers: { host: '127.0.0.1:1234' }, url: `/plugins/remote-exec/window-open?urlOnly=1&conversationId=${encodeURIComponent(conversationId)}` },
    res,
    peer,
  )
  assert.equal(res.out.status, 200)
  const url = new URL(JSON.parse(res.out.body).url)
  const token = url.searchParams.get('rex_win')
  const windowId = url.searchParams.get('windowId')
  assert.ok(token)
  assert.ok(windowId)
  assert.equal(url.searchParams.get('conversationId'), conversationId)
  return { token, windowId, conversationId }
}

function tokenRequest(issued, overrides = '') {
  return `/plugins/remote-exec/window?rex_win=${issued.token}&windowId=${issued.windowId}&conversationId=${encodeURIComponent(issued.conversationId)}${overrides}`
}

function redeem(issued) {
  return windowAdmission(rejected, { headers: {}, url: tokenRequest(issued) })
}

function routeRequest(ctx, path, url, method = 'GET', peer) {
  const res = fakeResponse()
  ctx.routes.get(path).handler({ method, headers: {}, url }, res, peer)
  return res
}

test('window admission resolves the connection service through ctx.get', () => {
  // dsh 0.2.2-rc.5 的 connection 服务没有 authentication 子服务；属性访问会触发
  // cordis 的嵌套 inject 检查。窗口路由必须走 ctx.get，宿主半才能在新旧宿主上挂载。
  const ctx = createContext({ connection: false })
  const connection = { admit: () => ({ rejection: 401 }) }
  const readService = ctx.get
  ctx.get = name => name === 'connection' ? connection : readService(name)
  Object.defineProperty(ctx, 'connection', {
    configurable: true,
    get() { throw new Error('cannot get property "connection" without inject') },
  })
  const dispose = registerRemoteWindow(ctx)
  try {
    const res = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return', 'GET')
    assert.equal(res.out.status, 401)
    assert.match(String(res.out.body), /rejection:401/)
  } finally {
    dispose()
  }
})

test('window routes declare anonymous for browser reachability, required for token issuing', () => {
  // AGENTS.md 约定 2/3：系统浏览器可达的窗口路由匿名 + handler 双轨；
  // token 签发入口只在工作台里调用，保持宿主认证。
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    assert.equal(ctx.routes.get('/plugins/remote-exec/window')?.auth, 'anonymous')
    assert.equal(ctx.routes.get('/plugins/remote-exec/window/page.js')?.auth, 'anonymous')
    assert.equal(ctx.routes.get('/plugins/remote-exec/window-return')?.auth, 'anonymous')
    assert.equal(ctx.routes.get('/plugins/remote-exec/window-open')?.auth, undefined, 'token issuer uses the Host default required policy')
  } finally {
    dispose()
  }
})

test('window admission passes an admitted peer without looking it up again', () => {
  let peerAdmissionCalls = 0
  assert.deepEqual(
    windowAdmission({ admit: () => { peerAdmissionCalls++; return { rejection: 401 } } }, { headers: {}, url: '/w' }, owner),
    { granted: true, peerId: owner.id },
  )
  assert.equal(peerAdmissionCalls, 0)
  assert.deepEqual(windowAdmission({ admit: () => ({ peer: owner }) }, { headers: {}, url: '/w' }), { granted: true, peerId: owner.id })
})

test('window admission requires an owner principal for admitted peers but preserves anonymous tokens', () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  const visitor = { id: 'peer-viewer', principal: { kind: 'agent' } }
  try {
    assert.deepEqual(
      windowAdmission(rejected, { headers: {}, url: '/w' }, visitor),
      { granted: false, status: 403, detail: 'window-owner-required' },
    )
    assert.deepEqual(
      windowAdmission({ admit: () => ({ peer: visitor }) }, { headers: {}, url: '/w' }),
      { granted: false, status: 403, detail: 'window-owner-required' },
    )
    const denied = routeRequest(ctx, '/plugins/remote-exec/window-open', '/plugins/remote-exec/window-open?urlOnly=1', 'POST', visitor)
    assert.equal(denied.out.status, 403)
    assert.equal(JSON.parse(denied.out.body).detail, 'window-owner-required')

    const issued = issueWindow(ctx)
    assert.equal(windowAdmission(rejected, { headers: {}, url: tokenRequest(issued) }, visitor).granted, false)
    assert.deepEqual(redeem(issued), { granted: true, windowId: issued.windowId, peerId: owner.id, conversationId: 'workspace' })
  } finally {
    dispose()
  }
})

test('window token is query-only, bound to its window and conversation, and consumed once', () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const issued = issueWindow(ctx, 'conversation-a')
    const wrongWindow = `/w?rex_win=${issued.token}&windowId=wrong&conversationId=conversation-a`
    const wrongConversation = `/w?rex_win=${issued.token}&windowId=${issued.windowId}&conversationId=conversation-b`
    const missingWindow = `/w?rex_win=${issued.token}&conversationId=conversation-a`
    const missingConversation = `/w?rex_win=${issued.token}&windowId=${issued.windowId}`
    for (const url of [wrongWindow, wrongConversation, missingWindow, missingConversation]) {
      assert.equal(windowAdmission(rejected, { headers: {}, url }).granted, false)
    }
    assert.equal(windowAdmission(rejected, { headers: { cookie: `rex_win=${issued.token}` }, url: '/w' }).granted, false, 'cookie 不再承载 token')

    const expected = { granted: true, windowId: issued.windowId, peerId: owner.id, conversationId: 'conversation-a' }
    assert.deepEqual(redeem(issued), expected)
    assert.deepEqual(windowAdmission(rejected, { headers: {}, url: tokenRequest(issued) }), { granted: false, status: 401, detail: 'rejection:401|no-token' }, '同一个完整 URL 也不能二次兑换 token')
    assert.deepEqual(
      windowAdmission(rejected, { headers: {}, url: `/w?windowId=${issued.windowId}` }),
      expected,
      '兑换后只使用 windowId 会话',
    )
    assert.equal(isRemoteWindowToken({ headers: {}, url: `/w?windowId=${issued.windowId}` }), true)
    assert.equal(isRemoteWindowToken({ headers: { cookie: `rex_win=${issued.token}` }, url: '/w' }), false)
  } finally {
    dispose()
  }
})

test('window token cannot be redeemed by a different admitted peer', () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const issued = issueWindow(ctx)
    const request = { headers: {}, url: tokenRequest(issued) }
    assert.deepEqual(windowAdmission(undefined, request, other), { granted: false, status: 403, detail: 'window-peer-mismatch|no-token' })
    assert.deepEqual(redeem(issued), { granted: true, windowId: issued.windowId, peerId: owner.id, conversationId: 'workspace' }, '绑定校验失败不消费 token')
  } finally {
    dispose()
  }
})

test('window HTML consumes the token without Set-Cookie and the bundle reuses the session', async () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const issued = issueWindow(ctx)
    const page = routeRequest(ctx, '/plugins/remote-exec/window', tokenRequest(issued))
    await page.finished
    assert.equal(page.out.status, 200)
    assert.equal(page.out.headers['Set-Cookie'], undefined)
    assert.match(page.out.body, new RegExp(`windowId=${issued.windowId}`))
    assert.equal(page.out.body.includes('rex_win='), false)

    const bundle = routeRequest(ctx, '/plugins/remote-exec/window/page.js', `/plugins/remote-exec/window/page.js?windowId=${issued.windowId}`)
    await bundle.finished
    assert.equal(bundle.out.status, 200)
    assert.equal(windowAdmission(rejected, { headers: {}, url: tokenRequest(issued) }).granted, false)
  } finally {
    dispose()
  }
})

for (const path of ['/plugins/remote-exec/window', '/plugins/remote-exec/window/page.js']) {
  test(`${path} keeps a one-shot token usable when the page asset cannot be read`, async () => {
    const ctx = createContext({ connection: false })
    let reads = 0
    const dispose = registerRemoteWindow(ctx, {
      async loadPageAsset() {
        if (++reads === 1) throw new Error('asset unavailable')
        return { body: Buffer.from('window bundle'), etag: '"asset-etag"' }
      },
    })
    try {
      const issued = issueWindow(ctx)
      const url = tokenRequest(issued).replace('/window?', `${path}?`)
      const failed = routeRequest(ctx, path, url)
      await failed.finished
      assert.equal(failed.out.status, 503)
      assert.equal(failed.out.headers['Cache-Control'], 'no-store')
      assert.match(failed.out.body, /窗口页资源缺失/)

      const retried = routeRequest(ctx, path, url)
      await retried.finished
      assert.equal(retried.out.status, 200, '资源失败后同一 token URL 必须能重试')
      assert.equal(reads, 2)
      assert.equal(windowAdmission(rejected, { headers: {}, url: tokenRequest(issued) }).granted, false, '成功响应才消费 token')
    } finally {
      dispose()
    }
  })
}

test('a DSH-authenticated direct window visit is redirected to a bound session', async () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const redirect = routeRequest(ctx, '/plugins/remote-exec/window', '/plugins/remote-exec/window?conversationId=workspace', 'GET', owner)
    await redirect.finished
    assert.equal(redirect.out.status, 302)
    const location = redirect.out.headers.Location
    const target = new URL(location, 'http://127.0.0.1:1234')
    assert.equal(target.searchParams.get('conversationId'), 'workspace')
    assert.ok(target.searchParams.get('windowId'))
    assert.equal(target.searchParams.has('rex_win'), false)
  } finally {
    dispose()
  }
})

test('return POST closes only its window and wakes only the owning peer poll', async () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const first = redeem(issueWindow(ctx))
    const second = redeem(issueWindow(ctx))
    redeem(issueWindow(ctx, 'workspace', other))
    assert.equal(first.granted, true)
    assert.equal(second.granted, true)

    const foreignPoll = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return', 'GET', other)
    let foreignFinished = false
    foreignPoll.once('finish', () => { foreignFinished = true })
    const returned = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${first.windowId}&conversationId=workspace`, 'POST')
    await returned.finished
    assert.equal(returned.out.status, 204)
    await tick()
    assert.equal(foreignFinished, false, '另一 peer 的等待者不能被唤醒')
    foreignPoll.out.destroyed = true
    foreignPoll.emit('close')

    const ownedPoll = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return', 'GET', owner)
    await ownedPoll.finished
    assert.equal(ownedPoll.out.status, 200)
    assert.deepEqual(JSON.parse(ownedPoll.out.body), { windowId: first.windowId, conversationId: 'workspace' })
    assert.equal(windowAdmission(rejected, { headers: {}, url: `/w?windowId=${first.windowId}` }).granted, false, '收回后窗口会话失效')
    assert.equal(windowAdmission(rejected, { headers: {}, url: `/w?windowId=${second.windowId}` }).granted, true, '其他窗口不受影响')
  } finally {
    dispose()
  }
})

test('peer return waiters and receipts are isolated by conversation and delivered once', async () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const first = redeem(issueWindow(ctx, 'conversation-a'))
    redeem(issueWindow(ctx, 'conversation-b'))
    const polls = [
      routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=conversation-a', 'GET', owner),
      routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=conversation-a', 'GET', owner),
      routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=conversation-b', 'GET', owner),
      routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=conversation-a', 'GET', other),
    ]
    const returned = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${first.windowId}`, 'POST')
    await returned.finished
    await tick()
    assert.deepEqual(polls.map(poll => poll.out.status), [200, 0, 0, 0], '同一 receipt 只能唤醒同 peer 同 conversation 的一个等待者')
    assert.deepEqual(JSON.parse(polls[0].out.body), { windowId: first.windowId, conversationId: 'conversation-a' })
    for (const poll of polls) {
      poll.out.destroyed = true
      poll.emit('close')
    }
    await tick()
  } finally {
    dispose()
  }
})

test('peer return GET does not consume another conversation and defaults to workspace', async () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const first = redeem(issueWindow(ctx, 'conversation-a'))
    const second = redeem(issueWindow(ctx))
    const returned = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${first.windowId}`, 'POST')
    await returned.finished

    const wrongConversation = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return', 'GET', owner)
    assert.equal(wrongConversation.out.status, 0, '无 conversation 参数只能消费 workspace receipt')
    wrongConversation.out.destroyed = true
    wrongConversation.emit('close')

    const matching = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=conversation-a', 'GET', owner)
    assert.equal(matching.out.status, 200)
    assert.deepEqual(JSON.parse(matching.out.body), { windowId: first.windowId, conversationId: 'conversation-a' })

    const returnedWorkspace = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${second.windowId}`, 'POST')
    await returnedWorkspace.finished
    const workspace = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return', 'GET', owner)
    assert.equal(workspace.out.status, 200)
    assert.deepEqual(JSON.parse(workspace.out.body), { windowId: second.windowId, conversationId: 'workspace' })

    const consumed = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=workspace', 'GET', owner)
    assert.equal(consumed.out.status, 0, 'receipt 只能交付一次')
    consumed.out.destroyed = true
    consumed.emit('close')
    await tick()
  } finally {
    dispose()
  }
})

test('a window-specific return waiter ignores other windows and wakes for its own POST', async () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const first = redeem(issueWindow(ctx))
    const second = redeem(issueWindow(ctx))
    const waiting = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${first.windowId}`)
    let finished = false
    waiting.once('finish', () => { finished = true })

    const unrelated = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${second.windowId}&conversationId=workspace`, 'POST')
    await unrelated.finished
    await tick()
    assert.equal(finished, false, 'return 只唤醒对应窗口的等待者')

    const returned = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${first.windowId}&conversationId=workspace`, 'POST')
    await returned.finished
    await waiting.finished
    assert.equal(waiting.out.status, 200)
    assert.deepEqual(JSON.parse(waiting.out.body), { windowId: first.windowId, conversationId: 'workspace' })
  } finally {
    dispose()
  }
})

for (const scope of ['session', 'peer']) {
  test(`return GET caps outstanding ${scope} waiters before registering them`, async () => {
    const ctx = createContext({ connection: false })
    const dispose = registerRemoteWindow(ctx)
    try {
      const session = scope === 'session' ? redeem(issueWindow(ctx)) : undefined
      const path = `/plugins/remote-exec/window-return${session === undefined ? '' : `?windowId=${session.windowId}`}`
      const waiting = Array.from({ length: 4 }, () => routeRequest(ctx, '/plugins/remote-exec/window-return', path, 'GET', scope === 'peer' ? owner : undefined))
      const rejected = routeRequest(ctx, '/plugins/remote-exec/window-return', path, 'GET', scope === 'peer' ? owner : undefined)
      assert.equal(rejected.out.status, 429)
      assert.equal(JSON.parse(rejected.out.body).detail, 'return-waiter-limit')

      waiting[0].out.destroyed = true
      waiting[0].emit('close')
      await tick()
      const replacement = routeRequest(ctx, '/plugins/remote-exec/window-return', path, 'GET', scope === 'peer' ? owner : undefined)
      assert.equal(replacement.out.status, 0, '被拒绝的请求不能占住 waiter 名额')
      replacement.out.destroyed = true
      replacement.emit('close')
      for (const response of waiting.slice(1)) {
        response.out.destroyed = true
        response.emit('close')
      }
      await tick()
    } finally {
      dispose()
    }
  })
}

test('return GET caps waiters per peer and reopens a global slot after one closes', async () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  const peers = Array.from({ length: 4 }, (_, index) => ({ id: `peer-${index}`, principal: { kind: 'owner' } }))
  const waiting = []
  try {
    // 单个 peer 不能占满全局名额，工作台自己的轮询不会被挤到 429。
    for (let index = 0; index < 16; index++) waiting.push(routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?conversationId=conversation-${index}`, 'GET', peers[0]))
    const peerLimited = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=overflow', 'GET', peers[0])
    assert.equal(peerLimited.out.status, 429)
    assert.equal(JSON.parse(peerLimited.out.body).detail, 'return-waiter-peer-limit')
    // 其余 peer 填满全局 64 个名额。
    for (const peer of peers.slice(1)) {
      for (let index = 0; index < 16; index++) waiting.push(routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?conversationId=conversation-${index}`, 'GET', peer))
    }
    const fifth = { id: 'peer-4', principal: { kind: 'owner' } }
    const full = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=conversation-0', 'GET', fifth)
    assert.equal(full.out.status, 429)
    assert.equal(JSON.parse(full.out.body).detail, 'return-waiter-total-limit')
    // 关闭一个等待者后，第 65 个必须能注册成功。
    const closed = waiting.pop()
    closed.out.destroyed = true
    closed.emit('close')
    await tick()
    const admitted = routeRequest(ctx, '/plugins/remote-exec/window-return', '/plugins/remote-exec/window-return?conversationId=conversation-0', 'GET', fifth)
    assert.equal(admitted.out.status, 0, '关闭一个等待者后第 65 个应能注册成功')
    waiting.push(admitted)
  } finally {
    for (const response of waiting) {
      response.out.destroyed = true
      response.emit('close')
    }
    await tick()
    dispose()
  }
})

test('window-open is rate limited per peer before issuing tokens', () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const foreign = issueWindow(ctx, 'workspace', other)
    for (let index = 0; index < 64; index++) issueWindow(ctx)
    const rejected = routeRequest(ctx, '/plugins/remote-exec/window-open', '/plugins/remote-exec/window-open?urlOnly=1', 'POST', owner)
    assert.equal(rejected.out.status, 429)
    assert.equal(JSON.parse(rejected.out.body).detail, 'window-open-rate-limit')
    assert.deepEqual(redeem(foreign), { granted: true, windowId: foreign.windowId, peerId: other.id, conversationId: 'workspace' }, '限流与淘汰不能波及其他 peer 的 token')
  } finally {
    dispose()
  }
})

test('return routes reject cross-window peer access and conversation mismatches', () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const issued = redeem(issueWindow(ctx))
    const crossPeer = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${issued.windowId}`, 'GET', other)
    assert.equal(crossPeer.out.status, 403)
    const wrongConversation = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${issued.windowId}&conversationId=other`, 'POST')
    assert.equal(wrongConversation.out.status, 403)
    assert.equal(windowAdmission(rejected, { headers: {}, url: `/w?windowId=${issued.windowId}` }).granted, true)
  } finally {
    dispose()
  }
})

test('created and redeemed window sessions close sockets when their expiry timer elapses', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx, { loadPageAsset: async () => ({ body: Buffer.from('window bundle'), etag: '"asset-etag"' }) })
  try {
    const redirect = routeRequest(ctx, '/plugins/remote-exec/window', '/plugins/remote-exec/window', 'GET', owner)
    await redirect.finished
    const createdId = new URL(redirect.out.headers.Location, 'http://127.0.0.1:1234').searchParams.get('windowId')
    const redeemed = redeem(issueWindow(ctx))
    let createdClosed = 0
    let redeemedClosed = 0
    registerWindowSocket(createdId, () => { createdClosed++ })
    registerWindowSocket(redeemed.windowId, () => { redeemedClosed++ })

    t.mock.timers.tick(8 * 60 * 60 * 1000)
    assert.equal(createdClosed, 1, '创建会话到期必须主动关闭 socket')
    assert.equal(redeemedClosed, 1, '兑换会话到期必须主动关闭 socket')
    assert.equal(windowAdmission(rejected, { headers: {}, url: `/w?windowId=${createdId}` }).granted, false)
    assert.equal(windowAdmission(rejected, { headers: {}, url: `/w?windowId=${redeemed.windowId}` }).granted, false)
  } finally {
    dispose()
  }
})

test('return, prune and dispose clear session expiry timers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const returned = redeem(issueWindow(ctx))
    let returnedClosed = 0
    registerWindowSocket(returned.windowId, () => { returnedClosed++ })
    const post = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${returned.windowId}`, 'POST')
    await post.finished
    t.mock.timers.tick(8 * 60 * 60 * 1000 + 1)
    assert.equal(returnedClosed, 1, 'return 后旧 timer 不能再次关闭会话')

    const pruned = redeem(issueWindow(ctx))
    let prunedClosed = 0
    registerWindowSocket(pruned.windowId, () => { prunedClosed++ })
    t.mock.timers.setTime(Date.now() + 8 * 60 * 60 * 1000 + 1)
    assert.equal(windowAdmission(rejected, { headers: {}, url: `/w?windowId=${pruned.windowId}` }).granted, false)
    t.mock.timers.tick(8 * 60 * 60 * 1000)
    assert.equal(prunedClosed, 1, 'prune 后旧 timer 不能再次关闭会话')

    const disposed = redeem(issueWindow(ctx))
    let disposedClosed = 0
    registerWindowSocket(disposed.windowId, () => { disposedClosed++ })
    dispose()
    t.mock.timers.tick(8 * 60 * 60 * 1000)
    assert.equal(disposedClosed, 1, 'dispose 后旧 timer 不能再次关闭会话')
  } finally {
    dispose()
  }
})

test('window socket closers run on return and expiry without closing sibling windows', async t => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  try {
    const first = redeem(issueWindow(ctx))
    const second = redeem(issueWindow(ctx))
    let firstClosed = 0
    let secondClosed = 0
    registerWindowSocket(first.windowId, () => { firstClosed++ })
    const unregister = registerWindowSocket(second.windowId, () => { secondClosed++ })
    unregister?.()

    const returned = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${first.windowId}`, 'POST')
    await returned.finished
    assert.equal(firstClosed, 1)
    assert.equal(secondClosed, 0)
    assert.equal(windowAdmission(rejected, { headers: {}, url: `/w?windowId=${second.windowId}` }).granted, true)

    const now = Date.now()
    t.mock.method(Date, 'now', () => now + 8 * 60 * 60 * 1000 + 1)
    registerWindowSocket(second.windowId, () => { secondClosed++ })
    assert.equal(windowAdmission(rejected, { headers: {}, url: `/w?windowId=${second.windowId}` }).granted, false)
    assert.equal(secondClosed, 1, '过期清理必须终止已注册 socket')

    let lateClosed = 0
    assert.equal(registerWindowSocket(first.windowId, () => { lateClosed++ }), undefined)
    assert.equal(lateClosed, 1, '关闭后才完成 upgrade 的 socket 不能成为漏网连接')
  } finally {
    dispose()
  }
})

test('disposing window routes clears tokens, sessions and outstanding waiters', async () => {
  const ctx = createContext({ connection: false })
  const dispose = registerRemoteWindow(ctx)
  const issued = issueWindow(ctx)
  const session = redeem(issued)
  const waiting = routeRequest(ctx, '/plugins/remote-exec/window-return', `/plugins/remote-exec/window-return?windowId=${session.windowId}`)
  dispose()
  await waiting.finished
  assert.equal(waiting.out.status, 204)
  assert.equal(isRemoteWindowToken({ headers: {}, url: `/w?windowId=${session.windowId}` }), false)
  assert.equal(isRemoteWindowToken({ headers: {}, url: tokenRequest(issued) }), false)
})

test('window admission preserves host refusal details and never leaks admit exceptions', () => {
  assert.deepEqual(
    windowAdmission({ admit: () => ({ rejection: 403 }) }, { headers: {}, url: '/w' }),
    { granted: false, status: 403, detail: 'rejection:403|no-token' },
  )
  const thrown = windowAdmission({ admit: () => { throw new Error('boom') } }, { headers: {}, url: '/w' })
  assert.deepEqual({ granted: thrown.granted, status: thrown.status }, { granted: false, status: 401 })
  assert.match(thrown.detail ?? '', /^admit-throw:boom @ .+\|no-token$/, 'detail 须为 admit-throw:<msg> @ <堆栈首行>|no-token')
  assert.deepEqual(
    windowAdmission({ admit: () => undefined }, { headers: {}, url: '/w' }),
    { granted: false, status: 401, detail: 'admit-undefined|no-token' },
  )
  assert.deepEqual(windowAdmission(undefined, { headers: {}, url: '/w' }), { granted: false, status: 401, detail: 'no-service|no-token' })
})

test('Chrome80 compat installs Object.hasOwn with own-property semantics', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Object, 'hasOwn')
  delete Object.hasOwn
  try {
    installWindowCompat()
    assert.equal(Object.hasOwn({ value: 1 }, 'value'), true)
    assert.equal(Object.hasOwn(Object.create({ inherited: 1 }), 'inherited'), false)
    assert.equal(Object.hasOwn(Object.create(null), 'missing'), false)
  } finally {
    if (descriptor) Object.defineProperty(Object, 'hasOwn', descriptor)
    else delete Object.hasOwn
  }
})

test('window boot installs compat before dynamically evaluating business modules', async () => {
  const source = await readFile(new URL('../src/window/page.tsx', import.meta.url), 'utf8')
  const staticImports = source.match(/^import .* from .*$/gm) ?? []
  assert.equal(staticImports.length, 1, '业务模块不能在兼容层安装前静态求值')
  assert.ok(source.indexOf('installWindowCompat()') < source.indexOf("import('react')"))
  assert.match(source, /set\('windowId', id\)/, '文件与终端 WebSocket 都需携带窗口会话')
  assert.match(source, /url\.pathname === `\$\{BASE\}\/files`/)
  assert.match(source, /window-return\?\$\{query\}/)
})
