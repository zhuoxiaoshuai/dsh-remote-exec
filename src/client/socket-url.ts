/** 页面地址不是 Host。基址不是 http(s) 时停止连接，而不是去连 dsh-app。 */
export class HostAddressError extends Error {
  constructor() {
    super('DSH Host 地址不可用')
    this.name = 'HostAddressError'
  }
}

function configuredBase(): string | undefined {
  const configured = (globalThis as { __DSH_TRANSPORT__?: { streamBaseUrl?: string } }).__DSH_TRANSPORT__?.streamBaseUrl
  return typeof configured === 'string' && configured.length > 0 ? configured : undefined
}

/** 官方通道同一规则：streamBaseUrl，否则文档基址。不读 location.host。 */
function hostBase(): string {
  const configured = configuredBase()
  if (configured) return configured
  const base = globalThis.document?.baseURI
  if (typeof base === 'string' && base.length > 0) return base
  throw new HostAddressError()
}

function httpOrigin(raw: string): string {
  let url: URL
  try { url = new URL(raw) } catch { throw new HostAddressError() }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HostAddressError()
  return url.origin
}

/**
 * 插件目录 / 唤醒 / PTY 共用的 WebSocket 地址。
 * 基址来自 `__DSH_TRANSPORT__.streamBaseUrl`，没有时用 `document.baseURI`。
 */
export function pluginSocketUrl(conversationId?: string, base = hostBase()): string {
  const origin = httpOrigin(base)
  const url = new URL('/plugins/remote-exec', origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.search = `conversationId=${encodeURIComponent(conversationId || '')}`
  return url.href
}
