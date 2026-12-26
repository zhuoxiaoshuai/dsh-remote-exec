import type { OperationRecord } from '../foundation/operation-store.ts'
import type { AgentTraceRow } from './terminal-chrome.ts'

/** Latest AI execution target used to position the view when the panel opens. */
export interface AiExecutionFocus {
  serviceId: string
  /** Epoch milliseconds; comparable with Date.parse values from records/traces. */
  at: number
}

const AI_ACTOR_PREFIX = 'host:agent:'

function timestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Pick the most recent AI execution whose service still exists. Operations are
 * authoritative (they also cover background jobs and connection management);
 * agent traces fill in older hosts that did not persist operations yet.
 */
export function latestAiExecution(
  operations: Record<string, OperationRecord>,
  services: readonly { id: string }[],
  traces: Record<string, readonly AgentTraceRow[]> = {},
): AiExecutionFocus | undefined {
  const live = new Set(services.map(row => row.id))
  if (!live.size) return undefined
  let latest: AiExecutionFocus | undefined
  for (const record of Object.values(operations)) {
    if (!record.actorKey?.startsWith(AI_ACTOR_PREFIX) || !live.has(record.serviceId)) continue
    const at = timestamp(record.createdAt)
    if (at === undefined) continue
    if (!latest || at > latest.at) latest = { serviceId: record.serviceId, at }
  }
  for (const [serviceId, rows] of Object.entries(traces)) {
    if (!live.has(serviceId)) continue
    for (const row of rows) {
      const at = timestamp(row.time)
      if (at === undefined) continue
      if (!latest || at > latest.at) latest = { serviceId, at }
    }
  }
  return latest
}

/** Position only when the AI executed something newer than what was already viewed. */
export function shouldLocateAiExecution(latest: AiExecutionFocus | undefined, seenAt: number | undefined): latest is AiExecutionFocus {
  return latest !== undefined && (seenAt === undefined || latest.at > seenAt)
}

/** Per-view memory survives tab close/reopen within one host page lifetime. */
const seenByView = new Map<string, number>()

export function aiFocusViewKey(conversationId: string | undefined, viewportKey: string): string {
  return `${conversationId ?? ''}\u0000${viewportKey}`
}

export function seenAiExecutionAt(key: string): number | undefined {
  return seenByView.get(key)
}

export function rememberAiExecutionSeen(key: string, at: number): void {
  const previous = seenByView.get(key)
  if (previous === undefined || at > previous) seenByView.set(key, at)
}

/** Test seam: reset module-level view memory between cases. */
export function resetAiExecutionSeen(): void {
  seenByView.clear()
}