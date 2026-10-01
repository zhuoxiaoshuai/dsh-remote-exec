import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const AGENT_TRACE_LIMIT = 100

export interface AgentTraceEntry {
  runId: string
  purpose: string
  command: string
  status: string
  time: string
  exitCode?: number | null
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
    command: typeof value.command === 'string' ? value.command.slice(0, 40000) : '',
    status: text(value.status, 'status'),
    time: text(value.time, 'time'),
  }
  if (value.exitCode === null || (typeof value.exitCode === 'number' && Number.isInteger(value.exitCode))) row.exitCode = value.exitCode
  if (value.summary !== undefined) row.summary = parseTraceSummary(value.summary)
  return row
}

/** One conversation owns one file; traces are keyed by terminal id. */
export class AgentTraceStore {
  private broken = false
  readonly path: string
  private readonly conversationId: string
  private traces = new Map<string, AgentTraceEntry[]>()

  constructor(conversationId: string, directory = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'remote-exec', 'agent-traces')) {
    this.conversationId = conversationId
    this.path = join(directory, createHash('sha256').update(conversationId).digest('hex') + '.json')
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

  private save(): void {
    if (this.broken) throw new Error('AI 执行记录文件损坏，本次未保存，原文件已保留')
    mkdirSync(dirname(this.path), { recursive: true })
    const temp = `${this.path}.${randomUUID()}.tmp`
    const traces = this.snapshot()
    try {
      writeFileSync(temp, JSON.stringify({ version: 1, conversationId: this.conversationId, traces }), { mode: 0o600, flag: 'wx' })
      renameSync(temp, this.path)
    } finally { rmSync(temp, { force: true }) }
  }
}
