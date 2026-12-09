/**
 * 连接记录层的共享校验。
 *
 * 这些函数以前散落在 `service.ts` 里，被编排层与管理面同时使用；
 * 抽到独立文件后，`connections/` 不必为了一个 3 行校验反向依赖编排层。
 */

export function errorMessage(error: unknown): string {  return error instanceof Error ? error.message : String(error)
}

/** 覆盖层目标是无凭据的扁平对象；排序键后比较，避免键顺序造成误判。 */
export function sameTarget(current: unknown, next: unknown): boolean {
  const key = (value: unknown): string => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
    return JSON.stringify(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
  }
  return key(current) === key(next)
}

export function normalizeSshHost(value: string): string {  const host = value.trim().replace(/^\[|\]$/g, '').toLowerCase()
  if (!host || /[\x00-\x20\x7f/@?#]/.test(host) || host.includes('/')) throw new Error('Invalid SSH host')
  return host
}

export function trustKey(host: string, port: number, user: string): string {
  return `${host}\u0000${port}\u0000${user}`
}

export function sshEndpoint(host: string, port: number, user: string): string {
  const endpoint = new URL(`ssh://${host.includes(':') ? `[${host}]` : host}:${port}/`)
  endpoint.pathname = encodeURIComponent(user)
  return endpoint.toString()
}

export function assertSshAccount(port: number, user: string): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SSH port')
  if (!user || /[\x00-\x1f\x7f/:@]/.test(user)) throw new Error('Invalid SSH user')
}
