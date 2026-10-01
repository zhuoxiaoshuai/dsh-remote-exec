import type { RosterService } from '../protocol.ts'
import React, { useEffect, useRef, useState } from 'react'
import { controlLabel, connectionLabel, TerminalIdentity } from './terminal-chrome.ts'
import { button, inputStyle, colors, useDialogFocus } from './ui.ts'
const h = React.createElement
export type TerminalRow = Pick<RosterService, 'id' | 'name' | 'status' | 'type' | 'host' | 'user' | 'port' | 'containerName'> & { mode?: string; namespace?: string }
export const filterTerminals = (rows: TerminalRow[], query: string): TerminalRow[] => rows.filter(row => [row.name || row.id, row.namespace, row.host, row.user, row.port, row.containerName].filter(value => value !== undefined).join(' ').toLowerCase().includes(query.trim().toLowerCase()))
export { TerminalIdentity }

export function TerminalDrawer(p: { rows: TerminalRow[]; active?: string; connected: boolean; busy: boolean; permanent?: boolean; select(id: string): void; closeTerminals(ids: string[]): void; split(id: string): void; create(): void; dismiss(): void }): React.ReactElement {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const root = useRef<HTMLDivElement>(null)
  const filtered = filterTerminals(p.rows, query)
  const live = picked.filter(id => p.rows.some(row => row.id === id))
  const visibleIds = filtered.map(row => row.id)
  const allVisible = !!visibleIds.length && visibleIds.every(id => live.includes(id))
  const batch = p.rows.length > 1
  useEffect(() => {
    if (p.permanent) return
    const previous = document.activeElement as HTMLElement | null
    root.current?.querySelector('input')?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [p.permanent])
  const toggle = (id: string) => setPicked(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  // 上/下布局：常驻展开在左侧列（permanent）；侧栏布局：工具栏下方紧凑下拉弹层
  const boxStyle: React.CSSProperties = p.permanent
    ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', boxSizing: 'border-box', background: colors.panel, borderTop: `1px solid ${colors.border}`, padding: '6px 8px', gap: 6 }
    : { position: 'absolute', top: 34, left: 8, display: 'flex', flexDirection: 'column', maxHeight: '60%', width: 'min(320px, calc(100% - 16px))', boxSizing: 'border-box', background: colors.panel, border: `1px solid ${colors.border}`, borderRadius: 4, padding: 8, gap: 6, boxShadow: '0 8px 20px #000a' }
  const body = h('div', { ref: root, className: 'remote-chrome', role: p.permanent ? 'region' : 'dialog', 'aria-modal': p.permanent ? undefined : true, 'aria-label': '终端列表', onClick: (e: React.MouseEvent) => e.stopPropagation(), style: boxStyle, onKeyDown: (e: React.KeyboardEvent) => {
      if (!p.permanent && e.key === 'Escape') { e.preventDefault(); p.dismiss() }
      const items = Array.from(root.current?.querySelectorAll<HTMLElement>('input,button:not(:disabled)') || [])
      if (!p.permanent && e.key === 'Tab') {
        const first = items[0], last = items.at(-1)
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const choices = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-terminal-choice]') || [])
        if (!choices.length) return
        e.preventDefault()
        const index = choices.indexOf(document.activeElement as HTMLButtonElement)
        choices[(index < 0 ? e.key === 'ArrowDown' ? 0 : choices.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length)]?.focus()
      }
    } },
      p.permanent ? null : h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: colors.text } }, h('strong', { style: { fontSize: 12 } }, `终端列表 · ${p.rows.length}`), h('button', { type: 'button', style: button, onClick: p.dismiss, 'aria-label': '收起终端列表' }, '×')),
      h('input', { type: 'search', 'aria-label': '搜索终端', placeholder: '搜索名称、命名空间、地址或用户名…', value: query, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setQuery(e.target.value), style: inputStyle }),
      h('div', { style: { overflowY: 'auto', minHeight: 0, flex: 1 } }, ...filtered.map(row => h('div', { key: row.id, style: { display: 'flex', alignItems: 'center', gap: 4, padding: '3px 0', borderBottom: `1px solid ${colors.border}` } },
        batch ? h('input', { type: 'checkbox', checked: live.includes(row.id), disabled: !p.connected, 'aria-label': `选择 ${row.name || row.id}`, onClick: (e: React.MouseEvent) => e.stopPropagation(), onChange: () => toggle(row.id) }) : null,
        h('button', { type: 'button', 'data-terminal-choice': true, 'aria-pressed': p.active === row.id, title: [row.namespace, row.name || row.id].filter(Boolean).join(' · '), onClick: () => p.select(row.id), style: { ...button, flex: 1, minWidth: 0, textAlign: 'left', background: p.active === row.id ? colors.accent : 'transparent', color: p.active === row.id ? '#0b1729' : colors.text, border: 0 } },
          h('div', { style: { display: 'flex', alignItems: 'center', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' } }, h(TerminalIdentity, row)),
          h('small', { style: { color: colors.muted } }, `${connectionLabel(row.status)} · ${controlLabel(row.mode)}`)),
        h('button', { type: 'button', style: button, disabled: !p.active || p.active === row.id, title: '在下方分屏打开', 'aria-label': `分屏打开 ${row.name || row.id}`, onClick: () => p.split(row.id) }, '▤'),
        h('button', { type: 'button', style: button, disabled: !p.connected, 'aria-label': `关闭 ${row.name || row.id}`, onClick: () => p.closeTerminals([row.id]) }, '×'))),
        !filtered.length ? h('p', { style: { color: colors.muted, textAlign: 'center', fontSize: 12 } }, query ? '没有匹配的终端' : '暂无终端') : null),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
        batch ? h('button', { type: 'button', style: button, disabled: !visibleIds.length, onClick: () => setPicked(allVisible ? live.filter(id => !visibleIds.includes(id)) : [...new Set([...live, ...visibleIds])]) }, allVisible ? '取消全选' : '全选') : null,
        batch ? h('button', { type: 'button', style: button, disabled: !p.connected || !live.length, onClick: () => p.closeTerminals(live) }, live.length ? `关闭选中 · ${live.length}` : '关闭选中') : null,
        h('button', { type: 'button', style: button, disabled: !p.connected || p.busy, onClick: p.create }, '＋ 新建终端')))
  if (p.permanent) return body
  // 透明点击层：保留点外部关闭，但不再用黑色遮罩压暗终端
  return h('div', { style: { position: 'absolute', inset: 0, zIndex: 30 }, onClick: p.dismiss }, body)
}

export function TerminalMore(p: { hasActive: boolean; split: boolean; fontSize: number; font(delta: number): void; toggleSplit(): void; close(): void; onGuide?(): void }): React.ReactElement {
  const modal = useDialogFocus(p.close)
  return h('div', { ...modal, className: 'remote-chrome', role: 'dialog', 'aria-label': '终端更多操作', style: { position: 'absolute', left: 12, top: 48, maxWidth: 'calc(100% - 24px)', boxSizing: 'border-box', zIndex: 25, background: colors.panel, border: `1px solid ${colors.border}`, borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 12, boxShadow: '0 8px 24px #0008' } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, color: colors.text } }, h('span', {}, `字号 ${p.fontSize}`), h('button', { type: 'button', style: button, disabled: p.fontSize <= 10, 'aria-label': '缩小字号', onClick: () => p.font(-1) }, '−'), h('button', { type: 'button', style: button, disabled: p.fontSize >= 24, 'aria-label': '放大字号', onClick: () => p.font(1) }, '＋')),
    h('button', { type: 'button', style: button, disabled: !p.hasActive, onClick: p.toggleSplit }, p.split ? '取消上下分屏' : '选择终端上下分屏'),
    p.onGuide ? h('button', { type: 'button', style: button, onClick: () => { p.close(); p.onGuide?.() } }, '使用说明') : null,
    h('button', { type: 'button', style: button, onClick: p.close }, '收起菜单'))
}

export function NewTerminalMenu(p: { ssh(): void; docker(): void; extra?: { label: string; run(): void }; close(): void }): React.ReactElement {
  const modal = useDialogFocus(p.close)
  return h('div', { ...modal, className: 'remote-chrome', role: 'dialog', 'aria-label': '新建终端', style: { position: 'absolute', left: 12, top: 48, zIndex: 40, width: 216, maxWidth: 'calc(100% - 24px)', padding: 12, boxSizing: 'border-box', background: colors.panel, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 12, display: 'grid', gap: 8, boxShadow: '0 8px 24px #0008' } },
    h('strong', { style: { fontSize: 13 } }, '新建终端'),
    h('button', { type: 'button', style: { ...button, textAlign: 'left' }, onClick: p.ssh }, 'SSH 连接'),
    h('button', { type: 'button', style: { ...button, textAlign: 'left' }, onClick: p.docker }, 'Docker 容器'),
    p.extra ? h('button', { type: 'button', style: { ...button, textAlign: 'left' }, onClick: p.extra.run }, p.extra.label) : null,
    h('button', { type: 'button', style: button, onClick: p.close }, '取消'))
}
