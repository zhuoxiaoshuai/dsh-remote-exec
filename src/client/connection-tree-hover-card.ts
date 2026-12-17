import React from 'react'
import type { TerminalRow } from './terminal-drawer.ts'
import { colors } from './ui.ts'
import { StatusPill, OperatorBadge, ConnectionTypeIcon, WorkspaceStyle, operatorKind, type Tone } from './workspace-ui.ts'
import { identityMeta } from './terminal-chrome.ts'

const h = React.createElement

export interface HoverRect { left: number; right: number; top: number; bottom: number }
export interface ConnectionHoverCardProps {
  row: TerminalRow
  name: string
  fullPath: string
  rect: HoverRect
}

function statusMeta(status?: string): { label: string; tone: Tone } {
  if (status === 'online') return { label: '已连接', tone: 'ok' }
  if (status === 'error') return { label: '连接失败', tone: 'bad' }
  if (status === 'connecting') return { label: '连接中', tone: 'run' }
  if (status === 'offline') return { label: '已断开', tone: 'muted' }
  return { label: '等待连接', tone: 'muted' }
}

/** 连接悬停详情卡：固定定位覆盖层，不参与树布局、不接收指针，避免与行拖拽/点击抢事件。 */
export function ConnectionHoverCard(p: ConnectionHoverCardProps): React.ReactElement {
  const row = p.row
  const kind = row.type === 'docker' ? 'docker' : row.type === 'ssh' ? 'ssh' : 'other'
  const typeLabel = kind === 'docker' ? 'Docker' : kind === 'ssh' ? 'SSH' : (row.type || '终端')
  const state = statusMeta(row.status)
  const operator = operatorKind(row)
  const address = row.user && row.host ? `${row.user}@${row.host}:${row.port ?? 22}` : ''
  const meta = identityMeta(row)
  const width = 256
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1440
  const left = p.rect.right + 10 + width > viewportW - 8 ? Math.max(8, p.rect.left - width - 10) : p.rect.right + 10
  const top = typeof window !== 'undefined'
    ? Math.max(8, Math.min(p.rect.top - 6, window.innerHeight - 196))
    : p.rect.top - 6
  const line = (label: string, value: React.ReactNode, mono = false): React.ReactElement | null => value === '' || value === undefined || value === null ? null : h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, lineHeight: '17px' } },
    h('span', { style: { width: 48, flex: 'none', color: colors.muted, fontSize: 10.5 } }, label),
    h('span', { style: { flex: 1, minWidth: 0, color: colors.text, fontSize: 11, overflowWrap: 'anywhere', fontFamily: mono ? 'Cascadia Mono, Consolas, "Microsoft YaHei UI", monospace' : undefined } }, value))
  return h('div', {
    'data-tree-hover-card': '', role: 'tooltip', className: 're-ws',
    style: { position: 'fixed', left, top, zIndex: 60, width, padding: '10px 11px 9px', boxSizing: 'border-box', borderRadius: 10, border: `1px solid ${colors.border}`, background: colors.panel, boxShadow: '0 12px 30px rgba(15,23,42,.22)', color: colors.text, pointerEvents: 'none' },
  },
    h(WorkspaceStyle),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 } },
      h(OperatorBadge, { kind: operator }),
      h(ConnectionTypeIcon, { type: row.type, size: 14 }),
      h('strong', { style: { flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.name),
      h(StatusPill, { tone: state.tone, label: state.label, spin: state.tone === 'run' })),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 5, marginBottom: 7, fontSize: 10.5, color: colors.muted } },
      h('span', { style: { fontWeight: 500, color: colors.text } }, typeLabel),
      meta ? h('span', {}, `· ${meta}`) : null),
    h('div', { style: { height: 1, background: colors.line, margin: '0 0 6px' } }),
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
      line('操作方', operator === 'human' ? '人工接管' : row.mode === 'idle' || !row.mode ? 'AI 空闲' : 'AI 执行中'),
      kind === 'ssh' ? line('地址', address || '—', true) : null,
      kind === 'docker' ? line('容器', row.containerName || (row.engine ? '本机 Engine' : '—'), true) : null,
      kind === 'docker' && row.containerName ? line('宿主', row.engine ? '本机 Engine' : (address || '—'), !row.engine) : null,
      row.namespace ? line('命名空间', row.namespace) : null,
      line('路径', p.fullPath || p.name, false)))
}