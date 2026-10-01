import type { RosterService } from '../protocol.ts'
import type { BatchSnapshot } from '../terminal-batch.ts'
import type { AgentTraceRow } from './terminal-chrome.ts'
import type { CommandRiskNotice } from '../service.ts'

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

export function safeRoster(value: unknown): RosterService[] | undefined {
  if (!Array.isArray(value)) return
  const ids = new Set<string>()
  const rows: RosterService[] = []
  for (const raw of value) {
    const row = record(raw)
    if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id)) return
    ids.add(row.id)
    rows.push(row as unknown as RosterService)
  }
  return rows
}

export function safeCommandRisk(value: unknown): CommandRiskNotice | undefined {
  const row = record(value)
  return row && typeof row.command === 'string' && ['pending', 'approved', 'blocked', 'denied', 'full-access'].includes(String(row.state))
    ? { command: row.command, state: row.state as CommandRiskNotice['state'] } : undefined
}

export function safeAgentTraces(value: unknown): Record<string, AgentTraceRow[]> | undefined {
  const source = record(value)
  if (!source) return
  const result: Record<string, AgentTraceRow[]> = {}
  for (const [serviceId, rawRows] of Object.entries(source)) {
    if (!Array.isArray(rawRows) || rawRows.length > 100) return
    const rows: AgentTraceRow[] = []
    for (const raw of rawRows) {
      const row = record(raw)
      if (!row || !['runId', 'purpose', 'command', 'status', 'time'].every(key => typeof row[key] === 'string')) return
      if (row.exitCode !== undefined && row.exitCode !== null && (!Number.isInteger(row.exitCode) || typeof row.exitCode !== 'number')) return
      if (row.summary !== undefined && typeof row.summary !== 'string') return
      rows.push({ runId: row.runId as string, purpose: row.purpose as string, command: row.command as string,
        status: row.status as string, time: row.time as string, exitCode: row.exitCode as number | null | undefined,
        summary: row.summary as string | undefined })
    }
    result[serviceId] = rows
  }
  return result
}

export function safeBatch(value: unknown): BatchSnapshot | undefined {
  const snapshot = record(value)
  if (!snapshot || typeof snapshot.id !== 'string' || typeof snapshot.command !== 'string' || typeof snapshot.running !== 'boolean' || !Array.isArray(snapshot.rows)) return
  const states = ['queued', 'running', 'completed', 'failed', 'cancelled']
  if (snapshot.rows.some(raw => {
    const row = record(raw)
    return !row || typeof row.serviceId !== 'string' || !states.includes(String(row.state))
      || (row.exitCode !== undefined && typeof row.exitCode !== 'number') || (row.error !== undefined && typeof row.error !== 'string')
  })) return
  return snapshot as unknown as BatchSnapshot
}
