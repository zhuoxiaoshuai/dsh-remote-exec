import { ConnectionDrawer } from './connection-drawer.ts'
import { connectionOrder, type TreeSnapshot } from '../workspace/connection-tree.ts'
import { createDrawerController, placeInFolder as moveIntoFolder, takePendingFolder } from './drawer-state.ts'
import { ConnectionRepair } from './connection-repair.ts'
import { ConversationControl, type HostFailure } from './conversation-control.ts'
import type { RosterService } from '../protocol.ts'
import { BatchPanel } from './batch-panel.ts'
import { OperationPanel } from './operation-panel.ts'
import { HostPanel } from './host-panel.ts'
import { FilesWorkspace } from './files-workspace.ts'
import { terminalCdCommand } from './file-terminal.ts'
/** One terminal page, hosted by the native right sidebar. */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { aiFocusViewKey, latestAiExecution, rememberAiExecutionSeen, seenAiExecutionAt, shouldLocateAiExecution } from './ai-focus.ts'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import { PanelController } from './panel-controller.ts'
import { TerminalStreamPool } from './terminal-stream.ts'
import { OverlayPortal, type PanelBodyProps } from './native-panel.ts'
import { ShellSurface } from './shell-surface.ts'
import { SshSessionPicker } from './session-picker.ts'
import { SshForwardPanel } from './ssh-forward.ts'
import { DockerSessionPicker } from './docker-picker.ts'
import { clientOverlay } from '#overlay/client'
import type { OverlayPanelApi, OverlayPanelProps } from '../overlay-api.ts'
import { ClientRequests, type ClientReply } from './client-requests.ts'
import { createRequestGateway } from './request-gateway.ts'
import { modalOpen as modalOpenState } from './visibility.ts'
import { connectionText } from './connection-text.ts'
import { connectionEditParams, editInitial, formSecrets, type EditableConnection } from './connection-edit.ts'
import { ConnectionFrame } from './connection-frame.ts'
import { resumeAction } from './resume-action.ts'
import { ChromeStyle, CloseTerminalDialog, DeleteConnectionDialog, nextActive, nextVisibleTerminal, terminalSwitchDelta, TerminalPaneChrome, TerminalEmptyState } from './terminal-chrome.ts'
import { terminalExportFileName } from './terminal-export.ts'
import { downloadTextFile } from './download-text.ts'
import { terminalShortcutAllowed } from './terminal-find.ts'
import { readLastConnectionType, writeLastConnectionType, type NewConnectionType } from './last-connection-type.ts'
import { NewTypeRadios } from './new-connection-dialog.ts'
import { compactButton, colors, type FormResult } from './ui.ts'
import { AddGlyph, IconBatch, IconFiles, IconFontDown, IconFontUp, IconHosts, IconRecords, IconTerminalNav, ToolbarButton, toolbarNavGroupStyle, toolbarSeparatorStyle, toolbarTopStyle, toolbarUtilityGroupStyle } from './toolbar-kit.ts'
import { IconSidebar } from './connection-tree-icons.ts'
import { rowOpenResumes } from './connection-tree-model.ts'
import { TREE_WIDTH_DEFAULT, TREE_WIDTH_VAR } from '../list-preferences.ts'
import { safeHostKeyChange, safeRoster } from './protocol-guard.ts'
import { omitServiceActionValues, omitServiceValues, pruneServiceActions, retainVisitedTerminals, shouldMountTerminal } from './panel-state.ts'
import { TerminalErrorBoundary } from './error-boundary.ts'
import { hostDiagnostics, openPluginSocket, pluginSocketUrl } from './socket-url.ts'
import { isHostDark, subscribeHostTheme, themeVars } from './theme.ts'
import { ShellTab } from './terminal-pane.ts'
import { GuideIcon } from './user-guide.ts'
import { openWorkbenchWindow } from '../window/return.ts'
import { ExecToolCard } from './exec-card.ts'
import { PluginChatDock, type ChatHostRuntime, type ChatRenderSlot } from '../chat-kit/client/index.tsx'
import { remoteExecChat, RemoteExecChatPanelHost } from './remote-exec-chat.tsx'

export const name = 'remote-exec'
export const inject = ['slots', 'sidebarRightTabs', 'sidebarRight', 'sessions']

type SlotsLike = {
  inject(name: string, effect: () => (() => void)): () => void
  register(options: Record<string, unknown>, component: (props: Record<string, unknown>) => React.ReactElement | null): () => void
}

/** DSH 0.2.x 宿主 dispatch 的 tab body standardProps（keyed seat 契约）。 */
type TabBodyProps = {
  sessionId: string
  useTabInfo: () => { tab: { id: string; title: string; signal: AbortSignal } }
}
/** 声明了 session 作用域聊天子槽后，宿主额外下发 SessionProvider 与 renderSlot。 */
type NativeTabBodyProps = TabBodyProps & PropsRenderSlots<'remote-exec.chat.conversation'>

type ServiceInfo = RosterService

const MIN_FONT = 10
const MAX_FONT = 24
const HOST_RETRY = '与 DSH 的连接已断开，正在重试'
/** 连续失败后的结论文案；和「正在重试」区分开，避免用户以为还在自动恢复。 */
const HOST_FAILED = '与 DSH 宿主的连接已失败'
const HOST_UNAVAILABLE = 'DSH Host 地址不可用'

/** 失败结论的可读细节：重试次数 + 最后一次关闭码/原因 + 页面来源与宿主基址。 */
function hostFailureDetail(failure?: HostFailure): string {
  if (!failure) return ''
  const code = typeof failure.code === 'number' ? `，关闭码 ${failure.code}` : ''
  const reason = failure.reason ? `（${failure.reason}）` : ''
  const detail = failure.detail ? `；${failure.detail}` : ''
  return `已重连 ${failure.attempts} 次${code}${reason}${detail}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** DSH 0.2.x 右侧栏页签注册面。 */
type TabsLike = {
  register(definition: {
    id: string; kind: string; title: () => string
    guide?: Array<{ order: number; title: () => string; description: () => string; icon: (props: { size?: number; className?: string }) => React.ReactElement }>
  }): () => void
}
/** 右侧栏导航面（编程打开/聚焦 tab；右栏未挂载时 openTab 抛错，调用方须兜底） */
type NavigateLike = { openTab(kind: string, options?: Record<string, unknown>): void }

export function apply(ctx: unknown): void {
  const context = ctx as { slots: SlotsLike; sidebarRightTabs: TabsLike; sidebarRight?: NavigateLike; effect(body: () => (() => void), label: string): unknown }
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
    // AI 执行只在宿主后台推进；控制 WS 不再常驻，随 RemoteExecBody 挂载/卸载开合。
    const channel = new ConversationControl(() => {
      const url = new URL(pluginSocketUrl()); url.searchParams.set('controlVersion', '2')
      // 走宿主给的 createWebSocket（Desktop 用它把握手改写成分内地址 + 认证 cookie）。
      return openPluginSocket(url.href)
    }, ids => streamPool.retain('workspace', ids), clientOverlay?.controlOperations)
    const disposes: (() => void)[] = []
    function WorkspaceBody(props: PanelBodyProps): React.ReactElement {
      return h(RemoteExecBody, {...props, conversationId:'workspace', streamPool, channel})
    }
    // 原生右侧栏 tab body：每个 tab 实例（tabId 唯一）获得专属 body 容器，右栏分栏后
    // 多个「远程终端」并排互不争抢；卸载（切走）时 body 回 vault，React 树与 xterm 保活；
    // tab 关闭（signal abort）时丢弃对应 body，避免 vault 无限累积。
    const NativeSidebarBody = (props: NativeTabBodyProps): React.ReactElement => {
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
      const runtime: ChatHostRuntime = {
        sessions: (context as unknown as { sessions?: ChatHostRuntime['sessions'] }).sessions as ChatHostRuntime['sessions'],
        SessionProvider: props.SessionProvider,
        renderSlot: props.renderSlot as unknown as ChatRenderSlot,
      }
      return h(remoteExecChat.HostProvider, {
        runtime,
        children: h(PluginChatDock, {
          label: '远程终端助手',
          panel: h(RemoteExecChatPanelHost),
        }, h('div', {
          ref, 'data-remote-shell-seat': '',
          style: { flex: 1, width: '100%', minHeight: 0, minWidth: 0, position: 'relative' },
        })),
      })
    }
    // shell.overlay 仅作为常驻 portal 宿主（无可见布局）：视图切走时 body 移入隐藏保管处，终端 React 树不卸载
    const disposePanel = context.slots.inject('shell.overlay', () => context.slots.register({
      name: 'shell.overlay', id: 'remote-exec-panel', order: 50,
    }, () => h(OverlayPortal, { controller, surface, Body: WorkspaceBody })))
    // 编程打开右侧栏「远程终端」tab：右栏收起（seat 未挂载）时宿主抛错，静默兜底
    const openNativeTab = (): void => {
      try { context.sidebarRight?.openTab('remote-exec', { revealIfOpened: true }) } catch { /* 右栏未挂载，用户可从右栏 + 菜单或开始页卡片打开 */ }
    }
    // 窗口页「收回 DSH」：Browser 版走 BroadcastChannel 即时通知；Desktop 的系统浏览器
    // 无法回调渲染层，宿主落待办标记后这里轮询取走。
    const returnChannel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('dsh-remote-exec:window-return')
    if (returnChannel) {
      returnChannel.onmessage = () => openNativeTab()
      disposes.push(() => returnChannel.close())
    }
    // 长轮询：没有待办时请求挂在宿主，写入后立刻返回；204 表示超时，马上发起下一次。
    const returnAbort = new AbortController()
    /** 鉴权类拒绝只解释一次，并退到 30s：每 3 秒重放一条 401 只会淹掉真正的线索。 */
    let returnRefused = false
    void (async () => {
      while (!returnAbort.signal.aborted) {
        try {
          const response = await fetch('/plugins/remote-exec/window-return', {
            cache: 'no-store', credentials: 'same-origin', signal: returnAbort.signal,
          })
          if (returnAbort.signal.aborted) return
          if (response.status === 200) { returnRefused = false; openNativeTab(); continue }
          if (response.status === 401 || response.status === 403) {
            // 面板所在页面没能拿到宿主凭据（来源/端口不匹配）时的稳定态：单次说明 + 慢轮询自愈。
            if (!returnRefused) {
              returnRefused = true
              const detail = await response.text().catch(() => '')
              console.warn(`[remote-exec] 收回请求被拒（${response.status}）：${detail.trim() || '无明细'}；${hostDiagnostics()}`)
            }
            await new Promise(resolve => setTimeout(resolve, 30_000))
            continue
          }
          returnRefused = false
          // 路由暂不可用时退避重试，避免启动或更新期间打爆。
          if (response.status !== 204) await new Promise(resolve => setTimeout(resolve, 3000))
        } catch {
          if (returnAbort.signal.aborted) return
          await new Promise(resolve => setTimeout(resolve, 3000))
        }
      }
    })()
    disposes.push(() => { returnAbort.abort() })
    const entryChip = () => h('button', {
      type: 'button', title: '远程终端', 'aria-label': '打开远程终端',
      onClick: () => { controller.open(); openNativeTab() },
      style: { boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 10px', border: 0, borderRadius: 8, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 14, fontWeight: 500, lineHeight: '20px', cursor: 'pointer', flexShrink: 0 },
    }, panelGlyph({}), h('span', {}, '终端'))
    disposes.push(context.slots.inject('conversation.input.left', () => context.slots.register({
      name: 'conversation.input.left', id: 'remote-exec-entry', order: 90,
    }, entryChip)))
    // 对话内 remote_exec 卡片：只接管这一个工具名；其它工具、以及解析失败的记录
    // 都落回宿主通用行，不做兜底猜测。
    disposes.push(context.slots.inject('tool.call.toolview', () => context.slots.register({
      name: 'tool.call.toolview', key: 'remote_exec',
    }, props => h(ExecToolCard, props as { block?: unknown }))))
    // 原生右侧栏「远程终端」页签：tab 类型注册（含开始页 guide 卡片）+ keyed seat body 渲染器
    const disposeTabs = context.sidebarRightTabs.register({
      id: 'remote-exec', kind: 'remote-exec', title: () => '远程终端',
      guide: [{ order: 90, title: () => '远程终端', description: () => 'SSH 与 Docker 远程终端', icon: nativeGlyph }],
    })
    disposes.push(context.slots.inject('sidebar.right.pane.tab', () => context.slots.register(
      {
        name: 'sidebar.right.pane.tab', key: 'remote-exec',
        children: { 'remote-exec.chat.conversation': remoteExecChat.conversationChild },
      },
      // 宿主按 keyed seat standardProps（sessionId/useTabInfo）dispatch，收窄为此处断言
      // 槽回调由宿主在 React 渲染边界外求值；必须返回组件元素，不能直接调用
      // NativeSidebarBody，否则其中的 Hook（以及 useTabInfo 内部 Hook）会触发 React 321。
      props => h(NativeSidebarBody, props as unknown as NativeTabBodyProps))))
    disposes.push(remoteExecChat.registerSlots(context))
    return () => {
      // Unmount portals before removing their DOM targets.
      disposePanel()
      disposeTabs()
      controller.dispose()
      for (const dispose of disposes) dispose()
      surface.dispose()
      channel.dispose()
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

/** 「在浏览器打开」图标：方框 + 右上箭头。 */
function OpenWindowGlyph(): React.ReactElement {
  return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    h('rect', { x: 2.5, y: 5.5, width: 8, height: 8, rx: 1, stroke: 'currentColor', strokeWidth: 1.2 }),
    h('path', { d: 'M9.5 2.5h4v4M13.5 2.5 8 8', stroke: 'currentColor', strokeWidth: 1.2, fill: 'none' }))
}

/** 「收回 DSH」图标：与弹出图标镜像对称——方框 + 左下箭头。 */
function ReturnWindowGlyph(): React.ReactElement {
  return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    h('rect', { x: 5.5, y: 2.5, width: 8, height: 8, rx: 1, stroke: 'currentColor', strokeWidth: 1.2 }),
    h('path', { d: 'M2.5 9.5v4h4M2.5 13.5 8 8', stroke: 'currentColor', strokeWidth: 1.2, fill: 'none' }))
}

export function RemoteExecBody({ visible, viewportKey = 'default', conversationId, target, onDialogChange, onOpenGuide, streamPool, channel, windowMode = false, onReturnDsh }: PanelBodyProps & { streamPool: TerminalStreamPool; channel: ConversationControl; /** 独立窗口页：工具栏显示「收回 DSH」而不是「在浏览器打开」。 */ windowMode?: boolean; /** 「收回 DSH」动作，由窗口页注入。 */ onReturnDsh?: () => void }): React.ReactElement {
  const theme = useHostThemeVars()
  const [workspaceView, setWorkspaceView] = useState<'terminal' | 'files' | 'batch' | 'operations' | 'hosts'>('terminal')
  const dirtyFiles = useRef(new Set<string>())
  // 不可见时暂停快照订阅：隐藏页签不再因宿主事件整树重渲染；重新可见时立即取最新快照。
  const visibleRef = useRef(visible !== false); visibleRef.current = visible !== false
  const subscribeSnapshot = useCallback((listener: () => void) => {
    if (!visibleRef.current) return () => {}
    return channel.subscribe(listener)
  }, [channel, visible])
  const snapshot = useSyncExternalStore(subscribeSnapshot, channel.getSnapshot)
  const { services, hostLink, terminalInput, batch, batchHistory, traces: agentTraces } = snapshot
  const statuses = useMemo(() => Object.fromEntries(services.map(row => [row.id, row.status])), [services])
  const controls = useMemo(() => Object.fromEntries(services.map(row => [row.id, row.control])), [services])
  const commandRisks = useMemo(() => Object.fromEntries(services.map(row => [row.id, row.commandRisk])), [services])
  const connectionErrors = useMemo(() => Object.fromEntries(services.map(row => [row.id, row.error])), [services])
  const operationRecords = useMemo(() => Object.values(snapshot.operations), [snapshot.operations])
  const [fontSize, setFontSize] = useState(12)
  const [activeId, setActiveId] = useState<string | undefined>(target?.serviceId)
  const [visitedTerminals, setVisitedTerminals] = useState<ReadonlySet<string>>(() => new Set())
  const connected = hostLink === 'up'

  const formEpoch = useRef(0)
  const editorEpoch = useRef(0)
  const formPending = useRef(false)
  const [dialog, setDialog] = useState(false)
  /** 统一「新建连接」弹窗当前选中的类型；编辑弹窗的类型由被编辑连接决定，不经这里。 */
  const [dialogType, setDialogType] = useState<NewConnectionType>('ssh')
  const dialogTypeRef = useRef<NewConnectionType>('ssh'); dialogTypeRef.current = dialogType
  const [formResult, setFormResult] = useState<FormResult>({ kind: 'idle' })
  const [overlayAvailable, setOverlayAvailable] = useState(false)
  const [overlayDialog, setOverlayDialog] = useState(false)
  const overlayApi = useRef<OverlayPanelApi>()
  const requests = useRef(new ClientRequests(clientOverlay))
  const gateway = useMemo(() => createRequestGateway(channel, () => requests.current), [channel])
  const query = useCallback((type: string, extra: Record<string, unknown> = {}, started?: (id: string) => void, progress?: (reply: ClientReply) => void): Promise<ClientReply> =>
    gateway.send(type, extra, { started, progress }), [gateway])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const rosterRef = useRef<ServiceInfo[]>([])
  const actions = useRef(new Map<string, symbol>())
  const [pending, setPending] = useState<Record<string, boolean>>({})
  /** 哪些终端正在看日志面板；「返回」只关面板，日志流继续写文件。 */
  const [logPanels, setLogPanels] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [messages, setMessages] = useState<Record<string, string>>({})
  const [refreshes, setRefreshes] = useState<Record<string, number>>({})
  const [closing, setClosing] = useState<ServiceInfo[]>()
  const [deleting, setDeleting] = useState<{ ids: string[]; names: string[] }>()
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [repair, setRepair] = useState<ServiceInfo>()
  const [editing, setEditing] = useState<EditableConnection>()
  const closeEditor = () => { editorEpoch.current++; setEditing(undefined); setFormResult({ kind: 'idle' }) }
  const [listDocked, setListDocked] = useState(false)
  /** 顶栏按钮不自持状态，只递增序号，由抽屉统一按 docked/collapsed/floating 决定动作。 */
  const [drawerToggleSeq, setDrawerToggleSeq] = useState(0)
  /** 停靠图标同样只递增序号：展示 ↔ 收起由抽屉内的 mode 单一来源决定。 */
  const [drawerDockSeq, setDrawerDockSeq] = useState(0)
  const [focusRequest, setFocusRequest] = useState<{ id: string; sequence: number }>()
  const focusCounter = useRef(0)
  const focusTerminal = (id: string) => setFocusRequest({ id, sequence: ++focusCounter.current })
  const [findRequest, setFindRequest] = useState<{ id: string; sequence: number }>()
  const findCounter = useRef(0)
  /** 当前已挂载终端的回滚缓冲导出函数，按 service.id 注册/注销。 */
  const terminalExporters = useRef(new Map<string, () => string>())
  const [drawer, setDrawer] = useState(false)
  const pendingFolder = useRef<string>()
  const pendingPath = useRef<string[]>()
  // 所有收起抽屉的入口都走这个出口，pending 只在这里清理。
  const drawerController = createDrawerController(pendingFolder, { drawer: setDrawer }, () => { pendingPath.current = undefined })
  /** 新建连接成功后落组；先取出再清空，取消路径不会残留。 */
  const placeInFolder = (serviceId: string): void => {
    const folder = takePendingFolder(pendingFolder)
    const path = pendingPath.current
    pendingPath.current = undefined
    void moveIntoFolder(serviceId, folder, path, {
      read: async () => {
        const latest = await query('workspace-tree-get')
        return { snapshot: latest.connectionTree as TreeSnapshot | undefined, error: latest.error }
      },
      move: (id, folderId, revision) => query('workspace-tree-move', {
        nodes: [{ kind: 'connection', serviceId: id }],
        parentId: folderId,
        before: null,
        expectedRevision: revision,
      }),
      notify: setNotice,
    })
  }
  const [splitId, setSplitId] = useState<string>()
  const secondary = splitId !== activeId && services.some(row => row.id === splitId) ? splitId : undefined
  const [splitRatio, setSplitRatio] = useState(50)
  const [viewReady, setViewReady] = useState(false)
  const hydratedView = useRef(false)
  const lastSavedView = useRef('')
  const viewSaveVersion = useRef(0)
  const [migrationOpen, setMigrationOpen] = useState(false)
  const [migrationBusy, setMigrationBusy] = useState(false)
  const viewVisible = visible !== false
  const aiSeenKey = useMemo(() => aiFocusViewKey(conversationId, viewportKey), [conversationId, viewportKey])
  useEffect(() => {
    if (hydratedView.current || hostLink !== 'up') return
    const saved = snapshot.viewState?.views?.[viewportKey] ?? snapshot.viewState?.default
    const exists = (id?: string) => services.some(row => row.id === id)
    const savedPrimary = exists(saved?.primary) ? saved?.primary : exists(saved?.secondary) ? saved?.secondary : undefined
    const savedSecondary = saved && exists(saved.secondary) && saved.secondary !== savedPrimary ? saved.secondary : undefined
    const latestAi = latestAiExecution(snapshot.operations, services, agentTraces)
    const locate = shouldLocateAiExecution(latestAi, seenAiExecutionAt(aiSeenKey)) ? latestAi : undefined
    const primary = locate?.serviceId ?? savedPrimary
    const secondary = locate && savedSecondary === locate.serviceId ? undefined : savedSecondary
    const ratio = Math.max(25, Math.min(75, saved?.ratio || 50))
    const savedFocused = saved && (saved.focused === primary || saved.focused === secondary) ? saved.focused : primary
    const focused = locate ? locate.serviceId : savedFocused
    if (locate) {
      rememberAiExecutionSeen(aiSeenKey, locate.at)
      setActiveId(primary); setSplitId(secondary); setFocusedId(focused); focusTerminal(focused!)
      // 让保存视图更新为实际打开的 AI 目标，后续打开沿用最近查看位置。
      lastSavedView.current = ''
    } else if (saved) {
      setActiveId(primary); setSplitId(secondary)
      if (saved.focused || primary) focusTerminal(saved.focused || primary!)
      setFocusedId(focused)
      lastSavedView.current = JSON.stringify({ primary, secondary, focused, ratio })
    }
    setSplitRatio(ratio)
    hydratedView.current = true; setViewReady(true)
  }, [hostLink, snapshot.viewState, snapshot.operations, services, agentTraces, viewportKey, aiSeenKey])
  /** 打开插件后若 AI 又执行过（从隐藏切回可见），默认定位到最近一次 AI 执行的服务；只切选中，不抢焦点/不唤起右栏。 */
  const previousVisible = useRef(viewVisible)
  useEffect(() => {
    const wasVisible = previousVisible.current
    previousVisible.current = viewVisible
    if (!viewVisible || wasVisible || !hydratedView.current) return
    const timer = setTimeout(() => {
      if (!hydratedView.current) return
      const current = channel.getSnapshot()
      if (current.hostLink !== 'up') return
      const latestAi = latestAiExecution(current.operations, current.services, current.traces)
      if (!shouldLocateAiExecution(latestAi, seenAiExecutionAt(aiSeenKey))) return
      rememberAiExecutionSeen(aiSeenKey, latestAi.at)
      setActiveId(latestAi.serviceId); setFocusedId(latestAi.serviceId); focusTerminal(latestAi.serviceId)
    }, 0)
    return () => clearTimeout(timer)
  }, [viewVisible, channel, aiSeenKey])
  /** 仅当前可见终端保持流连接；隐藏页签/其他工作台视图断开终端流，回来时由 attached 快照回放。 */
  const activeStreamIds = useMemo(
    () => viewVisible && workspaceView === 'terminal' ? [activeId, secondary].filter((id): id is string => !!id) : [],
    [viewVisible, workspaceView, activeId, secondary],
  )
  useEffect(() => {
    streamPool.suspendInactive?.(conversationId, activeStreamIds)
  }, [streamPool, conversationId, activeStreamIds])
  useEffect(() => () => { streamPool.suspendInactive?.(conversationId, []) }, [streamPool, conversationId])
  const lastSwitch = useRef(0)
  const panesRef = useRef<HTMLDivElement>(null)
  const [focusedId, setFocusedId] = useState<string>()
  /** 分屏容器实测高度；分屏位置按设备像素取整，避免两半终端落在半像素上。 */
  const [paneHeight, setPaneHeight] = useState(0)
  useLayoutEffect(() => {
    const panes = panesRef.current
    if (!panes || !secondary) { setPaneHeight(0); return }
    const measure = (): void => setPaneHeight(Math.round(panes.getBoundingClientRect().height))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(panes)
    return () => observer.disconnect()
  }, [secondary])
  const splitRef = useRef(splitId); splitRef.current = splitId
  const visibility = { dialog, overlayDialog, closing, deleting, repair, editing }
  const modal = modalOpenState(visibility)
  const modalOpen = useRef(modal); modalOpen.current = modal
  const targetId = focusedId === secondary && secondary ? secondary : activeId
  const hostService = services.find(row => row.id === targetId) ?? services.find(row => row.id === activeId) ?? services[0]
  const hostGroupPath = useMemo(() => folderPathFor(snapshot.connectionTree, hostService?.id), [snapshot.connectionTree, hostService?.id])
  // 当前/分屏终端挂载后记为已访问；之后切换只隐藏，不销毁 xterm 或共享流。
  useEffect(() => {
    setVisitedTerminals(current => retainVisitedTerminals(current, activeId, secondary, services.map(row => row.id)))
  }, [activeId, secondary, services])
  // 分屏位置优先用取整后的像素值；未测到高度时退回百分比。
  const splitTop = secondary && paneHeight > 0 ? Math.round(paneHeight * splitRatio / 100) : undefined
  const topHalf = splitTop ?? `${splitRatio}%`
  const bottomHalf = splitTop !== undefined ? paneHeight - splitTop : `${100 - splitRatio}%`
  useEffect(() => {
    const version = ++viewSaveVersion.current
    if (!viewReady || !connected) return
    const layout = { primary: activeId, secondary, focused: targetId, ratio: splitRatio }
    const serialized = JSON.stringify(layout)
    if (serialized === lastSavedView.current) return
    const timer = setTimeout(() => {
      void query('workspace-view', { key: viewportKey, layout }).then(reply => {
        if (version !== viewSaveVersion.current) return
        if (reply.error) setNotice(`终端布局未保存：${reply.error}`)
        else lastSavedView.current = serialized
      })
    }, 150)
    return () => clearTimeout(timer)
  }, [viewReady, connected, activeId, secondary, targetId, splitRatio, viewportKey])

  useEffect(() => { if (visible) onDialogChange(dialog || overlayDialog || !!closing || !!repair || !!editing) }, [dialog, overlayDialog, closing, repair, editing, visible, onDialogChange])
  const viewKey = useRef(Symbol('terminal-view'))
  useEffect(() => {
    const report = () => channel.setView(viewKey.current, targetId, viewReady && visible !== false && document.visibilityState === 'visible', [activeId, secondary].filter((id): id is string => !!id))
    report()
    window.addEventListener('focus', report)
    document.addEventListener('visibilitychange', report)
    return () => { window.removeEventListener('focus', report); document.removeEventListener('visibilitychange', report); channel.removeView(viewKey.current) }
  }, [channel, targetId, connected, visible, viewReady, activeId, secondary])

  const sendAction = async (type: string, serviceId: string, extra: Record<string, unknown> = {}): Promise<ClientReply | undefined> => {
    const ids = Array.isArray(extra.serviceIds) ? (extra.serviceIds as string[]) : [serviceId]
    const key = ids.length > 1 ? `${type}:${ids.join('\0')}` : `${serviceId}:${type === 'hand-back' ? 'takeover' : type}`
    if (actions.current.has(key)) return
    const operation = Symbol()
    actions.current.set(key, operation)
    setPending(current => ({...current, [key]:true}))
    setErrors(current => ({...current, [serviceId]:''}))
    setMessages(current => ({...current, [serviceId]:''}))
    const reply = await gateway.send(type, {serviceId, ...extra}, {
      scope:'terminal', timeout: type === 'close-service' && ids.length > 1 ? Math.min(120000, 10000 + ids.length * 2000) : type === 'reconnect' ? (clientOverlay?.cloneTimeout?.(services.find(row => row.id === serviceId)?.type) ?? 30000) : 30000,
    })
    if (actions.current.get(key) !== operation) return
    actions.current.delete(key)
    setPending(current => ({...current, [key]:false}))
    if (!rosterRef.current.some(row => row.id === serviceId)) return
    setErrors(current => ({...current, [serviceId]:reply.error || ''}))
    if (reply.type === 'closed') setClosing(undefined)
    if (reply.type === 'reconnected') {
      setMessages(current => ({...current, [serviceId]:reply.newSession ? '已建立新 Shell，原工作目录和运行状态不再保留' : ''}))
      setRefreshes(current => ({...current, [serviceId]:(current[serviceId] || 0) + 1}))
    }
    if (reply.type === 'created') {
      const row = safeRoster([reply.service])?.[0]
      if (!row) { setErrors(current => ({...current, [serviceId]:'宿主返回的连接数据无效，请刷新后重试'})); return reply }
      channel.upsert(row)
      setActiveId(row.id); setFocusedId(row.id); focusTerminal(row.id)
      setMessages(current => ({...current, [row.id]: '已创建新的独立 Shell，原终端的工作目录和运行状态不共享'}))
    }
    return reply
  }
  const clearRequest = () => { formEpoch.current++; editorEpoch.current++; formPending.current = false; requests.current.clear('页面已关闭', 'form') }
  const closeDialog = () => { overlayApi.current?.close(); setOverlayDialog(false); clearRequest(); setBusy(false); setDialog(false); setNotice(''); setFormResult({kind:'idle'}); drawerController.clearPending() }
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
    const epoch = ++formEpoch.current
    formPending.current = true
    setBusy(true); setNotice(''); setFormResult({kind:'idle'})
    const reply = await gateway.send(type, extra, {
      scope:'form', timeout:30000, secret:formSecrets(extra),
    })
    if (epoch !== formEpoch.current) return
    formPending.current = false; setBusy(false)
    if (reply.error) { setNotice(reply.error); setFormResult({kind:'error',message:reply.error,hostKey:safeHostKeyChange(reply.hostKey)}); return }
    if (reply.type === 'ssh-test-result') setFormResult({kind:'success'})
    if (reply.type === 'created') {
      const row = safeRoster([reply.service])?.[0]
      if (!row) { setNotice('宿主返回的连接数据无效，请刷新后重试'); setFormResult({kind:'error',message:'宿主返回的连接数据无效，请刷新后重试'}); return }
      if (reply.warning) setNotice(reply.warning)
      // 创建成功才记录类型：下次打开统一弹窗默认选中它。
      writeLastConnectionType(window.localStorage, dialogTypeRef.current)
      setDialog(false); channel.upsert(row)
      void placeInFolder(row.id)
      setActiveId(row.id); setFocusedId(row.id); focusTerminal(row.id)
    }
  }
  /** 打开统一「新建连接」弹窗：不指定类型时默认选上次成功创建使用的类型。 */
  const openNewConnection = (type?: NewConnectionType): void => {
    overlayApi.current?.close(); clearRequest(); drawerController.hideOverlays()
    setDialog(true)
    setDialogType(type ?? readLastConnectionType(window.localStorage, overlayAvailable && !!clientOverlay))
    setNotice(''); setFormResult({ kind: 'idle' })
  }
  /** 弹窗内切类型：busy 时锁定；覆盖层不可用时 finos 不可选（单选行也隐藏了它）。 */
  const changeNewType = (type: NewConnectionType): void => {
    if (busy || formPending.current) return
    if (type === 'finos' && !(overlayAvailable && clientOverlay)) return
    setDialogType(type); setNotice(''); setFormResult({ kind: 'idle' })
  }
  const resumeService = (service: ServiceInfo) => {
    if (resumeAction(service, clientOverlay?.handlesRepair) === 'repair') setRepair(service)
    else sendAction('reconnect', service.id)
  }
  /** 单击连接行：切换视图并收起抽屉；有未保存文件时先确认。返回是否完成切换。 */
  const selectConnection = (id: string): boolean => {
    if (id !== targetId && dirtyFiles.current.has(targetId || '') && !window.confirm('文件有未保存内容，保留内容并切换连接？')) return false
    if (id === splitId) setSplitId(undefined)
    setActiveId(id); setFocusedId(id); focusTerminal(id); drawerController.close()
    return true
  }
  /** 克隆保存的连接记录：树快照随回复落地，随后把激活与焦点切到新记录。 */
  const cloneConnection = async (id: string): Promise<void> => {
    const before = new Set(connectionOrder(snapshot.connectionTree?.tree.roots ?? []))
    setNotice('')
    const reply = await query('workspace-tree-cloneConnection', { id })
    if (reply.error) { setNotice(reply.error); return }
    const tree = reply.connectionTree as TreeSnapshot | undefined
    const created = tree ? connectionOrder(tree.tree.roots).find(serviceId => !before.has(serviceId)) : undefined
    if (!created) { setNotice('克隆连接已创建，但未能定位新连接，请刷新后重试'); return }
    setActiveId(created); setFocusedId(created)
  }
  /** 删除保存记录：只发一次控制请求，成功与否由对话框自身展示。 */
  const confirmDelete = async () => {
    if (!deleting || deleteBusy) return
    setDeleteBusy(true); setDeleteError('')
    try {
      const reply = await query('workspace-tree-remove-connection', { ids: deleting.ids })
      if (reply.error) { setDeleteError(reply.error); return }
      setDeleting(undefined)
    } finally { setDeleteBusy(false) }
  }
  /** 打开连接编辑弹窗：先从树快照取该连接的完整配置，避免用 roster 里缺失的私钥路径预填。 */
  const openConnectionEditor = async (id: string): Promise<void> => {
    const epoch = ++editorEpoch.current
    drawerController.close()
    setNotice('')
    const reply = await query('workspace-tree-get')
    if (epoch !== editorEpoch.current) return
    if (reply.error) { setNotice(reply.error); return }
    const list = (reply.connectionTree as { connections?: EditableConnection[] } | undefined)?.connections
    const details = list?.find(item => item.id === id)
    if (!details) { setNotice('未读取到这条连接的配置，请刷新后重试'); return }
    // 覆盖层连接（FinOS 等）交回宿主自己的面板编辑；SSH / Docker 仍用通用表单。
    if (clientOverlay && details.type === clientOverlay.kind) {
      if (!details.target || !overlayApi.current?.openEdit) { setNotice('这条连接缺少可编辑的目标，请刷新后重试'); return }
      overlayApi.current.openEdit({
        id: details.id, name: details.name, target: details.target,
        live: details.status === 'online' || details.status === 'connecting',
      })
      return
    }
    setEditing(details)
  }
  /**
   * 编辑态与新建态共用同一套表单；这里只把表单值翻译成 updateConnection 参数。
   * 未改动的字段不因预填被写回：默认密钥连接保持 default，空口令不覆盖已存凭据。
   */
  const saveConnectionEdit = async (values: Record<string, unknown>): Promise<void> => {
    const current = editing
    if (!current) { setNotice('连接信息已失效，请重新打开编辑'); return }
    if (formPending.current) return
    const params = connectionEditParams(current, values)
    const epoch = ++formEpoch.current
    formPending.current = true
    setBusy(true); setNotice(''); setFormResult({ kind: 'idle' })
    const reply = await gateway.send('workspace-tree-updateConnection', params, { scope: 'form', timeout: 30000, secret: formSecrets(params) })
    if (epoch !== formEpoch.current) return
    formPending.current = false; setBusy(false)
    if (reply.error) { setNotice(reply.error); setFormResult({ kind: 'error', message: reply.error }); return }
    const targetChanged = (current.host ?? '') !== String(params.host ?? '')
      || String(current.port ?? '') !== String(params.port ?? '')
      || (current.user ?? '') !== String(params.user ?? '')
      || (current.authKind ?? 'default') !== String(params.authKind ?? 'default')
      || (current.identityFile ?? '') !== String(params.identityFile ?? '')
      || JSON.stringify(current.jump ?? null) !== JSON.stringify(params.jump ?? null)
      || (current.type === 'docker' && String(current.containerId ?? '') !== String(params.containerId ?? current.containerId ?? ''))
    const live = current.status === 'online' || current.status === 'connecting'
    closeEditor()
    setNotice(targetChanged && live ? '连接配置已保存，正在按新配置重连…' : '连接配置已保存')
  }

  // Views subscribe to the conversation channel; they never open control sockets.
  useEffect(() => {
    const release = channel.retain()
    const receiveControl = channel.receiveControl(reply => requests.current.receive(reply))
    const receive = channel.receive(message => {
      if (message.type === 'hello' || message.type === 'roster-update') overlayApi.current?.onHello(message)
      if (message.type === 'hello') clientOverlay?.log?.onCapability?.(message)
    })
    return () => {
      receive(); receiveControl(); requests.current.clear('页面已关闭'); actions.current.clear(); clearRequest(); release()
    }
  }, [channel])
  useEffect(() => {
    if (connected) { overlayApi.current?.onReconnect(); return }
    const message = hostLink === 'unavailable' ? HOST_UNAVAILABLE : hostLink === 'retrying' ? HOST_RETRY : hostLink === 'failed' ? HOST_FAILED : ''
    const wasPending = formPending.current
    actions.current.clear(); setPending({})
    // 启动阶段的 connecting 不清空请求：请求网关会把挂载期请求排队，等握手完成后发送。
    if (hostLink !== 'connecting') {
      requests.current.clear(message || '与 DSH 的连接尚未就绪')
      clearRequest()
    }
    if (wasPending && message) setFormResult({ kind: 'error', message })
    setBusy(false); overlayApi.current?.onDisconnect(message)
  }, [hostLink])
  useEffect(() => {
    const previous = rosterRef.current
    rosterRef.current = services
    const live = new Set(services.map(row => row.id))
    const removed = new Set(previous.map(row => row.id).filter(id => !live.has(id)))
    for (const id of dirtyFiles.current) if (!live.has(id)) dirtyFiles.current.delete(id)
    if (hydratedView.current) {
      setActiveId(current => current && live.has(current) ? current : nextActive(previous, services, current))
      setFocusedId(current => current && live.has(current) ? current : nextActive(previous, services, activeId) ?? nextActive(previous, services, current))
    }
    setSplitId(current => current && live.has(current) ? current : undefined)
    if (removed.size) {
      // 同时清理动作 token：迟到回复无法再写入已删除服务的 per-service 状态。
      pruneServiceActions(actions.current, removed)
      setPending(current => omitServiceActionValues(current, removed))
      setLogPanels(current => omitServiceValues(current, removed))
      setErrors(current => omitServiceValues(current, removed))
      setMessages(current => omitServiceValues(current, removed))
      setRefreshes(current => omitServiceValues(current, removed))
    }
    setClosing(current => { const left = current?.filter(row => live.has(row.id)); return left?.length ? left : undefined })
  }, [services])

  const switchTerminal = useCallback((delta: number) => {
    if (modalOpen.current || closing || repair || workspaceView === 'batch' || workspaceView === 'operations' || workspaceView === 'hosts') return
    const now = Date.now()
    if (now - lastSwitch.current < 40) return
    lastSwitch.current = now
    const result = nextVisibleTerminal({ ids: snapshot.connectionTree ? connectionOrder(snapshot.connectionTree.tree.roots).filter(id => services.some(row => row.id === id)) : services.map(row => row.id), current: targetId, active: activeId, secondary, delta })
    if (!result) return
    if (result.active) setActiveId(result.active)
    if (result.split) setSplitId(result.split)
    setFocusedId(result.focus)
    focusTerminal(result.focus)
  }, [modalOpen, closing, repair, workspaceView, services, targetId, activeId, secondary, snapshot.connectionTree])
  const switchTerminalRef = useRef(switchTerminal)
  switchTerminalRef.current = switchTerminal
  const drawerRows = services.map(row => ({ ...row, namespace: clientOverlay?.namespace(row) ?? row.namespace, status: statuses[row.id], mode: controls[row.id]?.mode }))
  /** 连接树是否可见（停靠或浮层打开）：两枚顶栏按钮共用这一份派生状态，不各记一份。 */
  const treeShown = listDocked || drawer
  const overlayUsable = overlayAvailable && !!clientOverlay
  /** 统一「新建连接」弹窗首行的类型单选行：ssh/docker/覆盖层类型共用同一份节点。 */
  const typeRow = h(NewTypeRadios, {
    value: dialogType,
    labels: { ssh: 'SSH', docker: 'Docker', finos: clientOverlay?.menuLabel ?? '云平台终端' },
    overlayAvailable: overlayUsable,
    disabled: busy,
    onChange: changeNewType,
  })
  /** 覆盖层新建成功：落组、聚焦并关闭统一弹窗；同时记录类型作为下次默认。 */
  const handleOverlayCreated = (service: RosterService): void => {
    const row = safeRoster([service])?.[0]
    if (!row) { setNotice('宿主返回的连接数据无效，请刷新后重试'); return }
    writeLastConnectionType(window.localStorage, dialogTypeRef.current)
    channel.upsert(row); void placeInFolder(row.id); setActiveId(row.id); setFocusedId(row.id); focusTerminal(row.id); closeDialog()
  }

  // 传给常驻面板的引用保持稳定，配合 React.memo 避免快照变化时整树重渲染。
  const terminalInputRef = useRef(terminalInput); terminalInputRef.current = terminalInput
  const receiveFiles = useCallback((listener: (reply: ClientReply) => void) => channel.receive(listener as Parameters<typeof channel.receive>[0]), [channel])
  const onFileDirty = useCallback((id: string, dirty: boolean) => { if (dirty) dirtyFiles.current.add(id); else dirtyFiles.current.delete(id) }, [])
  const openPathInTerminal = useCallback((serviceId: string, targetPath: string) => {
    if (!terminalInputRef.current) return
    setWorkspaceView('terminal')
    setActiveId(serviceId); setFocusedId(serviceId); focusTerminal(serviceId)
    const stream = streamPool.stream(conversationId, serviceId)
    stream.resume()
    stream.input(terminalCdCommand(targetPath))
  }, [streamPool, conversationId])
  const openFileTerminal = useCallback((serviceId: string, path: string) => {
    if (terminalInputRef.current) openPathInTerminal(serviceId, path)
  }, [openPathInTerminal])
  const closeToTerminal = useCallback(() => setWorkspaceView('terminal'), [])
  const hostServiceRef = useRef(hostService); hostServiceRef.current = hostService
  const resumeServiceRef = useRef(resumeService); resumeServiceRef.current = resumeService
  const selectConnectionRef = useRef(selectConnection); selectConnectionRef.current = selectConnection
  const openNewConnectionRef = useRef(openNewConnection); openNewConnectionRef.current = openNewConnection
  const onHostReconnect = useCallback(() => { const current = hostServiceRef.current; if (current) resumeServiceRef.current(current) }, [])
  const onHostOpenFiles = useCallback((id: string) => { if (selectConnectionRef.current(id)) setWorkspaceView('files') }, [])
  const onHostOpenRecords = useCallback(() => setWorkspaceView('operations'), [])
  const onHostCreate = useCallback(() => openNewConnectionRef.current(), [])

  // 终端视图与文件视图共用同一份连接顶栏；文件视图下终端容器整体隐藏，避免同一连接挂两份顶栏副作用。
  const renderChrome = (service: RosterService) => h(TerminalPaneChrome, {
    service: { id: service.id, name: service.name, type: service.type, host: service.host, user: service.user, port: service.port, namespace: clientOverlay?.namespace(service) ?? service.namespace, containerName: service.containerName, containerId: service.containerId, engine: service.engine },
    focused: targetId === service.id,
    status: statuses[service.id],
    mode: controls[service.id]?.mode,
    connected, terminalInput, split: !!secondary,
    traces: agentTraces[service.id] || [],
    pendingTakeover: pending[`${service.id}:takeover`],
    pendingReconnect: pending[`${service.id}:reconnect`],
    pendingClone: pending[`${service.id}:clone-service`],
    error: errors[service.id] || connectionErrors[service.id],
    message: messages[service.id],
    commandRisk: commandRisks[service.id],
    log: service.log,
    pendingLog: pending[`${service.id}:finos-log-open`] || pending[`${service.id}:finos-log-close`],
    onToggleLog: clientOverlay?.log?.supports(service) ? () => {
      if (pending[`${service.id}:finos-log-open`] || pending[`${service.id}:finos-log-close`]) return
      if (logPanels[service.id]) { setLogPanels(current => ({ ...current, [service.id]: false })); return }
      setLogPanels(current => ({ ...current, [service.id]: true }))
      void sendAction('finos-log-open', service.id).then(reply => {
        if ((!reply || reply.error) && rosterRef.current.some(row => row.id === service.id)) {
          setLogPanels(current => ({ ...current, [service.id]: false }))
        }
      })
    } : undefined,
    extra: h(React.Fragment, {},
      service.type === 'ssh' ? h(SshForwardPanel, { service, connected, request: query }) : null,
      // 验证详情只挂在覆盖层（FinOS）终端上，且始终渲染固定高度占位，避免终端随报告变化而伸缩。
      clientOverlay && service.type === clientOverlay.kind ? overlayApi.current?.extra(service.id) as React.ReactNode : null),
    onFocus: () => setFocusedId(service.id),
    onOpenList: () => drawerController.toggle(true),
    onControl: () => sendAction(controls[service.id]?.mode === 'human' ? 'hand-back' : 'takeover', service.id),
    onCopy: () => copyConnection(service),
    onClone: () => {
      const sourceId = service.id, key = `${sourceId}:clone-service`
      if (actions.current.has(key)) return
      const operation = Symbol()
      actions.current.set(key, operation)
      setPending(current => ({...current, [key]:true}))
      setErrors(current => ({...current, [sourceId]:''}))
      void (async () => {
        try {
          const reply = await gateway.send('services.clone', { serviceId: sourceId }, {
            scope: 'terminal', timeout: clientOverlay?.cloneTimeout?.(service.type) ?? 30000,
          })
          if (actions.current.get(key) !== operation) return
          if (reply.error) { if (rosterRef.current.some(row => row.id === sourceId)) setErrors(current => ({...current, [sourceId]:reply.error || '克隆失败，请重试'})); return }
          const created = safeRoster([reply.service])?.[0]
          if (!created) { if (rosterRef.current.some(row => row.id === sourceId)) setErrors(current => ({...current, [sourceId]:'宿主返回的克隆连接无效，请重试'})); return }
          const newId = created.id
          channel.upsert(created)
          setActiveId(newId); setFocusedId(newId); focusTerminal(newId)
          // 落位已由宿主 admin.clone 的 placeAfter 完成；客户端不再重复读树/移动。
        } finally {
          if (actions.current.get(key) === operation) {
            actions.current.delete(key)
            setPending(current => ({...current, [key]:false}))
          }
        }
      })()
    },
    onReconnect: () => resumeService(service),
    onExitSplit: secondary ? () => { setActiveId(service.id); setFocusedId(service.id); setSplitId(undefined) } : undefined,
    onFind: () => setFindRequest({ id: service.id, sequence: ++findCounter.current }),
    onExport: () => {
      const text = terminalExporters.current.get(service.id)?.() ?? ''
      if (!text) return
      downloadTextFile(terminalExportFileName(service.name || service.id), text)
    },
    hasExport: () => (terminalExporters.current.get(service.id)?.() ?? '').length > 0,
  })

  return h('div', { className: 'remote-shell-root', style: { ...css.host, ...theme, position: 'relative', containerType: 'inline-size', containerName: 'remote-shell', fontSize: 13 }, onKeyDownCapture: (event: React.KeyboardEvent) => {
    const native = event.nativeEvent
    const findShortcut = native.ctrlKey && !native.altKey && !native.shiftKey && native.code === 'KeyF'
    if (!terminalShortcutAllowed(native.target, { editing: modalOpen.current || overlayDialog, overlay: modalOpen.current || overlayDialog })) {
      if (findShortcut) { event.preventDefault(); event.stopPropagation() }
      return
    }
    const delta = terminalSwitchDelta(native)
    if (!delta || (event.target as HTMLElement).closest('[aria-label="连接分组"]')) return
    event.preventDefault()
    event.stopPropagation()
    switchTerminal(delta)
  } },
    h(ChromeStyle),
    h('header', { className: 'remote-chrome remote-toolbar', style: { ...css.header, ...toolbarTopStyle } },
      // 展开态由左侧树承担连接信息，入口按钮不渲染（卸载即移出 Tab 序列与无障碍树）。
      listDocked ? null : h(ToolbarButton, { label: `终端列表 · ${services.length}`, ariaLabel: '切换终端列表', title: services.find(row => row.id === targetId)?.name, expanded: treeShown, pressed: treeShown, variant: 'top-icon', dataAction: 'drawer-list', onClick: () => setDrawerToggleSeq(sequence => sequence + 1) }),
      h(ToolbarButton, { ariaLabel: listDocked ? '收起连接树' : '展开连接树', title: listDocked ? '收起连接树' : '展开连接树', expanded: listDocked, pressed: treeShown, icon: h(IconSidebar, { collapsed: !listDocked }), variant: 'top-icon', dataAction: 'drawer-dock', onClick: () => setDrawerDockSeq(sequence => sequence + 1) }),
      h(ToolbarButton, { label: '新建', ariaLabel: '新建连接', icon: h(AddGlyph), primary: true, variant: 'cta', disabled: !connected || busy, onClick: () => openNewConnection() }),
      h('div', { 'data-toolbar-group': 'nav', style: toolbarNavGroupStyle },
        terminalInput ? h(ToolbarButton, { label: '批量', title: '批量执行命令', icon: IconBatch, variant: 'nav', dataView: 'batch', pressed: workspaceView === 'batch', disabled: !connected || !services.length, onClick: () => setWorkspaceView('batch') }) : null,
        h(ToolbarButton, { label: '记录', title: '执行记录', icon: IconRecords, variant: 'nav', dataView: 'operations', pressed: workspaceView === 'operations', onClick: () => setWorkspaceView('operations') }),
        h(ToolbarButton, { label: '终端', icon: IconTerminalNav, variant: 'nav', dataView: 'terminal', pressed: workspaceView === 'terminal', onClick: () => { if (!dirtyFiles.current.has(targetId || '') || window.confirm('文件有未保存内容，保留内容并切换到终端？')) setWorkspaceView('terminal') } }),
        h(ToolbarButton, { label: '文件', icon: IconFiles, variant: 'nav', dataView: 'files', pressed: workspaceView === 'files', onClick: () => setWorkspaceView('files') }),
        h(ToolbarButton, { label: '主机', title: '主机资产与健康总览', icon: IconHosts, variant: 'nav', dataView: 'hosts', pressed: workspaceView === 'hosts', onClick: () => setWorkspaceView('hosts') }),
      ),
      h('div', { 'data-toolbar-group': 'utility', style: toolbarUtilityGroupStyle },
        // 与 database 工作台一致：侧栏显示「弹出」，窗口页显示「收回」，同位置互斥。
        windowMode && onReturnDsh
          ? h(ToolbarButton, {
            ariaLabel: '收回 DSH', title: '收回 DSH：关闭独立窗口，回到侧边栏工作台',
            icon: h(ReturnWindowGlyph), variant: 'utility', dataAction: 'return-dsh', onClick: onReturnDsh,
          })
          : h(ToolbarButton, {
            ariaLabel: '在浏览器打开', title: '在浏览器打开终端工作台（独立窗口）',
            icon: h(OpenWindowGlyph), variant: 'utility', dataAction: 'open-window',
            onClick: () => { void openWorkbenchWindow(conversationId || 'workspace').catch(error => { window.alert(error instanceof Error ? error.message : '无法打开终端窗口。') }) },
          }),
        h('span', { 'aria-hidden': true, 'data-toolbar-sep': '', style: toolbarSeparatorStyle }),
        h(ToolbarButton, { ariaLabel: '缩小字号', title: `缩小字号（当前 ${fontSize}px）`, icon: IconFontDown, variant: 'utility', dataAction: 'font-down', disabled: fontSize <= MIN_FONT, onClick: () => setFontSize(size => clamp(size - 1, MIN_FONT, MAX_FONT)) }),
        h(ToolbarButton, { ariaLabel: '放大字号', title: `放大字号（当前 ${fontSize}px）`, icon: IconFontUp, variant: 'utility', dataAction: 'font-up', disabled: fontSize >= MAX_FONT, onClick: () => setFontSize(size => clamp(size + 1, MIN_FONT, MAX_FONT)) }),
        h('span', { 'aria-hidden': true, 'data-toolbar-sep': '', style: toolbarSeparatorStyle }),
        h(ToolbarButton, { ariaLabel: '使用说明', icon: h(GuideIcon, { size: 14 }), variant: 'utility', onClick: () => { drawerController.close(); onOpenGuide?.() } }),
      ),
    ),
    h(ConnectionDrawer, {
      open: drawer, tree: snapshot.connectionTree, ready: viewReady,
      preferences: snapshot.viewState?.listPreferences?.[viewportKey] ?? snapshot.viewState?.defaultListPreferences,
      onDocked: setListDocked, show: () => drawerController.toggle(true), toggleSeq: drawerToggleSeq, dockSeq: drawerDockSeq, onInteract: () => setFocusRequest(undefined),
      request: query, savePreferences: async preferences => { const reply = await query('workspace-list-preferences', { key: viewportKey, preferences }); if (reply.error) throw new Error(reply.error) },
      rows: drawerRows, active: targetId, connected, busy,
      dismiss: () => drawerController.close(),
      select: selectConnection,
      onOpen: id => {
        if (!selectConnection(id)) return
        const row = services.find(item => item.id === id)
        if (row && rowOpenResumes(statuses[id])) resumeService(row)
      },
      closeTerminals: ids => {
        if (ids.some(id => dirtyFiles.current.has(id)) && !window.confirm('连接中有未保存的文件内容，仍要关闭连接并丢弃内容？')) return
        const rows = ids.map(id => services.find(row => row.id === id)).filter((row): row is ServiceInfo => !!row)
        if (!rows.length) return
        setClosing(rows)
        drawerController.close()
      },
      openConnections: ids => {
        const rows = ids.map(id => services.find(row => row.id === id)).filter((row): row is ServiceInfo => !!row)
        if (!rows.length) return
        setActiveId(rows[0].id); setFocusedId(rows[0].id); focusTerminal(rows[0].id); drawerController.close()
        // 离线/出错的连接复用同一条 state 重连；需要补凭证的只开一个修复弹窗，其余保持离线。
        for (const row of rows) {
          if (row.status !== 'offline' && row.status !== 'error') continue
          if (resumeAction(row, clientOverlay?.handlesRepair) === 'repair') { setRepair(row); break }
          void sendAction('reconnect', row.id)
        }
      },
      deleteConnections: (ids, names) => { setDeleting({ ids, names }); setDeleteError(''); drawerController.close() },
      split: id => { setSplitId(id); setFocusedId(id); focusTerminal(id); drawerController.close() },
      create: () => { drawerController.close(); openNewConnection() },
      createInFolder: (parentId, parentPath) => {
        // 先收起旧的覆盖层会话（其 onDialog(false) 会清 pending），再写入本次分组的落组目标。
        overlayApi.current?.close()
        pendingFolder.current = parentId
        pendingPath.current = parentPath ? [...parentPath] : undefined
        drawerController.hideOverlays()
        openNewConnection()
      },
      onEdit: id => { void openConnectionEditor(id) },
      onClone: id => { void cloneConnection(id) },
      editableKind: overlayAvailable && clientOverlay ? clientOverlay.kind : undefined,
    }),
    editing ? (editing.type === 'docker'
      ? h(TerminalErrorBoundary, { label: '编辑连接', resetKey: editing.id, onReset: closeEditor }, h(DockerSessionPicker, {
        key: editing.id,
        request: query,
        busy, connected, result: formResult, mode: 'edit',
        initial: { ...editInitial(editing), engine: editing.engine === true, containerId: editing.containerId, containerName: editing.containerName },
        onEdit: () => setFormResult({ kind: 'idle' }),
        onClose: closeEditor,
        onTest: (values: import('../ssh-profiles.ts').SshProfileInput) => sendControl('test-ssh-connection', { ...values }),
        onCreate: values => { void saveConnectionEdit(values as unknown as Record<string, unknown>) },
      }))
      : h(TerminalErrorBoundary, { label: '编辑连接', resetKey: editing.id, onReset: closeEditor }, h(SshSessionPicker, {
        key: editing.id,
        request: query,
        busy, connected, result: formResult, mode: 'edit',
        initial: editInitial(editing),
        onEdit: () => setFormResult({ kind: 'idle' }),
        onClose: closeEditor,
        onTest: (values: import('../ssh-profiles.ts').SshProfileInput) => sendControl('test-ssh-connection', { ...values }),
        onCreate: (values: import('../ssh-profiles.ts').SshProfileInput) => { void saveConnectionEdit(values as unknown as Record<string, unknown>) },
      }))) : null,
    repair && clientOverlay?.handlesRepair?.(repair) && clientOverlay.Repair
      ? h(clientOverlay.Repair as React.FC<{ row: ServiceInfo; connected: boolean; close(): void; request(type: string, values?: Record<string, unknown>): Promise<ClientReply> }>, { row: repair, connected, close: () => setRepair(undefined), request: async (type, values) => { const reply = await gateway.send(type, values || {}, { scope: 'repair', timeout: type === 'reconnect' ? (clientOverlay?.cloneTimeout?.(repair.type) ?? 50000) : 50000 }); if (reply.type === 'reconnected' && !reply.error) { setErrors(current => ({ ...current, [repair.id]: '' })); setMessages(current => ({ ...current, [repair.id]: ['已建立新 Shell，原工作目录和运行状态不再保留', reply.warning || ''].filter(Boolean).join('；') })); } return reply } })
      : repair ? h(ConnectionRepair, { row: repair, connected, close: () => setRepair(undefined), request: async (type, values) => { const reply = await gateway.send(type, values || {}, { scope: 'repair', timeout: 50000, secret: typeof values?.password === 'string' ? values.password : undefined }); if (reply.type === 'reconnected' && !reply.error) { setErrors(current => ({ ...current, [repair.id]: '' })); setMessages(current => ({ ...current, [repair.id]: ['已建立新 Shell，原工作目录和运行状态不再保留', reply.passwordSaved ? '密码已加密保存' : '', reply.warning || ''].filter(Boolean).join('；') })); } return reply } }) : null,
    clientOverlay?.Host ? h(clientOverlay.Host as React.FC<OverlayPanelProps>, {
      conversationId, connected, request: query,
      hostUp: hostLink === 'up',
      hostError: hostLink === 'unavailable' ? HOST_UNAVAILABLE : hostLink === 'retrying' ? HOST_RETRY : hostLink === 'failed' ? HOST_FAILED : undefined,
      onAvailable: setOverlayAvailable,
      // 编辑面板自持弹窗仍走 onDialog；嵌入新建（embedCreate）由统一弹窗的 dialog 状态驱动。
      onDialog: open => { setOverlayDialog(open); if (open) { setDialog(false); drawerController.hideOverlays() } else drawerController.clearPending() },
      onCreated: handleOverlayCreated,
      onEdited: (_id, message) => setNotice(message),
      onBind: api => { overlayApi.current = api },
      embedCreate: {
        active: dialog && dialogType === 'finos',
        // 分组内新建时打开瞬间固化归属标记；openNewConnection 之前已设置好 pendingPath。
        folderPath: pendingPath.current,
        // 类型单选行已并入统一外框头部，内页不再重复渲染。
        onCancel: closeDialog,
        onCreated: (service) => handleOverlayCreated(service),
      },
    }) : null,
    closing?.length ? h(CloseTerminalDialog, {
      rows: closing, busy: closing.some(row => pending[`${row.id}:close-service`]) || pending[`close-service:${closing.map(row => row.id).join('\0')}`], error: errors[closing[0].id],
      cancel: () => setClosing(undefined), confirm: () => sendAction('close-service', closing[0].id, closing.length > 1 ? { serviceIds: closing.map(row => row.id) } : {}),
    }) : null,
    deleting ? h(DeleteConnectionDialog, {
      names: deleting.names, busy: deleteBusy, error: deleteError,
      cancel: () => { setDeleting(undefined); setDeleteError('') }, confirm: () => { void confirmDelete() },
    }) : null,
    hostLink === 'failed' ? h('div', { role: 'status', style: css.hint },
      `${HOST_FAILED}：${hostFailureDetail(snapshot.failure) || '自动重连已停止'}`,
      h('button', { style: compactButton, onClick: () => channel.retry() }, '重试连接')) : hostLink === 'retrying' ? h('div', { role: 'status', style: css.hint }, HOST_RETRY) : hostLink === 'unavailable' ? h('div', { role: 'status', style: css.hint }, HOST_UNAVAILABLE) : null,
    !!snapshot.migration?.length ? h('div', { role: 'status', style: css.hint }, `有 ${snapshot.migration.length} 条旧连接未导入`,
      h('button', { style: compactButton, onClick: () => setMigrationOpen(value => !value) }, migrationOpen ? '收起详情' : '查看详情'),
      h('button', { style: compactButton, disabled: migrationBusy || !connected, onClick: async () => { setMigrationBusy(true); try { const reply = await query('workspace-migration-retry'); if (reply.error) setNotice(reply.error) } finally { setMigrationBusy(false) } } }, '重试导入'),
      migrationOpen ? h('ul', { style: { maxHeight: 160, overflow: 'auto', overflowWrap: 'anywhere' } }, ...snapshot.migration.map((row, index) => h('li', { key: index }, row))) : null) : null,
    (notice || snapshot.notice) && !dialog ? h('div', { role: 'status', style: css.hint }, notice || snapshot.notice) : null,
    dialog ? h(ConnectionFrame, {
      title: '新建连接',
      // FinOS 内容驱动高度；SSH / Docker 沿用 560 / 80% 上限。
      fitContent: dialogType === 'finos',
      // 切类型时上边缘不动，只换下半部分内容。
      align: 'top',
      onClose: closeDialog,
      header: typeRow,
    },
      dialogType === 'docker' ? h(TerminalErrorBoundary, { label: 'Docker 容器', resetKey: formEpoch.current, onReset: closeDialog }, h(DockerSessionPicker, {
        key: 'docker',
        request: query,
        busy, connected, result: formResult, onEdit: () => setFormResult({ kind: 'idle' }),
        framed: true,
        onClose: closeDialog,
        onTest: (values: import('../ssh-profiles.ts').SshProfileInput) => sendControl('test-ssh-connection', { ...values }),
        onCreate: (values: import('../ssh-profiles.ts').SshProfileInput & { containerId: string; containerName?: string } | { engine: true; containerId: string; containerName?: string }) => sendControl('create-docker-session', { ...values, parentId: pendingFolder.current }),
      })) : dialogType === 'ssh' ? h(TerminalErrorBoundary, { label: 'SSH 连接', resetKey: formEpoch.current, onReset: closeDialog }, h(SshSessionPicker, {
        key: 'ssh',
        request: query,
        busy, connected, result: formResult, onEdit: () => setFormResult({ kind: 'idle' }),
        framed: true,
        onClose: closeDialog,
        onTest: (values: import('../ssh-profiles.ts').SshProfileInput) => sendControl('test-ssh-connection', { ...values }),
        onCreate: (values: import('../ssh-profiles.ts').SshProfileInput) => sendControl('create-ssh-session', { ...values, parentId: pendingFolder.current }),
      })) : null) : null,
    h('div', { ref: panesRef, 'data-tree-panes': true, 'data-workspace-view': workspaceView, style: { ...css.termHost, marginLeft: listDocked ? `var(${TREE_WIDTH_VAR}, ${TREE_WIDTH_DEFAULT}px)` : undefined } },
      h('div', { 'data-workspace-main': 'terminal', style: { height: '100%', display: workspaceView === 'terminal' ? 'block' : 'none' } },
      !services.length ? h(TerminalEmptyState, { connected, busy, onSsh: () => openNewConnection('ssh'), onDocker: () => openNewConnection('docker'), extra: overlayAvailable && clientOverlay ? { label: clientOverlay.emptyActionLabel, run: () => openNewConnection('finos') } : undefined }) : null,
      ...services.map(service => h('div', {
        key: service.id,
        onPointerDown: () => setFocusedId(service.id),
        onFocus: () => setFocusedId(service.id),
        style: { position: 'absolute', left: 0, right: 0, top: secondary && service.id === secondary ? topHalf : 0, height: secondary ? (service.id === secondary ? bottomHalf : topHalf) : '100%', display: service.id === activeId || service.id === secondary ? 'flex' : 'none', flexDirection: 'column', minHeight: 0, borderTop: service.id === secondary ? `1px solid ${colors.border}` : undefined },
      },
        workspaceView === 'terminal' ? renderChrome(service) : null,
        h('div', { 'data-terminal-content': service.id, style: { position: 'relative', flex: 1, minHeight: 0, minWidth: 0, display: workspaceView === 'terminal' ? 'block' : 'none' } },
          shouldMountTerminal(service.id, activeId, secondary, visitedTerminals) ? h(TerminalErrorBoundary, { label: `终端 ${service.name || service.id}`, resetKey: `${service.id}:${refreshes[service.id] || 0}` }, h(ShellTab, {
            serviceId: service.id,
            focusSequence: focusRequest?.id === service.id ? focusRequest.sequence : undefined,
            findSequence: findRequest?.id === service.id ? findRequest.sequence : undefined,
            registerExport: exporter => {
              if (exporter) terminalExporters.current.set(service.id, exporter)
              else terminalExporters.current.delete(service.id)
            },
            focusRequested: targetId === service.id && !modalOpen.current && (!drawer || listDocked),
            stream: streamPool.stream(conversationId, service.id),
            active: workspaceView === 'terminal' && (service.id === activeId || service.id === secondary) && visible !== false,
            terminalInput,
            logActive: logPanels[service.id] === true,
            fontSize, refreshVersion: refreshes[service.id] || 0,
            onSwitchTerminal: delta => switchTerminalRef.current(delta),
          })) : null,
          clientOverlay?.log && logPanels[service.id] && service.log
            ? h(TerminalErrorBoundary, { label: `日志 ${service.name || service.id}`, resetKey: `${service.id}:log` },
              h(clientOverlay.log.Panel, {
                serviceId: service.id,
                name: service.name || service.id,
                log: service.log,
                connection: service.status,
                request: (type: string, params?: Record<string, unknown>) => query(type, { serviceId: service.id, ...params }),
                onBack: () => setLogPanels(current => ({ ...current, [service.id]: false })),
                onClose: () => {
                  setLogPanels(current => ({ ...current, [service.id]: false }))
                  void sendAction('finos-log-close', service.id)
                },
              }))
            : null),
      )),
      secondary ? h('div', { role: 'separator', tabIndex: 0, 'aria-label': '调整上下终端高度', 'aria-orientation': 'horizontal', 'aria-valuenow': splitRatio, 'aria-valuemin': 25, 'aria-valuemax': 75,
        style: { position: 'absolute', left: 0, right: 0, top: splitTop !== undefined ? splitTop - 3 : `calc(${splitRatio}% - 3px)`, height: 6, background: colors.border, cursor: 'row-resize', zIndex: 5 },
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) },
        onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) return; const rect = panesRef.current?.getBoundingClientRect(); if (rect && rect.height) setSplitRatio(clamp((e.clientY - rect.top) / rect.height * 100, 25, 75)) },
        onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId) },
        onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setSplitRatio(value => clamp(value + (e.key === 'ArrowUp' ? -5 : 5), 25, 75)) } },
      }) : null,
      ),
      h('div', { 'data-workspace-main': 'files', style: { position: 'absolute', inset: 0, display: workspaceView === 'files' ? 'flex' : 'none', flexDirection: 'column', minHeight: 0, minWidth: 0 } },
        workspaceView === 'files' && hostService ? h('div', { key: `files-chrome:${hostService.id}`, style: { flex: 'none', minHeight: 0 } }, renderChrome(hostService)) : null,
        h(FilesWorkspace, {
          services,
          activeServiceId: hostService?.id ?? targetId,
          visible: workspaceView === 'files',
          connected, request: query, receive: receiveFiles, onDirty: onFileDirty,
          onGoToTerminal: openFileTerminal,
        })),
      h('div', { 'data-workspace-main': 'batch', style: { height: '100%', display: workspaceView === 'batch' ? 'block' : 'none' } },
        h(MemoBatchPanel, { services, tree: snapshot.connectionTree, connected, snapshot: batch, history: batchHistory, request: query, close: closeToTerminal })),
      h('div', { 'data-workspace-main': 'operations', style: { height: '100%', display: workspaceView === 'operations' ? 'block' : 'none' } },
        h(MemoOperationPanel, { records: snapshot.operations, services, connected, request: query, close: closeToTerminal })),
      h('div', { 'data-workspace-main': 'hosts', style: { height: '100%', display: workspaceView === 'hosts' ? 'block' : 'none' } },
        h(MemoHostPanel, {
          service: hostService, groupPath: hostGroupPath, connected, terminalInput,
          error: hostService ? (errors[hostService.id] || connectionErrors[hostService.id]) : undefined,
          message: hostService ? messages[hostService.id] : undefined,
          records: operationRecords,
          traces: hostService ? (agentTraces[hostService.id] || EMPTY_TRACES) : EMPTY_TRACES,
          pendingReconnect: hostService ? !!pending[`${hostService.id}:reconnect`] : false,
          onReconnect: onHostReconnect,
          onOpenFiles: onHostOpenFiles,
          onOpenRecords: onHostOpenRecords,
          onCreate: onHostCreate,
          close: closeToTerminal,
        })),
    ),
    !terminalInput ? h('div', { style: css.hint }, '当前配置为只读，键盘输入已禁用') : null,
  )
}

const h = React.createElement
const EMPTY_TRACES: readonly never[] = []
const MemoBatchPanel = React.memo(BatchPanel)
const MemoOperationPanel = React.memo(OperationPanel)
const MemoHostPanel = React.memo(HostPanel)

function folderPathFor(tree: TreeSnapshot | undefined, serviceId?: string): string[] {
  if (!tree || !serviceId) return []
  const visit = (nodes: typeof tree.tree.roots, path: string[]): string[] | undefined => {
    for (const node of nodes) {
      if (node.kind === 'folder') {
        const found = visit(node.children, [...path, node.name])
        if (found) return found
      } else if (node.serviceId === serviceId) return path
    }
    return undefined
  }
  return visit(tree.tree.roots, []) ?? []
}

const css: Record<string, React.CSSProperties> = {
  host: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: colors.bg, color: colors.text, fontFamily: '"Segoe UI","Microsoft YaHei UI","PingFang SC","Noto Sans SC",system-ui,sans-serif' },
  header: { flex: 'none', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-start', alignItems: 'center', gap: 4, minHeight: 32, padding: '4px 8px', borderBottom: `1px solid ${colors.border}` },
  termHost: { flex: 1, minHeight: 0, position: 'relative' },
  hint: { flex: 'none', padding: '6px 12px', borderTop: `1px solid ${colors.border}`, color: colors.muted, fontSize: 11 },
}
