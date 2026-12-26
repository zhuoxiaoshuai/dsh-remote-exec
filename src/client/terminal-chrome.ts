import React, { useEffect, useRef, useState } from 'react'
import type { RosterService, TerminalLogState } from '../protocol.ts'
import { themeCss, treeColors } from './theme.ts'
import { CONFIRM_DIALOG_WIDTH, DIALOG_MAX_HEIGHT, DangerButton, DialogShell, TonalButton, dialogCss, useDialogMaxHeight } from './dialog-kit.ts'
import { compactButton, colors, Feedback, StatusLine, errorSummary } from './ui.ts'
import { connectionText } from './connection-text.ts'
import { useDismissOnOutside } from './use-dismiss.ts'
import { CommandBlock, ConnectionTypeIcon, IconChevron, IconSpark, IconX, OperatorBadge, OutputBlock, StatusPill, WorkspaceStyle, type Tone } from './workspace-ui.ts'
import { clientOverlay } from '#overlay/client'
import { SearchHighlight } from './search-highlight.ts'
const h = React.createElement
/** 终端头部线性图标统一 16 视图盒、currentColor 描边，与设计稿的 12–14px 图标对齐。 */
function outlineIcon(size: number, strokeWidth: number, ...children: React.ReactNode[]): React.ReactElement {
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false, style: { flexShrink: 0, display: 'block' } }, ...children)
}
const USER_ICON = outlineIcon(12, 1.4, h('circle', { key: 'head', cx: 8, cy: 5.1, r: 2.3 }), h('path', { key: 'body', d: 'M3.6 13.1c.4-2.5 2.1-3.9 4.4-3.9s4 1.4 4.4 3.9' }))
const COPY_ICON = outlineIcon(14, 1.3, h('rect', { key: 'back', x: 5.4, y: 5.4, width: 7.8, height: 7.8, rx: 1.5 }), h('path', { key: 'front', d: 'M10.6 5.4V4.1c0-.8-.7-1.5-1.5-1.5H4.1c-.8 0-1.5.7-1.5 1.5v5c0 .8.7 1.5 1.5 1.5h1.3' }))
const LOG_ICON = outlineIcon(14, 1.3, h('rect', { key: 'frame', x: 2.2, y: 3, width: 11.6, height: 10, rx: 2 }), h('path', { key: 'lines', d: 'M4.7 6.4h6.6M4.7 9.4h4' }))
const CLONE_ICON = outlineIcon(14, 1.3, h('rect', { key: 'back', x: 2.4, y: 4.4, width: 7.8, height: 9.2, rx: 1.5 }), h('path', { key: 'front', d: 'M5.8 2.4h6.2c.9 0 1.6.7 1.6 1.6v6.4' }))
const SEARCH_ICON = outlineIcon(14, 1.3, h('circle', { key: 'lens', cx: 7, cy: 7, r: 4.2 }), h('path', { key: 'handle', d: 'm10.2 10.2 3 3' }))
const MORE_ICON = outlineIcon(14, 1.4, ...[3.2, 8, 12.8].map(cx => h('circle', { key: cx, cx, cy: 8, r: 1, fill: 'currentColor', stroke: 'none' })))
const terminalMenuItemStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6, height: 28, padding: '0 8px', borderRadius: 4, border: 0,
  background: 'transparent', color: colors.text, fontSize: 11.5, fontWeight: 500, textAlign: 'left', whiteSpace: 'nowrap', cursor: 'pointer',
}

/** 头部操作按钮：白底细描边，与设计稿的 .control-btn 一致。 */
const headerButton: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, height: 26, padding: '0 9px 0 7px',
  borderRadius: 7, border: `1px solid ${colors.border}`, background: colors.panel, color: colors.text,
  fontSize: 11, fontWeight: 500, lineHeight: '16px', whiteSpace: 'nowrap', cursor: 'pointer', flex: 'none',
  boxShadow: '0 1px 1px rgba(16,24,40,.02)',
}
const iconClusterStyle: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 1, height: 26, padding: 1, borderRadius: 7,
  border: `1px solid ${colors.border}`, background: colors.panel, boxShadow: '0 1px 1px rgba(16,24,40,.02)', flex: 'none', boxSizing: 'border-box',
}
const iconClusterButtonStyle: React.CSSProperties = {
  width: 24, height: 22, borderRadius: 5, border: 0, padding: 0, background: 'transparent',
  color: `color-mix(in srgb, ${colors.text} 55%, ${colors.muted})`, display: 'grid', placeItems: 'center', cursor: 'pointer', flex: 'none',
}

export type TabStatus = 'connecting' | 'online' | 'offline' | 'error'
export const controlLabel = (mode?: string): string => mode === 'agent' ? 'AI' : mode === 'human' ? '人工' : '空闲'
export const connectionLabel = (status?: string): string => ({ online: '已连接', offline: '已断开', connecting: '连接中', error: '连接失败' }[status || ''] || '等待连接')
export const controlActionLabel = (mode?: string, pending = false): string => pending ? '处理中…' : mode === 'human' ? '归还' : '接管'
export const statusColor = (status?: string): string => status === 'online' ? colors.ok : status === 'offline' ? colors.muted : status === 'error' ? colors.dangerText : treeColors.connecting

/** Hover / title text for a roster row: identity plus SSH address when present. */
export function serviceTooltip(service: { id: string; name?: string; type?: string; host?: string; user?: string; port?: number; namespace?: string; containerName?: string; engine?: boolean }): string {
  const address = service.type === 'docker' && service.engine ? '本机' : (service.type === 'ssh' || service.type === 'docker') && service.user && service.host ? `${service.user}@${service.host}:${service.port ?? 22}` : ''
  return [service.namespace, service.name || service.id, address, service.type === 'docker' ? service.containerName : ''].filter(Boolean).join(' · ')
}

export function nextActive(previous: { id: string }[], next: { id: string }[], active?: string): string | undefined {
  if (next.some(row => row.id === active)) return active
  const index = previous.findIndex(row => row.id === active)
  const live = new Set(next.map(row => row.id))
  return previous.slice(index + 1).find(row => live.has(row.id))?.id
    ?? previous.slice(0, Math.max(index, 0)).reverse().find(row => live.has(row.id))?.id ?? next[0]?.id
}

/** Cycle the roster: +1 next, -1 previous. A single terminal is returned unchanged. */
export function cycleTerminalId(ids: string[], current: string | undefined, delta: number): string | undefined {
  if (!ids.length) return undefined
  const step = delta < 0 ? -1 : 1
  const index = ids.indexOf(current || '')
  if (index < 0) return ids[0]
  return ids[(index + step + ids.length) % ids.length]
}

/** Alt+Backquote (中文键盘常打出 ·) next, Alt+Shift+Backquote previous. */
export function terminalSwitchDelta(event: { type?: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey?: boolean; code: string }): 1 | -1 | undefined {
  if (event.type && event.type !== 'keydown') return
  if (!event.altKey || event.ctrlKey || event.metaKey) return
  if (event.code === 'Backquote') return event.shiftKey ? -1 : 1
}

/** Keep a visible split pair; replace only the focused pane when the target is hidden. */
export function nextVisibleTerminal(input: { ids: string[]; current?: string; active?: string; secondary?: string; delta: number }): { focus: string; active?: string; split?: string } | undefined {
  const id = cycleTerminalId(input.ids, input.current, input.delta)
  if (!id || id === input.current) return undefined
  if (id === input.active || id === input.secondary) return { focus: id }
  if (input.current === input.secondary && input.secondary) return { focus: id, split: id }
  return { focus: id, active: id }
}

export function ChromeStyle(): React.ReactElement {
  return h('style', {}, `${themeCss}${dialogCss}
/* 只提亮图标：对按钮整体加 filter 会禁用子树的 LCD 文本抗锯齿，悬停时文字会突然发虚。 */
.remote-chrome button:hover:not(:disabled) svg{filter:brightness(1.25)}
.remote-chrome button:focus-visible,.remote-chrome input:focus-visible,.remote-chrome summary:focus-visible{outline:2px solid ${colors.accent};outline-offset:2px}
.remote-chrome button:disabled{opacity:.45;cursor:default}
.remote-chrome input{min-width:0}.remote-chrome input[aria-invalid="true"]{border-color:${colors.dangerText}}
.remote-address-fields{display:grid;grid-template-columns:minmax(0,1fr) 88px;gap:12px}
@container remote-shell (max-width:359px){.remote-address-fields{grid-template-columns:minmax(0,1fr)}}`)

}

export interface TerminalIdentityProps {
  id: string
  name?: string
  type?: string
  namespace?: string
  /** SSH / Docker 地址信息，供连接行第二行使用。 */
  host?: string
  user?: string
  port?: number
  /** Docker 容器名，远端与本机 engine 都用它做次级信息。 */
  containerName?: string
  /** Docker 本机 engine 标记，第二行显示「本机」。 */
  engine?: boolean
  /** 连接树使用两行块；终端标题栏保持单行。 */
  compact?: boolean
  /** 追加在第二行末尾的状态词（未保存）。 */
  note?: string
  /** 连接树搜索词：仅紧凑两行块使用，高亮名称与第二行元信息。 */
  highlight?: string
}

/** 第二行次级信息：SSH 地址、Docker 容器名（本机 engine 带「本机」前缀）或命名空间。 */
export function identityMeta(service: { type?: string; host?: string; user?: string; port?: number; containerName?: string; engine?: boolean; namespace?: string }): string {
  const address = service.user && service.host ? `${service.user}@${service.host}:${service.port ?? 22}` : ''
  if (service.type === 'docker') {
    if (service.engine) return ['本机', service.containerName].filter(Boolean).join(' · ')
    // 容器名比地址更有辨识度，缺失时才退回 user@host:port。
    return service.containerName || address
  }
  return service.type === 'ssh' ? address : service.namespace || ''
}

/** 连接树第一行：名称 13/500/16，超出末尾省略。 */
export const treeNameLine: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, fontWeight: 500, lineHeight: '16px', color: colors.text }

/** 连接树第二行：类型 + 元信息 11/400/12，弱化色，同样截断。 */
export const treeMetaLine: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11, fontWeight: 400, lineHeight: '12px', color: colors.muted }

export function TerminalIdentity(p: TerminalIdentityProps): React.ReactElement {
  const kind = p.type === 'ssh' ? 'SSH' : p.type === 'docker' ? 'Docker' : clientOverlay?.kindLabel(p.type) || '终端'
  if (p.compact) {
    // 连接树两行块：第一行名称，第二行「类型 · 元信息」；第二行永不为空，保证行高稳定。
    const meta = identityMeta(p)
    const mono = p.type === 'ssh' || p.type === 'docker'
    return h('span', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 } },
      h('span', { title: p.name || p.id, style: treeNameLine }, h(SearchHighlight, { text: p.name || p.id, query: p.highlight })),
      h('span', { title: serviceTooltip(p), style: treeMetaLine },
        h('span', { 'data-terminal-kind': kind, style: { fontWeight: 500 } }, h(SearchHighlight, { text: kind, query: p.highlight })),
        meta ? h('span', {
          'data-terminal-meta': meta,
          'data-terminal-namespace': p.namespace || undefined,
          style: mono ? { fontFamily: 'Cascadia Mono, Consolas, "Microsoft YaHei UI", "PingFang SC", monospace' } : undefined,
        }, h(SearchHighlight, { text: ` · ${meta}`, query: p.highlight })) : null,
        p.note ? h('span', { 'data-terminal-note': p.note }, h(SearchHighlight, { text: ` · ${p.note}`, query: p.highlight })) : null))
  }
  return h(React.Fragment, {},
    h('span', { 'data-terminal-icon': p.type || 'terminal', style: { display: 'inline-flex', alignItems: 'center', color: colors.muted, marginRight: 7, flexShrink: 0 } },
      h(ConnectionTypeIcon, { type: p.type, size: 16 })),
    p.namespace ? h('span', { 'data-terminal-namespace': p.namespace, style: { color: colors.muted, background: `color-mix(in srgb, ${colors.border} 38%, ${colors.panel})`, borderRadius: 4, padding: '1px 5px', fontSize: 10.5, fontWeight: 500, marginRight: 6, flexShrink: 0 } }, p.namespace) : null,
    h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: colors.text, fontSize: 13.5, fontWeight: 600, letterSpacing: '-.005em', lineHeight: '18px' } }, p.name || p.id))
}

export interface AgentTraceRow {
  runId: string
  purpose: string
  command: string
  status: string
  time: string
  exitCode?: number | null
  summary?: string
}

export interface TerminalPaneChromeProps {
  service: RosterService
  focused: boolean
  status?: string
  mode?: string
  connected: boolean
  terminalInput: boolean
  split: boolean
  traces: AgentTraceRow[]
  pendingTakeover?: boolean
  pendingReconnect?: boolean
  pendingClone?: boolean
  error?: string
  message?: string
  commandRisk?: { state: string; command: string }
  /** 只读日志旁路状态；缺省时不渲染日志按钮（老宿主行为不变）。 */
  log?: TerminalLogState
  pendingLog?: boolean
  extra?: React.ReactNode
  onFocus(): void
  onOpenList(): void
  onControl(): void
  onCopy(): void
  onToggleLog?(): void
  onReconnect?(): void
  onClone?(): void
  onExitSplit?(): void
  /** 打开终端内查找栏；缺省时不渲染查找按钮（老调用方不变）。 */
  onFind?(): void
  /** 导出当前终端回滚缓冲；缺省时不渲染更多菜单。 */
  onExport?(): void
  /** 打开菜单时判断当前缓冲是否有可导出内容。 */
  hasExport?(): boolean
}

export interface CopyInfoPopoverProps {
  text: string
  onCopy(): void
  onClose(): void
}

/** 连接信息浮层：只读展示，复制仍走点击事件内的剪贴板调用。 */
export function CopyInfoPopover(p: CopyInfoPopoverProps): React.ReactElement {
  return h('div', {
    role: 'dialog', 'aria-label': '连接信息',
    style: { position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 20, width: 'max-content', minWidth: 190, maxWidth: 320, padding: 8, borderRadius: 6, border: `1px solid ${colors.border}`, background: colors.panel, boxShadow: '0 8px 24px rgba(0,0,0,.35)', display: 'flex', flexDirection: 'column', gap: 6 },
  },
  h('pre', { style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12, lineHeight: 1.55, color: colors.text, fontFamily: 'Cascadia Mono, Consolas, "Microsoft YaHei UI", "PingFang SC", monospace' } }, p.text),
  h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 6 } },
    h('button', { type: 'button', onClick: p.onClose, style: compactButton }, '关闭'),
    h('button', { type: 'button', onClick: p.onCopy, style: compactButton }, '复制')))
}

/** 接管/归还通常在本地宿主上一个来回就完成：短于这个时间的 pending 不改变外观，避免闪一下。 */
const CONTROL_PENDING_DELAY_MS = 150
export const logActionLabel = (log?: TerminalLogState, pending = false): string =>
  pending || log?.state === 'connecting' || log?.state === 'reconnecting' || log?.state === 'stopping' ? '日志…'
    : log?.state === 'error' ? '重试' : '日志'
export const logActionTitle = (log?: TerminalLogState, name = '终端'): string =>
  log?.state === 'error' ? `日志失败：${log.error || '未知原因'}（点击重试）`
    : log?.active ? '日志跟随中，按 Ctrl+C 退出' : `查看 ${name} 的实时日志`

/** 只有 pending 持续超过 delay 才返回 true；瞬时完成的操作不触发忙碌外观。 */
function useDelayedFlag(value: boolean, delay: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!value) { setShown(false); return }
    const timer = setTimeout(() => setShown(true), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  // 结束的那一帧立刻回到常态，不等 effect 再清一次，避免收尾时多闪一帧。
  return value && shown
}

/** One wrapping chrome row plus optional risk / status notices for a visible pane. */
export function TerminalPaneChrome(p: TerminalPaneChromeProps): React.ReactElement {
  const name = p.service.name || p.service.id
  const copyLabel = `复制信息：${name}`
  const [copyOpen, setCopyOpen] = useState(false)
  const [traceOpen, setTraceOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [exportEmpty, setExportEmpty] = useState(false)
  const barRef = useRef<HTMLDivElement | null>(null)
  const traceAnchorRef = useRef<HTMLSpanElement | null>(null)
  const moreAnchorRef = useRef<HTMLSpanElement | null>(null)
  const moreToggleRef = useRef<HTMLButtonElement | null>(null)
  /** pending 立即禁用防重复，但忙碌外观延迟出现：本地快速完成时按钮不再闪一下。 */
  const controlPending = !!p.pendingTakeover
  const controlPendingShown = useDelayedFlag(controlPending, CONTROL_PENDING_DELAY_MS)
  // 点击浮层以外区域即收起，避免浮层长期盖住终端。
  useDismissOnOutside(barRef, copyOpen, () => setCopyOpen(false), { resize: false })
  useDismissOnOutside(traceAnchorRef, traceOpen, () => setTraceOpen(false), { resize: false })
  useDismissOnOutside(moreAnchorRef, moreOpen, () => setMoreOpen(false), { resize: false })
  useEffect(() => {
    if (!moreOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setMoreOpen(false)
      moreToggleRef.current?.focus()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [moreOpen])
  const toggleMore = (): void => {
    setMoreOpen(open => {
      const next = !open
      if (next) setExportEmpty(!p.hasExport || !p.hasExport())
      return next
    })
  }
  const reconnect = p.onReconnect && (['offline', 'error'].includes(p.status || '') || p.pendingReconnect)
  const statusTint = statusColor(p.status)
  const statusPillStyle: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: 5, height: 22, padding: '0 7px', borderRadius: 6,
    background: `color-mix(in srgb, ${statusTint} 8%, ${colors.panel})`, color: statusTint,
    fontSize: 10.5, fontWeight: 600, lineHeight: '16px', whiteSpace: 'nowrap',
    boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${statusTint} 22%, transparent)`,
  }
  const titleButtonStyle: React.CSSProperties = {
    border: 0, background: 'transparent', color: colors.text, display: 'flex', alignItems: 'center',
    flex: '0 1 auto', maxWidth: 'min(240px, 100%)', minWidth: 0, textAlign: 'left',
    overflow: 'hidden', whiteSpace: 'nowrap', cursor: 'pointer', fontSize: 13, padding: 0,
  }
  const actionsStyle: React.CSSProperties = {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-start',
    gap: 5, flexShrink: 0, minWidth: 0,
  }
  // 头部只保留一颗复制按钮：点开连接信息浮层，不直接写剪贴板。
  const copyAction = { type: 'button' as const, className: 're-term-icbtn', title: copyLabel, 'aria-label': copyLabel, 'aria-expanded': copyOpen, disabled: !p.connected, onClick: () => setCopyOpen(open => !open), style: iconClusterButtonStyle }
  return h('aside', { 'data-terminal-controls': p.service.id, style: { flexShrink: 0, maxHeight: '65%', overflow: 'visible' } },
    h('div', { className: 'remote-chrome re-ws', style: { padding: 0, background: colors.panel, borderLeft: `2px solid ${p.focused ? colors.accent : 'transparent'}`, borderBottom: `1px solid ${colors.border}`, flexShrink: 0, color: colors.text } },
      h(WorkspaceStyle),
      h('div', { ref: barRef, style: { position: 'relative', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-start', alignItems: 'center', gap: 8, minHeight: 45, padding: '0 10px 0 12px' } },
        h('button', { type: 'button', title: serviceTooltip(p.service), onClick: () => { p.onFocus(); p.onOpenList() }, style: titleButtonStyle },
          h(TerminalIdentity, { id: p.service.id, name: p.service.name, type: p.service.type, namespace: p.service.namespace })),
        h('span', { role: 'status', style: { flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' } },
          h('span', { 'data-connection-state': p.status || '', style: statusPillStyle },
            h('span', { 'aria-hidden': true, style: { width: 5, height: 5, borderRadius: '50%', background: statusTint, display: 'block', flexShrink: 0 } }),
            connectionLabel(p.status)),
          h('span', { 'data-control-state': p.mode || 'idle', style: { fontSize: 10.5, lineHeight: '16px', color: colors.muted, padding: '0 2px' } }, controlLabel(p.mode))),
        h('span', { 'data-terminal-actions-divider': '', 'aria-hidden': true, style: { width: 1, height: 14, borderRadius: 1, background: colors.border, flex: 'none' } }),
        h('div', { 'data-terminal-actions': '', style: actionsStyle },
          p.terminalInput ? h('button', {
            type: 'button', className: 're-term-ctrl', title: p.mode === 'human' ? '归还终端（交还 AI）' : '接管终端', disabled: !p.connected,
            'aria-disabled': controlPending || undefined, 'aria-busy': controlPending || undefined, onClick: p.onControl,
            style: { ...headerButton, ...(controlPending ? { cursor: 'default' } : {}), ...(controlPendingShown ? { opacity: 0.6 } : {}) },
          }, USER_ICON, h('span', {}, controlActionLabel(p.mode, controlPendingShown))) : null,
          h('span', { 'data-terminal-icon-cluster': '', style: iconClusterStyle },
            h('button', copyAction, COPY_ICON),
            p.onToggleLog ? h('button', {
              type: 'button', className: 're-term-icbtn',
              'data-terminal-log': p.log?.state || 'idle',
              'aria-pressed': p.log?.active || undefined,
              'aria-busy': p.pendingLog || p.log?.state === 'connecting' || p.log?.state === 'reconnecting' || p.log?.state === 'stopping' || undefined,
              title: logActionTitle(p.log, name),
              'aria-label': `查看日志 ${name}`,
              disabled: !p.connected || !!p.pendingLog || p.log?.state === 'stopping',
              onClick: p.onToggleLog,
              style: iconClusterButtonStyle,
            }, LOG_ICON) : null,
            p.onClone ? h('button', { type: 'button', className: 're-term-icbtn', title: `克隆终端 ${name}`, 'aria-label': `克隆终端 ${name}`, disabled: !p.connected || !!p.pendingClone, onClick: p.onClone, style: iconClusterButtonStyle }, CLONE_ICON) : null),
          h('span', { ref: traceAnchorRef, style: { position: 'relative', display: 'flex', flex: 'none' } },
            h(AgentTraceTrigger, { entries: p.traces, open: traceOpen, onToggle: () => setTraceOpen(open => !open) }),
            h(AgentTracePanel, { entries: p.traces, open: traceOpen, onClose: () => setTraceOpen(false) })),
          p.onFind ? h('button', {
            type: 'button', className: 're-term-icbtn', 'data-terminal-find-toggle': '',
            title: '查找输出 (Ctrl+F)', 'aria-label': `查找 ${name}`, disabled: !p.connected,
            onClick: p.onFind, style: { ...headerButton, width: 26, padding: 0 },
          }, SEARCH_ICON) : null,
          p.onExport ? h('span', { ref: moreAnchorRef, style: { position: 'relative', display: 'flex', flex: 'none' } },
            h('button', {
              type: 'button', ref: moreToggleRef, className: 're-term-icbtn', 'data-terminal-more-toggle': '',
              title: '更多', 'aria-label': `更多 ${name}`, 'aria-haspopup': 'menu', 'aria-expanded': moreOpen,
              onClick: toggleMore, style: { ...headerButton, width: 26, padding: 0 },
            }, MORE_ICON),
            moreOpen ? h('div', {
              role: 'menu', 'aria-label': '终端更多操作', 'data-terminal-more-menu': '', className: 're-ws-fade',
              style: { position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 25, minWidth: 176, padding: 4, borderRadius: 6, border: `1px solid ${colors.border}`, background: colors.panel, boxShadow: '0 8px 24px rgba(0,0,0,.35)', display: 'flex', flexDirection: 'column', gap: 2 },
            },
              h('button', {
                type: 'button', role: 'menuitem', 'data-terminal-export': '',
                disabled: exportEmpty, onClick: () => { setMoreOpen(false); p.onExport?.() },
                style: terminalMenuItemStyle,
              }, '导出终端输出 (.txt)'),
              h('div', { style: { padding: '4px 8px 2px', fontSize: 9.5, lineHeight: 1.45, color: colors.muted } }, '仅当前回滚缓冲，不含完整日志')) : null) : null,
          p.split && p.onExitSplit ? h('button', { type: 'button', className: 're-term-ctrl', title: '退出分屏，保留此终端', 'aria-label': `单独显示 ${name}`, onClick: p.onExitSplit, style: { ...headerButton, padding: '0 7px' } }, '□') : null,
          reconnect ? h('button', { type: 'button', className: 're-term-ctrl', 'aria-label': `重新连接 ${name}`, disabled: !p.connected || !!p.pendingReconnect, onClick: p.onReconnect, style: { ...headerButton, padding: '0 9px' } }, p.pendingReconnect ? '连接中…' : '重新连接') : null),
        copyOpen && p.connected ? h(CopyInfoPopover, { text: connectionText(p.service), onCopy: p.onCopy, onClose: () => setCopyOpen(false) }) : null)),
    p.commandRisk && !['approved', 'full-access'].includes(p.commandRisk.state) ? h('div', { role: 'status', 'data-command-risk': p.commandRisk.state, style: { background: colors.dangerBg, color: colors.dangerText, borderLeft: `3px solid ${colors.dangerText}`, padding: '8px 12px', maxHeight: 110, overflow: 'auto', flexShrink: 0, fontSize: 12 } },
      h('strong', null, p.commandRisk.state === 'pending' ? '风险命令 · 等待人工授权' : p.commandRisk.state === 'denied' ? '危险命令 · 已被策略拒绝（未执行，无审批通道）' : '风险命令 · 未执行'),
      h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '6px 0 0' } }, p.commandRisk.command)) : null,
    (() => {
      if (p.error) {
        const summary = errorSummary(p.error, clientOverlay?.errorLabels)
        return h(StatusLine, { tone: 'error', message: summary, detail: p.error !== summary ? p.error : undefined })
      }
      return p.message ? h(StatusLine, { tone: 'info', message: p.message }) : null
    })(),
    p.extra ? h('div', { className: 'remote-chrome', style: { padding: '6px 12px', flexShrink: 0, alignSelf: 'flex-start', width: '100%', boxSizing: 'border-box' } }, p.extra) : null)
}

export function TerminalEmptyState(p: { connected: boolean; busy: boolean; onSsh(): void; onDocker(): void; extra?: { label: string; run(): void } }): React.ReactElement {
  const action: React.CSSProperties = { border: `1px solid ${colors.accent}`, background: colors.accent, color: '#0b1729', borderRadius: 8, padding: '10px 20px', whiteSpace: 'nowrap', width: 'auto', cursor: 'pointer' }
  return h('div', { className: 'remote-chrome', style: { height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24, boxSizing: 'border-box', color: colors.text } },
    h('div', { style: { fontSize: 32, color: colors.muted, marginBottom: 8 } }, '>_'),
    h('strong', { style: { fontSize: 16 } }, '打开一个远程终端'),
    h('span', { style: { fontSize: 12, color: colors.muted, textAlign: 'center' } }, 'SSH 或 Docker 容器，与 AI 共享终端'),
    h('div', { style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 8 } },
      h('button', { type: 'button', disabled: !p.connected || p.busy, onClick: p.onSsh, style: action }, 'SSH 连接'),
      h('button', { type: 'button', disabled: !p.connected || p.busy, onClick: p.onDocker, style: action }, 'Docker 容器'),
      p.extra ? h('button', { type: 'button', disabled: !p.connected || p.busy, onClick: p.extra.run, style: action }, p.extra.label) : null))
}

function closeImpact(type?: string): string {
  if (type === 'ssh') return '断开 SSH 并结束此共享 Shell'
  if (type === 'docker') return '结束这次容器终端，容器会继续运行'
  return clientOverlay?.closeHint(type) || '结束此共享 Shell'
}

export function closeTerminalMessage(rows: { id?: string; name?: string; type?: string }[]): string {
  if (rows.length === 1) {
    const row = rows[0]
    const impact = closeImpact(row.type)
    return `关闭“${row.name || row.id}”会${impact}。其中的任务会结束；保存的连接仍保留在连接列表，可再次打开。`
  }
  const types = new Set(rows.map(row => row.type))
  const impact = [
    types.has('ssh') ? 'SSH 会断开并结束共享 Shell' : '',
    types.has('docker') ? '容器终端只结束这次 exec，容器继续运行' : '',
    [...types].filter(type => type !== 'ssh' && type !== 'docker').map(type => closeImpact(type)).filter(text => text && text !== '结束此共享 Shell').join('；'),
  ].filter(Boolean).join('；')
  const names = rows.map(row => row.name || row.id)
  const shown = names.slice(0, 8).join('、')
  const extra = names.length > 8 ? ` 等 ${names.length} 个` : ''
  return `关闭这 ${rows.length} 个终端（${shown}${extra}）。${impact}。其中的任务会结束；保存的连接仍保留在连接列表，可再次打开。`
}

/** 删除只移除保存记录，不结束任何已打开的终端——文案必须与宿主行为严格一致。 */
export function deleteConnectionMessage(names: string[]): string {
  if (names.length === 1) return `移除“${names[0]}”的保存记录，操作不可撤销；已打开的终端不受影响。`
  const shown = names.slice(0, 8).join('、')
  const extra = names.length > 8 ? ` 等 ${names.length} 个` : ''
  return `移除这 ${names.length} 条保存的连接记录（${shown}${extra}），操作不可撤销；已打开的终端不受影响。`
}

export function DeleteConnectionDialog(p: { names: string[]; busy: boolean; error?: string; cancel(): void; confirm(): void }): React.ReactElement {
  const many = p.names.length > 1
  const maxHeight = useDialogMaxHeight(DIALOG_MAX_HEIGHT)
  const footer = h(React.Fragment, {},
    h('div', { className: 're-dialog-foot-left' }),
    h('div', { className: 're-dialog-foot-actions' },
      h(TonalButton, { onClick: p.cancel, disabled: p.busy }, '取消'),
      h(DangerButton, { onClick: p.confirm, disabled: p.busy }, p.busy ? '删除中…' : '删除')))
  return h(DialogShell, {
    title: many ? `删除 ${p.names.length} 条连接记录` : '删除连接记录',
    titleId: 'remote-delete-title',
    width: CONFIRM_DIALOG_WIDTH,
    maxHeight,
    busy: p.busy,
    shell: 'floating',
    onClose: p.cancel,
    footer,
  },
  h('p', { style: { margin: 0, overflowWrap: 'anywhere', fontSize: 12, lineHeight: 1.6 } }, deleteConnectionMessage(p.names)),
  p.error ? h(Feedback, { message: p.error, summary: '删除失败，请稍后重试', style: { fontSize: 12 } }) : null)
}

export function CloseTerminalDialog(p: { rows: { id: string; name?: string; type?: string }[]; busy: boolean; error?: string; cancel(): void; confirm(): void }): React.ReactElement {
  const many = p.rows.length > 1
  const maxHeight = useDialogMaxHeight(DIALOG_MAX_HEIGHT)
  const footer = h(React.Fragment, {},
    h('div', { className: 're-dialog-foot-left' }),
    h('div', { className: 're-dialog-foot-actions' },
      h(TonalButton, { onClick: p.cancel, disabled: p.busy }, '取消'),
      h(DangerButton, { onClick: p.confirm, disabled: p.busy }, p.busy ? '关闭中…' : many ? `关闭 ${p.rows.length} 个终端` : '关闭终端')))
  return h(DialogShell, {
    title: many ? `关闭 ${p.rows.length} 个终端` : '关闭终端',
    titleId: 'remote-close-title',
    width: CONFIRM_DIALOG_WIDTH,
    maxHeight,
    busy: p.busy,
    shell: 'floating',
    onClose: p.cancel,
    footer,
  },
  h('p', { style: { margin: 0, overflowWrap: 'anywhere', fontSize: 12, lineHeight: 1.6 } }, closeTerminalMessage(p.rows)),
  p.error ? h(Feedback, { message: p.error, summary: '关闭失败，请稍后重试', style: { fontSize: 12 } }) : null)
}

function traceMeta(status: string): { tone: Tone; label: string; spin?: boolean } {
  if (status === 'running') return { tone: 'run', label: '运行中', spin: true }
  if (status === 'completed') return { tone: 'ok', label: '成功' }
  if (status === 'taken-over') return { tone: 'taken', label: '被接管' }
  return { tone: 'bad', label: '失败' }
}

export const traceStatus = (status: string): string => traceMeta(status).label

/** 头部唯一的 AI 执行入口：柔和紫调触发按钮，统计与记录全部收进浮层。 */
export function AgentTraceTrigger(p: { entries?: AgentTraceRow[]; open?: boolean; onToggle?(): void }): React.ReactElement {
  const count = p.entries?.length ?? 0
  return h('button', {
    type: 'button', 'data-agent-trace-trigger': '', 'aria-expanded': !!p.open, 'aria-haspopup': 'dialog',
    title: '查看此终端的 AI 执行记录', onClick: p.onToggle,
    style: {
      display: 'inline-flex', alignItems: 'center', gap: 5, height: 28, padding: '0 7px 0 8px', borderRadius: 8,
      border: `1px solid ${p.open ? `color-mix(in srgb, ${colors.accent} 38%, transparent)` : `color-mix(in srgb, ${colors.accent} 24%, transparent)`}`,
      background: p.open
        ? `linear-gradient(180deg, color-mix(in srgb, ${colors.accent} 10%, ${colors.panel}), color-mix(in srgb, ${colors.accent} 16%, ${colors.panel}))`
        : `linear-gradient(180deg, color-mix(in srgb, ${colors.accent} 7%, ${colors.panel}), color-mix(in srgb, ${colors.accent} 12%, ${colors.panel}))`,
      color: `color-mix(in srgb, ${colors.accent} 88%, ${colors.text})`, fontSize: 11, fontWeight: 600,
      cursor: 'pointer', whiteSpace: 'nowrap', flex: 'none', marginLeft: 3,
      boxShadow: `0 1px 1px color-mix(in srgb, ${colors.accent} 6%, transparent)`,
    },
  },
    h(IconSpark, { size: 12 }),
    h('span', {}, 'AI 执行'),
    h('span', { style: { display: 'inline-grid', placeItems: 'center', minWidth: 16, height: 16, padding: '0 4px', boxSizing: 'border-box', borderRadius: 999, background: colors.panel, color: colors.accent, fontSize: 9.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${colors.accent} 18%, transparent)` } }, count),
    h(IconChevron, { size: 9, down: !!p.open }))
}

function traceTime(time: string): string {
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return time
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function traceCounts(entries: readonly AgentTraceRow[]): { ok: number; bad: number; run: number; taken: number } {
  const counts = { ok: 0, bad: 0, run: 0, taken: 0 }
  for (const row of entries) {
    const tone = traceMeta(row.status).tone
    if (tone === 'ok') counts.ok++
    else if (tone === 'bad') counts.bad++
    else if (tone === 'run') counts.run++
    else if (tone === 'taken') counts.taken++
  }
  return counts
}

/** 浮层记录：头部内嵌统计，每条默认只显示概述；点击展开该条命令与结果。 */
export function AgentTracePanel(p: { entries?: AgentTraceRow[]; open?: boolean; onClose?(): void }): React.ReactElement | null {
  const [expanded, setExpanded] = useState<string>()
  useEffect(() => { if (!p.open) setExpanded(undefined) }, [p.open])
  if (!p.open) return null
  const allEntries = p.entries ?? []
  const entries = [...allEntries].reverse()
  const latest = allEntries[allEntries.length - 1]
  const latestMeta = latest ? traceMeta(latest.status) : undefined
  const latestText = latest ? (latest.summary || latest.purpose || '—') : ''
  const counts = traceCounts(allEntries)
  const stat = (color: string, label: string, active: boolean): React.ReactElement | null => active
    ? h('span', { style: { display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap', color } }, h('i', { style: { width: 5, height: 5, borderRadius: '50%', background: 'currentColor', display: 'inline-block', marginRight: 4 } }), label)
    : null
  return h('div', {
    role: 'dialog', 'aria-label': 'AI 执行记录', 'data-agent-trace-panel': '', 'data-agent-trace-list': '', className: 're-ws re-ws-fade',
    onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); p.onClose?.() } },
    style: { position: 'absolute', zIndex: 30, left: 3, top: 'calc(100% + 6px)', width: 'min(372px, calc(100vw - 32px))', maxHeight: 'min(560px, 70vh)', overflowY: 'auto', boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: 12, background: colors.panel, boxShadow: '0 18px 42px rgba(16,24,40,.18), 0 4px 10px rgba(16,24,40,.06)', color: colors.text },
  },
    h(WorkspaceStyle),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, padding: '11px 12px 5px' } },
      h('span', { style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 21, height: 21, borderRadius: 6, background: `color-mix(in srgb, #6d4bd1 10%, ${colors.panel})`, color: '#5b3fc4', flex: 'none' } }, h(IconSpark, { size: 11 })),
      h('strong', { style: { fontSize: 12.5, fontWeight: 600 } }, 'AI 执行记录'),
      h('span', { style: { fontSize: 9.5, fontWeight: 600, color: colors.muted, padding: '0 6px', height: 17, lineHeight: '17px', borderRadius: 999, background: colors.button, flex: 'none' } }, `${entries.length} 条`),
      h('span', { style: { flex: 1 } }),
      h('button', { type: 'button', title: '收起', 'aria-label': '收起 AI 执行记录', className: 're-ws-iconbtn', onClick: () => p.onClose?.(), style: { width: 22, height: 22, display: 'grid', placeItems: 'center', border: 0, borderRadius: 5, background: 'transparent', color: colors.muted, cursor: 'pointer' } }, h(IconX, { size: 11 }))),
    allEntries.length
      ? h('div', { 'data-agent-trace-stats': '', style: { display: 'flex', alignItems: 'center', gap: 9, padding: '0 12px 9px', borderBottom: `1px solid ${colors.line}`, fontSize: 10.5, color: colors.muted, minWidth: 0 } },
        stat(colors.ok, `成功 ${counts.ok}`, counts.ok > 0),
        stat(colors.dangerText, `失败 ${counts.bad}`, counts.bad > 0),
        stat(colors.accent, `执行中 ${counts.run}`, counts.run > 0),
        stat('#0f9b8e', `被接管 ${counts.taken}`, counts.taken > 0),
        latest && latestMeta
          ? h('span', { title: latestText, style: { marginLeft: 'auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: colors.muted } }, `最近 ${traceTime(latest.time)} ${latestMeta.label} · ${latestText}`)
          : null)
      : null,
    !entries.length
      ? h('div', { style: { padding: '18px 12px', color: colors.muted, fontSize: 11.5, textAlign: 'center' } }, '还没有 AI 代发记录')
      : h('div', { style: { display: 'flex', flexDirection: 'column' } },
        ...entries.map((row, index) => {
          const meta = traceMeta(row.status)
          const isOpen = expanded === row.runId
          const failed = meta.tone === 'bad'
          const summaryText = row.summary || (row.status === 'running' ? '' : row.status === 'taken-over' ? '已由人工接管，未继续执行 AI 后续步骤' : '')
          return h('div', { key: row.runId, 'data-trace-item': row.runId, style: { borderTop: index === 0 ? undefined : `1px solid ${colors.line}`, background: isOpen ? `color-mix(in srgb, ${colors.accent} 3%, ${colors.panel})` : undefined } },
            h('button', {
              type: 'button', className: 're-ws-ghost', 'aria-expanded': isOpen,
              onClick: () => setExpanded(current => current === row.runId ? undefined : row.runId),
              style: { display: 'flex', alignItems: 'flex-start', gap: 8, width: '100%', padding: '9px 12px 8px', border: 0, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' },
            },
              h('span', { style: { paddingTop: 0, flex: 'none' } }, h(OperatorBadge, { kind: 'ai' })),
              h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 } },
                h('span', { style: { fontSize: 12, fontWeight: 600, lineHeight: '17px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: colors.text } }, row.purpose || 'AI 执行'),
                h('span', { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: colors.muted, flexWrap: 'wrap' } },
                  h('span', {}, traceTime(row.time)),
                  row.exitCode != null ? h('span', { style: { fontFamily: 'Cascadia Mono, Consolas, monospace', fontSize: 9.5, fontWeight: 600, lineHeight: '14px', padding: '0 4px', borderRadius: 4, background: row.exitCode === 0 ? `color-mix(in srgb, ${colors.ok} 10%, transparent)` : colors.dangerBg, color: row.exitCode === 0 ? colors.ok : colors.dangerText } }, `exit ${row.exitCode}`) : null,
                  h('span', {}, row.status === 'taken-over' ? '人工接管' : 'AI 发起'))),
              h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, flex: 'none', paddingTop: 1 } },
                h(StatusPill, { tone: meta.tone, label: meta.label, spin: meta.spin }),
                h('span', { style: { display: 'grid', placeItems: 'center', color: colors.muted } }, h(IconChevron, { size: 10, down: isOpen })))),
            isOpen ? h('div', { className: 're-ws-fade', style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '2px 12px 10px 12px' } },
              h(CommandBlock, { command: row.command, compact: true }),
              h(OutputBlock, { text: summaryText, stream: failed ? 'stderr' : 'stdout', failed, label: '结果', emptyText: row.status === 'running' ? '正在执行，等待输出…' : '暂无结果摘要', maxLines: 4 })) : null)
        })),
    h('div', { style: { padding: '7px 12px', borderTop: `1px solid ${colors.line}`, fontSize: 10, color: colors.muted, display: 'flex', alignItems: 'center', gap: 6 } },
      h('span', { style: { flex: 1 } }, '点击记录展开命令与结果 · 自动同步到“记录”页'),
      h('span', {}, 'Esc 收起')))
}
