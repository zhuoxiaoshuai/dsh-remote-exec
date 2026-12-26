import React from 'react'
import { colors } from './ui.ts'

const h = React.createElement
const SEPARATOR = ' · '

export type HighlightMode = 'phrase' | 'words' | 'fuzzy'

export interface HighlightSegment {
  text: string
  hit: boolean
}

type Range = [start: number, end: number]

const wordsOf = (query: string): string[] => query.toLowerCase().trim().split(/\s+/).filter(Boolean)

/** 字面量、不区分大小写地查找全部出现位置，避免把正则元字符误当成表达式。 */
function phraseRanges(text: string, needle: string): Range[] {
  const target = needle.toLowerCase()
  if (!target) return []
  const lower = text.toLowerCase()
  const ranges: Range[] = []
  let from = 0
  while (from <= lower.length - target.length) {
    const at = lower.indexOf(target, from)
    if (at < 0) break
    ranges.push([at, at + target.length])
    from = at + Math.max(1, target.length)
  }
  return ranges
}

function mergeRanges(ranges: readonly Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: Range[] = []
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

function buildSegments(text: string, ranges: readonly Range[]): HighlightSegment[] {
  const merged = mergeRanges(ranges)
  if (!merged.length) return [{ text, hit: false }]
  const out: HighlightSegment[] = []
  let at = 0
  for (const [start, end] of merged) {
    if (start > at) out.push({ text: text.slice(at, start), hit: false })
    out.push({ text: text.slice(start, end), hit: true })
    at = end
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false })
  return out
}

function segmentsOfLabel(label: string): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = []
  let cursor = 0
  for (;;) {
    const at = label.indexOf(SEPARATOR, cursor)
    if (at < 0) {
      out.push({ start: cursor, text: label.slice(cursor) })
      return out
    }
    out.push({ start: cursor, text: label.slice(cursor, at) })
    cursor = at + SEPARATOR.length
  }
}

/** 与 resource-select 的 looseSubsequence 同口径：按码点贪心找子序列，返回原串下标区间。 */
function greedyRanges(text: string, word: string): Range[] | undefined {
  const ranges: Range[] = []
  let cursor = 0
  for (const target of word) {
    let found = -1
    let char = ''
    for (let at = cursor; at < text.length;) {
      const cp = text.codePointAt(at) ?? 0
      char = String.fromCodePoint(cp)
      if (char.toLowerCase() === target) { found = at; break }
      at += char.length
    }
    if (found < 0) return undefined
    ranges.push([found, found + char.length])
    cursor = found + char.length
  }
  return ranges
}

function fuzzyRanges(text: string, query: string): Range[] {
  const words = wordsOf(query)
  if (!words.length) return []
  const segments = segmentsOfLabel(text)
  const ranges: Range[] = []
  for (const word of words) {
    // 连续命中优先按整词高亮（可跨分段找）；只有该词确实不连续时才退回逐字子序列。
    let matched: Range[] | undefined
    let offset = 0
    for (const segment of segments) {
      const contiguous = phraseRanges(segment.text, word)
      if (contiguous.length) { matched = contiguous; offset = segment.start; break }
    }
    if (!matched) {
      for (const segment of segments) {
        const greedy = greedyRanges(segment.text, word)
        if (greedy) { matched = greedy; offset = segment.start; break }
      }
    }
    if (matched) for (const [start, end] of matched) ranges.push([start + offset, end + offset])
  }
  return ranges
}

export function searchSegments(text: string, query: string, mode: HighlightMode = 'phrase'): HighlightSegment[] {
  if (!text || !query.trim()) return [{ text, hit: false }]
  if (mode === 'fuzzy') return buildSegments(text, fuzzyRanges(text, query))
  const needles = mode === 'words' ? wordsOf(query) : [query.trim()]
  const ranges: Range[] = []
  for (const needle of needles) ranges.push(...phraseRanges(text, needle))
  return buildSegments(text, ranges)
}

const hitStyle = (onDark: boolean): React.CSSProperties => ({
  background: colors.hitStrong,
  color: onDark ? '#f8fafc' : colors.text,
  borderRadius: 2,
  padding: 0,
  margin: 0,
  boxShadow: `inset 0 -1.6px 0 ${colors.hitActive}`,
  boxDecorationBreak: 'clone',
  WebkitBoxDecorationBreak: 'clone',
})

export function SearchHighlight(p: { text: string; query?: string; mode?: HighlightMode; onDark?: boolean }): React.ReactElement {
  const segments = searchSegments(p.text, p.query ?? '', p.mode ?? 'phrase')
  if (!segments.some(segment => segment.hit)) return h(React.Fragment, null, p.text)
  return h(React.Fragment, null, segments.map((segment, index) => segment.hit
    ? h('mark', { key: index, 'data-search-hit': '', style: hitStyle(p.onDark === true) }, segment.text)
    : segment.text))
}