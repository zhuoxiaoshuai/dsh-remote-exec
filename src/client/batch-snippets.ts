/**
 * 批量命令片段：只存本机 localStorage，读写都做清洗，坏数据视作空。
 * storage 可注入，便于在 Node 下测试。
 */
export const SNIPPETS_KEY = 'dsh-remote-exec:batch-snippets'
export const SNIPPETS_LIMIT = 50
export const SNIPPET_NAME_MAX = 24
export const SNIPPET_COMMAND_MAX = 16000

export interface CommandSnippet {
  name: string
  command: string
}

export interface SnippetStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function resolveStorage(storage?: SnippetStorage | null): SnippetStorage | undefined {
  if (storage !== undefined) return storage ?? undefined
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

export function snippetNameFromCommand(command: string): string {
  const firstLine = command.split('\n').map(line => line.trim()).find(Boolean) ?? ''
  return firstLine.slice(0, SNIPPET_NAME_MAX) || '未命名命令'
}

function cleanSnippet(value: unknown): CommandSnippet | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  if (typeof record.command !== 'string' || !record.command.trim() || record.command.length > SNIPPET_COMMAND_MAX) return undefined
  const name = typeof record.name === 'string' ? record.name.trim().slice(0, SNIPPET_NAME_MAX) : ''
  return { name: name || snippetNameFromCommand(record.command), command: record.command }
}

export function readSnippets(storage?: SnippetStorage | null): CommandSnippet[] {
  const store = resolveStorage(storage)
  if (!store) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(store.getItem(SNIPPETS_KEY) ?? 'null')
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const data = parsed as { version?: unknown; items?: unknown }
  if (data.version !== 1 || !Array.isArray(data.items)) return []
  const seen = new Set<string>()
  const items: CommandSnippet[] = []
  for (const raw of data.items) {
    const item = cleanSnippet(raw)
    if (!item || seen.has(item.command)) continue
    seen.add(item.command)
    items.push(item)
    if (items.length >= SNIPPETS_LIMIT) break
  }
  return items
}

export function writeSnippets(items: readonly CommandSnippet[], storage?: SnippetStorage | null): boolean {
  const store = resolveStorage(storage)
  if (!store) return false
  try {
    store.setItem(SNIPPETS_KEY, JSON.stringify({ version: 1, items: items.slice(0, SNIPPETS_LIMIT) }))
    return true
  } catch {
    return false
  }
}

/** 同命令更新名称；新命令置顶，超过上限时返回 undefined。 */
export function addSnippet(items: readonly CommandSnippet[], command: string, name?: string, storage?: SnippetStorage | null): CommandSnippet[] | undefined {
  if (!command.trim() || command.length > SNIPPET_COMMAND_MAX) return undefined
  const label = (name ?? '').trim().slice(0, SNIPPET_NAME_MAX) || snippetNameFromCommand(command)
  const existing = items.some(item => item.command === command)
  const next = existing
    ? items.map(item => item.command === command ? { name: label, command } : item)
    : items.length >= SNIPPETS_LIMIT
      ? undefined
      : [{ name: label, command }, ...items]
  if (!next) return undefined
  writeSnippets(next, storage)
  return next
}

export function removeSnippet(items: readonly CommandSnippet[], command: string, storage?: SnippetStorage | null): CommandSnippet[] {
  const next = items.filter(item => item.command !== command)
  if (next.length !== items.length) writeSnippets(next, storage)
  return next
}