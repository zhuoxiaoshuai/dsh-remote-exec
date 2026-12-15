/** 页面地址不是 Host。基址不是 http(s) 时停止连接，而不是去连 dsh-app。 */
export class HostAddressError extends Error {
  constructor() {
    super('DSH Host 地址不可用')
    this.name = 'HostAddressError'
  }
}

/**
 * 宿主（Desktop）注入到页面的传输面，官方通道读的就是这一份：
 * `streamBaseUrl` 是宿主地址，`createWebSocket` 存在时由宿主负责给握手补凭据
 * （Desktop 的 `webRequest.onBeforeSendHeaders` 只认自家 host 与 `dsh-app://app` 来源）。
 */
interface TransportLike {
  streamBaseUrl?: string
  createWebSocket?: (url: string) => WebSocket
}

function transport(): TransportLike | undefined {
  const value = (globalThis as { __DSH_TRANSPORT__?: TransportLike }).__DSH_TRANSPORT__
  return typeof value === 'object' && value !== null ? value : undefined
}

function configuredBase(): string | undefined {
  const configured = transport()?.streamBaseUrl
  return typeof configured === 'string' && configured.length > 0 ? configured : undefined
}

/** 基址来源：宿主注入的地址，或文档基址。 */
export type HostBaseSource = 'transport' | 'document'

export interface HostBase {
  base: string
  source: HostBaseSource
}

/** 官方通道同一规则：streamBaseUrl，否则文档基址。不读 location.host。 */
export function hostBaseInfo(): HostBase {
  const configured = configuredBase()
  if (configured !== undefined) return { base: configured, source: 'transport' }
  const base = globalThis.document?.baseURI
  if (typeof base === 'string' && base.length > 0) return { base, source: 'document' }
  throw new HostAddressError()
}

function hostBase(): string {
  return hostBaseInfo().base
}

function httpOrigin(raw: string): string {
  let url: URL
  try { url = new URL(raw) } catch { throw new HostAddressError() }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HostAddressError()
  return url.origin
}

/** 宿主地址的 origin；拿不到时返回 undefined，供漂移检测使用而不抛。 */
export function hostOrigin(): string | undefined {
  try { return httpOrigin(hostBase()) } catch { return undefined }
}

/**
 * 插件目录 / 唤醒 / PTY 共用的 WebSocket 地址。
 * 基址来自 `__DSH_TRANSPORT__.streamBaseUrl`，没有时用 `document.baseURI`。
 */
export function pluginSocketUrl(conversationId?: string, base = hostBase()): string {
  const origin = httpOrigin(base)
  const url = new URL('/plugins/remote-exec', origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'

  return url.href
}

/**
 * 打开插件 WebSocket。
 * 宿主的 `createWebSocket` 优先：Desktop 用它把握手改写成自家 origin + 认证 cookie，
 * 绕开它直连宿主只会被 `connection.admit` 的 Host/Origin 围栏拒掉。
 */
export function openPluginSocket(url: string): WebSocket {
  const carrier = transport()
  const factory = carrier?.createWebSocket
  if (typeof factory === 'function') return factory.call(carrier, url)
  return new WebSocket(url)
}

/**
 * 排障用一行：页面来源 → 当前宿主基址。
 * 「与 DSH 宿主的连接已失败」旁边展示它，端口/来源不匹配一眼可见。
 */
export function hostDiagnostics(): string {
  const page = (globalThis as { location?: { origin?: string } }).location?.origin
  const from = typeof page === 'string' && page.length > 0 ? page : (globalThis.document?.baseURI ?? '未知页面')
  const origin = hostOrigin()
  return origin === undefined ? `页面 ${from} → 宿主地址不可用` : `页面 ${from} → 宿主 ${origin}`
}
