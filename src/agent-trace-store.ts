import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { remoteExecSessionDir } from './dsh-home.ts'
import { join } from 'node:path'
import { atomicWriteAsync } from './foundation/atomic-json.ts'
import type { OperationOutcome, OperationRecord } from './foundation/operation-store.ts'
import { TRACE_COMMAND_CHARS } from './context-budget.ts'

export const AGENT_TRACE_LIMIT = 100

export interface AgentTraceEntry {
  runId: string
  purpose: string
  command: string
  status: string
  time: string
  exitCode?: number | null
  outcome?: OperationOutcome
  summary?: string
}

export function parsePurpose(value: unknown): string {
  if (typeof value !== 'string') throw new Error('purpose is required')
  const text = value.trim()
  if (!text) throw new Error('purpose is required')
  if (text.length > 200) throw new Error('purpose must be at most 200 characters')
  return text
}

export function parseTraceSummary(value: unknown): string {
  if (typeof value !== 'string') throw new Error('summary is required')
  const summary = value.trim()
  if (!summary) throw new Error('summary is required')
  if (summary.length > 2000) throw new Error('summary must be at most 2000 characters')
  return summary
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required`)
  return value
}

function sanitize(value: AgentTraceEntry): AgentTraceEntry {
  const row: AgentTraceEntry = {
    runId: text(value.runId, 'runId'),
    purpose: parsePurpose(value.purpose),
    command: typeof value.command === 'string' ? value.command.slice(0, TRACE_COMMAND_CHARS) : '',
    status: text(value.status, 'status'),
    time: text(value.time, 'time'),
  }
  if (value.exitCode === null || (typeof value.exitCode === 'number' && Number.isInteger(value.exitCode))) row.exitCode = value.exitCode
  if (['succeeded', 'failed', 'cancelled', 'not-run', 'unknown'].includes(value.outcome ?? '')) row.outcome = value.outcome
  if (value.summary !== undefined) row.summary = parseTraceSummary(value.summary)
  return row
}

/** One conversation owns one file; traces are keyed by terminal id. */
export class AgentTraceStore {
  private broken = false
  readonly path: string
  private readonly conversationId: string
  private traces = new Map<string, AgentTraceEntry[]>()
  /** 有未落盘的修改；同一轮里的多次 record 合并成一次写入。 */
  private dirty = false
  private writing: Promise<void> | undefined
  private failure: Error | undefined

  constructor(conversationId = 'workspace', directory = remoteExecSessionDir(conversationId, 'agent-traces')) {
    this.conversationId = conversationId
    this.path = join(directory, conversationId === 'workspace' ? 'agent-traces.json' : createHash('sha256').update(conversationId).digest('hex') + '.json')
  }

  load(): void {
    if (!existsSync(this.path)) return
    try {
      const file = JSON.parse(readFileSync(this.path, 'utf8'))
      if (file.version !== 1 || file.conversationId !== this.conversationId || typeof file.traces !== 'object' || !file.traces) throw new Error()
      for (const [id, rows] of Object.entries(file.traces as Record<string, unknown>)) {
        if (!Array.isArray(rows)) throw new Error()
        this.traces.set(id, rows.map(row => sanitize(row as AgentTraceEntry)))
      }
    } catch {
      this.broken = true
      throw new Error('无法读取此对话的 AI 执行记录，原文件已保留')
    }
  }

  snapshot(): Record<string, AgentTraceEntry[]> {
    return Object.fromEntries([...this.traces].map(([id, rows]) => [id, rows.map(row => ({ ...row }))]))
  }

  list(serviceId: string): AgentTraceEntry[] {
    return (this.traces.get(serviceId) ?? []).map(row => ({ ...row }))
  }
  project(record: OperationRecord): AgentTraceEntry[] {
    const current = this.traces.get(record.serviceId)
    const entry = current?.find(row => row.runId === record.id)
    if (!entry || record.phase !== 'settled') return this.list(record.serviceId)
    return this.record(record.serviceId, { ...entry, outcome: record.outcome, exitCode: record.exitCode })
  }

  record(serviceId: string, entry: AgentTraceEntry): AgentTraceEntry[] {
    const row = sanitize(entry)
    const current = [...(this.traces.get(serviceId) ?? [])]
    const index = current.findIndex(item => item.runId === row.runId)
    if (index >= 0) current[index] = { ...row, summary: row.summary ?? current[index].summary }
    else current.push(row)
    while (current.length > AGENT_TRACE_LIMIT) current.shift()
    this.traces.set(serviceId, current)
    this.save()
    return this.list(serviceId)
  }

  summarize(serviceId: string, runId: string, summary: unknown): AgentTraceEntry[] {
    const current = [...(this.traces.get(serviceId) ?? [])]
    const index = current.findIndex(item => item.runId === runId)
    if (index < 0) throw new Error('AI execution record was not found')
    current[index] = sanitize({ ...current[index], summary: parseTraceSummary(summary) })
    this.traces.set(serviceId, current)
    this.save()
    return this.list(serviceId)
  }

  remove(serviceId: string): void {
    if (!this.traces.delete(serviceId)) return
    this.save()
  }

  /**
   * 等待排队中的写入全部落盘。写入本身在后台进行：一次命令执行会连续 record/summarize，
   * 以前每次都整文件同步重写，长命令下最长能阻塞事件循环约 10 ms。
   */
  async flush(): Promise<void> {
    while (this.dirty || this.writing) {
      if (this.writing) await this.writing
      else this.start()
    }
  }

  /** 最近一次落盘失败的原因。内存里的记录不受影响，下一次 save 会重试。 */
  persistenceError(): string | undefined { return this.failure?.message }

  private save(): void {
    if (this.broken) throw new Error('AI 执行记录文件损坏，本次未保存，原文件已保留')
    this.dirty = true
    this.start()
  }

  private start(): void {
    if (this.writing) return
    this.writing = this.drain().finally(() => { this.writing = undefined })
  }

  private async drain(): Promise<void> {
    while (this.dirty) {
      this.dirty = false
      try {
        await this.writeOnce()
        this.failure = undefined
      } catch (error) {
        // 执行记录是旁路证据：写失败不能反过来打断正在跑的命令，也不能删掉旧文件。
        this.failure = error instanceof Error ? error : new Error(String(error))
      }
    }
  }

  private async writeOnce(): Promise<void> {
    const payload = JSON.stringify({ version: 1, conversationId: this.conversationId, traces: this.snapshot() })
    await atomicWriteAsync(this.path, payload)
  }
}
