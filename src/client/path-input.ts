import React, { useEffect, useRef, useState } from 'react'
import type { FileEntry as Entry } from '../files/contracts.ts'
import { colors, inputStyle } from './ui.ts'
import { directoryMatches, pathContext, tabCompletion } from './path-complete.ts'
import { useDismissOnOutside } from './use-dismiss.ts'

const h = React.createElement
/** 输入停顿多久后查询目录，避免每敲一个字符都打一次远端 list。 */
const SUGGEST_DELAY_MS = 150
/** 候选上限：超过后补全意义不大，也避免一次渲染过多行。 */
const SUGGEST_LIMIT = 50

export interface PathInputProps {
  value: string
  disabled?: boolean
  connected: boolean
  /** 列出远端目录；失败时抛错，补全静默收起。 */
  listDirectory(path: string): Promise<Entry[]>
  onChange(value: string): void
  /** 按 Enter 或点击候选：跳到该目录。 */
  onSubmit(path: string): void
}

/** 路径输入框：按前缀列出远端目录，支持 Tab 补全、上下键选择和点击进入。 */
export function PathInput(p: PathInputProps): React.ReactElement {
  const [suggest, setSuggest] = useState<{ entries: Entry[]; index: number }>()
  const epoch = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef(p.listDirectory); list.current = p.listDirectory
  const connected = useRef(p.connected); connected.current = p.connected

  const close = (): void => { epoch.current++; clearTimeout(timer.current); setSuggest(undefined) }
  // 点击输入框和候选以外区域即收起，避免挡住文件列表。
  useDismissOnOutside(box, !!suggest, close, { resize: false })
  useEffect(() => () => clearTimeout(timer.current), [])

  const query = async (value: string, ticket = ++epoch.current): Promise<void> => {
    const context = pathContext(value)
    if (!context || !connected.current) { setSuggest(undefined); return }
    try {
      const entries = await list.current(context.directory)
      if (ticket !== epoch.current) return
      const matches = directoryMatches(entries, context.prefix).slice(0, SUGGEST_LIMIT)
      setSuggest(matches.length ? { entries: matches, index: -1 } : undefined)
    } catch {
      if (ticket === epoch.current) setSuggest(undefined)
    }
  }
  const schedule = (value: string): void => {
    const ticket = ++epoch.current
    clearTimeout(timer.current)
    setSuggest(undefined)
    if (!pathContext(value)) return
    timer.current = setTimeout(() => { void query(value, ticket) }, SUGGEST_DELAY_MS)
  }
  const choose = (entry: Entry): void => { close(); p.onChange(entry.path); p.onSubmit(entry.path) }
  const keyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') { if (suggest) { event.preventDefault(); close() } return }
    if (suggest) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setSuggest(current => current ? { ...current, index: (current.index + delta + current.entries.length) % current.entries.length } : current)
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        const next = tabCompletion(p.value, suggest.entries.map(entry => entry.name))
        if (next) { p.onChange(next); schedule(next) }
        return
      }
      if (event.key === 'Enter' && suggest.index >= 0) { event.preventDefault(); choose(suggest.entries[suggest.index]); return }
    }
    // 表单提交仍由父组件负责；这里先收起候选并跳到当前输入值。
    if (event.key === 'Enter') { event.preventDefault(); close(); p.onSubmit(p.value) }
  }
  return h('div', { ref: box, style: { position: 'relative', flex: 1, minWidth: 0 } },
    h('input', {
      'aria-label': '远程路径', disabled: p.disabled, value: p.value,
      'aria-autocomplete': 'list', 'aria-expanded': !!suggest,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => { p.onChange(event.target.value); schedule(event.target.value) },
      onKeyDown: keyDown,
      style: { ...inputStyle, width: '100%' },
    }),
    suggest ? h('div', {
      role: 'listbox', 'aria-label': '路径补全',
      style: { position: 'absolute', top: 'calc(100% + 3px)', left: 0, right: 0, zIndex: 30, maxHeight: 220, overflowY: 'auto', padding: 4, border: `1px solid ${colors.border}`, borderRadius: 4, background: colors.panel, boxShadow: '0 8px 24px rgba(0,0,0,.35)' },
    },
    ...suggest.entries.map((entry, index) => h('div', {
      key: entry.path, role: 'option', title: entry.path, 'aria-selected': index === suggest.index,
      onMouseEnter: () => setSuggest(current => current ? { ...current, index } : current),
      // 按下时保持输入框焦点，点击才不会被 blur 抢走。
      onPointerDown: (event: React.PointerEvent) => event.preventDefault(),
      onClick: () => choose(entry),
      style: { padding: '4px 8px', borderRadius: 3, fontSize: 12, color: colors.accent, cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', background: index === suggest.index ? `color-mix(in srgb, ${colors.accent} 16%, transparent)` : undefined },
    }, `${entry.name}/`))) : null)
}
