import React, { useEffect, useId, useRef, useState } from 'react'
import { colors, inputStyle } from './ui.ts'
const h = React.createElement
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
/** Inline searchable options, with no document-wide event interception. */
export function ResourceSelect(p: { label: string; value: string; rows: ResourceOption[]; disabled: boolean; onChange(value: string): void }): React.ReactElement {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null), root = useRef<HTMLDivElement>(null), id = useId()
  const filtered = filterResourceRows(p.rows, query)
  const chosen = p.rows.find(row => row.value === p.value)
  useEffect(() => { if (p.disabled) setOpen(false) }, [p.disabled])
  const choose = (row?: ResourceOption) => { if (!row || row.disabled) return; setOpen(false); setQuery(''); if (row.value !== p.value) p.onChange(row.value) }
  return h('div', { ref: root, style: { display: 'grid', gap: 5, minWidth: 0 }, onBlur: (event: React.FocusEvent) => { if (!root.current?.contains(event.relatedTarget as Node)) setOpen(false) } },
    h('label', { htmlFor: id }, p.label),
    h('input', { id, ref: input, role: 'combobox', 'data-selected-value': p.value, 'aria-label': p.label, 'aria-expanded': open && !p.disabled,
      'aria-controls': `${id}-options`, 'aria-autocomplete': 'list', 'aria-activedescendant': open && filtered[index] ? `${id}-${index}` : undefined,
      autoComplete: 'off', disabled: p.disabled, style: inputStyle, value: open ? query : chosen?.label || '', placeholder: chosen?.label || '输入名称搜索或选择…',
      onFocus: () => { setOpen(true); setQuery(''); setIndex(0) },
      onClick: () => { if (!open) { setOpen(true); setQuery(''); setIndex(0) } },
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value); setIndex(0); setOpen(true) },
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false) }
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); setIndex(value => Math.max(0, Math.min(filtered.length - 1, value + (event.key === 'ArrowDown' ? 1 : -1)))) }
        else if (event.key === 'Enter' && open) { event.preventDefault(); event.stopPropagation(); choose(filtered[index]) }
      } }),
    open && !p.disabled ? h('div', { id: `${id}-options`, role: 'listbox', 'aria-label': `${p.label}候选`, style: { maxHeight: 160, overflowY: 'auto', border: `1px solid ${colors.border}`, borderRadius: 8, background: colors.input } },
      filtered.length ? filtered.map((row, i) => h('button', { key: row.value, id: `${id}-${i}`, type: 'button', role: 'option', tabIndex: -1,
        'data-value': row.value, 'aria-selected': row.value === p.value, 'aria-disabled': row.disabled, disabled: row.disabled,
        onMouseDown: (event: React.MouseEvent) => event.preventDefault(), onClick: () => choose(row),
        style: { display: 'block', width: '100%', border: 0, padding: '8px 10px', textAlign: 'left', color: row.disabled ? colors.muted : colors.text, background: i === index ? colors.button : 'transparent', font: 'inherit', overflowWrap: 'anywhere', cursor: row.disabled ? 'default' : 'pointer' } }, row.label))
        : h('div', { style: { padding: 10, color: colors.muted } }, '没有匹配的资源')) : null)
}
