import React, { useEffect, useRef } from 'react'
import { themeCss } from './theme.ts'
import { button, colors, Feedback, StatusLine, errorSummary } from './ui.ts'
import { clientOverlay } from '#overlay/client'
const h = React.createElement
export type TabStatus = 'connecting' | 'online' | 'offline' | 'error'
export const controlLabel = (mode?: string): string => mode === 'agent' ? 'AI 控制中' : mode === 'human' ? '你正在操作' : '空闲'
export const connectionLabel = (status?: string): string => ({ online: '已连接', offline: '已断开', connecting: '连接中', error: '连接失败' }[status || ''] || '等待连接')
export const controlActionLabel = (mode?: string, pending = false): string => pending ? '处理中…' : mode === 'human' ? '交还 AI' : '接管终端'
export const statusColor = (status?: string): string => status === 'online' ? colors.ok : status === 'offline' ? colors.muted : status === 'error' ? colors.dangerText : '#e5a84b'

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
  return h('style', {}, `${themeCss}
.remote-chrome button:hover:not(:disabled){filter:brightness(1.12)}
.remote-chrome button:focus-visible,.remote-chrome input:focus-visible,.remote-chrome summary:focus-visible{outline:2px solid ${colors.accent};outline-offset:2px}
.remote-chrome button:disabled{opacity:.45;cursor:default}
.remote-chrome input{min-width:0}.remote-chrome input[aria-invalid="true"]{border-color:${colors.dangerText}}
.remote-address-fields{display:grid;grid-template-columns:minmax(0,1fr) 88px;gap:12px}
@container remote-shell (max-width:359px){.remote-address-fields{grid-template-columns:minmax(0,1fr)}}`)

}

export function TerminalIdentity(p: { id: string; name?: string; type?: string; namespace?: string }): React.ReactElement {
  const kind = p.type === 'ssh' ? 'SSH' : p.type === 'docker' ? 'Docker' : clientOverlay?.kindLabel(p.type) || '终端'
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
  service: { id: string; name?: string; type?: string; host?: string; user?: string; port?: number; namespace?: string; containerName?: string; engine?: boolean }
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
  canClone?: boolean
  error?: string
  message?: string
  commandRisk?: { state: string; command: string }
  extra?: React.ReactNode
  onFocus(): void
  onOpenList(): void
  onControl(): void
  onCopy(): void
  onClone?(): void
  onReconnect?(): void
  onExitSplit?(): void
}

/** One wrapping chrome row plus optional risk / status notices for a visible pane. */
export function TerminalPaneChrome(p: TerminalPaneChromeProps): React.ReactElement {
  const name = p.service.name || p.service.id
  const copyLabel = `复制 ${name} 的连接信息`
  const cloneLabel = `克隆 ${name}，用相同目标新建独立 Shell`
  const reconnect = p.onReconnect && (['offline', 'error'].includes(p.status || '') || p.pendingReconnect)
  return h('aside', { 'data-terminal-controls': p.service.id, style: { flexShrink: 0, maxHeight: '65%', overflow: 'visible' } },
    h('div', { className: 'remote-chrome', style: { padding: '4px 8px', background: colors.panel, borderLeft: `2px solid ${p.focused ? colors.accent : 'transparent'}`, borderBottom: `1px solid ${colors.border}`, flexShrink: 0, color: colors.text } },
      h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 } },
        h('button', { type: 'button', title: serviceTooltip(p.service), onClick: () => { p.onFocus(); p.onOpenList() }, style: { border: 0, background: 'transparent', color: colors.text, display: 'flex', alignItems: 'center', flex: '1 1 100px', minWidth: 0, textAlign: 'left', overflow: 'hidden', whiteSpace: 'nowrap', cursor: 'pointer', fontSize: 13, padding: 0 } },
          h(TerminalIdentity, { id: p.service.id, name: p.service.name, type: p.service.type, namespace: p.service.namespace })),
        h('span', { role: 'status', style: { flex: '1 1 auto', fontSize: 12, color: colors.muted } },
          h('span', { 'aria-hidden': true, style: { color: statusColor(p.status), marginRight: 6 } }, '●'),
          `${connectionLabel(p.status)} · ${controlLabel(p.mode)}`),
        p.terminalInput ? h('button', { type: 'button', disabled: !p.connected || !!p.pendingTakeover, onClick: p.onControl, style: button }, controlActionLabel(p.mode, p.pendingTakeover)) : null,
        h('button', { type: 'button', title: copyLabel, 'aria-label': copyLabel, disabled: !p.connected, onClick: p.onCopy, style: button }, '复制信息'),
        p.canClone && p.onClone ? h('button', { type: 'button', title: cloneLabel, 'aria-label': cloneLabel, disabled: !p.connected || !p.terminalInput || !!p.pendingClone, onClick: p.onClone, style: button }, p.pendingClone ? '克隆中…' : '克隆终端') : null,
        h(AgentTracePanel, { entries: p.traces }),
        p.split && p.onExitSplit ? h('button', { type: 'button', title: '退出分屏，保留此终端', 'aria-label': `单独显示 ${name}`, onClick: p.onExitSplit, style: button }, '□') : null,
        reconnect ? h('button', { type: 'button', 'aria-label': `重新连接 ${name}`, disabled: !p.connected || !!p.pendingReconnect, onClick: p.onReconnect, style: button }, p.pendingReconnect ? '连接中…' : '重新连接') : null)),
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
    p.extra ? h('div', { className: 'remote-chrome', style: { padding: '8px 12px', maxHeight: '35%', overflowY: 'auto', flexShrink: 0 } }, p.extra) : null)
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
    return `关闭“${row.name || row.id}”会${impact}。其中的任务会结束，此页签也会从其他浏览器移除。`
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
  return `关闭这 ${rows.length} 个终端（${shown}${extra}）。${impact}。其中的任务会结束，这些页签也会从其他浏览器移除。`
}

export function CloseTerminalDialog(p: { rows: { id: string; name?: string; type?: string }[]; busy: boolean; error?: string; cancel(): void; confirm(): void }): React.ReactElement {
  const root = useRef<HTMLDivElement>(null)
  const many = p.rows.length > 1
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    root.current?.querySelector('button')?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [])
  return h('div', { className: 'remote-chrome', style: { position: 'absolute', inset: 0, zIndex: 50, background: '#030914b8', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 } },
    h('div', { ref: root, role: 'dialog', 'aria-modal': false, 'aria-label': '关闭终端', style: { background: colors.panel, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 12, padding: 16, boxSizing: 'border-box', maxHeight: '100%', overflowY: 'auto', width: '100%', maxWidth: 360 }, onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape' && !p.busy) { e.preventDefault(); p.cancel() }
      if (e.key === 'Tab') {
        const buttons = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])
        const first = buttons[0], last = buttons.at(-1)
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
      }
    } }, h('strong', {}, many ? `关闭 ${p.rows.length} 个终端` : '关闭终端'), h('p', { style: { overflowWrap: 'anywhere', fontSize: 13 } }, closeTerminalMessage(p.rows)),
      p.error ? h(Feedback, { message: p.error, summary: '关闭失败，请稍后重试' }) : null,
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
        h('button', { type: 'button', style: button, disabled: p.busy, onClick: p.cancel }, '取消'),
        h('button', { type: 'button', style: { ...button, background: colors.dangerBg, color: colors.dangerText }, disabled: p.busy, onClick: p.confirm }, p.busy ? '关闭中…' : many ? `关闭 ${p.rows.length} 个终端` : '关闭终端'))))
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
    h('summary', { title: '查看此终端的 AI 执行记录', style: { cursor: 'pointer', userSelect: 'none', color: colors.muted, whiteSpace: 'nowrap', padding: '2px 4px' } }, `AI 执行 · ${entries.length}`),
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
