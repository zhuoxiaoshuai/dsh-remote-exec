/**
 * 终端列表摘要：`remote_services` 以前把整行 `ServiceSnapshot` 原样吐出
 * （含 log / forwards / trustChallenge / operation），列表一长就变成噪声墙，
 * 而「这台能不能直接下命令」这个真正的决策点埋在最里面。
 *
 * 现在只留决策需要的字段，并把 `control.mode` 直接映射成 `writable`。
 */
import type { ServiceSnapshot } from './contracts.ts'

export type ServiceSummary = {
  id: string
  name?: string
  status: string
  type?: string
  host?: string
  port?: number
  user?: string
  engine?: boolean
  containerName?: string
  namespace?: string
  active?: boolean
  lastUsed?: number
  control?: { mode: 'idle' | 'agent' | 'human'; needsRead: boolean }
  recovery?: string
  risk?: string
  /** `control.mode === 'human'` 时为 false：用户正在操作，执行会被接管。 */
  writable: boolean
  matches?: { field: string; value: string; tokens: string[] }[]
}

export function summarizeService(row: ServiceSnapshot): ServiceSummary {
  const mode = row.control?.mode ?? 'idle'
  return {
    id: row.id,
    ...(row.name ? { name: row.name } : {}),
    status: row.status,
    ...(row.type ? { type: row.type } : {}),
    ...(row.host ? { host: row.host } : {}),
    ...(row.port !== undefined ? { port: row.port } : {}),
    ...(row.user ? { user: row.user } : {}),
    ...(row.engine === true ? { engine: true } : {}),
    ...(row.containerName ? { containerName: row.containerName } : {}),
    ...(row.namespace ? { namespace: row.namespace } : {}),
    ...(row.active === true ? { active: true } : {}),
    ...(row.lastUsed !== undefined ? { lastUsed: row.lastUsed } : {}),
    ...(row.control ? { control: { mode, needsRead: row.control.needsRead } } : {}),
    ...(row.recovery ? { recovery: row.recovery } : {}),
    ...(row.commandRisk ? { risk: row.commandRisk.state } : {}),
    writable: mode !== 'human',
  }
}

export function searchServices(
  rows: ServiceSnapshot[],
  query?: string,
  limit = 20,
): { services: ServiceSummary[]; total: number; truncated: boolean } {
  const matched = query?.trim() ? filterServices(rows.map(summarizeService), query.trim()) : rows.map(summarizeService)
  return {
    services: matched.slice(0, Math.max(1, limit)),
    total: matched.length,
    truncated: matched.length > Math.max(1, limit),
  }
}

function filterServices(summaries: ServiceSummary[], query: string): ServiceSummary[] {
  const normalized = query.toLocaleLowerCase()
  const tokens = normalized.split(/[^\p{L}\p{N}]+/u).filter(token => token.length >= 2)
  return summaries.flatMap(summary => {
    const fields: Record<string, unknown> = {
      id: summary.id,
      name: summary.name,
      host: summary.host,
      user: summary.user,
      namespace: summary.namespace,
      containerName: summary.containerName,
    }
    const matches = Object.entries(fields).flatMap(([field, value]) => {
      if (typeof value !== 'string') return []
      const text = value.toLocaleLowerCase()
      const hit = text.includes(normalized) ? [normalized] : tokens.filter(token => text.includes(token))
      return hit.length ? [{ field, value, tokens: hit }] : []
    })
    return matches.length ? [{ ...summary, matches }] : []
  })
}
