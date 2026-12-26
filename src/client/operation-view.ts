import type { OperationRecord } from '../foundation/operation-store.ts'
import type { RosterService } from '../protocol.ts'
import type { Tone } from './workspace-ui.ts'

export type RecordOperator = 'ai' | 'human' | 'unknown'

/** 人工入口固定为 host:user / user；宿主 agent 使用 host:agent: 前缀。 */
export function recordOperator(record: Pick<OperationRecord, 'actorKey'>): RecordOperator {
  const key = record.actorKey
  if (!key) return 'unknown'
  if (key === 'user' || key === 'host:user') return 'human'
  if (key.startsWith('host:agent:')) return 'ai'
  return 'human'
}

export type RecordGroup = 'ok' | 'bad' | 'unknown' | 'active' | 'other'
export interface RecordStatus {
  tone: Tone
  label: string
  group: RecordGroup
  spin?: boolean
}

const OUTCOME_STATUS: Record<string, RecordStatus> = {
  succeeded: { tone: 'ok', label: '成功', group: 'ok' },
  failed: { tone: 'bad', label: '失败', group: 'bad' },
  cancelled: { tone: 'muted', label: '已取消', group: 'other' },
  'not-run': { tone: 'muted', label: '未执行', group: 'other' },
  unknown: { tone: 'unknown', label: '结果未知', group: 'unknown' },
  settled: { tone: 'muted', label: '已结束', group: 'other' },
}

const PHASE_STATUS: Record<string, RecordStatus> = {
  queued: { tone: 'wait', label: '等待中', group: 'active' },
  checking: { tone: 'run', label: '检查中', group: 'active', spin: true },
  awaitingApproval: { tone: 'wait', label: '等待审批', group: 'active' },
  running: { tone: 'run', label: '执行中', group: 'active', spin: true },
}

export function recordStatus(record: Pick<OperationRecord, 'phase' | 'outcome'>): RecordStatus {
  const outcome = record.outcome || (record.phase === 'settled' ? 'settled' : undefined)
  return (outcome && OUTCOME_STATUS[outcome]) || PHASE_STATUS[record.phase] || { tone: 'muted', label: record.phase || '未知', group: 'other' }
}

const KIND_LABELS: Record<string, string> = {
  exec: '终端命令',
  'file.upload': '上传文件',
  'file.download': '下载文件',
  'file.delete': '删除文件',
  'file.mkdir': '新建目录',
  'file.rename': '重命名',
}

export const kindLabel = (kind: string): string => KIND_LABELS[kind] || kind
export const recordTitle = (record: Pick<OperationRecord, 'purpose' | 'kind'>): string => record.purpose || kindLabel(record.kind) || '操作记录'

export interface ServiceInfo {
  id: string
  name: string
  type: string
  typeLabel: string
  meta: string
  kind: 'docker' | 'ssh' | 'other'
}

export function serviceInfo(serviceId: string, services: readonly RosterService[] = []): ServiceInfo {
  const service = services.find(row => row.id === serviceId)
  if (!service) return { id: serviceId, name: serviceId, type: '', typeLabel: '终端', meta: '', kind: 'other' }
  const type = service.type || ''
  const kind = type === 'docker' ? 'docker' : type === 'ssh' ? 'ssh' : 'other'
  const typeLabel = kind === 'docker' ? 'Docker' : kind === 'ssh' ? 'SSH' : (type || '终端')
  const address = service.user && service.host ? `${service.user}@${service.host}:${service.port ?? 22}` : ''
  const meta = kind === 'docker'
    ? (service.engine ? ['本机', service.containerName].filter(Boolean).join(' · ') : (service.containerName || address))
    : kind === 'ssh' ? address : (service.namespace || '')
  return { id: service.id, name: service.name || service.id, type, typeLabel, meta, kind }
}

const pad = (n: number): string => String(n).padStart(2, '0')
const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export function timeText(iso: string | undefined, now = new Date()): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return sameDay(date, now) ? `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function durationText(record: Pick<OperationRecord, 'createdAt' | 'settledAt'>): string {
  if (!record.settledAt) return '—'
  const start = Date.parse(record.createdAt)
  const end = Date.parse(record.settledAt)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—'
  const ms = end - start
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

export const shortId = (id: string): string => id.slice(0, 8)
export const recordStream = (record: Pick<OperationRecord, 'outcome'>): 'stdout' | 'stderr' => record.outcome === 'failed' ? 'stderr' : 'stdout'
/** 展开详情里的输出正文：preview 优先，再退回 reason。 */
export function outputText(record: Pick<OperationRecord, 'outputPreview' | 'reason'>): string {
  return record.outputPreview || record.reason || ''
}

export interface RecordMatchExcerpt {
  field: 'command' | 'output' | 'reason'
  label: string
  text: string
}

/**
 * 折叠卡片常显字段没有命中时，从隐藏的命令 / 输出 / 原因里取命中上下文补一行摘要。
 * 优先级固定为命令 → 输出 → 原因，命中前后各保留约 24 字符并折叠换行。
 */
export function recordMatchExcerpt(record: Pick<OperationRecord, 'commandPreview' | 'outputPreview' | 'reason'>, query: string): RecordMatchExcerpt | undefined {
  const needle = query.trim().toLowerCase()
  if (!needle) return undefined
  const fields: [RecordMatchExcerpt['field'], string, string | undefined][] = [
    ['command', '命令', record.commandPreview],
    ['output', '输出', record.outputPreview],
    ['reason', '原因', record.reason],
  ]
  for (const [field, label, raw] of fields) {
    if (!raw) continue
    const flat = raw.replace(/\s+/g, ' ').trim()
    const at = flat.toLowerCase().indexOf(needle)
    if (at < 0) continue
    const start = Math.max(0, at - 24)
    const end = Math.min(flat.length, at + needle.length + 24)
    const text = `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
    return { field, label, text }
  }
  return undefined
}

export type OperatorFilter = 'all' | 'ai' | 'human'
export type OutcomeFilter = 'all' | 'ok' | 'bad' | 'unknown'
export type RangeFilter = '24h' | '7d' | 'all'
export interface RecordFilters {
  operator: OperatorFilter
  outcome: OutcomeFilter
  connection: string
  range: RangeFilter
  query: string
}
export const defaultRecordFilters: RecordFilters = { operator: 'all', outcome: 'all', connection: 'all', range: 'all', query: '' }

const RANGE_MS: Record<Exclude<RangeFilter, 'all'>, number> = { '24h': 24 * 60 * 60 * 1000, '7d': 7 * 24 * 60 * 60 * 1000 }

function searchText(record: OperationRecord, services: readonly RosterService[]): string {
  const info = serviceInfo(record.serviceId, services)
  return [recordTitle(record), record.kind, record.purpose, record.commandPreview, record.reason, record.outputPreview, record.serviceId, record.via === 'temporary' ? '临时会话执行' : undefined, info.name, info.typeLabel, info.meta, shortId(record.id)]
    .filter(Boolean).join(' ').toLowerCase()
}

function inScope(record: OperationRecord, services: readonly RosterService[], filters: RecordFilters, now: number): boolean {
  if (filters.connection !== 'all' && record.serviceId !== filters.connection) return false
  if (filters.range !== 'all') {
    const created = Date.parse(record.createdAt)
    if (!Number.isFinite(created) || now - created > RANGE_MS[filters.range]) return false
  }
  const query = filters.query.trim().toLowerCase()
  if (query && !searchText(record, services).includes(query)) return false
  return true
}

export function filterRecords(records: readonly OperationRecord[], services: readonly RosterService[], filters: RecordFilters, now = Date.now()): OperationRecord[] {
  return records.filter(record => {
    if (!inScope(record, services, filters, now)) return false
    if (filters.operator !== 'all' && recordOperator(record) !== filters.operator) return false
    if (filters.outcome !== 'all' && recordStatus(record).group !== filters.outcome) return false
    return true
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function operatorCounts(records: readonly OperationRecord[], services: readonly RosterService[], filters: RecordFilters, now = Date.now()): { all: number; ai: number; human: number } {
  const counts = { all: 0, ai: 0, human: 0 }
  for (const record of records) {
    if (!inScope(record, services, filters, now)) continue
    if (filters.outcome !== 'all' && recordStatus(record).group !== filters.outcome) continue
    counts.all++
    const operator = recordOperator(record)
    if (operator === 'ai') counts.ai++
    else if (operator === 'human') counts.human++
  }
  return counts
}

export function recordStats(records: readonly OperationRecord[]): { total: number; ok: number; bad: number; unknown: number } {
  const stats = { total: records.length, ok: 0, bad: 0, unknown: 0 }
  for (const record of records) {
    const group = recordStatus(record).group
    if (group === 'ok') stats.ok++
    else if (group === 'bad') stats.bad++
    else if (group === 'unknown') stats.unknown++
  }
  return stats
}

/** 筛选下拉里的连接候选：按现有记录出现顺序去重，附带可读名称。 */
export function connectionOptions(records: readonly OperationRecord[], services: readonly RosterService[]): { value: string; label: string }[] {
  const seen = new Set<string>()
  const options: { value: string; label: string }[] = []
  for (const record of records) {
    if (seen.has(record.serviceId)) continue
    seen.add(record.serviceId)
    const info = serviceInfo(record.serviceId, services)
    options.push({ value: record.serviceId, label: `${info.name} · ${info.typeLabel}` })
  }
  return options
}