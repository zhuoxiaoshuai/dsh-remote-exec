import { ConnectionRepair } from './connection-repair.ts'
import { createBackoff } from './reconnect.ts'
import type { RosterService } from '../protocol.ts'
import { BatchPanel } from './batch-panel.ts'
import type { BatchSnapshot } from '../terminal-batch.ts'
import type { CommandRiskNotice } from '../service.ts'
/** One terminal page, hosted by the native right sidebar. */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { startTerminalWake } from './terminal-wake.ts'
import { getUiSession, resolveCurrentConversationId } from './current-resolver.ts'
import { PanelController } from './panel-controller.ts'
import { TerminalStreamPool } from './terminal-stream.ts'
import { OverlayPortal, type PanelBodyProps } from './native-panel.ts'
import { ShellSurface } from './shell-surface.ts'
import { SshSessionPicker } from './session-picker.ts'
import { DockerSessionPicker } from './docker-picker.ts'
import { clientOverlay } from '#overlay/client'
import type { OverlayPanelApi, OverlayPanelProps } from '../overlay-api.ts'
import { ClientRequests, type ClientReply } from './client-requests.ts'
import { connectionText, canClone } from './connection-text.ts'
import { ChromeStyle, CloseTerminalDialog, nextActive, nextVisibleTerminal, terminalSwitchDelta, TerminalPaneChrome, TerminalEmptyState } from './terminal-chrome.ts'
import type { TabStatus } from './terminal-chrome.ts'
import type { ControlSnapshot } from '../terminal-control.ts'
import { TerminalDrawer, TerminalMore, NewTerminalMenu } from './terminal-drawer.ts'
import { button, colors, type FormResult } from './ui.ts'
import { TerminalErrorBoundary } from './error-boundary.ts'
import { safeAgentTraces, safeBatch, safeCommandRisk, safeRoster } from './protocol-guard.ts'
import { HostAddressError, pluginSocketUrl } from './socket-url.ts'
import { isHostDark, subscribeHostTheme, themeVars } from './theme.ts'
import { ShellTab } from './terminal-pane.ts'
import { GuideIcon } from './user-guide.ts'

export const name = 'remote-exec'
export const inject = ['slots', 'sessions', 'sidebarRightTabs', 'sidebarRight']

type SlotsLike = {
  inject(name: string, effect: () => (() => void)): () => void
  register(options: Record<string, unknown>, component: (props: Record<string, unknown>) => React.ReactElement | null): () => void
}

/** 宿主 dispatch 的 tab body standardProps（0.1.5-rc.2 keyed seat 实测形态，dsh-visualization 同款） */
type TabBodyProps = {
  sessionId: string
  useTabInfo: () => { tab: { id: string; title: string; signal: AbortSignal } }
}

type ServiceInfo = RosterService

const MIN_FONT = 10
const MAX_FONT = 24
const HOST_RETRY = '与 DSH 的连接已断开，正在恢复'
const HOST_UNAVAILABLE = 'DSH Host 地址不可用'
type HostLink = 'connecting' | 'up' | 'retrying' | 'unavailable'

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 右侧栏页签注册面（0.9.0 / 0.1.5-rc.2 实测形态，dsh-visualization 同款） */
type TabsLike = {
  register(definition: {
    id: string; kind: string; title: () => string
    guide?: Array<{ order: number; title: () => string; description: () => string; icon: (props: { size?: number; className?: string }) => React.ReactElement }>
  }): () => void
}
/** 右侧栏导航面（编程打开/聚焦 tab；右栏未挂载时 openTab 抛错，调用方须兜底） */
type NavigateLike = { openTab(kind: string, options?: Record<string, unknown>): void }

/** uiSession 缺失时使用的稳定空快照，避免 useSyncExternalStore 无限重渲染。 */
const EMPTY_UI_SNAPSHOT: { key?: undefined } = {}

export function apply(ctx: unknown): void {
  const context = ctx as { sessions: {list: {subscribe(fn: () => void): () => void; getSnapshot(): {current?: string; ids?: string[]; byId?: Record<string, unknown>}}}; slots: SlotsLike; sidebarRightTabs: TabsLike; sidebarRight?: NavigateLike; effect(body: () => (() => void), label: string): unknown }
  context.effect(() => {
    const controller = new PanelController()
    // 图标造型：深色圆角方块 + 白色 >_；active 时宿主主题蓝底、深色箭头（chip 共用）
    const panelGlyph = (props: { size?: number; active?: boolean }) => h('svg', { width: props.size ?? 17, height: props.size ?? 17, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false, style: { flexShrink: 0, display: 'block' } },
      h('rect', { x: 0.5, y: 0.5, width: 15, height: 15, rx: 4.2, fill: props.active ? '#68aafa' : '#141416', stroke: props.active ? '#68aafa' : 'rgba(255,255,255,0.16)', strokeWidth: 1 }),
      h('polyline', { points: '5.1,5.4 7.7,8 5.1,10.6', fill: 'none', stroke: props.active ? '#0b1729' : '#fff', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      h('line', { x1: 9.2, y1: 10.6, x2: 11.7, y2: 10.6, stroke: props.active ? '#0b1729' : '#fff', strokeWidth: 1.5, strokeLinecap: 'round' }))
    /** 原生开始页 guide 卡片图标（currentColor 跟随主题，函数组件形式宿主才会渲染） */
    const nativeGlyph = (props: { size?: number; className?: string }) => h('svg', { width: props.size ?? 16, height: props.size ?? 16, viewBox: '0 0 16 16', fill: 'none', className: props.className },
      h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2.4, stroke: 'currentColor', strokeWidth: 1.2 }),
      h('polyline', { points: '4.6,6.2 6.9,8 4.6,9.8', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      h('line', { x1: 8.4, y1: 9.8, x2: 11.2, y2: 9.8, stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }))
    // 视口容器：mainBody 为 vault 保活锚；右侧栏 pane 的 body 由键控 seat 懒创建
    const surface = new ShellSurface(controller, document.createElement('div'), document.createElement('div'))
    // 终端数据流池：每条 (conversation, service) 只一条底层连接，多个视口共享。
    const streamPool = new TerminalStreamPool(pluginSocketUrl)
    const feed = context.sessions.list
    // 新版宿主的当前会话 binding source；旧版无 uiSession 时为 undefined
    const uiCurrent = getUiSession(ctx)?.adapter.current
    const targets = new Map<string, PanelBodyProps['target']>()
    const disposes: (() => void)[] = []
    function ConversationBody(props: PanelBodyProps): React.ReactElement {
      const snapshot = useSyncExternalStore(fn => feed.subscribe(fn), () => feed.getSnapshot())
      const uiSnapshot = useSyncExternalStore(
        fn => uiCurrent?.subscribe(fn) ?? (() => () => {}),
        () => uiCurrent?.getSnapshot() ?? EMPTY_UI_SNAPSHOT)
      const seen = useRef(new Set<string>())
      if (snapshot.byId) for (const id of seen.current) if (!(id in snapshot.byId)) { seen.current.delete(id); targets.delete(id) }
      // 三级回退：旧版 current → 新版 uiSession.key → 组件 prop，均经 byId 校验
      const activeId = resolveCurrentConversationId({ sessionList: snapshot, uiCurrent: uiSnapshot, propSessionId: props.sessionId })
      if (activeId) seen.current.add(activeId)
      return h(React.Fragment, {}, !activeId ? h('div', {style:{padding:16,color:'#91a2ba'}}, '请先选择或开始一个 DSH 对话') : null, ...[...seen.current].map(id => h('div', {key:id, hidden:id !== activeId, style:{height:'100%'}},
        h(RemoteExecBody, {...props, conversationId:id, target: targets.get(id), visible:props.visible && id === activeId, streamPool,
          onDialogChange: open => { const latestId = resolveCurrentConversationId({ sessionList: feed.getSnapshot(), uiCurrent: uiCurrent?.getSnapshot(), propSessionId: props.sessionId }); if (latestId === id) props.onDialogChange(open) } }))))
    }
    // 原生右侧栏 tab body：每个 tab 实例（tabId 唯一）获得专属 body 容器，右栏分栏后
    // 多个「远程终端」并排互不争抢；卸载（切走）时 body 回 vault，React 树与 xterm 保活；
    // tab 关闭（signal abort）时丢弃对应 body，避免 vault 无限累积。
    const NativeSidebarBody = (props: TabBodyProps): React.ReactElement => {
      // useTabInfo is a host Hook. It must be called exactly once, from this
      // React component's render, rather than by the slot registration callback.
      const { tab } = props.useTabInfo()
      const tabKey = tab.id
      const ref = useRef<HTMLDivElement | null>(null)
      // 将宿主下发的会话 id 同步给视口，供 OverlayPortal 的会话解析兜底
      useEffect(() => {
        surface.setSeatSession(tabKey, props.sessionId)
      }, [tabKey, props.sessionId])
      useLayoutEffect(() => {
        const node = ref.current
        return node ? surface.seat(node, true, tabKey) : undefined
      }, [tabKey])
      useEffect(() => {
        const signal = tab.signal
        const onAbort = (): void => surface.discard(tabKey)
        signal.addEventListener('abort', onAbort)
        return () => signal.removeEventListener('abort', onAbort)
      }, [tabKey, tab.signal])
      return h('div', { style: { height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' } },
        h('div', { ref, 'data-remote-shell-seat': '', style: { flex: 1, width: '100%', minHeight: 0, minWidth: 0, position: 'relative' } }))
    }
    // shell.overlay 仅作为常驻 portal 宿主（无可见布局）：视图切走时 body 移入隐藏保管处，终端 React 树不卸载
    const disposePanel = context.slots.inject('shell.overlay', () => context.slots.register({
      name: 'shell.overlay', id: 'remote-exec-panel', order: 50,
    }, () => h(OverlayPortal, { controller, surface, Body: ConversationBody })))
    // 编程打开右侧栏「远程终端」tab：右栏收起（seat 未挂载）时宿主抛错，静默兜底
    const openNativeTab = (): void => {
      try { context.sidebarRight?.openTab('remote-exec', { revealIfOpened: true }) } catch { /* 右栏未挂载，用户可从右栏 + 菜单或开始页卡片打开 */ }
    }
    const entryChip = () => h('button', {
      type: 'button', title: '远程终端', 'aria-label': '打开远程终端',
      onClick: () => { controller.open(); openNativeTab() },
      style: { boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 10px', border: 0, borderRadius: 8, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 14, fontWeight: 500, lineHeight: '20px', cursor: 'pointer', flexShrink: 0 },
    }, panelGlyph({}), h('span', {}, '终端'))
    disposes.push(context.slots.inject('conversation.input.left', () => context.slots.register({
      name: 'conversation.input.left', id: 'remote-exec-entry', order: 90,
    }, entryChip)))
    // 原生右侧栏「远程终端」页签：tab 类型注册（含开始页 guide 卡片）+ keyed seat body 渲染器
    const disposeTabs = context.sidebarRightTabs.register({
      id: 'remote-exec', kind: 'remote-exec', title: () => '远程终端',
      guide: [{ order: 90, title: () => '远程终端', description: () => 'SSH 与 Docker 远程终端', icon: nativeGlyph }],
    })
    disposes.push(context.slots.inject('sidebar.right.pane.tab', () => context.slots.register(
      { name: 'sidebar.right.pane.tab', key: 'remote-exec' },
      // 宿主按 keyed seat standardProps（sessionId/useTabInfo）dispatch，收窄为此处断言
      // 槽回调由宿主在 React 渲染边界外求值；必须返回组件元素，不能直接调用
      // NativeSidebarBody，否则其中的 Hook（以及 useTabInfo 内部 Hook）会触发 React 321。
      props => h(NativeSidebarBody, props as TabBodyProps))))
    let stopWake = () => {}, current: string | undefined
    // 按会话启动/停止终端唤醒监听（远程存在活跃 shell 时自动接管）
    const checkWake = (next: string | undefined): void => {
      if (next === current) return
      current = next; stopWake(); controller.setDialogOpen(false)
      stopWake = next ? startTerminalWake(() => new WebSocket(pluginSocketUrl(next)), id => { targets.set(next, {serviceId:id, revision:Date.now()}); controller.open(id); openNativeTab() }) : () => {}
    }
    // 当前会话变化时重新解析并启动/停止唤醒监听
    const onFocusChanged = (): void => {
      checkWake(resolveCurrentConversationId({
        sessionList: feed.getSnapshot(),
        uiCurrent: uiCurrent?.getSnapshot(),
      }))
    }
    const stopFeed = feed.subscribe(onFocusChanged)
    const stopUiWatch = uiCurrent?.subscribe(onFocusChanged) ?? (() => {})
    onFocusChanged()
    return () => {
      stopFeed()
      stopUiWatch()
      stopWake()
      // Unmount portals before removing their DOM targets.
      disposePanel()
      disposeTabs()
      controller.dispose()
      for (const dispose of disposes) dispose()
      surface.dispose()
      streamPool.disposeAll()
    }
  }, 'remote-exec: terminal surface')
}

/** The body stays mounted while hidden; host sessions outlive browser views. */
function useHostThemeVars(): React.CSSProperties {
  const [hostDark, setHostDark] = useState(() => isHostDark())
  useEffect(() => subscribeHostTheme(() => setHostDark(isHostDark())), [])
  return themeVars(hostDark)
}

function RemoteExecBody({ visible, conversationId, target, onDialogChange, onOpenGuide, streamPool }: PanelBodyProps & { streamPool: TerminalStreamPool }): React.ReactElement {
  const theme = useHostThemeVars()
  const [batchOpen, setBatchOpen] = useState(false)
  const [batch, setBatch] = useState<BatchSnapshot>()
  const [fontSize, setFontSize] = useState(12)
  const [services, setServices] = useState<ServiceInfo[]>([])
  const [activeId, setActiveId] = useState<string | undefined>(target?.serviceId)
  const [terminalInput, setTerminalInput] = useState(true)
  const [hostLink, setHostLink] = useState<HostLink>('connecting')
  const connected = hostLink === 'up'
  const sawHost = useRef(false)
  const [commandRisks, setCommandRisks] = useState<Record<string, CommandRiskNotice>>({})
  const [agentTraces, setAgentTraces] = useState<Record<string, { runId: string; purpose: string; command: string; status: string; time: string; exitCode?: number | null; summary?: string }[]>>({})
  const [statuses, setStatuses] = useState<Record<string, TabStatus>>({})

  const directory = useRef<WebSocket>()
  const streamPoolRef = useRef(streamPool)
  streamPoolRef.current = streamPool
  const formEpoch = useRef(0)
  const formPending = useRef(false)
  const [dialog, setDialog] = useState(false)
  const [dialogType, setDialogType] = useState<'ssh' | 'docker'>('ssh')
  const [formResult, setFormResult] = useState<FormResult>({ kind: 'idle' })
  const [overlayAvailable, setOverlayAvailable] = useState(false)
  const [overlayDialog, setOverlayDialog] = useState(false)
  const overlayApi = useRef<OverlayPanelApi>()
  const requests = useRef(new ClientRequests(clientOverlay))
  const query = (type: string, extra: Record<string, unknown> = {}, started?: (id: string) => void, progress?: (reply: ClientReply) => void): Promise<ClientReply> => {
    const ws = directory.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ error: '与 DSH 的连接已断开，正在恢复' })
    try { return requests.current.request(text => ws.send(text), type, extra, {started, progress}) }
    catch (error) { return Promise.resolve({ error: error instanceof Error ? error.message : '请求发送失败，请重试' }) }
  }
  const [controls, setControls] = useState<Record<string, ControlSnapshot>>({})
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const rosterRef = useRef<ServiceInfo[]>([])
  const actions = useRef(new Map<string, symbol>())
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [connectionErrors, setConnectionErrors] = useState<Record<string, string>>({})
  const [messages, setMessages] = useState<Record<string, string>>({})
  const [refreshes, setRefreshes] = useState<Record<string, number>>({})
  const [closing, setClosing] = useState<ServiceInfo[]>()
  const [repair, setRepair] = useState<ServiceInfo>()
  const [drawer, setDrawer] = useState(false)
  const [more, setMore] = useState(false)
  const [newMenu, setNewMenu] = useState(false)
  const closeOverlays = () => { setDrawer(false); setMore(false); setNewMenu(false) }
  const [splitId, setSplitId] = useState<string>()
  const [splitRatio, setSplitRatio] = useState(50)
  const lastSwitch = useRef(0)
  const panesRef = useRef<HTMLDivElement>(null)
  const [focusedId, setFocusedId] = useState<string>()
  const secondary = splitId !== activeId && services.some(row => row.id === splitId) ? splitId : undefined
  const splitRef = useRef(splitId); splitRef.current = splitId
  const modalOpen = useRef(dialog || overlayDialog || !!closing || !!repair); modalOpen.current = dialog || overlayDialog || !!closing || !!repair
  const queuedWake = useRef<string>()
  const wake = (id: string) => { if (modalOpen.current) { queuedWake.current = id; return }; setActiveId(id); setFocusedId(id) }
  useEffect(() => { if (!dialog && !overlayDialog && !closing && !repair && queuedWake.current) { const id = queuedWake.current; queuedWake.current = undefined; setActiveId(id); setFocusedId(id) } }, [dialog, overlayDialog, closing, repair])
  const targetId = focusedId === secondary && secondary ? secondary : activeId
  useEffect(() => { if (target) wake(target.serviceId) }, [target])
  useEffect(() => { if (visible) onDialogChange(dialog || overlayDialog || !!closing || !!repair) }, [dialog, overlayDialog, closing, repair, visible, onDialogChange])
  useEffect(() => {
    const report = () => {
      const ws = directory.current
      if (ws?.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ type: 'active-terminal', serviceId: visible !== false && document.visibilityState === 'visible' ? targetId : undefined })) }
        catch { ws.close() }
      }
    }
    report()
    window.addEventListener('focus', report)
    document.addEventListener('visibilitychange', report)
    return () => { window.removeEventListener('focus', report); document.removeEventListener('visibilitychange', report) }
  }, [targetId, connected, visible])

  const sendAction = async (type: string, serviceId: string, extra: Record<string, unknown> = {}) => {
    const ids = Array.isArray(extra.serviceIds) ? (extra.serviceIds as string[]) : [serviceId]
    const key = ids.length > 1 ? `${type}:${ids.join('\0')}` : `${serviceId}:${type === 'hand-back' ? 'takeover' : type}`
    if (actions.current.has(key)) return
    const ws = directory.current
    if (!ws || ws.readyState !== WebSocket.OPEN) { setErrors(current => ({...current, [serviceId]:'连接已断开，请稍后重试'})); return }
    const operation = Symbol()
    actions.current.set(key, operation)
    setPending(current => ({...current, [key]:true}))
    setErrors(current => ({...current, [serviceId]:''}))
    setMessages(current => ({...current, [serviceId]:''}))
    const reply = await requests.current.request(text => ws.send(text), type, {serviceId, ...extra}, {
      scope:'terminal', timeout: type === 'close-service' && ids.length > 1 ? Math.min(120000, 10000 + ids.length * 2000) : (type === 'reconnect' || type === 'clone-service') ? (clientOverlay?.cloneTimeout?.(services.find(row => row.id === serviceId)?.type) ?? 30000) : 30000,
    })
    if (actions.current.get(key) !== operation) return
    actions.current.delete(key)
    setPending(current => ({...current, [key]:false}))
    setErrors(current => ({...current, [serviceId]:reply.error || ''}))
    if (reply.type === 'closed') setClosing(undefined)
    if (reply.type === 'reconnected') {
      setMessages(current => ({...current, [serviceId]:reply.newSession ? '已建立新 Shell，原工作目录和运行状态不再保留' : ''}))
      setRefreshes(current => ({...current, [serviceId]:(current[serviceId] || 0) + 1}))
    }
    if (reply.type === 'created' && reply.service) {
      const row = reply.service
      setServices(current => current.some(item => item.id === row.id) ? current : [...current, row])
      setActiveId(row.id); setFocusedId(row.id)
      setMessages(current => ({...current, [row.id]: '已创建新的独立 Shell，原终端的工作目录和运行状态不共享'}))
    }
  }
  const clearRequest = () => { formEpoch.current++; formPending.current = false; requests.current.clear('页面已关闭', 'form') }
  const closeDialog = () => { clearRequest(); setBusy(false); setDialog(false); setNotice(''); setFormResult({kind:'idle'}) }
  /** Clipboard write stays in the click handler: an async round-trip loses the activation. */
  const copyConnection = (service: ServiceInfo) => {
    const text = connectionText(service)
    if (!navigator.clipboard) { setErrors(current => ({...current, [service.id]: '当前环境不支持复制，请改用终端标题查看目标信息'})); return }
    navigator.clipboard.writeText(text).then(
      () => setMessages(current => ({...current, [service.id]: '已复制连接信息'})),
      () => setErrors(current => ({...current, [service.id]: '复制失败，请重试'})))
  }
  const sendControl = async (type: string, extra: Record<string, unknown> = {}) => {
    if (formPending.current) return
    const ws = directory.current
    if (!ws || ws.readyState !== WebSocket.OPEN) { setFormResult({kind:'error',message:'与 DSH 的连接已断开，正在恢复'}); return }
    const epoch = ++formEpoch.current
    formPending.current = true
    setBusy(true); setNotice(''); setFormResult({kind:'idle'})
    const reply = await requests.current.request(text => ws.send(text), type, extra, {
      scope:'form', timeout:30000, secret:typeof extra.password === 'string' ? extra.password : undefined,
    })
    if (epoch !== formEpoch.current) return
    formPending.current = false; setBusy(false)
    if (reply.error) { setNotice(reply.error); setFormResult({kind:'error',message:reply.error}); return }
    if (reply.type === 'ssh-test-result') setFormResult({kind:'success'})
    if (reply.type === 'created' && reply.service) {
      if (reply.warning) setNotice(reply.warning)
      const row = reply.service
      setDialog(false); setServices(current => [...current.filter(service => service.id !== row.id), row])
      setActiveId(row.id); setFocusedId(row.id)
    }
  }
  const openSshDialog = () => {
    overlayApi.current?.close(); clearRequest(); closeOverlays()
    setDialog(true); setDialogType('ssh'); setNotice(''); setFormResult({ kind: 'idle' })
  }
  const openDockerDialog = () => {
    overlayApi.current?.close(); clearRequest(); closeOverlays()
    setDialog(true); setDialogType('docker'); setNotice(''); setFormResult({ kind: 'idle' })
  }
  const resumeService = (service: ServiceInfo) => {
    if (clientOverlay?.openOnRecovery?.(service.recovery)) overlayApi.current?.open()
    else if (service.recovery === 'password' || service.recovery === 'container' || clientOverlay?.handlesRepair?.(service)) setRepair(service)
    else sendAction('reconnect', service.id)
  }

  // Directory socket for the roster + input policy. An open-request selects
  // that service in this tab and does not take keyboard focus.
  useEffect(() => {
    let stopped = false
    let socket: WebSocket | undefined
    const connect = () => {
      if (stopped) return
      let url: string
      try { url = pluginSocketUrl(conversationId) } catch (error) {
        if (!(error instanceof HostAddressError)) throw error
        setHostLink('unavailable')
        const wasPending = formPending.current
        clearRequest()
        if (wasPending) setFormResult({ kind: 'error', message: HOST_UNAVAILABLE })
        setBusy(false)
        overlayApi.current?.onDisconnect(HOST_UNAVAILABLE)
        return
      }
      socket = new WebSocket(url)
      directory.current = socket
      socket.onopen = () => {
        backoff.reset()
        sawHost.current = true
        setHostLink('up')
        overlayApi.current?.onReconnect()
      }
      socket.onmessage = event => {
        if (stopped) return
        let message: any
        try { message = JSON.parse(String(event.data)) } catch { return }
        if (message.type === 'batch-update' || message.type === 'batch-result') {
          if (message.snapshot !== undefined) {
            const snapshot = safeBatch(message.snapshot)
            if (snapshot) setBatch(snapshot)
            else setNotice('收到无效的批量执行状态，已忽略该消息')
          } else if (message.type === 'batch-update') setNotice('收到无效的批量执行状态，已忽略该消息')
        }
        if (message.type === 'control' && message.control) setControls(current => ({...current, [message.serviceId]:message.control}))
        if (requests.current.receive(message)) return
        if (message.type === 'hello' || message.type === 'roster-update') {
          const roster = safeRoster(message.services)
          if (!roster) { setNotice('收到无效的终端列表，已保留当前界面'); return }
          setNotice(message.warning || '')
          overlayApi.current?.onHello(message)
          if (message.type === 'hello' && message.traces !== undefined) {
            const traces = safeAgentTraces(message.traces)
            if (traces) setAgentTraces(traces)
            else setNotice('AI 执行记录格式无效，已忽略')
          }
          const previous = rosterRef.current
          rosterRef.current = roster
          setServices(roster)
          // roster 同步：终端列表里消失的 service 立即关闭其共享流。
          streamPoolRef.current.retain(conversationId, roster.map(row => row.id))
          setConnectionErrors(Object.fromEntries(roster.filter(row => typeof row.error === 'string').map(row => [row.id, row.error!])))
          setCommandRisks(Object.fromEntries(roster.flatMap(row => { const risk = safeCommandRisk(row.commandRisk); return risk ? [[row.id, risk]] : [] })))
          setStatuses(Object.fromEntries(roster.filter(row => ['offline', 'connecting', 'online', 'error'].includes(row.status || '')).map(row => [row.id, row.status!])))
          setControls(Object.fromEntries(roster.filter(row => row.control && ['idle', 'human', 'agent'].includes(row.control.mode)).map(row => [row.id, row.control!])))
          if (typeof message.terminalInput === 'boolean') setTerminalInput(message.terminalInput)
          setActiveId(current => nextActive(previous, roster, roster.some(row => row.id === current) ? current : splitRef.current && roster.some(row => row.id === splitRef.current) ? splitRef.current : current ?? roster.find(row => (row as ServiceInfo & {active?:boolean}).active)?.id))
          setClosing(current => {
            if (!current?.length) return current
            const left = current.filter(row => roster.some(item => item.id === row.id))
            return left.length ? left : undefined
          })
        } else if (message.type === 'command-risk' && typeof message.serviceId === 'string') {
          const risk = safeCommandRisk(message.notice)
          if (risk) setCommandRisks(current => ({ ...current, [message.serviceId]: risk }))
          else setNotice('收到无效的命令风险状态，已忽略')
        } else if (message.type === 'agent-trace' && typeof message.serviceId === 'string' && Array.isArray(message.entries)) {
          const traces = safeAgentTraces({ [message.serviceId]: message.entries })
          if (traces) setAgentTraces(current => ({ ...current, [message.serviceId]: traces[message.serviceId] }))
          else setNotice('收到无效的 AI 执行记录，已忽略')
        } else if (message.type === 'status' && typeof message.serviceId === 'string' && ['offline', 'connecting', 'online', 'error'].includes(message.status)) {
          setStatuses(current => ({ ...current, [message.serviceId]: message.status }))
          setConnectionErrors(current => ({ ...current, [message.serviceId]: message.error || '' }))
        } else if (message.type === 'open-request' && typeof message.serviceId === 'string') {
          wake(message.serviceId)
        }
      }
      socket.onclose = () => {
        if (stopped) return
        const retrying = sawHost.current
        const message = retrying ? HOST_RETRY : ''
        actions.current.clear()
        requests.current.clear(message || '与 DSH 的连接尚未就绪')
        setPending({})
        setHostLink(retrying ? 'retrying' : 'connecting')
        directory.current = undefined
        const wasPending = formPending.current
        clearRequest()
        if (wasPending && message) setFormResult({ kind: 'error', message })
        setBusy(false)
        overlayApi.current?.onDisconnect(message)
        setNotice('')
        backoff.schedule()
      }
      socket.onerror = () => socket?.close()
    }
    const backoff = createBackoff(connect)
    connect()
    return () => {
      stopped = true
      requests.current.clear('页面已关闭')
      backoff.cancel()
      directory.current = undefined
      actions.current.clear()
      clearRequest()
      socket?.close()
    }
  }, [])

  const reportStatus = useCallback((serviceId: string, status: TabStatus) => {
    setStatuses(current => (current[serviceId] === status ? current : { ...current, [serviceId]: status }))
  }, [])

  const switchTerminal = useCallback((delta: number) => {
    if (dialog || closing || repair || batchOpen) return
    const now = Date.now()
    if (now - lastSwitch.current < 40) return
    lastSwitch.current = now
    const result = nextVisibleTerminal({ ids: services.map(row => row.id), current: targetId, active: activeId, secondary, delta })
    if (!result) return
    if (result.active) setActiveId(result.active)
    if (result.split) setSplitId(result.split)
    setFocusedId(result.focus)
  }, [dialog, closing, repair, batchOpen, services, targetId, activeId, secondary])
  const switchTerminalRef = useRef(switchTerminal)
  switchTerminalRef.current = switchTerminal
  const drawerRows = services.map(row => ({ ...row, namespace: clientOverlay?.namespace(row) ?? row.namespace, status: statuses[row.id], mode: controls[row.id]?.mode }))

  return h('div', { className: 'remote-shell-root', style: { ...css.host, ...theme, position: 'relative', containerType: 'inline-size', containerName: 'remote-shell', fontSize: 13 }, onKeyDownCapture: (event: React.KeyboardEvent) => {
    const delta = terminalSwitchDelta(event.nativeEvent)
    if (!delta) return
    event.preventDefault()
    event.stopPropagation()
    switchTerminal(delta)
  } },
    h(ChromeStyle),
    h('header', { className: 'remote-chrome remote-toolbar', style: css.header },
      h('button', { type: 'button', 'aria-expanded': drawer, 'aria-label': '切换终端列表', onClick: () => { setDrawer(v => !v); setMore(false); setNewMenu(false) }, title: services.find(row => row.id === targetId)?.name, style: { ...css.iconButton, width: 'auto', justifyContent: 'flex-start', flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 12 } },
        `终端列表 · ${services.length} ▾`),
      h('button', { type: 'button', 'aria-label': '新增终端', disabled: !connected || busy, 'aria-expanded': newMenu, onClick: () => { setNewMenu(v => !v); setMore(false); setDrawer(false) }, style: button }, '＋ 新建'),
      terminalInput ? h('button', { type: 'button', 'aria-label': '批量执行命令', title: '批量执行命令', style: button, disabled: !connected || !services.length, onClick: () => { setBatchOpen(true); closeOverlays() } }, '批量') : null,
      h('button', { type: 'button', 'aria-label': '使用说明', title: '使用说明', onClick: () => { closeOverlays(); onOpenGuide?.() }, style: css.iconButton }, h(GuideIcon, { size: 16 })),
      h('button', { type: 'button', 'aria-label': '更多终端操作', 'aria-expanded': more, onClick: () => { setMore(value => !value); setNewMenu(false); setDrawer(false) }, style: css.iconButton }, '⋯'),
    ),
    batchOpen ? h(BatchPanel, { services, connected, snapshot: batch, request: query, close: () => setBatchOpen(false) }) : null,
    newMenu ? h(NewTerminalMenu, { ssh: openSshDialog, docker: openDockerDialog, extra: overlayAvailable && clientOverlay ? { label: clientOverlay.menuLabel, run: () => overlayApi.current?.open() } : undefined, close: () => setNewMenu(false) }) : null,
    drawer ? h(TerminalDrawer, {
      rows: drawerRows, active: targetId, connected, busy,
      dismiss: () => setDrawer(false),
      select: id => { setActiveId(id); setFocusedId(id); setDrawer(false) },
      closeTerminals: ids => {
        const rows = ids.map(id => services.find(row => row.id === id)).filter((row): row is ServiceInfo => !!row)
        if (!rows.length) return
        setClosing(rows)
        setDrawer(false)
      },
      split: id => { setSplitId(id); setFocusedId(id); setDrawer(false) },
      create: () => { setDrawer(false); setNewMenu(true) },
    }) : null,
    more ? h(TerminalMore, {
      hasActive: !!targetId, split: !!secondary, fontSize,
      font: delta => setFontSize(size => clamp(size + delta, MIN_FONT, MAX_FONT)),
      toggleSplit: () => { setMore(false); if (secondary) setSplitId(undefined); else setDrawer(true) },
      onGuide: onOpenGuide,
      close: () => setMore(false),
    }) : null,
    repair && clientOverlay?.handlesRepair?.(repair) && clientOverlay.Repair
      ? h(clientOverlay.Repair as React.FC<{ row: ServiceInfo; connected: boolean; close(): void; request(type: string, values?: Record<string, unknown>): Promise<ClientReply> }>, { row: repair, connected, close: () => setRepair(undefined), request: async (type, values) => { const reply = await requests.current.request(text => { const ws = directory.current; if (ws?.readyState !== WebSocket.OPEN) throw new Error(); ws.send(text) }, type, values || {}, { scope: 'repair', timeout: type === 'reconnect' ? (clientOverlay?.cloneTimeout?.(repair.type) ?? 50000) : 50000 }); if (reply.type === 'reconnected') setMessages(current => ({ ...current, [repair.id]: ['已建立新 Shell，原工作目录和运行状态不再保留', reply.warning || ''].filter(Boolean).join('；') })); return reply } })
      : repair ? h(ConnectionRepair, { row: repair, connected, close: () => setRepair(undefined), request: async (type, values) => { const reply = await requests.current.request(text => { const ws = directory.current; if (ws?.readyState !== WebSocket.OPEN) throw new Error(); ws.send(text) }, type, values || {}, { scope: 'repair', timeout: type === 'reconnect' ? 50000 : 50000, secret: typeof values?.password === 'string' ? values.password : undefined }); if (reply.type === 'reconnected') setMessages(current => ({ ...current, [repair.id]: ['已建立新 Shell，原工作目录和运行状态不再保留', reply.passwordSaved ? '密码已加密保存' : '', reply.warning || ''].filter(Boolean).join('；') })); return reply } }) : null,
    clientOverlay?.Host ? h(clientOverlay.Host as React.FC<OverlayPanelProps>, {
      conversationId, connected, request: query,
      hostUp: hostLink === 'up',
      hostError: hostLink === 'unavailable' ? HOST_UNAVAILABLE : hostLink === 'retrying' ? HOST_RETRY : undefined,
      onAvailable: setOverlayAvailable,
      onDialog: open => { setOverlayDialog(open); if (open) { setDialog(false); closeOverlays() } },
      onCreated: (service) => { setServices(rows => rows.some(row => row.id === service.id) ? rows : [...rows, service]); setActiveId(service.id); setFocusedId(service.id); closeDialog() },
      onBind: api => { overlayApi.current = api },
    }) : null,
    closing?.length ? h(CloseTerminalDialog, {
      rows: closing, busy: closing.some(row => pending[`${row.id}:close-service`]) || pending[`close-service:${closing.map(row => row.id).join('\0')}`], error: errors[closing[0].id],
      cancel: () => setClosing(undefined), confirm: () => sendAction('close-service', closing[0].id, closing.length > 1 ? { serviceIds: closing.map(row => row.id) } : {}),
    }) : null,
    hostLink === 'retrying' ? h('div', { role: 'status', style: css.hint }, HOST_RETRY) : hostLink === 'unavailable' ? h('div', { role: 'status', style: css.hint }, HOST_UNAVAILABLE) : null,
    notice && !dialog ? h('div', { role: 'status', style: css.hint }, notice) : null,
    dialog && dialogType === 'docker' ? h(TerminalErrorBoundary, { label: 'Docker 容器', resetKey: formEpoch.current, onReset: closeDialog }, h(DockerSessionPicker, {
      request: query,
      busy, connected, result: formResult, onEdit: () => setFormResult({ kind: 'idle' }),
      onClose: closeDialog,
      onTest: (values: import('../ssh-profiles.ts').SshProfileInput) => sendControl('test-ssh-connection', { ...values }),
      onCreate: (values: import('../ssh-profiles.ts').SshProfileInput & { containerId: string; containerName?: string } | { engine: true; containerId: string; containerName?: string }) => sendControl('create-docker-session', { ...values }),
    })) : dialog ? h(TerminalErrorBoundary, { label: 'SSH 连接', resetKey: formEpoch.current, onReset: closeDialog }, h(SshSessionPicker, {
      request: query,
      busy, connected, result: formResult, onEdit: () => setFormResult({ kind: 'idle' }),
      onClose: closeDialog,
      onTest: (values: import('../ssh-profiles.ts').SshProfileInput) => sendControl('test-ssh-connection', { ...values }),
      onCreate: (values: import('../ssh-profiles.ts').SshProfileInput) => sendControl('create-ssh-session', { ...values }),
    })) : null,
    h('div', { ref: panesRef, style: css.termHost },
      !services.length ? h(TerminalEmptyState, { connected, busy, onSsh: openSshDialog, onDocker: openDockerDialog, extra: overlayAvailable && clientOverlay ? { label: clientOverlay.emptyActionLabel, run: () => overlayApi.current?.open() } : undefined }) : null,
      ...services.map(service => h('div', {
        key: service.id,
        onPointerDown: () => setFocusedId(service.id),
        onFocus: () => setFocusedId(service.id),
        style: { position: 'absolute', left: 0, right: 0, top: secondary && service.id === secondary ? `${splitRatio}%` : 0, height: secondary ? `${service.id === secondary ? 100 - splitRatio : splitRatio}%` : '100%', display: service.id === activeId || service.id === secondary ? 'flex' : 'none', flexDirection: 'column', minHeight: 0, borderTop: service.id === secondary ? `1px solid ${colors.border}` : undefined },
      },
        h(TerminalPaneChrome, {
          service: { id: service.id, name: service.name, type: service.type, host: service.host, user: service.user, port: service.port, namespace: clientOverlay?.namespace(service) ?? service.namespace, containerName: service.containerName, engine: service.engine },
          focused: targetId === service.id,
          status: statuses[service.id],
          mode: controls[service.id]?.mode,
          connected, terminalInput, split: !!secondary,
          traces: agentTraces[service.id] || [],
          pendingTakeover: pending[`${service.id}:takeover`],
          pendingReconnect: pending[`${service.id}:reconnect`],
          pendingClone: pending[`${service.id}:clone-service`],
          canClone: canClone(service),
          error: errors[service.id] || connectionErrors[service.id],
          message: messages[service.id],
          commandRisk: commandRisks[service.id],
          extra: overlayApi.current?.extra(service.id) as React.ReactNode,
          onFocus: () => setFocusedId(service.id),
          onOpenList: () => setDrawer(true),
          onControl: () => sendAction(controls[service.id]?.mode === 'human' ? 'hand-back' : 'takeover', service.id),
          onCopy: () => copyConnection(service),
          onClone: canClone(service) ? () => sendAction('clone-service', service.id) : undefined,
          onReconnect: () => resumeService(service),
          onExitSplit: secondary ? () => { setActiveId(service.id); setFocusedId(service.id); setSplitId(undefined) } : undefined,
        }),
        h('div', { 'data-terminal-content': service.id, style: { position: 'relative', flex: 1, minHeight: 0, minWidth: 0 } },
          h(TerminalErrorBoundary, { label: `终端 ${service.name || service.id}`, resetKey: `${service.id}:${refreshes[service.id] || 0}` }, h(ShellTab, {
            serviceId: service.id,
            stream: streamPool.stream(conversationId, service.id),
            active: (service.id === activeId || service.id === secondary) && visible !== false,
            terminalInput,
            fontSize, refreshVersion: refreshes[service.id] || 0, onStatus: reportStatus,
            onSwitchTerminal: delta => switchTerminalRef.current(delta),
          }))),
      )),
      secondary ? h('div', { role: 'separator', tabIndex: 0, 'aria-label': '调整上下终端高度', 'aria-orientation': 'horizontal', 'aria-valuenow': splitRatio, 'aria-valuemin': 25, 'aria-valuemax': 75,
        style: { position: 'absolute', left: 0, right: 0, top: `calc(${splitRatio}% - 3px)`, height: 6, background: colors.border, cursor: 'row-resize', zIndex: 5, touchAction: 'none' },
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) },
        onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) return; const rect = panesRef.current?.getBoundingClientRect(); if (rect && rect.height) setSplitRatio(clamp((e.clientY - rect.top) / rect.height * 100, 25, 75)) },
        onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId) },
        onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setSplitRatio(value => clamp(value + (e.key === 'ArrowUp' ? -5 : 5), 25, 75)) } },
      }) : null,
    ),
    !terminalInput ? h('div', { style: css.hint }, '当前配置为只读，键盘输入已禁用') : null,
  )
}

const h = React.createElement

const css: Record<string, React.CSSProperties> = {
  host: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: colors.bg, color: colors.text, fontFamily: 'system-ui, sans-serif' },
  header: { flex: 'none', display: 'flex', alignItems: 'center', gap: 8, minHeight: 40, padding: '8px 12px', borderBottom: `1px solid ${colors.border}` },
  iconButton: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    width: 34, height: 34, padding: 0, border: 'none', borderRadius: 8,
    background: 'transparent', color: colors.muted, cursor: 'pointer', fontSize: 15, lineHeight: 1,
  },
  termHost: { flex: 1, minHeight: 0, position: 'relative', background: colors.bg },
  hint: { flex: 'none', padding: '6px 12px', borderTop: `1px solid ${colors.border}`, color: colors.muted, fontSize: 11 },
}
