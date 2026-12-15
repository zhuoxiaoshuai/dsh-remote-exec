/**
 * 远程终端的独立窗口路由（与主路由隔离）。
 *
 * - `/plugins/remote-exec/window`：窗口页 HTML；
 * - `/plugins/remote-exec/window/page.js`：自包含窗口页 bundle；
 * - `/plugins/remote-exec/window-open`：Desktop 兜底，签发一次性授权并拉起系统浏览器；
 * - `/plugins/remote-exec/window-return`：窗口页「收回 DSH」，POST 落待办、GET 长轮询取走。
 *
 * 窗口页的终端走同路径 WebSocket，升级认证额外接受这里签发的 token。
 *
 * 准入遵循 AGENTS.md 约定：系统浏览器可达的路由声明 `auth: 'anonymous'`，
 * handler 内用「DSH 会话（connection.admit）或一次性窗口 token」双轨把关；
 * token 签发入口（window-open）保持 required。
 */
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {
  ConnectionTrustRequest,
  HostConnectionHandle,
  PeerAdmission,
  PeerScope,
} from '@deepseek-ai/dsh-client-connection'

const BASE = '/plugins/remote-exec'
const WINDOW_TOKEN_PARAM = 'rex_win'
const WINDOW_ID_PARAM = 'windowId'
const CONVERSATION_PARAM = 'conversationId'
const WINDOW_TOKEN_TTL_MS = 8 * 60 * 60 * 1000
const RETURN_TTL_MS = 5 * 60 * 1000
const RETURN_WAIT_MS = 25_000
const MAX_WINDOW_TOKENS = 256
const MAX_WINDOW_TOKENS_PER_PEER = 32
const MAX_WINDOW_SESSIONS = 128
const MAX_WINDOW_SESSIONS_PER_PEER = 16
const MAX_RETURN_WAITERS = 4
const MAX_RETURN_WAITERS_PER_PEER = 16
const MAX_RETURN_WAITERS_TOTAL = 64
const WINDOW_OPEN_LIMIT = 64
const WINDOW_OPEN_WINDOW_MS = 60_000

/**
 * 窗口页签图标：内联 SVG data URI，不额外占用路由也不用构建产物。
 * 深色圆角底加亮青提示符，浅色与深色标签栏都能分辨出是终端页。
 */
const WINDOW_FAVICON = 'data:image/svg+xml,'
  + "%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E"
  + "%3Crect width='16' height='16' rx='3.5' fill='%231f2733'/%3E"
  + "%3Cpath d='M4.2 4.9 6.9 7.6 4.2 10.3' fill='none' stroke='%237fe3c0' stroke-width='1.6'"
  + " stroke-linecap='round' stroke-linejoin='round'/%3E"
  + "%3Cpath d='M8.6 10.6h3.2' stroke='%237fe3c0' stroke-width='1.6' stroke-linecap='round'/%3E"
  + '%3C/svg%3E'

interface WindowHost {
  webServer: {
    register(input: {
      kind: 'exact'
      path: string
      auth?: 'anonymous' | 'required' | 'deny'
      handler(req: IncomingMessage, res: ServerResponse, peer?: PeerScope): void
    }): () => Promise<void> | void
  }
  /** 读服务本体；不走 inject 校验，避免老宿主的 connection.authentication 连带要求。 */
  get(name: string): unknown
}

interface WindowRegistrationOptions {
  connection?: () => HostConnectionHandle | undefined
  loadPageAsset?: () => Promise<{ body: Buffer; etag: string }>
}

interface WindowToken {
  windowId: string
  peerId: string
  conversationId: string
  expiresAt: number
}

interface ReturnReceipt {
  windowId: string
  conversationId: string
}

type ReturnWaiter = (value: ReturnReceipt | undefined) => void

interface WindowSession {
  windowId: string
  peerId: string
  conversationId: string
  expiresAt: number
  expiryTimer?: ReturnType<typeof setTimeout>
  closed: boolean
  pendingReturn?: { at: number }
  returnWaiters: Set<ReturnWaiter>
}

/** 一次性 token 只用于兑换窗口会话；windowId 是随后所有同源请求的会话凭据。 */
const tokens = new Map<string, WindowToken>()
const windows = new Map<string, WindowSession>()
/** 已升级的终端/文件 WS 随窗口会话一起关闭，不触碰窗口之外的共享 PTY。 */
const windowSocketClosers = new Map<string, Set<() => void>>()
/** 工作台长轮询按 peer + conversation 隔离；窗口内长轮询则登记在对应 WindowSession 上。 */
const peerReturnWaiters = new Map<string, Set<ReturnWaiter>>()
/** window-open 按 peer 做滑动窗口限流，避免单个 peer 无限拉起浏览器。 */
const windowOpenAttempts = new Map<string, number[]>()
/** 窗口页 bundle 只读一次。 */
let pageAsset: { body: Buffer; etag: string } | undefined

async function loadPageAsset(): Promise<{ body: Buffer; etag: string }> {
  if (pageAsset !== undefined) return pageAsset
  let body: Buffer | undefined
  // 源码测试从 src/host 运行；发布 bundle 从 lib 运行，两者都能定位同一份窗口页产物。
  for (const candidate of [new URL('./window/page.js', import.meta.url), new URL('../../lib/window/page.js', import.meta.url)]) {
    try { body = await readFile(candidate); break } catch { /* try the source-tree fallback */ }
  }
  if (body === undefined) throw new Error('window page asset missing')
  pageAsset = { body, etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"` }
  return pageAsset
}

function requestUrl(request: IncomingMessage): URL {
  return new URL(request.url || '/', 'http://localhost')
}

function credential(value: string | null): string | undefined {
  return value && value.length <= 100 ? value : undefined
}

/** 滑动窗口限流；顺带清理已经没有新请求的 peer，映射不会随历史 peer 增长。 */
function allowWindowOpen(peerId: string, now = Date.now()): boolean {
  for (const [id, attempts] of windowOpenAttempts) {
    if ((attempts.at(-1) ?? 0) <= now - WINDOW_OPEN_WINDOW_MS) windowOpenAttempts.delete(id)
  }
  const recent = (windowOpenAttempts.get(peerId) ?? []).filter(at => now - at < WINDOW_OPEN_WINDOW_MS)
  if (recent.length >= WINDOW_OPEN_LIMIT) { windowOpenAttempts.set(peerId, recent); return false }
  recent.push(now)
  windowOpenAttempts.set(peerId, recent)
  return true
}

/** 全局长轮询上限；键可由客户端构造，因此不能只按 key 限流。 */
function totalReturnWaiters(): number {
  let total = 0
  for (const session of windows.values()) total += session.returnWaiters.size
  for (const waiters of peerReturnWaiters.values()) total += waiters.size
  return total
}

/** 单个 peer 的长轮询上限，避免一个 peer 占满全局名额、让工作台自己的轮询吃 429。 */
function peerReturnWaiterCount(peerId: string): number {
  let total = 0
  for (const session of windows.values()) if (session.peerId === peerId) total += session.returnWaiters.size
  for (const [key, waiters] of peerReturnWaiters) {
    const [owner] = JSON.parse(key) as [string | null, string]
    if (owner === peerId) total += waiters.size
  }
  return total
}

function pruneWindowState(now = Date.now()): void {
  for (const [token, record] of tokens) if (record.expiresAt <= now) tokens.delete(token)
  for (const session of windows.values()) {
    if (session.expiresAt <= now || session.closed && session.pendingReturn && now - session.pendingReturn.at > RETURN_TTL_MS) {
      closeWindowSession(session)
      windows.delete(session.windowId)
    }
  }
}

function enforceTokenLimits(peerId: string): boolean {
  let peerTokens = 0
  for (const record of tokens.values()) if (record.peerId === peerId) peerTokens++
  for (const [key, record] of tokens) {
    if (peerTokens < MAX_WINDOW_TOKENS_PER_PEER) break
    if (record.peerId !== peerId) continue
    tokens.delete(key)
    peerTokens--
  }
  // 全局满员时只淘汰本 peer 的旧令牌，绝不跨 peer 淘汰。
  while (tokens.size >= MAX_WINDOW_TOKENS) {
    let victim: string | undefined
    for (const [key, record] of tokens) if (record.peerId === peerId) { victim = key; break }
    if (victim === undefined) return false
    tokens.delete(victim)
  }
  return true
}

function enforceSessionLimits(peerId: string): boolean {
  let peerSessions = 0
  for (const session of windows.values()) if (session.peerId === peerId) peerSessions++
  for (const [key, session] of windows) {
    if (peerSessions < MAX_WINDOW_SESSIONS_PER_PEER) break
    if (session.peerId !== peerId) continue
    windows.delete(key)
    closeWindowSession(session)
    peerSessions--
  }
  // 全局满员时同样只淘汰本 peer 的会话，避免一个 peer 挤掉其他 peer 的窗口。
  while (windows.size >= MAX_WINDOW_SESSIONS) {
    let victim: WindowSession | undefined
    for (const session of windows.values()) if (session.peerId === peerId) { victim = session; break }
    if (victim === undefined) return false
    windows.delete(victim.windowId)
    closeWindowSession(victim)
  }
  return true
}

function armSessionExpiry(session: WindowSession): void {
  session.expiryTimer = setTimeout(() => {
    if (windows.get(session.windowId) !== session) return
    closeWindowSession(session)
    windows.delete(session.windowId)
  }, Math.max(0, session.expiresAt - Date.now()))
  session.expiryTimer.unref()
}

function createWindowSession(peerId: string, conversationId: string): WindowSession | undefined {
  pruneWindowState()
  if (!enforceSessionLimits(peerId)) return undefined
  const session: WindowSession = {
    windowId: randomBytes(24).toString('hex'),
    peerId,
    conversationId,
    expiresAt: Date.now() + WINDOW_TOKEN_TTL_MS,
    closed: false,
    returnWaiters: new Set(),
  }
  windows.set(session.windowId, session)
  armSessionExpiry(session)
  return session
}

function issueToken(peerId: string, conversationId: string): { token: string; windowId: string } | undefined {
  pruneWindowState()
  if (!enforceTokenLimits(peerId)) return undefined
  const windowId = randomBytes(24).toString('hex')
  const token = randomBytes(24).toString('hex')
  tokens.set(token, { windowId, peerId, conversationId, expiresAt: Date.now() + WINDOW_TOKEN_TTL_MS })
  return { token, windowId }
}

function sessionMatches(session: WindowSession, url: URL): boolean {
  if (session.closed || session.expiresAt <= Date.now()) return false
  const conversationId = url.searchParams.get(CONVERSATION_PARAM)
  return conversationId === null || conversationId === session.conversationId
}

function redeemToken(token: string, url: URL, admitted?: PeerScope): WindowSession | undefined {
  const record = tokens.get(token)
  if (record === undefined) return undefined
  if (record.expiresAt <= Date.now()) { tokens.delete(token); return undefined }
  const windowId = credential(url.searchParams.get(WINDOW_ID_PARAM))
  const conversationId = url.searchParams.get(CONVERSATION_PARAM)
  if (windowId === undefined || conversationId === null
    || windowId !== record.windowId || conversationId !== record.conversationId
    || (admitted !== undefined && String(admitted.id) !== record.peerId)) return undefined
  // 只有完整通过绑定校验且能为该 peer 找到会话名额时才消费；错误 windowId/conversationId 不能烧掉别人的 token。
  if (!enforceSessionLimits(record.peerId)) return undefined
  tokens.delete(token)
  const session: WindowSession = {
    ...record,
    expiresAt: Date.now() + WINDOW_TOKEN_TTL_MS,
    closed: false,
    returnWaiters: new Set(),
  }
  windows.set(session.windowId, session)
  armSessionExpiry(session)
  return session
}

function wakeWindowWaiters(session: WindowSession, value: ReturnReceipt | undefined): void {
  const waiters = [...session.returnWaiters]
  session.returnWaiters.clear()
  for (const wake of waiters) wake(value)
}

function wakePeerWaiters(peerId: string, conversationId: string, value: ReturnReceipt | undefined): void {
  const key = JSON.stringify([peerId, conversationId])
  const waiters = peerReturnWaiters.get(key)
  if (waiters === undefined) return
  if (value === undefined) {
    peerReturnWaiters.delete(key)
    for (const wake of [...waiters]) wake(value)
    return
  }
  const next = waiters.values().next()
  if (next.done) return
  const wake = next.value
  waiters.delete(wake)
  if (waiters.size === 0) peerReturnWaiters.delete(key)
  wake(value)
}

/** 异步 upgrade 期间会话可能已关闭，此时拒绝注册并终止 socket。 */
export function registerWindowSocket(windowId: string, close: () => void): (() => void) | undefined {
  const session = windows.get(windowId)
  if (session === undefined || session.closed || session.expiresAt <= Date.now()) {
    try { close() } catch { /* already gone */ }
    return undefined
  }
  const closers = windowSocketClosers.get(windowId) ?? new Set<() => void>()
  closers.add(close)
  windowSocketClosers.set(windowId, closers)
  return () => {
    closers.delete(close)
    if (closers.size === 0 && windowSocketClosers.get(windowId) === closers) windowSocketClosers.delete(windowId)
  }
}

function closeWindowSession(session: WindowSession): void {
  session.closed = true
  if (session.expiryTimer !== undefined) {
    clearTimeout(session.expiryTimer)
    session.expiryTimer = undefined
  }
  for (const [token, record] of tokens) if (record.windowId === session.windowId) tokens.delete(token)
  const closers = windowSocketClosers.get(session.windowId)
  windowSocketClosers.delete(session.windowId)
  if (closers !== undefined) {
    for (const close of closers) {
      try { close() } catch { /* already gone */ }
    }
  }
  wakeWindowWaiters(session, undefined)
}

/**
 * WebSocket 升级的附加认证：接受首次 query token 兑换，或已兑换的 windowId 会话。
 * Cookie 不参与认证，避免窗口把长期凭据写到浏览器 cookie。
 */
export function isRemoteWindowToken(request: IncomingMessage): boolean {
  return windowAdmission(undefined, request).granted
}

/** 双轨准入结果；windowId/peerId/conversationId 用于后续窗口级隔离。 */
export type WindowAdmissionVerdict =
  | { granted: true; windowId?: string; peerId?: string; conversationId?: string }
  | { granted: false; status: 401 | 403 | 503; detail: string }

/**
 * 双轨准入（AGENTS.md 约定 3）：宿主已准入的 Peer、DSH 会话（connection.admit）
 * 或一次性窗口 token，任何一个通过即放行。匿名路由通常没有 Peer，此时才调用
 * `admit`；`admit` 只认 DSH 登录态、不认插件 token，反之亦然。
 *
 * facts 与官方 webServer dispatch 一致（url 用占位 origin，authority 校验走
 * headers.host）。admit 抛异常按拒绝处理并带 `admit-throw` detail，绝不让异常
 * 穿透 handler——拒绝响应里的 detail 是排障的第一现场。
 * @param connection - 宿主 connection 服务（`admit` 入口）。
 * @param request - IncomingMessage。
 * @param peer - webServer 已完成准入并下发的 Peer；存在时无需重复认证。
 * @returns 准入结果，拒绝时带 status 与 detail。
 */
export function windowAdmission(
  connection: HostConnectionHandle | undefined,
  request: IncomingMessage,
  peer?: PeerScope,
): WindowAdmissionVerdict {
  pruneWindowState()
  const url = requestUrl(request)
  let admitted = peer
  let status: 401 | 403 | 503 = 401
  let reason = connection === undefined ? 'no-service' : 'admit-undefined'
  if (admitted === undefined) {
    try {
      const facts: ConnectionTrustRequest = {
        headers: request.headers,
        method: request.method,
        url: new URL(request.url || '/', 'http://x').href,
        socket: request.socket,
      }
      const result: PeerAdmission | undefined = connection?.admit(facts)
      if (result !== undefined && !('rejection' in result)) admitted = result.peer
      if (result !== undefined && 'rejection' in result) {
        status = result.rejection
        reason = `rejection:${result.rejection}`
      }
    } catch (error) {
      status = 401
      // detail 附带堆栈首行：throw 点在宿主内部时，消息只有一句不够定位。
      const stackLine = error instanceof Error ? (error.stack ?? '').split('\n')[1]?.trim().slice(0, 220) : undefined
      reason = `admit-throw:${error instanceof Error ? error.message : String(error)}${stackLine ? ` @ ${stackLine}` : ''}`
    }
  }

  if (admitted !== undefined && admitted.principal.kind !== 'owner') {
    return { granted: false, status: 403, detail: 'window-owner-required' }
  }

  const token = credential(url.searchParams.get(WINDOW_TOKEN_PARAM))
  if (token !== undefined) {
    const session = redeemToken(token, url, admitted)
    if (session !== undefined) {
      return { granted: true, windowId: session.windowId, peerId: session.peerId, conversationId: session.conversationId }
    }
    // 匿名请求显式携带 token 时只走一次性兑换，不能退回同 URL 的 windowId，
    // 否则同一个完整 URL 会被误判为“token 可重复使用”。DSH 会话仍保留双轨放行。
    if (admitted === undefined) return { granted: false, status, detail: `${reason}|no-token` }
    if (url.searchParams.has(WINDOW_ID_PARAM)) return { granted: false, status: 403, detail: 'window-peer-mismatch|no-token' }
  }

  const windowId = credential(url.searchParams.get(WINDOW_ID_PARAM))
  if (windowId !== undefined) {
    const session = windows.get(windowId)
    if (session !== undefined && sessionMatches(session, url)) {
      if (admitted !== undefined && String(admitted.id) !== session.peerId) {
        return { granted: false, status: 403, detail: 'window-peer-mismatch|no-token' }
      }
      return { granted: true, windowId: session.windowId, peerId: session.peerId, conversationId: session.conversationId }
    }
    if (session !== undefined && !session.closed && session.expiresAt > Date.now()) {
      return { granted: false, status: 403, detail: 'window-conversation-mismatch|no-token' }
    }
    return { granted: false, status: admitted === undefined ? status : 403, detail: `${admitted === undefined ? reason : 'window-peer-mismatch'}|no-token` }
  }

  if (admitted !== undefined) return { granted: true, peerId: String(admitted.id) }
  return { granted: false, status, detail: `${reason}|no-token` }
}

const REFUSAL_LOG_INTERVAL_MS = 60_000
const refusalNotes = new Map<string, number>()

/** 拒绝原因 → 现场最可能的解释：日志里直接给结论，不再让人猜一轮。 */
const REFUSAL_HINTS: Record<string, string> = {
  'rejection:401': '宿主没认出这次请求的会话凭据；核对页面来源是否 dsh-app://app，宿主端口是否与页面 __DSH_TRANSPORT__.streamBaseUrl 一致',
  'rejection:403': 'Host/Origin 围栏拒绝；请求来源或 Host 不在宿主信任列表里',
  'no-service': '宿主没有提供 connection 服务，会话准入不可用',
}

/**
 * 准入拒绝留痕：同一 path + detail 每分钟只打一行。
 * 面板每 3 秒重放一次长轮询，不节流会把宿主日志冲掉；节流之后恰好留下第一现场。
 * @param path - 被拒路由的 pathname。
 * @param verdict - windowAdmission 的拒绝结论。
 */
export function noteWindowRefusal(path: string, verdict: WindowAdmissionVerdict): void {
  if (verdict.granted) return
  const key = `${path}|${verdict.detail}`
  const now = Date.now()
  const last = refusalNotes.get(key)
  if (last !== undefined && now - last < REFUSAL_LOG_INTERVAL_MS) return
  if (refusalNotes.size > 64) for (const [other, at] of refusalNotes) if (now - at >= REFUSAL_LOG_INTERVAL_MS) refusalNotes.delete(other)
  refusalNotes.set(key, now)
  const hint = REFUSAL_HINTS[(verdict.detail.split('|')[0] ?? '').trim()]
  console.warn(`[remote-exec] 准入拒绝 ${path} → ${verdict.status} ${verdict.detail}${hint === undefined ? '' : `；${hint}`}`)
}

/** Host 头必须是回环地址（可带端口），否则拒绝生成窗口地址。 */
function loopbackOrigin(hostHeader: string | undefined): string | undefined {
  const host = hostHeader?.trim()
  if (!host) return undefined
  const match = /^(127(?:\.\d{1,3}){3}|\[::1\]|localhost)(?::\d{1,5})?$/i.exec(host)
  return match ? `http://${host}` : undefined
}

/** 用系统默认浏览器打开 URL；Desktop 的 webview 拦截 window.open，只能由宿主进程拉起。 */
function launchSystemBrowser(url: string): void {
  const spec = process.platform === 'win32'
    ? { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] }
    : process.platform === 'darwin' ? { command: 'open', args: [url] }
      : { command: 'xdg-open', args: [url] }
  const child = spawn(spec.command, spec.args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => { /* 缺少默认浏览器：页面地址已在响应里返回给用户 */ })
  child.unref()
}

/**
 * 窗口页 HTML：页签标题、图标与入口 bundle 都从这里统一生成。
 * @param version - 入口 bundle 版本串，用于 URL 缓存失效。
 * @param windowId - 已兑换的窗口会话；工作台直开时由 `/window` 重定向补齐。
 * @param conversationId - 窗口所属会话。
 * @returns 完整窗口页文档。
 */
export function windowPageDocument(version: string, windowId?: string, conversationId = 'workspace'): string {
  const sessionQuery = windowId === undefined ? '' : `&windowId=${encodeURIComponent(windowId)}&conversationId=${encodeURIComponent(conversationId)}`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>远程终端</title>`
    + `<meta name="theme-color" content="#171c24">`
    + `<link rel="icon" type="image/svg+xml" href="${WINDOW_FAVICON}">`
    + `<style>html,body,#app{height:100%;margin:0}body{background:#171c24}</style></head>`
    + `<body><div id="app"></div><script type="module" src="${BASE}/window/page.js?v=${version}${sessionQuery}"></script></body></html>`
}

/**
 * 注册窗口相关路由。
 * @param host - Host 侧上下文（webServer + connection）。
 * @returns 注销函数。
 */
export function registerRemoteWindow(host: WindowHost, options: WindowRegistrationOptions = {}): () => void {
  const stops: Array<() => Promise<void> | void> = []
  const assetLoader = options.loadPageAsset ?? loadPageAsset
  const windowAuth = (req: IncomingMessage, peer?: PeerScope) => {
    const connection = options.connection === undefined ? host.get('connection') as HostConnectionHandle | undefined : options.connection()
    const verdict = windowAdmission(connection, req, peer)
    // 拒绝都要留痕：内网现场只有宿主日志能区分「没带凭据」和「宿主没认凭据」。
    if (!verdict.granted) noteWindowRefusal(new URL(req.url || '/', 'http://x').pathname, verdict)
    return verdict
  }
  const send = (res: ServerResponse, status: number, body: unknown): void => {
    if (res.destroyed) return
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const conversationOf = (url: URL): string => url.searchParams.get(CONVERSATION_PARAM) || 'workspace'
  const takePending = (session: WindowSession): ReturnReceipt | undefined => {
    const pending = session.pendingReturn
    session.pendingReturn = undefined
    if (session.closed) windows.delete(session.windowId)
    if (pending === undefined || Date.now() - pending.at > RETURN_TTL_MS) return undefined
    return { windowId: session.windowId, conversationId: session.conversationId }
  }
  const takeOwnedPending = (peerId: string, conversationId: string): ReturnReceipt | undefined => {
    for (const session of windows.values()) {
      if (session.peerId === peerId && session.conversationId === conversationId && session.pendingReturn !== undefined) return takePending(session)
    }
    return undefined
  }
  const waitForReturn = (res: ServerResponse, session: WindowSession | undefined, peerId: string | undefined, conversationId: string): boolean => {
    const waiterKey = JSON.stringify([peerId, conversationId])
    const waiterCount = session?.returnWaiters.size ?? peerReturnWaiters.get(waiterKey)?.size ?? 0
    if (waiterCount >= MAX_RETURN_WAITERS) {
      send(res, 429, { error: '等待请求过多，请稍后重试。', detail: 'return-waiter-limit' })
      return false
    }
    const owner = session?.peerId ?? peerId
    if (owner !== undefined && peerReturnWaiterCount(owner) >= MAX_RETURN_WAITERS_PER_PEER) {
      send(res, 429, { error: '等待请求过多，请稍后重试。', detail: 'return-waiter-peer-limit' })
      return false
    }
    if (totalReturnWaiters() >= MAX_RETURN_WAITERS_TOTAL) {
      send(res, 429, { error: '等待请求过多，请稍后重试。', detail: 'return-waiter-total-limit' })
      return false
    }
    void (async () => {
      const result = await new Promise<ReturnReceipt | undefined>((resolve) => {
        let settled = false
        const finish = (value: ReturnReceipt | undefined): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (session !== undefined) session.returnWaiters.delete(finish)
          if (peerId !== undefined) {
            const waiters = peerReturnWaiters.get(waiterKey)
            waiters?.delete(finish)
            if (waiters?.size === 0) peerReturnWaiters.delete(waiterKey)
          }
          resolve(value)
        }
        const timer = setTimeout(() => { finish(undefined) }, RETURN_WAIT_MS)
        if (session !== undefined) session.returnWaiters.add(finish)
        else if (peerId !== undefined) {
          const waiters = peerReturnWaiters.get(waiterKey) ?? new Set<ReturnWaiter>()
          waiters.add(finish)
          peerReturnWaiters.set(waiterKey, waiters)
        }
        res.once('close', () => { finish(undefined) })
      })
      if (res.destroyed) return
      if (result === undefined) { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return }
      send(res, 200, result)
    })()
    return true
  }

  // 系统浏览器可达（带一次性 token 或 DSH 会话），见 AGENTS.md 约定 3。
  stops.push(host.webServer.register({
    kind: 'exact',
    path: `${BASE}/window`,
    auth: 'anonymous',
    handler(req, res, peer) {
      if (req.method !== 'GET') { res.writeHead(405); res.end(); return }
      void (async () => {
        try {
          // 先读资源再认证：读取失败不能消费一次性 token，同一 URL 可直接重试。
          const asset = await assetLoader()
          const auth = windowAuth(req, peer)
          if (!auth.granted) {
            res.writeHead(auth.status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
            res.end(`需要通过 DSH 认证访问，请回到工作台重新点击「在浏览器打开」。 [${auth.detail}]`)
            return
          }
          const { windowId, conversationId } = auth
          if (windowId === undefined) {
            if (auth.peerId === undefined) { res.writeHead(403); res.end(); return }
            const session = createWindowSession(auth.peerId, conversationOf(requestUrl(req)))
            if (session === undefined) { res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end('窗口数量已达上限，请先关闭一些终端窗口。'); return }
            const query = new URLSearchParams({ windowId: session.windowId, conversationId: session.conversationId })
            res.writeHead(302, { Location: `${BASE}/window?${query}`, 'Cache-Control': 'no-store' })
            res.end()
            return
          }
          const version = encodeURIComponent(asset.etag.slice(1, -1))
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          })
          res.end(windowPageDocument(version, windowId, conversationId))
        } catch {
          if (res.destroyed) return
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end('窗口页资源缺失，请先执行 npm run build。')
        }
      })()
    },
  }))

  stops.push(host.webServer.register({
    kind: 'exact',
    path: `${BASE}/window/page.js`,
    auth: 'anonymous',
    handler(req, res, peer) {
      if (req.method !== 'GET') { res.writeHead(405); res.end(); return }
      void (async () => {
        try {
          // 与 HTML 一致，资源不可读时保留 token 供修复后的下一次请求使用。
          const asset = await assetLoader()
          const auth = windowAuth(req, peer)
          if (!auth.granted) { res.writeHead(auth.status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(auth.detail); return }
          if (req.headers['if-none-match'] === asset.etag) {
            res.writeHead(304, { ETag: asset.etag, 'Cache-Control': 'private, max-age=31536000, immutable' })
            res.end()
            return
          }
          const versionMatched = new URL(req.url || '', 'http://localhost').searchParams.get('v') === asset.etag.slice(1, -1)
          res.writeHead(200, {
            'Content-Type': 'text/javascript; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            ETag: asset.etag,
            'Cache-Control': versionMatched ? 'private, max-age=31536000, immutable' : 'no-cache',
          })
          res.end(asset.body)
        } catch {
          if (res.destroyed) return
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end('窗口页资源缺失，请先执行 npm run build。')
        }
      })()
    },
  }))

  // token 签发入口只在工作台里调用，保持宿主认证（AGENTS.md 约定 3）。
  stops.push(host.webServer.register({
    kind: 'exact',
    path: `${BASE}/window-open`,
    handler(req, res, peer) {
      if (req.method !== 'POST') { send(res, 405, { error: '仅支持 POST。' }); return }
      const auth = windowAuth(req, peer)
      if (!auth.granted || auth.peerId === undefined) { send(res, auth.granted ? 403 : auth.status, { error: '需要通过 DSH 认证访问。', detail: auth.granted ? 'no-peer' : auth.detail }); return }
      if (!allowWindowOpen(auth.peerId)) { send(res, 429, { error: '打开终端窗口过于频繁，请稍后重试。', detail: 'window-open-rate-limit' }); return }
      const origin = loopbackOrigin(req.headers.host)
      if (origin === undefined) { send(res, 400, { error: '无法确定工作台地址（Host 非本机地址）。' }); return }
      const target = requestUrl(req)
      const conversation = conversationOf(target)
      const issued = issueToken(auth.peerId, conversation)
      if (issued === undefined) { send(res, 429, { error: '窗口数量已达上限，请先关闭一些终端窗口。', detail: 'window-token-limit' }); return }
      const query = new URLSearchParams({
        [WINDOW_TOKEN_PARAM]: issued.token,
        [WINDOW_ID_PARAM]: issued.windowId,
        [CONVERSATION_PARAM]: conversation,
      })
      const url = `${origin}${BASE}/window?${query}`
      if (target.searchParams.get('urlOnly') === '1') { send(res, 200, { url }); return }
      try {
        launchSystemBrowser(url)
      } catch {
        send(res, 500, { error: `无法调用系统浏览器，请手动访问 ${url}` })
        return
      }
      send(res, 200, { url })
    },
  }))

  stops.push(host.webServer.register({
    kind: 'exact',
    path: `${BASE}/window-return`,
    auth: 'anonymous',
    handler(req, res, peer) {
      const target = requestUrl(req)
      if (req.method === 'POST') {
        const auth = windowAuth(req, peer)
        if (!auth.granted) { send(res, auth.status, { error: '需要通过 DSH 认证访问，请刷新工作台。', detail: auth.detail }); return }
        const windowId = credential(target.searchParams.get(WINDOW_ID_PARAM))
        const session = windowId === undefined ? undefined : windows.get(windowId)
        if (auth.windowId === undefined || session === undefined || session.windowId !== auth.windowId || session.closed) {
          send(res, 403, { error: '窗口会话无效，请重新打开终端窗口。', detail: 'window-session-mismatch' })
          return
        }
        if (target.searchParams.has(CONVERSATION_PARAM) && conversationOf(target) !== session.conversationId) {
          send(res, 403, { error: '窗口会话不匹配。', detail: 'window-conversation-mismatch' })
          return
        }
        const receipt: ReturnReceipt = { windowId: session.windowId, conversationId: session.conversationId }
        session.pendingReturn = { at: Date.now() }
        wakeWindowWaiters(session, receipt)
        closeWindowSession(session)
        wakePeerWaiters(session.peerId, session.conversationId, receipt)
        res.writeHead(204, { 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      if (req.method === 'GET') {
        const auth = windowAuth(req, peer)
        if (!auth.granted) { res.writeHead(auth.status, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(auth.detail); return }
        const windowId = credential(target.searchParams.get(WINDOW_ID_PARAM))
        if (windowId !== undefined) {
          const session = windows.get(windowId)
          if (auth.windowId !== windowId || session === undefined || session.peerId !== auth.peerId) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('window-session-mismatch'); return
          }
          const immediate = takePending(session)
          if (immediate !== undefined) { send(res, 200, immediate); return }
          waitForReturn(res, session, undefined, auth.conversationId ?? conversationOf(target))
          return
        }
        if (auth.peerId === undefined) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('window-session-required'); return }
        const conversationId = conversationOf(target)
        const immediate = takeOwnedPending(auth.peerId, conversationId)
        if (immediate !== undefined) { send(res, 200, immediate); return }
        waitForReturn(res, undefined, auth.peerId, conversationId)
        return
      }
      send(res, 405, { error: '仅支持 GET 或 POST。' })
    },
  }))

  return () => {
    for (const stop of stops) void stop()
    for (const session of windows.values()) closeWindowSession(session)
    windows.clear()
    tokens.clear()
    windowOpenAttempts.clear()
    for (const key of [...peerReturnWaiters.keys()]) {
      const [peerId, conversationId] = JSON.parse(key) as [string, string]
      wakePeerWaiters(peerId, conversationId, undefined)
    }
  }
}
