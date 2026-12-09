import React, { useEffect, useRef, useState } from 'react'
import type { RosterService, TerminalLogState } from '../protocol.ts'
import { themeCss, treeColors } from './theme.ts'
import { CONFIRM_DIALOG_WIDTH, DIALOG_MAX_HEIGHT, DangerButton, DialogShell, TonalButton, dialogCss, useDialogMaxHeight } from './dialog-kit.ts'
import { compactButton, colors, Feedback, StatusLine, errorSummary } from './ui.ts'
import { connectionText } from './connection-text.ts'
import { useDismissOnOutside } from './use-dismiss.ts'
import { clientOverlay } from '#overlay/client'
const h = React.createElement
/** 接管：人形 + AI 标记（来源 接管.svg）。 */
const TAKEOVER_GLYPH = ['M405.335 89.6c-115.465 0-209.067 93.602-209.067 209.066s93.602 209.067 209.067 209.067c115.462 0 209.065-93.602 209.065-209.067S520.796 89.6 405.335 89.6zM273.068 298.666c0-73.049 59.218-132.266 132.267-132.266S537.6 225.618 537.6 298.666c0 73.049-59.217 132.267-132.265 132.267s-132.267-59.218-132.267-132.267zM675.743 104.812c-19.661-7.958-42.045 1.528-50.002 21.186s1.526 42.045 21.187 50.002c48.543 19.65 82.673 67.218 82.673 122.666s-34.13 103.017-82.673 122.666c-19.661 7.958-29.143 30.345-21.187 50.003s30.341 29.144 50.002 21.186C752.292 461.535 806.4 386.466 806.4 298.666s-54.108-162.869-130.657-193.855zM512 601.6H339.955c-38.591 0-69.503 0-94.616 1.715-25.756 1.756-48.204 5.443-69.344 14.198A209.082 209.082 0 0 0 62.849 730.66c-8.757 21.14-12.444 43.592-14.201 69.345-1.713 25.114-1.713 56.023-1.713 94.618V896c0 21.207 17.192 38.4 38.4 38.4s38.4-17.193 38.4-38.4c0-40.284 0.02-68.577 1.534-90.767 1.491-21.847 4.299-34.959 8.534-45.184a132.266 132.266 0 0 1 71.582-71.583c10.223-4.234 23.337-7.04 45.182-8.53 22.19-1.516 50.482-1.536 90.767-1.536h170.665c21.207 0 38.4-17.193 38.4-38.4s-17.193-38.4-38.4-38.4zM803.277 795.459c0.271 0.62 0.522 1.249 0.758 1.889l42.286 105.713c7.875 19.686-1.7 42.035-21.391 49.915-19.692 7.875-42.04-1.705-49.915-21.396l-33.014-82.529H623.335l-33.014 82.529c-7.875 19.692-30.223 29.271-49.915 21.396-19.692-7.88-29.269-30.228-21.391-49.915l104.228-260.577c21.458-53.642 97.393-53.642 118.845 0l61.189 152.975z m-91.996-23.209l-28.616-71.537-28.611 71.537h57.226zM917.335 601.6c21.207 0 38.4 17.193 38.4 38.4v277.335c0 21.207-17.193 38.4-38.4 38.4s-38.4-17.193-38.4-38.4V640c0-21.207 17.193-38.4 38.4-38.4z']
/** 复制：两张叠放的纸（来源 复制信息.svg）。 */
const COPY_GLYPH = [
  'M831.85 214.68H340.59c-70.78 0-128.15 57.38-128.15 128.15v491.26c0 70.78 57.38 128.15 128.15 128.15h491.26c70.78 0 128.15-57.38 128.15-128.15V342.83c0-70.77-57.38-128.15-128.15-128.15z m59.8 619.41c0 32.98-26.83 59.81-59.81 59.81H340.59c-32.98 0-59.81-26.83-59.81-59.81V342.83c0-32.98 26.83-59.81 59.81-59.81h491.26c32.98 0 59.81 26.83 59.81 59.81v491.26z',
  'M192.15 130.1h491.26l2.21 0.04c32.98 0 57.59 26.79 57.59 59.77h68.35c0-70.78-57.38-128.15-128.15-128.15H192.15C121.38 61.75 64 119.13 64 189.91v491.26c0 70.78 57.38 128.15 128.15 128.15v-68.35c-32.98 0-59.81-26.83-59.81-59.81V189.91c0.01-32.98 26.84-59.81 59.81-59.81z',
]
/** 克隆：两扇窗口 + 循环箭头（来源 链接克隆.svg）。 */
const CLONE_GLYPH = ['M908.8 64h-345.6c-25.6 0-51.2 25.6-51.2 51.2v339.2c0 32 19.2 51.2 51.2 51.2h345.6c25.6 0 51.2-25.6 51.2-51.2v-339.2c0-25.6-19.2-51.2-51.2-51.2z m-64 307.2c0 12.8-12.8 25.6-25.6 25.6h-179.2c-12.8 0-19.2-12.8-19.2-25.6V198.4c0-12.8 12.8-25.6 19.2-25.6h179.2c12.8 0 25.6 12.8 25.6 25.6v172.8zM192 454.4l128-166.4h-76.8c0-96 57.6-115.2 153.6-115.2h57.6v-115.2h-57.6c-160 0-249.6 70.4-249.6 224h-83.2l128 172.8z m640 115.2l-128 166.4h76.8c0 96-57.6 115.2-153.6 115.2h-57.6v115.2h57.6c160 0 249.6-70.4 249.6-224h83.2l-128-172.8z m-371.2-57.6h-345.6c-25.6 0-51.2 25.6-51.2 51.2v339.2c0 32 19.2 51.2 51.2 51.2h345.6c25.6 0 51.2-25.6 51.2-51.2v-339.2c0-25.6-19.2-51.2-51.2-51.2z m-64 307.2c0 12.8-12.8 25.6-25.6 25.6h-179.2c-12.8 0-25.6-12.8-25.6-25.6V646.4c0-12.8 12.8-25.6 25.6-25.6h179.2c12.8 0 25.6 12.8 25.6 25.6v172.8z']

/** 日志：文档轮廓 + 三行文本（只读日志旁路）。 */
const LOG_GLYPH = [
  'M320 64h320l192 192v640a64 64 0 0 1-64 64H320a64 64 0 0 1-64-64V128a64 64 0 0 1 64-64z m0 64v768h448V288h-160V128H320z',
  'M384 448h256v56H384z',
  'M384 576h256v56H384z',
  'M384 704h160v56H384z',
]

/** 工具栏图标统一 1024 视图盒，currentColor 跟随按钮文字色。 */
function glyph(paths: string[], size = 13): React.ReactElement {
  return h('svg', { width: size, height: size, viewBox: '0 0 1024 1024', 'aria-hidden': true, focusable: false, style: { flexShrink: 0, display: 'block', fill: 'currentColor' } },
    ...paths.map((d, index) => h('path', { key: index, d })))
}

/** 图标按钮：保持与 compactButton 同高，仅图标时宽度由内边距决定。 */
const iconButton: React.CSSProperties = { ...compactButton, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, padding: '1px 5px' }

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
      h('span', { title: p.name || p.id, style: treeNameLine }, p.name || p.id),
      h('span', { title: serviceTooltip(p), style: treeMetaLine },
        h('span', { 'data-terminal-kind': kind, style: { fontWeight: 500 } }, kind),
        meta ? h('span', {
          'data-terminal-meta': meta,
          'data-terminal-namespace': p.namespace || undefined,
          style: mono ? { fontFamily: 'Cascadia Mono, Consolas, "Microsoft YaHei UI", "PingFang SC", monospace' } : undefined,
        }, ` · ${meta}`) : null,
        p.note ? h('span', { 'data-terminal-note': p.note }, ` · ${p.note}`) : null))
  }
  return h(React.Fragment, {},
    h('span', { style: { color: colors.muted, fontSize: 11, marginRight: 8, flexShrink: 0 } }, kind),
    p.namespace ? h('span', { 'data-terminal-namespace': p.namespace, style: { color: colors.accent, fontSize: 11, marginRight: 8, flexShrink: 0 } }, p.namespace) : null,
    h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, p.name || p.id))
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

/** 状态区固定宽度：切换终端时「空闲 / 人工 / AI」长短不一，避免右侧按钮随之抖动。 */
const CONNECTION_STATE_WIDTH = 46
const CONTROL_STATE_WIDTH = 24
/** 接管/归还按钮固定宽度：容纳最长的「处理中…」，点击时右侧按钮不位移。 */
const CONTROL_BUTTON_WIDTH = 72

/** 接管/归还通常在本地宿主上一个来回就完成：短于这个时间的 pending 不改变外观，避免闪一下。 */
const CONTROL_PENDING_DELAY_MS = 150
/** 日志按钮固定宽度：容纳「日志…」，切换状态时右侧按钮不位移。 */
const LOG_BUTTON_WIDTH = 58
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
  const barRef = useRef<HTMLDivElement | null>(null)
  /** pending 立即禁用防重复，但忙碌外观延迟出现：本地快速完成时按钮不再闪一下。 */
  const controlPending = !!p.pendingTakeover
  const controlPendingShown = useDelayedFlag(controlPending, CONTROL_PENDING_DELAY_MS)
  // 点击浮层以外区域即收起，避免浮层长期盖住终端。
  useDismissOnOutside(barRef, copyOpen, () => setCopyOpen(false), { resize: false })
  const reconnect = p.onReconnect && (['offline', 'error'].includes(p.status || '') || p.pendingReconnect)
  // 标题栏连接名旁与工具栏共用同一颗复制按钮：点开连接信息浮层，不直接写剪贴板。
  const copyAction = { type: 'button' as const, title: copyLabel, 'aria-label': copyLabel, 'aria-expanded': copyOpen, disabled: !p.connected, onClick: () => setCopyOpen(open => !open), style: iconButton }
  return h('aside', { 'data-terminal-controls': p.service.id, style: { flexShrink: 0, maxHeight: '65%', overflow: 'visible' } },
    h('div', { className: 'remote-chrome', style: { padding: '4px 8px', background: colors.panel, borderLeft: `2px solid ${p.focused ? colors.accent : 'transparent'}`, borderBottom: `1px solid ${colors.border}`, flexShrink: 0, color: colors.text } },
      h('div', { ref: barRef, style: { position: 'relative', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-start', alignItems: 'center', gap: 4 } },
        h('button', { type: 'button', title: serviceTooltip(p.service), onClick: () => { p.onFocus(); p.onOpenList() }, style: { border: 0, background: 'transparent', color: colors.text, display: 'flex', alignItems: 'center', flex: '0 0 auto', width: 'min(240px, 100%)', minWidth: 0, textAlign: 'left', overflow: 'hidden', whiteSpace: 'nowrap', cursor: 'pointer', fontSize: 13, padding: 0 } },
          h(TerminalIdentity, { id: p.service.id, name: p.service.name, type: p.service.type, namespace: p.service.namespace })),
        h('button', copyAction, glyph(COPY_GLYPH)),
        h('span', { role: 'status', style: { flexShrink: 0, display: 'inline-flex', alignItems: 'center', fontSize: 11, color: colors.muted, whiteSpace: 'nowrap' } },
          h('span', { 'aria-hidden': true, style: { color: statusColor(p.status), marginRight: 6 } }, '●'),
          h('span', { 'data-connection-state': p.status || '', style: { display: 'inline-block', width: CONNECTION_STATE_WIDTH } }, connectionLabel(p.status)),
          h('span', { 'aria-hidden': true, style: { margin: '0 4px' } }, '·'),
          h('span', { 'data-control-state': p.mode || 'idle', style: { display: 'inline-block', width: CONTROL_STATE_WIDTH } }, controlLabel(p.mode))),
        p.terminalInput ? h('button', { type: 'button', title: p.mode === 'human' ? '归还终端（交还 AI）' : '接管终端', disabled: !p.connected, 'aria-disabled': controlPending || undefined, 'aria-busy': controlPending || undefined, onClick: p.onControl, style: { ...iconButton, width: CONTROL_BUTTON_WIDTH, boxSizing: 'border-box', padding: '1px 6px', ...(controlPending ? { cursor: 'default' } : {}), ...(controlPendingShown ? { opacity: 0.6 } : {}) } },
          glyph(TAKEOVER_GLYPH, 12), h('span', {}, controlActionLabel(p.mode, controlPendingShown))) : null,
        p.onToggleLog ? h('button', {
          type: 'button',
          'data-terminal-log': p.log?.state || 'idle',
          'aria-pressed': p.log?.active || undefined,
          'aria-busy': p.pendingLog || p.log?.state === 'connecting' || p.log?.state === 'reconnecting' || p.log?.state === 'stopping' || undefined,
          title: logActionTitle(p.log, name),
          'aria-label': `查看日志 ${name}`,
          disabled: !p.connected || !!p.pendingLog || p.log?.state === 'stopping',
          onClick: p.onToggleLog,
          style: { ...iconButton, width: LOG_BUTTON_WIDTH, boxSizing: 'border-box', padding: '1px 6px', ...(p.log?.active ? { background: `color-mix(in srgb, ${colors.accent} 14%, transparent)`, color: colors.accent, borderColor: colors.accent } : {}) },
        }, glyph(LOG_GLYPH, 12), h('span', {}, logActionLabel(p.log, p.pendingLog))) : null,
        h('button', copyAction, glyph(COPY_GLYPH)),
        p.onClone ? h('button', { type: 'button', title: `克隆终端 ${name}`, 'aria-label': `克隆终端 ${name}`, disabled: !p.connected || !!p.pendingClone, onClick: p.onClone, style: iconButton }, glyph(CLONE_GLYPH)) : null,
        h(AgentTracePanel, { entries: p.traces }),
        p.split && p.onExitSplit ? h('button', { type: 'button', title: '退出分屏，保留此终端', 'aria-label': `单独显示 ${name}`, onClick: p.onExitSplit, style: compactButton }, '□') : null,
        reconnect ? h('button', { type: 'button', 'aria-label': `重新连接 ${name}`, disabled: !p.connected || !!p.pendingReconnect, onClick: p.onReconnect, style: compactButton }, p.pendingReconnect ? '连接中…' : '重新连接') : null,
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

function traceStatus(status: string): string {
  if (status === 'running') return '运行中'
  if (status === 'completed') return '成功'
  if (status === 'taken-over') return '被接管'
  return '失败'
}

/** Collapsed by default: no `open` attribute. Newest entries first. */
export function AgentTracePanel(p: { entries?: AgentTraceRow[] }): React.ReactElement {
  const entries = [...(p.entries ?? [])].reverse()
  return h('details', { style: { position: 'relative', flexShrink: 0, fontSize: 11, color: colors.muted } },
    h('summary', { title: '查看此终端的 AI 执行记录', style: { cursor: 'pointer', userSelect: 'none', color: colors.muted, whiteSpace: 'nowrap', padding: '2px 4px', width: 76, boxSizing: 'border-box', textAlign: 'right' } }, `AI 执行 · ${entries.length}`),
    h('div', { 'data-agent-trace-list': '', style: { position: 'absolute', zIndex: 30, right: 0, top: 'calc(100% + 5px)', width: 'min(360px, calc(100vw - 32px))', maxHeight: 'min(560px, 70vh)', overflowY: 'auto', padding: '8px 10px', boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: 6, background: colors.panel, boxShadow: '0 8px 24px #000a' } },
      !entries.length
      ? h('div', { style: { padding: '4px 0', color: colors.muted } }, '还没有 AI 代发记录')
      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        entries.map(row => h('div', { key: row.runId, style: { borderTop: `1px solid ${colors.border}`, paddingTop: 6 } },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'flex-start' } },
            h('strong', { style: { flex: 1, minWidth: 0, color: colors.text } }, row.purpose),
            h('span', { style: { flexShrink: 0, color: colors.muted } }, `${traceStatus(row.status)}${row.exitCode == null ? '' : ` · ${row.exitCode}`}`)),
          h('code', { style: { display: 'block', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: colors.text, marginTop: 4 } }, row.command),
          row.summary ? h('div', { style: { marginTop: 5, padding: '5px 7px', borderLeft: `2px solid ${colors.accent}`, background: colors.input, color: colors.text, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } },
            h('strong', { style: { color: colors.accent } }, '结果：'), row.summary) : null,
          h('div', { style: { color: colors.muted, marginTop: 2 } }, row.time))))))
}
