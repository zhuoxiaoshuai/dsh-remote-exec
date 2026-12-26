import React, { useMemo, useState } from 'react'
import type { OperationRecord } from '../foundation/operation-store.ts'
import type { RosterService } from '../protocol.ts'
import type { ClientReply } from './client-requests.ts'
import { colors } from './ui.ts'
import {
  CommandBlock, FieldSelect, IconArrowLeft, IconChevron, IconRefresh, MONO, OperatorBadge, OutputBlock, SearchInput,
  SectionCard, StatusPill, WorkspaceStyle,
} from './workspace-ui.ts'
import {
  connectionOptions, defaultRecordFilters, durationText, filterRecords, kindLabel, operatorCounts, outputText,
  recordMatchExcerpt, recordOperator, recordStats, recordStatus, recordStream, recordTitle, serviceInfo, shortId, timeText,
  type RecordFilters,
} from './operation-view.ts'
import { SearchHighlight } from './search-highlight.ts'

const h = React.createElement

const ghostButton: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 5, height: 28, padding: '0 9px', borderRadius: 7,
  border: `1px solid ${colors.border}`, background: colors.panel, color: colors.text, fontSize: 11.5, fontWeight: 500, cursor: 'pointer', flex: 'none',
}

const SEGMENTS: { id: RecordFilters['operator']; label: string; key: 'all' | 'ai' | 'human' }[] = [
  { id: 'all', label: '全部', key: 'all' },
  { id: 'ai', label: 'AI 执行', key: 'ai' },
  { id: 'human', label: '人工执行', key: 'human' },
]

function operatorFilters(filters: RecordFilters, counts: { all: number; ai: number; human: number }, onPick: (id: RecordFilters['operator']) => void): React.ReactElement {
  return h('div', { role: 'group', 'aria-label': '按操作方筛选', style: { display: 'inline-flex', alignItems: 'center', gap: 2, padding: 2, borderRadius: 8, background: colors.bg, border: `1px solid ${colors.border}` } },
    ...SEGMENTS.map(seg => {
      const active = filters.operator === seg.id
      return h('button', {
        key: seg.id, type: 'button', 'data-operator-filter': seg.id, 'aria-pressed': active,
        onClick: () => onPick(seg.id),
        style: { display: 'inline-flex', alignItems: 'center', gap: 5, height: 24, padding: '0 8px', borderRadius: 6, border: 0, cursor: 'pointer', fontSize: 11.5, fontWeight: active ? 600 : 500, background: active ? colors.panel : 'transparent', color: active ? colors.text : colors.muted, boxShadow: active ? '0 1px 2px rgba(15,23,42,.08)' : undefined },
      }, seg.label, h('span', { style: { fontSize: 10, color: active ? colors.accent : colors.muted, fontVariantNumeric: 'tabular-nums' } }, counts[seg.key]))
    }))
}

/** Read-only projections from the conversation ledger. Retrying storage never
 * resubmits a command or recreates a remote operation. */
export function OperationPanel(props: {
  records: Record<string, OperationRecord>
  connected: boolean
  services?: RosterService[]
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
  close(): void
}): React.ReactElement {
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const [filters, setFilters] = useState<RecordFilters>(defaultRecordFilters)
  const [expanded, setExpanded] = useState<string>()
  const services = props.services ?? []

  const request = async (type: string): Promise<void> => {
    setWaiting(true); setError('')
    try {
      const reply = await props.request(type)
      if (reply.error) setError(reply.error)
    } catch (err) { setError(err instanceof Error ? err.message : '读取操作记录失败') } finally { setWaiting(false) }
  }

  const all = useMemo(() => Object.values(props.records).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [props.records])
  const pending = all.some(row => row.persistence === 'pending')
  const counts = useMemo(() => operatorCounts(all, services, filters), [all, services, filters])
  const rows = useMemo(() => filterRecords(all, services, filters), [all, services, filters])
  const stats = useMemo(() => recordStats(rows), [rows])
  const connections = useMemo(() => connectionOptions(all, services), [all, services])
  const patch = (next: Partial<RecordFilters>): void => { setFilters(current => ({ ...current, ...next })); setExpanded(undefined) }
  const filtered = filters.operator !== 'all' || filters.outcome !== 'all' || filters.connection !== 'all' || filters.range !== 'all' || filters.query.trim() !== ''
  const query = filters.query.trim()

  const renderRecord = (row: OperationRecord): React.ReactElement => {
    const status = recordStatus(row)
    const info = serviceInfo(row.serviceId, services)
    const open = expanded === row.id
    const hasExit = row.exitCode !== undefined && row.exitCode !== null
    const exitChip = hasExit
      ? h('span', { style: { fontFamily: MONO, fontSize: 10, fontWeight: 600, padding: '0 5px', borderRadius: 4, background: row.exitCode === 0 ? `color-mix(in srgb, ${colors.ok} 10%, transparent)` : colors.dangerBg, color: row.exitCode === 0 ? colors.ok : colors.dangerText } }, `exit ${row.exitCode}`)
      : null
    const warning = row.outcome === 'unknown'
      ? h('span', { style: { color: colors.dangerText, fontWeight: 500 } }, '请先核实远端状态')
      : null
    const viaChip = row.via === 'temporary'
      ? h('span', { 'data-record-via': 'temporary', title: '源终端被占用时，在源连接已有传输上新开的独立临时 Shell 中执行；不写入共享终端', style: { fontSize: 10, fontWeight: 500, lineHeight: '16px', padding: '0 5px', borderRadius: 4, border: `1px solid ${colors.border}`, background: colors.panel, color: colors.muted, flex: 'none' } }, '临时会话执行')
      : null
    const meta = h('span', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '3px 7px', fontSize: 10.5, lineHeight: '16px', color: colors.muted } },
      h('span', { style: { color: colors.text, fontWeight: 500 } }, h(SearchHighlight, { text: info.name, query })),
      h('span', {}, '·'), h('span', {}, h(SearchHighlight, { text: info.typeLabel, query })),
      h('span', { style: { color: colors.border } }, '|'),
      h('span', { title: row.createdAt }, timeText(row.createdAt)),
      h('span', {}, '·'), h('span', {}, `耗时 ${durationText(row)}`),
      exitChip,
      viaChip,
      h('span', { style: { color: colors.border } }, '|'),
      h('span', { style: { fontFamily: MONO, fontSize: 10 } }, h(SearchHighlight, { text: shortId(row.id), query })),
      warning)
    const visibleMatched = !!query && [recordTitle(row), info.name, info.typeLabel, shortId(row.id), ...(row.via === 'temporary' ? ['临时会话执行'] : [])].some(text => text.toLowerCase().includes(query.toLowerCase()))
    const excerpt = !open && query && !visibleMatched ? recordMatchExcerpt(row, query) : undefined
    const excerptLine = excerpt
      ? h('span', { 'data-record-match-excerpt': excerpt.field, style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, fontSize: 10.5, lineHeight: '16px', color: colors.muted } },
          h('span', { style: { flex: 'none', fontSize: 9.5, fontWeight: 600, lineHeight: '14px', padding: '0 4px', border: `1px solid ${colors.border}`, borderRadius: 4 } }, excerpt.label),
          h('span', { style: { fontFamily: MONO, fontSize: 10, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, h(SearchHighlight, { text: excerpt.text, query })))
      : null
    const top = h('span', { style: { display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 } },
      h('span', { style: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, lineHeight: '20px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, h(SearchHighlight, { text: recordTitle(row), query })),
      row.persistence === 'pending' ? h('span', { style: { fontSize: 10, color: colors.dangerText, padding: '1px 5px', borderRadius: 4, background: colors.dangerBg, flex: 'none' } }, '待保存') : null,
      h(StatusPill, { tone: status.tone, label: status.label, spin: status.spin }),
      h('span', { style: { display: 'grid', placeItems: 'center', color: colors.muted, flex: 'none' } }, h(IconChevron, { size: 12, down: open })))
    const head = h('button', {
      type: 'button', className: 're-ws-card re-ws-click', 'aria-expanded': open, 'data-record-card': row.id,
      onClick: () => setExpanded(current => current === row.id ? undefined : row.id),
      style: { display: 'flex', alignItems: 'flex-start', gap: 10, width: '100%', padding: '10px 12px', border: 0, borderRadius: 12, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' },
    },
      h('span', { style: { paddingTop: 1, flex: 'none' } }, h(OperatorBadge, { kind: recordOperator(row) })),
      h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 } }, top, meta, excerptLine))
    const detail = open
      ? h('div', { className: 're-ws-fade', style: { display: 'flex', flexDirection: 'column', gap: 7, padding: '0 12px 12px 12px' } },
        warning ? h('div', { style: { display: 'flex', gap: 6, padding: '6px 8px', borderRadius: 7, background: colors.dangerBg, color: colors.dangerText, fontSize: 11, lineHeight: 1.5 } }, '操作可能已在远端产生效果，请先核实远端状态。') : null,
        h(CommandBlock, { command: row.commandPreview, connected: props.connected, placeholder: '命令未记录', highlight: query }),
        h(OutputBlock, { text: outputText(row), stream: recordStream(row), failed: row.outcome === 'failed', connected: props.connected, label: '输出', emptyText: row.phase === 'settled' ? '暂无输出摘要' : '执行中，暂无输出摘要', highlight: query }),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10, color: colors.muted } },
          h('span', {}, h(SearchHighlight, { text: kindLabel(row.kind), query })),
          h('span', {}, '·'), h('span', {}, h(SearchHighlight, { text: `目标 ${row.serviceId}`, query })),
          h('span', {}, '·'), h('span', {}, `Shell ${row.generation}`),
          h('span', {}, '·'), h('span', { style: { fontFamily: MONO } }, h(SearchHighlight, { text: `记录 ${row.id}`, query })),
          h('span', {}, '·'), h('span', {}, `revision ${row.revision}`)))
      : null
    return h(SectionCard, { key: row.id, style: { marginBottom: 8, overflow: 'hidden' } }, head, detail)
  }

  const header = h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 12, flex: 'none' } },
    h('div', { style: { flex: 1, minWidth: 0 } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('h1', { style: { margin: 0, fontSize: 19, fontWeight: 650, letterSpacing: '-.01em', lineHeight: '26px' } }, '执行记录'),
        h('span', { style: { display: 'inline-flex', alignItems: 'center', height: 20, padding: '0 7px', borderRadius: 999, background: colors.button, color: colors.muted, fontSize: 10.5, fontWeight: 600 } }, `${all.length} 条`)),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 5, fontSize: 11.5, color: colors.muted, flexWrap: 'wrap' } },
        h('span', {}, `筛选结果 ${stats.total} 次执行`),
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, h('i', { style: { width: 6, height: 6, borderRadius: '50%', background: colors.ok } }), `成功 ${stats.ok}`),
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, h('i', { style: { width: 6, height: 6, borderRadius: '50%', background: colors.dangerText } }), `失败 ${stats.bad}`),
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, h('i', { style: { width: 6, height: 6, borderRadius: '50%', background: '#d99a18' } }), `结果未知 ${stats.unknown}`))),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, paddingTop: 2 } },
      h('button', { type: 'button', className: 're-ws-ghost', style: { ...ghostButton, opacity: waiting || !props.connected ? .5 : 1 }, disabled: waiting || !props.connected, onClick: () => { void request('operation-list') } }, h(IconRefresh), waiting ? '刷新中…' : '刷新'),
      h('button', { type: 'button', className: 're-ws-ghost', style: ghostButton, onClick: props.close }, h(IconArrowLeft), '返回终端')))

  const notices = [
    pending ? h('div', { key: 'pending', role: 'status', style: { display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', marginBottom: 10, borderRadius: 8, background: colors.dangerBg, color: colors.dangerText, fontSize: 11.5, flex: 'none' } },
      h('span', { style: { flex: 1 } }, '存在尚未保存的记录。'),
      h('button', { type: 'button', style: { ...ghostButton, height: 24, color: colors.dangerText, borderColor: `color-mix(in srgb, ${colors.dangerText} 30%, transparent)`, background: 'transparent' }, disabled: waiting || !props.connected, onClick: () => { void request('operation-retry-persistence') } }, '重试保存记录')) : null,
    error ? h('p', { key: 'error', role: 'alert', style: { margin: '0 0 10px', color: colors.dangerText, fontSize: 11.5, overflowWrap: 'anywhere', flex: 'none' } }, error) : null,
  ]

  const filterBar = h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', marginBottom: 10, borderRadius: 10, background: colors.panel, border: `1px solid ${colors.border}`, flex: 'none' } },
    operatorFilters(filters, counts, id => patch({ operator: id })),
    h(FieldSelect, { label: '按结果筛选', value: filters.outcome, onChange: value => patch({ outcome: value as RecordFilters['outcome'] }), options: [{ value: 'all', label: '全部结果' }, { value: 'ok', label: '成功' }, { value: 'bad', label: '失败' }, { value: 'unknown', label: '结果未知' }] }),
    h(FieldSelect, { label: '按连接筛选', value: filters.connection, onChange: value => patch({ connection: value }), options: [{ value: 'all', label: '全部连接' }, ...connections], style: { maxWidth: 170 } }),
    h(FieldSelect, { label: '按时间筛选', value: filters.range, onChange: value => patch({ range: value as RecordFilters['range'] }), options: [{ value: 'all', label: '全部时间' }, { value: '24h', label: '最近 24 小时' }, { value: '7d', label: '最近 7 天' }] }),
    h(SearchInput, { value: filters.query, onChange: value => patch({ query: value }), placeholder: '搜索目的、命令、连接或原因', style: { flex: 1, minWidth: 160 } }))

  const filterNote = filtered
    ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, fontSize: 11, color: colors.muted, flex: 'none' } },
      h('span', {}, `已筛选出 ${rows.length} 条`),
      h('button', { type: 'button', className: 're-ws-link', onClick: () => patch(defaultRecordFilters), style: { border: 0, background: 'transparent', padding: 0, color: colors.accent, fontSize: 11, cursor: 'pointer' } }, '清除筛选'))
    : null

  const list = h('div', { className: 're-ws-scroll', style: { flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 16 } },
    all.length === 0 ? h('div', { style: { padding: '28px 0', color: colors.muted, fontSize: 12 } }, '当前工作空间尚无结构化操作记录') : null,
    all.length > 0 && rows.length === 0 ? h('div', { style: { padding: '28px 0', color: colors.muted, fontSize: 12, textAlign: 'center' } }, '没有符合筛选条件的记录') : null,
    rows.length > 0 ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, margin: '0 2px 8px', fontSize: 10.5, color: colors.muted } }, '默认仅展示概述，点击任意记录展开命令与输出') : null,
    ...rows.map(renderRecord))

  return h('section', {
    'aria-label': '操作记录', 'data-workspace-view': 'operations', 'data-operation-panel': true, className: 'remote-chrome re-ws',
    style: { height: '100%', display: 'flex', flexDirection: 'column', color: colors.text, overflow: 'hidden', boxSizing: 'border-box', padding: '18px 22px 0' },
  }, h(WorkspaceStyle), header, ...notices, filterBar, filterNote, list)
}