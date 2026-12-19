/**
 * 批量目标集合：把当前勾选的终端 id 存成命名集合，只存本机 localStorage。
 * 读写都做清洗，坏数据视作空。
 */
export const SETS_KEY = 'dsh-remote-exec:batch-target-sets'
export const SETS_LIMIT = 20
export const SET_NAME_MAX = 24
export const SET_IDS_MAX = 32

export interface TargetSet {
  name: string
  ids: string[]
}

export interface TargetSetStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function resolveStorage(storage?: TargetSetStorage | null): TargetSetStorage | undefined {
  if (storage !== undefined) return storage ?? undefined
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function cleanIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!id || ids.includes(id)) continue
    ids.push(id)
    if (ids.length >= SET_IDS_MAX) break
  }
  return ids
}

function cleanSet(value: unknown): TargetSet | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const ids = cleanIds(record.ids)
  if (!ids.length) return undefined
  const name = typeof record.name === 'string' ? record.name.trim().slice(0, SET_NAME_MAX) : ''
  return { name: name || '未命名集合', ids }
}

export function readTargetSets(storage?: TargetSetStorage | null): TargetSet[] {
  const store = resolveStorage(storage)
  if (!store) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(store.getItem(SETS_KEY) ?? 'null')
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const data = parsed as { version?: unknown; items?: unknown }
  if (data.version !== 1 || !Array.isArray(data.items)) return []
  const seen = new Set<string>()
  const items: TargetSet[] = []
  for (const raw of data.items) {
    const item = cleanSet(raw)
    if (!item || seen.has(item.name)) continue
    seen.add(item.name)
    items.push(item)
    if (items.length >= SETS_LIMIT) break
  }
  return items
}

export function writeTargetSets(items: readonly TargetSet[], storage?: TargetSetStorage | null): boolean {
  const store = resolveStorage(storage)
  if (!store) return false
  try {
    store.setItem(SETS_KEY, JSON.stringify({ version: 1, items: items.slice(0, SETS_LIMIT) }))
    return true
  } catch {
    return false
  }
}

/** 自动命名：取最小的未占用「集合 N」。 */
export function nextTargetSetName(items: readonly TargetSet[]): string {
  const taken = new Set(items.map(item => item.name))
  for (let n = 1; n <= SETS_LIMIT + 1; n++) {
    const name = `集合 ${n}`
    if (!taken.has(name)) return name
  }
  return `集合 ${items.length + 1}`
}

/** 同名覆盖、新集合置顶；空选择或超过上限返回 undefined。 */
export function saveTargetSet(items: readonly TargetSet[], name: string, ids: readonly string[], storage?: TargetSetStorage | null): TargetSet[] | undefined {
  const clean = cleanIds(ids)
  if (!clean.length) return undefined
  const label = name.trim().slice(0, SET_NAME_MAX) || '未命名集合'
  const existing = items.some(item => item.name === label)
  const next = existing
    ? items.map(item => item.name === label ? { name: label, ids: clean } : item)
    : items.length >= SETS_LIMIT
      ? undefined
      : [{ name: label, ids: clean }, ...items]
  if (!next) return undefined
  writeTargetSets(next, storage)
  return next
}

export function removeTargetSet(items: readonly TargetSet[], name: string, storage?: TargetSetStorage | null): TargetSet[] {
  const next = items.filter(item => item.name !== name)
  if (next.length !== items.length) writeTargetSets(next, storage)
  return next
}