import React, { useEffect, useId, useRef, useState } from 'react'
import { menuContentHeight, menuPlacement, type MenuPlacement } from './dialog-kit.ts'
import { SearchHighlight } from './search-highlight.ts'
const h = React.createElement
/** 浮层最大高度：约 8 行，超出后由浮层自身滚动，避免遮住整张表单。 */
const POPUP_MAX_HEIGHT = 240
export interface ResourceOption { value: string; label: string; disabled?: boolean }
const SEPARATOR = ' · '
const segmentsOf = (label: string): string[] => label.toLocaleLowerCase().split(SEPARATOR.toLocaleLowerCase())
const wordsOf = (query: string): string[] => query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
/** Loose subsequence: every character of `word` appears in order, with arbitrary gaps. */
function looseSubsequence(text: string, word: string): boolean {
  let at = -1
  return [...word].every(char => (at = text.indexOf(char, at + 1)) !== -1)
}
/**
 * Loose match used as the fallback when no contiguous match exists. Scoping it
 * to a single ` · ` segment matters: matched against the whole label, "sonic"
 * would still hit "StatefulSet · monitor-config" (**S**tateful**S**et →
 * m**o**nitor-co**n**f**i**g → **c**onfig), i.e. a ghost result in a namespace
 * that has no sonic workload at all.
 */
export function fuzzyResourceMatch(label: string, query: string): boolean {
  const segments = segmentsOf(label)
  return wordsOf(query).every(word => segments.some(segment => looseSubsequence(segment, word)))
}
/**
 * Segment-aware contiguous scoring, lower sorts first, -1 means no contiguous
 * match. Labels are `kind · name` for workloads but `name · state` for pods, so
 * rank by segment position instead of by which side the name sits on: a prefix
 * of any ` · `-separated segment outranks a mid-segment hit, and multi-word
 * queries rank by their weakest word.
 */
export function resourceMatchScore(label: string, words: string[]): number {
  const segments = segmentsOf(label)
  let worst = -1
  for (const word of words) {
    let best = -1
    for (const segment of segments) {
      const at = segment.indexOf(word)
      if (at === -1) continue
      const score = (at === 0 ? 0 : 1) * 10000 + at
      if (best === -1 || score < best) best = score
    }
    if (best === -1) return -1
    if (best > worst) worst = best
  }
  return worst
}
/**
 * Substring matches win outright; the loose subsequence pass only runs when no
 * contiguous match exists, so a typo still finds something instead of nothing.
 * A blank query keeps every row in API order — sort is stable, so equal scores
 * preserve the grouping the platform returned.
 */
export function filterResourceRows(rows: ResourceOption[], query: string): ResourceOption[] {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!words.length) return rows
  const scored = rows.map(row => ({ row, score: resourceMatchScore(row.label, words) })).filter(item => item.score >= 0)
  if (scored.length) return scored.sort((a, b) => a.score - b.score).map(item => item.row)
  return rows.filter(row => fuzzyResourceMatch(row.label, query))
}

/** 当前查询命中的高亮口径：连续匹配优先；只有全量回退到模糊子序列时才逐字高亮。 */
export function resourceMatchMode(rows: readonly ResourceOption[], query: string): 'none' | 'contiguous' | 'fuzzy' {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!words.length) return 'none'
  if (rows.some(row => resourceMatchScore(row.label, words) >= 0)) return 'contiguous'
  return rows.some(row => fuzzyResourceMatch(row.label, query)) ? 'fuzzy' : 'none'
}

export function firstEnabledResourceIndex(rows: readonly ResourceOption[]): number {
  return rows.findIndex(row => !row.disabled)
}

/** 键盘导航只落在可用候选上；没有可用候选时返回 -1。 */
export function nextEnabledResourceIndex(rows: readonly ResourceOption[], current: number, delta: 1 | -1): number {
  if (!rows.some(row => !row.disabled)) return -1
  const origin = current >= 0 && current < rows.length && !rows[current]?.disabled ? current : delta === 1 ? -1 : rows.length
  for (let step = 1; step <= rows.length; step++) {
    const index = (origin + delta * step + rows.length) % rows.length
    if (!rows[index]?.disabled) return index
  }
  return -1
}
/**
 * 可搜索的级联下拉：候选列表用 `position:fixed` 浮层渲染。
 * 内容区是 `overflow:auto` 的滚动容器，普通文档流的候选列表会把弹窗撑高并触发整窗滚动，
 * 固定定位既脱离内容区高度计算，也不会被内容区裁切；翻转与限高复用 FillSelect 的 menuPlacement。
 */
export function ResourceSelect(p: { label: string; value: string; rows: ResourceOption[]; disabled: boolean; placeholder?: string; onChange(value: string): void }): React.ReactElement {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [index, setIndex] = useState(0)
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  const input = useRef<HTMLInputElement>(null), root = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null), id = useId()
  const filtered = filterResourceRows(p.rows, query)
  const matchMode = resourceMatchMode(p.rows, query)
  const activeIndex = index >= 0 && index < filtered.length && !filtered[index]?.disabled ? index : firstEnabledResourceIndex(filtered)
  const chosen = p.rows.find(row => row.value === p.value)
  // 滚动回调要读到最新候选，避免为每次输入重新挂载监听。
  const latestFiltered = useRef(filtered)
  latestFiltered.current = filtered
  const close = () => { setOpen(false); setPlacement(null) }
  // 以输入框为锚点量一次位置：容器取视窗，浮层固定定位，上下翻转由 menuPlacement 决定。
  const place = (rows: ResourceOption[]) => {
    const field = input.current
    if (!field || typeof window === 'undefined') return
    const rect = field.getBoundingClientRect()
    setPlacement(menuPlacement({
      anchor: { top: rect.top, bottom: rect.bottom, left: rect.left },
      container: { width: window.innerWidth, height: window.innerHeight },
      preferredWidth: Math.round(rect.width),
      contentHeight: Math.min(POPUP_MAX_HEIGHT, menuContentHeight(rows.length)),
    }))
  }
  const show = (rows: ResourceOption[]) => { if (!p.disabled) { place(rows); setOpen(true) } }
  useEffect(() => { if (p.disabled) { setOpen(false); setPlacement(null) } }, [p.disabled])
  // 过滤后条目数变化会改变需要的浮层高度，重新量一次；已展开时也覆盖异步到达的新候选。
  useEffect(() => { if (open) place(filtered) }, [open, filtered.length])
  // 键盘移动后只滚浮层自身，不用 scrollIntoView，避免连带滚动弹窗内容区。
  useEffect(() => {
    const box = list.current, active = box?.querySelector<HTMLElement>('[data-active=true]')
    if (!open || !box || !active) return
    const view = box.getBoundingClientRect(), item = active.getBoundingClientRect()
    if (item.top < view.top) box.scrollTop -= view.top - item.top
    else if (item.bottom > view.bottom) box.scrollTop += item.bottom - view.bottom
  }, [open, activeIndex])
  // 点外部收起；内容区滚动时跟随锚点重新定位，只有字段整个滚出可视区才收起。
  useEffect(() => {
    if (!open) return
    const leave = () => close()
    const pointerDown = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) leave() }
    let frame = 0
    const follow = () => {
      frame = 0
      const field = input.current
      if (!field) return
      const body = root.current?.closest('.re-dialog-body')
      if (body) {
        const visible = body.getBoundingClientRect(), rect = field.getBoundingClientRect()
        if (rect.bottom < visible.top || rect.top > visible.bottom) { close(); return }
      }
      place(latestFiltered.current)
    }
    const scroll = (event: Event) => {
      if (list.current?.contains(event.target as Node)) return
      if (!frame) frame = requestAnimationFrame(follow)
    }
    document.addEventListener('mousedown', pointerDown, true)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', leave)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      document.removeEventListener('mousedown', pointerDown, true)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', leave)
    }
  }, [open])
  const choose = (row?: ResourceOption) => { if (!row || row.disabled) return; close(); setQuery(''); if (row.value !== p.value) p.onChange(row.value) }
  return h('div', { ref: root, className: 're-field', onBlur: (event: React.FocusEvent) => { if (!root.current?.contains(event.relatedTarget as Node)) close() } },
    h('label', { htmlFor: id, className: 're-field-label' }, p.label),
    h('div', { className: 're-ctl', 'data-disabled': p.disabled ? '' : undefined },
      h('input', { id, ref: input, role: 'combobox', 'data-selected-value': p.value, 'aria-label': p.label, 'aria-expanded': open && !p.disabled,
        'aria-controls': `${id}-options`, 'aria-autocomplete': 'list', 'aria-activedescendant': open && activeIndex >= 0 ? `${id}-${activeIndex}` : undefined,
        autoComplete: 'off', disabled: p.disabled, value: open ? query : chosen?.label || '', placeholder: chosen?.label || p.placeholder || '输入名称搜索或选择…',
        onFocus: () => { setQuery(''); setIndex(firstEnabledResourceIndex(p.rows)); show(p.rows) },
        onClick: () => { if (!open) { setQuery(''); setIndex(firstEnabledResourceIndex(p.rows)); show(p.rows) } },
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value); setIndex(firstEnabledResourceIndex(filterResourceRows(p.rows, event.target.value))); setOpen(true) },
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close() }
          else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!open) show(p.rows)
            setIndex(nextEnabledResourceIndex(filtered, activeIndex, event.key === 'ArrowDown' ? 1 : -1))
          }
          else if (event.key === 'Enter' && open) { event.preventDefault(); event.stopPropagation(); choose(filtered[activeIndex]) }
        } })),
    open && !p.disabled && placement ? h('div', {
      ref: list, id: `${id}-options`, role: 'listbox', 'aria-label': `${p.label}候选`,
      className: 're-res-pop', 'data-flipped': placement.flipped ? 'true' : undefined,
      style: { left: placement.left, top: placement.top, bottom: placement.bottom, width: placement.width, maxHeight: placement.maxHeight },
    },
      filtered.length ? filtered.map((row, i) => h('button', { key: row.value, id: `${id}-${i}`, type: 'button', role: 'option', tabIndex: -1,
        'data-value': row.value, 'data-active': i === activeIndex ? 'true' : undefined, 'aria-selected': row.value === p.value, 'aria-disabled': row.disabled, disabled: row.disabled,
        onMouseDown: (event: React.MouseEvent) => event.preventDefault(), onClick: () => choose(row),
        className: 're-opt', style: { gridTemplateColumns: 'minmax(0, 1fr)' } },
        h('span', { className: 're-opt-name', style: { overflowWrap: 'anywhere', whiteSpace: 'normal' } }, h(SearchHighlight, { text: row.label, query, mode: matchMode === 'fuzzy' ? 'fuzzy' : 'words' }))))
        : h('div', { className: 're-res-empty' }, '没有匹配的资源')) : null)
}
