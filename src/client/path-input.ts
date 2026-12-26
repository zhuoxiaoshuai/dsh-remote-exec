import React, { useEffect, useRef, useState } from 'react'
import type { FileEntry as Entry } from '../files/contracts.ts'
import { directoryMatches, pathContext } from './path-complete.ts'
import { useDismissOnOutside } from './use-dismiss.ts'

const h = React.createElement
/** 输入停顿多久后查询目录，避免每敲一个字符都打一次远端 list。 */
export const SUGGEST_DELAY_MS = 150
/** 候选上限：覆盖大部分目录，同时限制浮层 DOM 数量。 */
export const SUGGEST_LIMIT = 40

export interface PathInputProps {
  value: string
  disabled?: boolean
  connected: boolean
  invalid?: boolean
  /** 列出远端目录；失败时抛错，补全静默收起。 */
  listDirectory(path: string): Promise<Entry[]>
  onChange(value: string): void
  /** 明确的目录跳转（Enter 无高亮候选或点击「前往」）。 */
  onSubmit(path: string): void
}

interface SuggestState {
  entries: Entry[]
  /** 键盘方向键高亮项；-1 表示无高亮。 */
  highlight: number
  /** Tab 循环位置；独立于高亮，保证 Tab 填入时浮层无高亮。 */
  cursor: number
}

const candidateText = (entry: Entry): string => `${entry.path}${entry.path.endsWith('/') ? '' : '/'}`
const isComposing = (event: React.KeyboardEvent): boolean => event.nativeEvent.isComposing || event.keyCode === 229

/**
 * 远程路径输入框：Linux shell 式目录补全。
 * Tab/Shift+Tab 循环填入并保留浮层、无高亮；↑↓ 仅移动高亮；点击候选或 Enter 高亮项只填不跳；
 * 再次 Enter 或「前往」才提交导航。
 */
export function PathInput(p: PathInputProps): React.ReactElement {
  const [suggest, setSuggestState] = useState<SuggestState>()
  const suggestRef = useRef<SuggestState>()
  const epoch = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const valueRef = useRef(p.value)
  const selfFill = useRef<string>()
  const composing = useRef(false)
  const listRef = useRef(p.listDirectory); listRef.current = p.listDirectory
  const connectedRef = useRef(p.connected); connectedRef.current = p.connected

  const setSuggest = (next?: SuggestState): void => {
    suggestRef.current = next
    setSuggestState(next)
  }
  const close = (): void => {
    epoch.current++
    clearTimeout(timer.current)
    setSuggest(undefined)
  }
  const focused = (): boolean => typeof document !== 'undefined' && document.activeElement === input.current
  const active = (value: string, ticket: number): boolean => ticket === epoch.current && focused() && valueRef.current === value

  // Tab/点击填值由组件自己更新 valueRef，等这次受控刷新后清掉标记以保留浮层；
  // 外部路径变化（导航、服务切换）关闭旧浮层。
  useEffect(() => {
    if (selfFill.current !== undefined && selfFill.current === p.value) {
      selfFill.current = undefined
      valueRef.current = p.value
      return
    }
    if (valueRef.current === p.value) return
    valueRef.current = p.value
    close()
  }, [p.value])
  useEffect(() => () => clearTimeout(timer.current), [])
  useDismissOnOutside(box, !!suggest, close, { resize: false })

  const query = async (value: string, ticket: number, fill?: { reverse: boolean } | { highlight: 'first' | 'last' }): Promise<void> => {
    const context = pathContext(value)
    if (!context || !connectedRef.current) { if (ticket === epoch.current) setSuggest(undefined); return }
    let entries: Entry[]
    try { entries = await listRef.current(context.directory) } catch {
      if (ticket === epoch.current) setSuggest(undefined)
      return
    }
    if (!active(value, ticket)) return
    const matches = directoryMatches(entries, context.prefix).slice(0, SUGGEST_LIMIT)
    if (!matches.length) { setSuggest(undefined); return }
    if (fill && 'reverse' in fill) {
      const cursor = fill.reverse ? matches.length - 1 : 0
      const completed = candidateText(matches[cursor])
      selfFill.current = completed
      valueRef.current = completed
      setSuggest({ entries: matches, highlight: -1, cursor })
      p.onChange(completed)
      return
    }
    if (fill && 'highlight' in fill) {
      setSuggest({ entries: matches, highlight: fill.highlight === 'first' ? 0 : matches.length - 1, cursor: -1 })
      return
    }
    setSuggest({ entries: matches, highlight: -1, cursor: -1 })
  }

  const schedule = (value: string): void => {
    const ticket = ++epoch.current
    clearTimeout(timer.current)
    setSuggest(undefined)
    if (!pathContext(value) || !connectedRef.current) return
    timer.current = setTimeout(() => { void query(value, ticket) }, SUGGEST_DELAY_MS)
  }

  const fillAndKeep = (state: SuggestState, cursor: number): void => {
    const entry = state.entries[cursor]
    if (!entry) return
    const completed = candidateText(entry)
    selfFill.current = completed
    valueRef.current = completed
    setSuggest({ entries: state.entries, highlight: -1, cursor })
    p.onChange(completed)
  }
  const fillAndClose = (entry: Entry): void => {
    const completed = candidateText(entry)
    selfFill.current = completed
    valueRef.current = completed
    close()
    p.onChange(completed)
    input.current?.focus()
  }

  const keyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (composing.current || isComposing(event)) return
    const current = suggestRef.current
    if (event.key === 'Escape') {
      if (current) { event.preventDefault(); event.stopPropagation(); close() }
      return
    }
    if (event.key === 'Tab') {
      if (!pathContext(valueRef.current) || !connectedRef.current) return
      event.preventDefault()
      if (current?.entries.length) {
        const count = current.entries.length
        const next = current.cursor < 0
          ? (event.shiftKey ? count - 1 : 0)
          : (current.cursor + (event.shiftKey ? -1 : 1) + count) % count
        fillAndKeep(current, next)
        return
      }
      clearTimeout(timer.current)
      const ticket = ++epoch.current
      void query(valueRef.current, ticket, { reverse: event.shiftKey })
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!pathContext(valueRef.current) || !connectedRef.current) return
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      if (!current?.entries.length) {
        clearTimeout(timer.current)
        const ticket = ++epoch.current
        void query(valueRef.current, ticket, { highlight: delta > 0 ? 'first' : 'last' })
        return
      }
      const count = current.entries.length
      const highlight = current.highlight < 0 ? (delta > 0 ? 0 : count - 1) : (current.highlight + delta + count) % count
      setSuggest({ entries: current.entries, highlight, cursor: -1 })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (current && current.highlight >= 0) {
        const entry = current.entries[current.highlight]
        if (entry) { fillAndClose(entry); return }
      }
      close()
      p.onSubmit(valueRef.current)
    }
  }

  return h('div', { ref: box, className: 're-path-field' },
    h('input', {
      ref: input, className: 're-path-input', 'aria-label': '远程路径', disabled: p.disabled, value: p.value,
      spellCheck: false, autoComplete: 'off', 'aria-autocomplete': 'list', 'aria-expanded': !!suggest,
      'aria-invalid': p.invalid || undefined, 'data-invalid': p.invalid ? 'true' : undefined,
      onCompositionStart: () => { composing.current = true },
      onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement>) => { composing.current = false; const next = event.currentTarget.value; valueRef.current = next; schedule(next) },
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        const next = event.target.value
        valueRef.current = next
        selfFill.current = undefined
        p.onChange(next)
        schedule(next)
      },
      onKeyDown: keyDown,
    }),
    suggest ? h('div', {
      className: 're-path-suggest', role: 'listbox', 'aria-label': '路径补全',
    }, ...suggest.entries.map((entry, index) => h('div', {
      key: entry.path,
      className: 're-path-option',
      role: 'option',
      title: candidateText(entry),
      'aria-selected': index === suggest.highlight,
      'data-selected': index === suggest.highlight ? 'true' : undefined,
      onPointerDown: (event: React.PointerEvent) => event.preventDefault(),
      onClick: (event: React.MouseEvent) => { event.stopPropagation(); fillAndClose(entry) },
    }, h('span', { className: 're-path-option-name' }, candidateText(entry))))) : null)
}