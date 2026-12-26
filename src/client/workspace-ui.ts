import React, { useEffect, useRef, useState } from 'react'
import { colors } from './ui.ts'
import { SearchHighlight } from './search-highlight.ts'

const h = React.createElement

export const MONO = 'Cascadia Mono, Consolas, "Microsoft YaHei UI", "PingFang SC", monospace'

/** 操作方：只有人工接管显示「人工」，空闲与 AI 执行中统一归为「AI」。 */
export type OperatorKind = 'ai' | 'human' | 'unknown'
export const operatorKind = (row?: { mode?: string; control?: { mode?: string } } | null): OperatorKind => {
  if (!row) return 'unknown'
  const mode = row.mode ?? row.control?.mode
  return mode === 'human' ? 'human' : 'ai'
}
export const operatorLabel = (kind: OperatorKind): string => kind === 'human' ? '人工' : kind === 'ai' ? 'AI' : '未知'

export type Tone = 'ok' | 'bad' | 'unknown' | 'run' | 'wait' | 'taken' | 'muted'
const TONE: Record<Tone, { fg: string; bg: string; line: string }> = {
  ok: { fg: colors.ok, bg: `color-mix(in srgb, ${colors.ok} 11%, ${colors.panel})`, line: `color-mix(in srgb, ${colors.ok} 24%, transparent)` },
  bad: { fg: colors.dangerText, bg: colors.dangerBg, line: `color-mix(in srgb, ${colors.dangerText} 24%, transparent)` },
  unknown: { fg: '#946200', bg: 'color-mix(in srgb, #d99a18 13%, var(--re-panel))', line: 'color-mix(in srgb, #d99a18 28%, transparent)' },
  run: { fg: colors.accent, bg: `color-mix(in srgb, ${colors.accent} 10%, ${colors.panel})`, line: `color-mix(in srgb, ${colors.accent} 24%, transparent)` },
  wait: { fg: colors.muted, bg: `color-mix(in srgb, ${colors.muted} 10%, ${colors.panel})`, line: `color-mix(in srgb, ${colors.muted} 22%, transparent)` },
  taken: { fg: '#0f6b63', bg: 'color-mix(in srgb, #0f9b8e 12%, var(--re-panel))', line: 'color-mix(in srgb, #0f9b8e 26%, transparent)' },
  muted: { fg: colors.muted, bg: `color-mix(in srgb, ${colors.muted} 9%, ${colors.panel})`, line: `color-mix(in srgb, ${colors.muted} 20%, transparent)` },
}
function Svg(p: { size?: number; children?: React.ReactNode; viewBox?: string; fill?: boolean; strokeWidth?: number }): React.ReactElement {
  const fill = p.fill
  return h('svg', { width: p.size ?? 14, height: p.size ?? 14, viewBox: p.viewBox ?? '0 0 16 16', fill: fill ? 'currentColor' : 'none', stroke: fill ? undefined : 'currentColor', strokeWidth: fill ? undefined : (p.strokeWidth ?? 1.35), strokeLinecap: fill ? undefined : 'round', strokeLinejoin: fill ? undefined : 'round', 'aria-hidden': true, focusable: false, style: { flex: 'none', display: 'block' } }, p.children)
}

export const IconSpark = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 11, fill: true }, h('path', { d: 'M8 1.7l1.45 4 4 1.45-4 1.45L8 12.6 6.55 8.6l-4-1.45 4-1.45L8 1.7Z' }))
export const IconUser = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 12 }, h('circle', { cx: 8, cy: 5.1, r: 2.3 }), h('path', { d: 'M3.6 13.3c.4-2.5 2.1-3.9 4.4-3.9s4 1.4 4.4 3.9' }))
export const IconDocker = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 14, viewBox: '0 0 16 16' },
  h('path', { d: 'M2.2 7.4h2.1V5.5H2.2v1.9Zm2.7 0h2.1V5.5H4.9v1.9Zm2.7 0h2.1V5.5H7.6v1.9Zm-2.7-2.2h2.1V3.4H4.9v1.8Zm2.7 0h2.1V3.4H7.6v1.8ZM10.3 7.4h2.1V5.5h-2.1v1.9Z' }),
  h('path', { d: 'M1.6 8.8h11.2c.2 2.6-1.7 5-5.2 5-3 0-5-1.5-5.6-4-.6 0-1.3-.2-1.8-.6.5-.5 1-.5 1.4-.4Z' }))
export const IconSsh = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 14 },
  h('rect', { x: 2.1, y: 2.9, width: 11.8, height: 10.2, rx: 2 }),
  h('path', { d: 'm4.7 6.3 2.3 1.9-2.3 1.9M8.4 10.2h2.7' }))
export const IconTerminal = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 14 },
  h('rect', { x: 2.2, y: 3, width: 11.6, height: 10, rx: 2 }), h('path', { d: 'm5 6.4 2.1 1.8L5 10M8.4 10.1h2.4' }))
export const IconFolder = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 14 },
  h('path', { d: 'M2.2 4.4c0-.7.5-1.2 1.2-1.2h2.4l1.3 1.5h5.5c.7 0 1.2.5 1.2 1.2v6.2c0 .7-.5 1.2-1.2 1.2H3.4c-.7 0-1.2-.5-1.2-1.2V4.4Z' }))
export const IconSearch = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 13 }, h('circle', { cx: 7, cy: 7, r: 4.1 }), h('path', { d: 'm10.1 10.1 3 3' }))
export const IconCopy = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 12 },
  h('rect', { x: 5.3, y: 5.3, width: 8, height: 8, rx: 1.5 }), h('path', { d: 'M10.7 5.3V4c0-.8-.6-1.4-1.4-1.4h-4.4C4.1 2.6 3.5 3.2 3.5 4v4.4c0 .8.6 1.4 1.4 1.4h.4' }))
export const IconChevron = (p: { size?: number; down?: boolean }): React.ReactElement => h('span', { style: { display: 'grid', placeItems: 'center', transform: p.down === false ? 'rotate(0deg)' : 'rotate(90deg)', transition: 'transform .14s ease', flex: 'none' } },
  h(Svg, { size: p.size ?? 12, strokeWidth: 1.5 }, h('path', { d: 'm6 3.5 4.5 4.5L6 12.5' })))
export const IconRefresh = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 12 },
  h('path', { d: 'M13 8a5 5 0 1 1-1.5-3.6' }), h('path', { d: 'M13 2.6v3h-3' }))
export const IconLock = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 12 },
  h('rect', { x: 3.3, y: 7.1, width: 9.4, height: 6.3, rx: 1.6 }), h('path', { d: 'M5.4 7.1V5.4a2.6 2.6 0 0 1 5.2 0v1.7' }))
export const IconX = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 11, strokeWidth: 1.6 }, h('path', { d: 'm4 4 8 8M12 4l-8 8' }))
export const IconCheck = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 11, strokeWidth: 1.7 }, h('path', { d: 'm3 8.2 3.2 3.2L13 4.8' }))
export const IconArrowLeft = (p: { size?: number }): React.ReactElement => h(Svg, { size: p.size ?? 12, strokeWidth: 1.5 }, h('path', { d: 'M12.8 8H3.2M7 3.8 3 8l4 4.2' }))

export function ConnectionTypeIcon(p: { type?: string; size?: number }): React.ReactElement {
  if (p.type === 'docker') return h(IconDocker, { size: p.size })
  if (p.type === 'ssh') return h(IconSsh, { size: p.size })
  return h(IconTerminal, { size: p.size })
}

export function OperatorBadge(p: { kind?: OperatorKind; compact?: boolean }): React.ReactElement {
  const kind = p.kind ?? 'unknown'
  const palette = kind === 'human'
    ? { fg: '#0f6b63', bg: 'color-mix(in srgb, #0f9b8e 13%, var(--re-panel))', line: 'color-mix(in srgb, #0f9b8e 30%, transparent)' }
    : kind === 'ai'
      ? { fg: '#5b3fc4', bg: 'color-mix(in srgb, #6d4bd1 12%, var(--re-panel))', line: 'color-mix(in srgb, #6d4bd1 27%, transparent)' }
      : { fg: colors.muted, bg: `color-mix(in srgb, ${colors.muted} 9%, ${colors.panel})`, line: `color-mix(in srgb, ${colors.muted} 20%, transparent)` }
  const compact = !!p.compact
  return h('span', {
    'data-operator-badge': kind,
    'data-ai-badge': kind === 'ai' ? 'true' : undefined,
    title: kind === 'human' ? '人工接管' : kind === 'ai' ? 'AI 执行' : '操作方未知',
    style: {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: compact ? 0 : 3,
      height: compact ? 15 : 20, minWidth: compact ? 18 : 0, padding: compact ? '0 3px' : '0 6px',
      borderRadius: compact ? 4 : 999, boxSizing: 'border-box', flex: 'none',
      background: palette.bg, color: palette.fg, boxShadow: `inset 0 0 0 1px ${palette.line}`,
      fontSize: compact ? 8.5 : 10.5, fontWeight: 700, lineHeight: 1, letterSpacing: compact ? 0 : '.01em', whiteSpace: 'nowrap',
    },
  }, !compact && kind === 'ai' ? h(IconSpark, { size: 10 }) : !compact && kind === 'human' ? h(IconUser, { size: 11 }) : null, operatorLabel(kind))
}

/**
 * 连接树与批量列表使用的无背景操作方标识：AI 为小号粗体字母，人工为线框小人。
 * 透明底、无描边、无内边距，放在类型图标正下方的 16×24 纵向槽里。
 */
export function OperatorMark(p: { kind?: OperatorKind }): React.ReactElement {
  const kind = p.kind ?? 'unknown'
  const color = kind === 'human' ? '#0f6b63' : kind === 'ai' ? '#5b3fc4' : colors.muted
  const title = kind === 'human' ? '人工接管' : kind === 'ai' ? 'AI 执行' : '操作方未知'
  return h('span', {
    'data-operator-mark': kind,
    'data-ai-mark': kind === 'ai' ? 'true' : undefined,
    title,
    style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', height: 8, lineHeight: '8px', minWidth: 8, background: 'transparent', padding: 0, border: 0, boxShadow: 'none', color, flex: 'none', fontFamily: 'inherit', fontSize: 7.5, fontWeight: 800, letterSpacing: '.02em', whiteSpace: 'nowrap' },
  }, kind === 'human'
    ? h('svg', { width: 8, height: 8, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true, focusable: false, style: { display: 'block', flex: 'none' } },
      h('circle', { cx: 8, cy: 5.2, r: 2.5 }),
      h('path', { d: 'M3.4 13.4c.4-2.6 2.2-4 4.6-4s4.2 1.4 4.6 4' }))
    : kind === 'ai' ? 'AI' : '—')
}

export function StatusPill(p: { tone: Tone; label: string; spin?: boolean }): React.ReactElement {
  const t = TONE[p.tone] ?? TONE.muted
  return h('span', {
    'data-status-pill': p.tone,
    style: { display: 'inline-flex', alignItems: 'center', gap: 4, height: 20, padding: '0 7px', borderRadius: 999, boxSizing: 'border-box', flex: 'none', background: t.bg, color: t.fg, boxShadow: `inset 0 0 0 1px ${t.line}`, fontSize: 10.5, fontWeight: 600, lineHeight: 1, whiteSpace: 'nowrap' },
  }, p.spin ? h('i', { className: 're-ws-spin', style: { width: 8, height: 8, borderRadius: '50%', border: '1.5px solid currentColor', borderTopColor: 'transparent', boxSizing: 'border-box', display: 'inline-block' } }) : h('i', { style: { width: 5, height: 5, borderRadius: '50%', background: 'currentColor', display: 'inline-block' } }), p.label)
}

export function CopyButton(p: { text: string; disabled?: boolean; dark?: boolean; label?: string }): React.ReactElement {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  const copy = (): void => {
    if (p.disabled || !p.text) return
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (!clipboard?.writeText) { setCopied('fail'); return }
    clipboard.writeText(p.text).then(() => setCopied('ok'), () => setCopied('fail'))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied('idle'), 1400)
  }
  const title = copied === 'ok' ? '已复制' : copied === 'fail' ? '复制失败' : (p.label || '复制')
  const c = p.dark ? { color: '#9aa5b8', hover: '#f1f5ff', bg: 'rgba(255,255,255,.08)' } : { color: colors.muted, hover: colors.text, bg: colors.button }
  return h('button', {
    type: 'button', title, 'aria-label': title, disabled: p.disabled,
    className: 're-ws-iconbtn',
    onClick: (event: React.MouseEvent) => { event.stopPropagation(); copy() },
    style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 3, height: 20, minWidth: 20, padding: '0 4px', border: 0, borderRadius: 5, background: 'transparent', color: c.color, cursor: p.disabled ? 'default' : 'pointer', flex: 'none', fontSize: 10, opacity: p.disabled ? .4 : 1 },
  }, copied === 'ok' ? h(IconCheck, { size: 11 }) : h(IconCopy, { size: 11 }), copied === 'ok' ? h('span', { style: { fontSize: 9.5 } }, '已复制') : null)
}

/** 深色命令块：与设计稿一致，等宽字体、$ 前缀、复制按钮。 */
export function CommandBlock(p: { command?: string; connected?: boolean; placeholder?: string; compact?: boolean; highlight?: string }): React.ReactElement {
  const text = p.command || ''
  return h('div', { className: 're-ws-cmd', style: { display: 'flex', alignItems: 'flex-start', gap: 7, padding: p.compact ? '6px 8px' : '8px 10px', borderRadius: 8, background: '#121620', color: '#e4e9f2', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.06)', fontFamily: MONO, fontSize: 11.5, lineHeight: 1.65, minWidth: 0 } },
    h('span', { style: { color: '#8b93ff', fontWeight: 700, flex: 'none', userSelect: 'none' } }, '$'),
    text ? h('code', { className: 're-ws-code', style: { flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' } }, h(SearchHighlight, { text, query: p.highlight, onDark: true })) : h('span', { style: { flex: 1, color: '#7f8a9e', fontStyle: 'italic' } }, p.placeholder || '命令未记录'),
    text ? h(CopyButton, { text, dark: true, disabled: p.connected === false }) : null)
}

/** 输出块：输出标签 + stdout/stderr + 展开全部 + 等宽文本；失败态红色。 */
export function OutputBlock(p: { text?: string; stream?: 'stdout' | 'stderr' | string; failed?: boolean; connected?: boolean; label?: string; emptyText?: string; maxLines?: number; highlight?: string }): React.ReactElement {
  const text = p.text || ''
  const [expanded, setExpanded] = useState(false)
  const lines = text ? text.split('\n') : []
  const long = lines.length > (p.maxLines ?? 4) || text.length > 420
  const failed = !!p.failed
  const headColor = failed ? colors.dangerText : colors.muted
  const bg = failed ? `color-mix(in srgb, ${colors.dangerText} 5%, ${colors.bg})` : colors.bg
  const line = failed ? `color-mix(in srgb, ${colors.dangerText} 22%, ${colors.border})` : colors.border
  return h('div', { className: 're-ws-out', 'data-output-block': failed ? 'stderr' : (p.stream || 'stdout'), style: { borderRadius: 8, background: bg, boxShadow: `inset 0 0 0 1px ${line}`, overflow: 'hidden', minWidth: 0 } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '6px 9px 0', minHeight: 22, color: headColor, fontSize: 10.5 } },
      h('span', { style: { fontWeight: 600 } }, p.label || '输出'),
      h('span', { style: { padding: '1px 5px', borderRadius: 4, background: `color-mix(in srgb, ${headColor} 10%, transparent)`, fontFamily: MONO, fontSize: 9.5, fontWeight: 600, lineHeight: '13px' } }, p.stream || 'stdout'),
      h('span', { style: { flex: 1 } }),
      p.text ? h(CopyButton, { text, disabled: p.connected === false }) : null),
    text ? h('pre', { className: 're-ws-code', style: { margin: 0, padding: '5px 9px 8px', fontFamily: MONO, fontSize: 11.5, lineHeight: 1.68, color: failed ? colors.dangerText : colors.text, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: expanded ? undefined : (p.maxLines ?? 4) * 19.3 + 4, overflow: 'hidden', position: 'relative', userSelect: 'text' } }, h(SearchHighlight, { text, query: p.highlight }))
      : h('div', { style: { padding: '6px 9px 9px', fontSize: 11, color: colors.muted } }, p.emptyText || '暂无输出'),
    long && text ? h('button', { type: 'button', className: 're-ws-link', onClick: (event: React.MouseEvent) => { event.stopPropagation(); setExpanded(v => !v) }, style: { display: 'flex', alignItems: 'center', gap: 3, width: '100%', border: 0, borderTop: `1px solid ${line}`, background: 'transparent', color: colors.accent, fontSize: 10.5, fontWeight: 500, padding: '5px 9px', cursor: 'pointer', textAlign: 'left' } },
      expanded ? '收起输出' : `展开全部 ${lines.length} 行`, h(IconChevron, { size: 9, down: !expanded })) : null)
}

export function SectionCard(p: { children?: React.ReactNode; style?: React.CSSProperties }): React.ReactElement {
  return h('div', { className: 're-ws-card', style: { background: colors.panel, border: `1px solid ${colors.border}`, borderRadius: 12, boxSizing: 'border-box', minWidth: 0, ...p.style } }, p.children)
}

export function StepBadge(p: { n: number }): React.ReactElement {
  return h('span', { style: { display: 'inline-grid', placeItems: 'center', width: 20, height: 20, borderRadius: 6, background: `color-mix(in srgb, ${colors.accent} 11%, ${colors.panel})`, color: colors.accent, fontSize: 10.5, fontWeight: 700, flex: 'none' } }, p.n)
}

export function FieldSelect(p: { value: string; onChange(value: string): void; label: string; options: { value: string; label: string }[]; style?: React.CSSProperties }): React.ReactElement {
  return h('select', {
    'aria-label': p.label, value: p.value, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => p.onChange(event.target.value),
    className: 're-ws-select',
    style: { height: 28, borderRadius: 7, border: `1px solid ${colors.border}`, background: colors.panel, color: colors.text, fontSize: 11.5, padding: '0 22px 0 8px', cursor: 'pointer', ...p.style },
  }, ...p.options.map(o => h('option', { key: o.value, value: o.value }, o.label)))
}

export function SearchInput(p: { value: string; onChange(value: string): void; placeholder: string; style?: React.CSSProperties }): React.ReactElement {
  return h('div', { style: { position: 'relative', display: 'flex', alignItems: 'center', minWidth: 0, ...p.style } },
    h('span', { style: { position: 'absolute', left: 8, color: colors.muted, pointerEvents: 'none', display: 'grid' } }, h(IconSearch, { size: 12 })),
    h('input', {
      type: 'search', value: p.value, placeholder: p.placeholder, 'aria-label': p.placeholder,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => p.onChange(event.target.value),
      className: 're-ws-input',
      style: { height: 28, width: '100%', boxSizing: 'border-box', borderRadius: 7, border: `1px solid ${colors.border}`, background: colors.panel, color: colors.text, fontSize: 11.5, padding: '0 8px 0 26px', outline: 'none' },
    }))
}

export function WorkspaceStyle(): React.ReactElement {
  return h('style', {}, `
.re-ws,.re-ws *{box-sizing:border-box}
.re-ws{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;color:var(--re-text)}
.re-ws button{font:inherit}
.re-ws button:focus-visible,.re-ws input:focus-visible,.re-ws select:focus-visible,.re-ws textarea:focus-visible,.re-ws summary:focus-visible{outline:2px solid var(--re-accent);outline-offset:1px}
.re-ws-card{transition:border-color .14s ease,box-shadow .14s ease}
.re-ws-click{cursor:pointer;transition:border-color .14s ease,box-shadow .14s ease}
.re-ws-click:hover{border-color:color-mix(in srgb,var(--re-accent) 38%,var(--re-border))}
.re-ws-ghost:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 8%,transparent);color:var(--re-text)}
.re-ws-iconbtn:hover:not(:disabled){background:color-mix(in srgb,currentColor 14%,transparent);color:inherit}
.re-ws-link:hover{text-decoration:underline}
.re-ws-input:focus,.re-ws-select:focus,.re-ws-textarea:focus{border-color:var(--re-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--re-accent) 14%,transparent)}
.re-ws-code::selection,.re-ws-cmd .re-ws-code::selection{background:color-mix(in srgb,var(--re-accent) 35%,transparent)}
.re-ws-spin{display:inline-block;animation:re-ws-spin .9s linear infinite}
@keyframes re-ws-spin{to{transform:rotate(360deg)}}
.re-ws-scroll{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--re-muted) 30%,transparent) transparent}
.re-ws-scroll::-webkit-scrollbar{width:8px;height:8px}
.re-ws-scroll::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--re-muted) 28%,transparent);border-radius:8px;border:2px solid transparent;background-clip:padding-box}
.re-ws-fade{animation:re-ws-fade .16s ease}
@keyframes re-ws-fade{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.re-ws-spin,.re-ws-fade{animation:none}.re-ws *{transition:none!important}}
.re-term-ctrl{transition:border-color .14s ease,background-color .14s ease}
.re-term-ctrl:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 4%,var(--re-panel));border-color:color-mix(in srgb,var(--re-accent) 22%,var(--re-border))}
.re-term-icbtn:hover:not(:disabled){background:color-mix(in srgb,var(--re-text) 6%,var(--re-panel));color:var(--re-text)}
.re-term-icbtn[aria-expanded="true"],.re-term-icbtn[aria-pressed="true"]{background:color-mix(in srgb,var(--re-accent) 12%,var(--re-panel));color:var(--re-accent)}
`)
}