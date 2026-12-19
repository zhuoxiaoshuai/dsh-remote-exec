import React, { useEffect, useRef } from 'react'
import { button, colors, inputStyle } from './ui.ts'

const h = React.createElement

// 全半角折叠移至共享模块：宿主侧日志全文搜索用同一套匹配规约。
export { toHalfWidth } from '../width-fold.ts'

export interface FindKeyDownActions { onNext(): void; onPrev(): void; onClose(): void }

export interface FindOptions { caseSensitive: boolean; ignoreWidth: boolean }

/** 规则切换必须先更新搜索读取的 ref，再触发重算，避免沿用上一帧选项。 */
export function updateFindOptions(current: FindOptions, patch: Partial<FindOptions>): FindOptions {
  return { ...current, ...patch }
}

export interface TerminalShortcutContext {
  editing?: boolean
  overlay?: boolean
  newMenu?: boolean
}

/**
 * 终端快捷键只应在终端/普通按钮上生效。xterm 的 helper textarea 是输入通道，
 * 必须保留；其余输入框、编辑面、菜单和遮罩不能让 Ctrl+F/Alt+` 穿透。
 */
export function terminalShortcutAllowed(target: EventTarget | null, context: TerminalShortcutContext = {}): boolean {
  if (context.editing || context.overlay || context.newMenu) return false
  const element = target && typeof (target as Element).closest === 'function' ? target as Element : undefined
  if (!element) return true
  if (element.closest('[contenteditable]:not([contenteditable="false"]), [role="textbox"], [data-inline-edit], [data-tree-edit]')) return false
  const field = element.closest('input, textarea, select')
  if (field && !field.classList.contains('xterm-helper-textarea')) return false
  return !element.closest('[role="dialog"], [role="menu"], [role="listbox"], .re-dialog-overlay, .re-menu, .re-res-pop, [data-terminal-overlay]')
}

/** 查找栏键盘处理：Enter 下一个、Shift+Enter 上一个、Escape 关闭；阻止事件穿透到终端。 */
export function createFindKeyDown(actions: FindKeyDownActions): (event: React.KeyboardEvent) => void {
  return event => {
    if (event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation()
      if (event.shiftKey) actions.onPrev(); else actions.onNext()
    } else if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); actions.onClose()
    }
  }
}

export interface FindBarProps {
  query: string
  result: { index: number; count: number } | undefined
  /** 异步全文检索进行中：此时不能把“尚无结果”误报成“未找到匹配项”。 */
  searching?: boolean
  caseSensitive: boolean
  ignoreWidth: boolean
  wrapHint: boolean
  /** 外部按钮重复触发查找时递增，用于在已打开状态下重新聚焦输入框。 */
  focusSequence?: number
  onQuery(value: string): void
  onCaseSensitive(value: boolean): void
  onIgnoreWidth(value: boolean): void
  onNext(): void
  onPrev(): void
  onClose(): void
}

const checkboxStyle: React.CSSProperties = { accentColor: colors.accent, margin: 0, width: 12, height: 12, cursor: 'pointer' }
const labelStyle: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 10, color: colors.muted, cursor: 'pointer', whiteSpace: 'nowrap', userSelect: 'none' }
const navButton = { ...button, minHeight: 20, height: 20, width: 20, padding: 0, fontSize: 11, lineHeight: 1 }

/** 终端查找栏：仿浏览器 Ctrl+F，横排在终端上方独占一行，不遮挡终端内容。 */
export function FindBar(p: FindBarProps): React.ReactElement {
  const inputRef = useRef<HTMLInputElement>(null)
  const focusSequenceRef = useRef(p.focusSequence)
  // 打开时聚焦输入框并全选已有词，便于直接改写（浏览器查找栏习惯）。
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])
  useEffect(() => {
    if (p.focusSequence === undefined || focusSequenceRef.current === p.focusSequence) return
    focusSequenceRef.current = p.focusSequence
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [p.focusSequence])
  const hasQuery = p.query.length > 0
  return h('div', {
    role: 'search', 'aria-label': '终端查找',
    onKeyDown: createFindKeyDown({ onNext: p.onNext, onPrev: p.onPrev, onClose: p.onClose }),
    style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: '3px 6px', boxSizing: 'border-box', background: colors.panel, border: `1px solid ${colors.border}`, borderRadius: 4, flexShrink: 0 },
  },
    h('input', {
      ref: inputRef, type: 'text', 'aria-label': '查找内容', placeholder: '查找…', value: p.query,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onQuery(e.target.value),
      style: { ...inputStyle, width: 120, minHeight: 20, height: 20, padding: '0 6px', fontSize: 11 },
    }),
    h('button', { type: 'button', 'aria-label': '查找上一个', title: '查找上一个 (Shift+Enter)', onClick: p.onPrev, style: navButton }, '↑'),
    h('button', { type: 'button', 'aria-label': '查找下一个', title: '查找下一个 (Enter)', onClick: p.onNext, style: navButton }, '↓'),
    h('label', { style: labelStyle }, h('input', { type: 'checkbox', checked: p.caseSensitive, onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onCaseSensitive(e.target.checked), style: checkboxStyle }), '区分大小写'),
    h('label', { style: labelStyle }, h('input', { type: 'checkbox', checked: p.ignoreWidth, onChange: (e: React.ChangeEvent<HTMLInputElement>) => p.onIgnoreWidth(e.target.checked), style: checkboxStyle }), '忽略全半角'),
    h('span', {
      role: 'status', 'aria-live': 'polite',
      style: { fontSize: 10, minWidth: 40, textAlign: 'center', whiteSpace: 'nowrap', color: p.wrapHint ? colors.accent : p.searching ? colors.muted : p.result === undefined && hasQuery ? colors.dangerText : colors.muted },
    },
      p.wrapHint ? '已到达末尾，从头开始' : p.searching ? '搜索中…' : p.result ? (p.result.index > 0 ? `${p.result.index}/${p.result.count}` : `${p.result.count}+`) : hasQuery ? '未找到匹配项' : ''),
    h('button', { type: 'button', 'aria-label': '关闭查找', title: '关闭 (Esc)', onClick: p.onClose, style: navButton }, '✕'))
}
