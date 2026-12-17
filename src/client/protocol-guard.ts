import type { RosterService, SshHostKeyChange } from '../protocol.ts'
import type { BatchSnapshot } from '../terminal-batch.ts'
import type { AgentTraceRow } from './terminal-chrome.ts'
import type { CommandRiskNotice } from '../contracts.ts'

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

const optionalString = (row: Record<string, unknown>, key: string): boolean => row[key] === undefined || typeof row[key] === 'string'
const optionalPort = (row: Record<string, unknown>, key: string): boolean => row[key] === undefined || (Number.isSafeInteger(row[key]) && (row[key] as number) >= 1 && (row[key] as number) <= 65535)
const optionalAuthKind = (row: Record<string, unknown>, key: string): boolean => row[key] === undefined || (typeof row[key] === 'string' && ['password', 'publickey', 'keyboard-interactive'].includes(row[key]))

export function safeRoster(value: unknown): RosterService[] | undefined {
  if (!Array.isArray(value)) return
  const ids = new Set<string>()
  const rows: RosterService[] = []
  for (const raw of value) {
    const row = record(raw)
    if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id)) return
    if (!['name', 'type', 'host', 'user', 'containerId', 'containerName', 'namespace', 'error', 'recovery', 'mode'].every(key => optionalString(row, key))) return
    if (!optionalPort(row, 'port') || !optionalAuthKind(row, 'authKind')) return
    if (row.shellGeneration !== undefined && (!Number.isSafeInteger(row.shellGeneration) || (row.shellGeneration as number) < 0)) return
    if (row.status !== undefined && (typeof row.status !== 'string' || !['offline', 'connecting', 'online', 'error'].includes(row.status))) return
    if (!['engine', 'active', 'passwordAuth'].every(key => row[key] === undefined || typeof row[key] === 'boolean')) return
    if (row.lastUsed !== undefined && (typeof row.lastUsed !== 'number' || !Number.isFinite(row.lastUsed))) return
    if (row.control !== undefined) {
      const control = record(row.control)
      if (!control || typeof control.mode !== 'string' || !['idle', 'human', 'agent'].includes(control.mode) || !Number.isSafeInteger(control.version) || (control.version as number) < 0 || typeof control.needsRead !== 'boolean') return
    }
    if (row.log !== undefined) {
      const log = record(row.log)
      if (!log || typeof log.active !== 'boolean' || typeof log.state !== 'string' || !['connecting', 'streaming', 'reconnecting', 'stopping', 'error'].includes(log.state)) return
      if (log.error !== undefined && typeof log.error !== 'string') return
    }
    if (row.trustChallenge !== undefined) {
      const challenge = record(row.trustChallenge)
      if (!challenge || typeof challenge.challengeId !== 'string' || challenge.serviceId !== row.id || typeof challenge.fingerprint !== 'string'
        || !Number.isSafeInteger(challenge.attempt) || (challenge.attempt as number) < 0
        || !Number.isSafeInteger(challenge.generation) || (challenge.generation as number) < 0
        || (challenge.hop !== undefined && challenge.hop !== 'jump' && challenge.hop !== 'target')
        || (challenge.expiresAt !== undefined && (typeof challenge.expiresAt !== 'number' || !Number.isFinite(challenge.expiresAt)))) return
    }
    if (row.jump !== undefined) {
      const jump = record(row.jump)
      if (!jump || typeof jump.host !== 'string' || !optionalPort(jump, 'port') || !optionalString(jump, 'user') || !optionalString(jump, 'identityFile') || !optionalAuthKind(jump, 'authKind')) return
    }
    if (row.forwards !== undefined) {
      if (!Array.isArray(row.forwards)) return
      for (const rawForward of row.forwards) {
        const forward = record(rawForward)
        if (!forward || !Number.isSafeInteger(forward.localPort) || (forward.localPort as number) < 1 || (forward.localPort as number) > 65535
          || typeof forward.targetHost !== 'string' || !Number.isSafeInteger(forward.targetPort) || (forward.targetPort as number) < 1 || (forward.targetPort as number) > 65535
          || (forward.error !== undefined && typeof forward.error !== 'string')) return
      }
    }
    if (row.commandRisk !== undefined && !safeCommandRisk(row.commandRisk)) return
    if (row.target !== undefined && !record(row.target)) return
    ids.add(row.id)
    rows.push({ ...row } as unknown as RosterService)
  }
  return rows
}

const fingerprint = (value: unknown): value is string => typeof value === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(value)

/** 指纹变化对比：缺少可信的新指纹时不展示确认面板，避免出现无法完成的确认。 */
export function safeHostKeyChange(value: unknown): SshHostKeyChange | undefined {
  const row = record(value)
  if (!row || (row.hop !== 'jump' && row.hop !== 'target')) return
  if (typeof row.host !== 'string' || !row.host || typeof row.user !== 'string' || !row.user) return
  if (typeof row.port !== 'number' || !Number.isInteger(row.port) || row.port < 1 || row.port > 65535) return
  if (!fingerprint(row.received)) return
  if (row.known !== undefined && !fingerprint(row.known)) return
  return { hop: row.hop, host: row.host, port: row.port, user: row.user, known: row.known, received: row.received }
}

export function safeCommandRisk(value: unknown): CommandRiskNotice | undefined {
  const row = record(value)
  return row && typeof row.command === 'string' && typeof row.state === 'string' && ['pending', 'approved', 'blocked', 'denied', 'full-access'].includes(row.state)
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
  const states = ['queued', 'running', 'completed', 'failed', 'cancelled', 'unknown', 'not-run']
  if (snapshot.rows.some(raw => {
    const row = record(raw)
    return !row || typeof row.serviceId !== 'string' || typeof row.state !== 'string' || !states.includes(row.state)
      || (row.runId !== undefined && typeof row.runId !== 'string')
      || (row.exitCode !== undefined && (!Number.isSafeInteger(row.exitCode))) || (row.error !== undefined && typeof row.error !== 'string')
      || (row.outputPreview !== undefined && (typeof row.outputPreview !== 'string' || row.outputPreview.length > 2000))
  })) return
  return snapshot as unknown as BatchSnapshot
}

/** 历史记录逐条校验并去重，最多保留 100 条；坏条目丢弃，不影响其余记录。 */
export function safeBatchHistory(value: unknown): BatchSnapshot[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const history: BatchSnapshot[] = []
  for (const entry of value) {
    if (history.length >= 100) break
    const batch = safeBatch(entry)
    if (!batch || seen.has(batch.id)) continue
    seen.add(batch.id)
    history.push(batch)
  }
  return history
}
