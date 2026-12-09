/**
 * 远程终端的独立窗口出口。
 *
 * - 浏览器版 DSH：同源 `window.open` 直接新页签，带 DSH 会话 cookie；
 * - DSH Desktop：内嵌 webview 拦截 `window.open`，改走宿主路由
 *   `/plugins/remote-exec/window-open`，由宿主签发一次性授权并拉起系统浏览器。
 */
export const REMOTE_WINDOW_PATH = '/plugins/remote-exec/window'

/** 窗口页地址：带上会话归属，窗口页与侧边栏共享同一份终端列表。 */
function windowUrl(conversationId: string): string {
  return `${REMOTE_WINDOW_PATH}?conversationId=${encodeURIComponent(conversationId)}`
}

const READY_CHANNEL = 'dsh-remote-exec:window'

/** 运行在 DSH Desktop 的内置应用页面（`dsh-app://app/`）。 */
function isDesktopShell(): boolean {
  return typeof location !== 'undefined' && location.protocol === 'dsh-app:'
}

/** Desktop：先让宿主签发绝对地址，再由 Electron 主进程 `shell.openExternal` 唤起。 */
async function requestWindowUrl(conversationId: string): Promise<string | undefined> {
  try {
    const response = await fetch(`/plugins/remote-exec/window-open?urlOnly=1&conversationId=${encodeURIComponent(conversationId)}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
    })
    if (!response.ok) return undefined
    const body = await response.json() as { url?: unknown }
    return typeof body.url === 'string' ? body.url : undefined
  } catch {
    return undefined
  }
}

export async function openWorkbenchWindow(conversationId: string): Promise<void> {
  if (isDesktopShell()) {
    const absolute = await requestWindowUrl(conversationId)
    if (absolute !== undefined) {
      // 主进程对 http(s) 调用 shell.openExternal 后一律 deny，渲染层拿不到返回值，
      // 因此这里不再判断 window.open 的返回，也不重复走 spawn。
      window.open(absolute, '_blank')
      return
    }
  } else if (window.open(windowUrl(conversationId), '_blank') && await waitForReady(3000)) {
    return
  }
  const response = await fetch(`/plugins/remote-exec/window-open?conversationId=${encodeURIComponent(conversationId)}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
  const body = await response.json().catch(() => undefined) as { url?: string; error?: string } | undefined
  if (!response.ok || typeof body?.url !== 'string') throw new Error(body?.error || `无法打开终端窗口（${response.status}）。`)
}

/** 窗口页自身广播「已加载」，供侧边栏页确认。 */
export function announceWindowReady(): void {
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(READY_CHANNEL)
  channel.postMessage('ready')
  channel.close()
}

function waitForReady(timeoutMs: number): Promise<boolean> {
  if (typeof BroadcastChannel === 'undefined') return Promise.resolve(true)
  return new Promise(resolve => {
    const channel = new BroadcastChannel(READY_CHANNEL)
    const timer = setTimeout(() => { channel.close(); resolve(false) }, timeoutMs)
    channel.onmessage = event => {
      if (event.data !== 'ready') return
      clearTimeout(timer)
      channel.close()
      resolve(true)
    }
  })
}
