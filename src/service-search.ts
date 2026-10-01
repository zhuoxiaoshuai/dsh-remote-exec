import type { ServiceSnapshot } from './service.ts'

/** Candidate discovery only: execution still requires the exact returned ID. */
export function searchServices(rows: ServiceSnapshot[], query?: string) {
  if (!query?.trim()) return rows
  const normalized = query.trim().toLocaleLowerCase()
  const tokens = normalized.split(/[^\p{L}\p{N}]+/u).filter(token => token.length >= 2)
  return rows.flatMap(row => {
    const fields: Record<string, unknown> = { id: row.id, name: row.name, host: row.host, user: row.user, namespace: row.namespace }
    for (const [key, value] of Object.entries(row)) {
      if (value && typeof value === 'object' && !Array.isArray(value) && !['control', 'commandRisk'].includes(key)) Object.assign(fields, value)
    }
    const matches = Object.entries(fields).flatMap(([field, value]) => {
      if (typeof value !== 'string') return []
      const text = value.toLocaleLowerCase()
      const matched = text.includes(normalized) ? [normalized] : tokens.filter(token => text.includes(token))
      return matched.length ? [{ field, value, tokens: matched }] : []
    })
    return matches.length ? [{ ...row, matches }] : []
  })
}
