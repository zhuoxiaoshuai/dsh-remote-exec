/**
 * 独立窗口页：宿主在 `/plugins/remote-exec/window` 伺服这份入口。
 *
 * 终端与文件传输走同源 WebSocket；一次性 token 只在入口页兑换，随后请求
 * 携带 windowId 会话，不写 cookie。兼容层必须先于业务模块求值，因此业务
 * 依赖全部在 `installWindowCompat()` 之后动态加载。
 */
import { installWindowCompat } from './compat.ts'

installWindowCompat()

const BASE = '/plugins/remote-exec'
const locationUrl = new URL(globalThis.location.href)
const windowId = locationUrl.searchParams.get('windowId') || ''
const conversationId = locationUrl.searchParams.get('conversationId') || 'workspace'

// token 已在 HTML 请求中消费；地址栏只保留不可再兑换的会话标识。
if (locationUrl.searchParams.has('rex_win')) {
  locationUrl.searchParams.delete('rex_win')
  const query = locationUrl.searchParams.toString()
  globalThis.history.replaceState(globalThis.history.state, '', `${locationUrl.pathname}${query ? `?${query}` : ''}${locationUrl.hash}`)
}

/** 启动期异常可视化：白屏没有任何线索，这里直接把原因写到页面上。 */
function showFatal(message: string): void {
  const host = document.getElementById('app')
  if (!host) return
  host.innerHTML = ''
  const box = document.createElement('div')
  box.style.cssText = 'padding:16px;font:13px/1.6 ui-sans-serif,system-ui,sans-serif;color:#ffb4a9;white-space:pre-wrap'
  box.textContent = `终端窗口加载失败：${message}\n\n请升级浏览器后重试，或回到 DSH 侧边栏使用。`
  host.append(box)
}
/** ResizeObserver 的循环告警是浏览器良性事件，显示成整页失败会误伤正常窗口。 */
function isBenign(message: string): boolean {
  return message.includes('ResizeObserver loop')
}
window.addEventListener('error', event => {
  const message = event.message || '脚本执行错误'
  if (isBenign(message)) return
  showFatal(message)
})
window.addEventListener('unhandledrejection', event => {
  const message = String(event.reason ?? '未处理的异步错误')
  if (isBenign(message)) return
  showFatal(message)
})

/** 文件面板直接使用 pluginSocketUrl，故在窗口页内统一给同源插件 WS 补会话参数。 */
function installWindowSocketAuth(id: string): void {
  const NativeWebSocket = globalThis.WebSocket
  const protocol = globalThis.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const authenticatedUrl = (input: string | URL): string => {
    const url = new URL(String(input), globalThis.location.href)
    if (url.host === globalThis.location.host && url.protocol === protocol
      && (url.pathname === BASE || url.pathname === `${BASE}/files`)) url.searchParams.set('windowId', id)
    return url.href
  }
  globalThis.WebSocket = new Proxy(NativeWebSocket, {
    construct(target, args, newTarget) {
      const next = [...args]
      next[0] = authenticatedUrl(next[0])
      return Reflect.construct(target, next, newTarget)
    },
  }) as typeof WebSocket
}

async function returnWindowToDsh(): Promise<void> {
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('dsh-remote-exec:window-return')
    channel.postMessage('return')
    channel.close()
  }
  const query = new URLSearchParams({ windowId, conversationId })
  const response = await fetch(`${BASE}/window-return?${query}`, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
  })
  if (!response.ok) throw new Error(`无法收回终端窗口（${response.status}）。`)
  window.close()
}

async function boot(): Promise<void> {
  // 静态 import 会在本模块求值时先求值依赖；动态加载确保 Chrome80 兼容层已安装。
  const [react, dom, body, control, streams, socket, overlay, windowReturn] = await Promise.all([
    import('react'),
    import('react-dom/client'),
    import('../client/index.ts'),
    import('../client/conversation-control.ts'),
    import('../client/terminal-stream.ts'),
    import('../client/socket-url.ts'),
    import('#overlay/client'),
    import('./return.ts'),
  ])
  const { createElement: h, useEffect, useState } = react
  const { createRoot } = dom
  const { RemoteExecBody } = body
  const { ConversationControl } = control
  const { TerminalStreamPool } = streams
  const { pluginSocketUrl } = socket
  const { clientOverlay } = overlay
  const { announceWindowReady } = windowReturn

  const streamPool = new TerminalStreamPool(pluginSocketUrl)
  const channel = new ConversationControl(
    () => {
      const url = new URL(pluginSocketUrl())
      url.searchParams.set('controlVersion', '2')
      return new WebSocket(url.href)
    },
    // 窗口页没有侧栏页签可开：AI 唤醒只更新终端列表，不切换宿主视图。
    () => {},
    ids => streamPool.retain('window', ids),
    // registry 必须带 overlay 的 provider 方法：传空数组会让 finos-log 等请求在发送前就被拒。
    clientOverlay?.controlOperations,
  )

  announceWindowReady()

  // 窗口页空列表排查：把连接状态与服务数量打出来（侧边栏有连接而窗口页为 0 时，看这一行就能分辨是连不上还是真没数据）。
  channel.subscribe(() => {
    const snapshot = channel.getSnapshot()
    console.warn('[exec-window] state', {
      conversationId,
      hostLink: snapshot.hostLink,
      failure: snapshot.failure,
      services: snapshot.services?.length ?? 0,
    })
  })

  function WindowPage(): ReturnType<typeof h> {
    // 系统浏览器通常拒绝脚本关闭标签页；关不掉时保留一条提示，由用户手动关闭。
    const [notice, setNotice] = useState('')

    useEffect(() => {
      const release = channel.retain()
      return () => {
        release()
        streamPool.retain('window', [])
      }
    }, [])

    const returnToDsh = (): void => {
      if (notice) return
      void returnWindowToDsh()
        .then(() => setNotice('已收回 DSH，可以关闭此标签页。'))
        .catch((error: unknown) => setNotice(error instanceof Error ? error.message : '无法收回 DSH。'))
    }

    return h('div', { style: { height: '100%', minHeight: 0 } },
      h(RemoteExecBody, {
        visible: true,
        viewportKey: 'window',
        conversationId,
        onDialogChange: () => {},
        streamPool,
        channel,
        windowMode: true,
        onReturnDsh: returnToDsh,
      }),
      notice ? h('div', {
        style: {
          position: 'fixed', right: 12, bottom: 12, zIndex: 1000, padding: '6px 12px',
          borderRadius: 6, background: '#222b36', color: '#d7dee8', fontSize: 12,
          border: '1px solid #414954', boxShadow: '0 4px 12px rgba(0,0,0,.35)',
        },
      }, notice) : null)
  }

  const bootAt = performance.now()
  createRoot(document.getElementById('app')!).render(h(WindowPage))
  // 打开耗时基线：HTML 到达 → bundle 执行 → 首帧。
  requestAnimationFrame(() => {
    console.info('[exec-window] first-frame', Math.round(performance.now() - bootAt), 'ms')
  })
}

if (!windowId) showFatal('缺少窗口会话，请回到工作台重新打开。')
else {
  installWindowSocketAuth(windowId)
  void boot().catch(error => showFatal(error instanceof Error ? error.message : String(error)))
}
