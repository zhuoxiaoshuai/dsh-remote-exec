import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  ASSISTANT_MEMORY_FILE,
  ASSISTANT_MEMORY_VERSION,
  MEMORY_MAX_ENTRIES,
  validateAssistantMemoryKey,
  validateAssistantMemoryText,
  type AssistantMemoryEntry,
} from '../shared/assistant-memory.ts'

/**
 * 插件助手长期记忆存储（参数化）：单文件、进程内单例、每次写盘原子替换。
 * 默认路径为 `<DSH_HOME>/<namespace>/assistant-memory.json`，每个插件助手各自一份，互不共享。
 * - 首次读取懒加载：文件不存在按空记忆；JSON 损坏 / 读取异常写日志并按空记忆启动。
 * - 写盘先写临时文件再 rename；写盘成功后才更新内存快照，失败时旧快照保持不变。
 * - 写入是同步原子写，单线程事件循环天然串行，快照在 remember 返回后立即可见。
 */

export interface PluginAssistantMemoryStoreOptions {
  /** 插件命名空间（如 database、api-workbench）；决定默认路径 `<DSH_HOME>/<namespace>/assistant-memory.json`。 */
  namespace?: string
  /** 显式文件路径；不传时按 namespace 落到 DSH Home 下的插件目录。 */
  filePath?: string
  /** 用于解析 DSH_HOME；默认 process.env。 */
  env?: NodeJS.ProcessEnv
  /** 时间源，便于测试注入；默认 Date.now。 */
  now?: () => number
  /** 读取失败 / 写盘失败日志；默认 console.warn。 */
  onError?: (message: string) => void
}

export interface RememberMemoryResult {
  entry: AssistantMemoryEntry
  updated: boolean
  evicted?: AssistantMemoryEntry
}

export interface ForgetMemoryResult {
  removed: boolean
}

export interface AssistantMemoryStore {
  readonly filePath: string
  /** 最近更新的条目在前；返回副本，避免外部改动内存快照。 */
  snapshot(): readonly AssistantMemoryEntry[]
  list(): AssistantMemoryEntry[]
  remember(key: unknown, text: unknown): RememberMemoryResult
  forget(key: unknown): ForgetMemoryResult
  clear(): void
}

const NAMESPACE_PATTERN = /^[A-Za-z0-9._-]+$/

/** 校验插件命名空间，避免被当作路径片段拼接或越出插件目录。 */
export function normalizePluginNamespace(value: string): string {
  if (typeof value !== 'string') throw new Error('插件命名空间须为字符串。')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new Error('插件命名空间不能为空。')
  if (trimmed === '.' || trimmed === '..' || !NAMESPACE_PATTERN.test(trimmed)) {
    throw new Error('插件命名空间仅允许字母、数字、点、下划线或连字符。')
  }
  return trimmed
}

function expandHomePath(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return join(homedir(), input.slice(2))
  return resolve(input)
}

/** 插件专属数据根：`<DSH_HOME>/<namespace>`（未配置 DSH_HOME 时为 `~/.dsh/<namespace>`）。 */
export function pluginAssistantMemoryRoot(namespace: string, env: NodeJS.ProcessEnv = process.env): string {
  const id = normalizePluginNamespace(namespace)
  const configured = env.DSH_HOME?.trim()
  const root = configured ? expandHomePath(configured) : join(homedir(), '.dsh')
  return join(root, id)
}

/** 插件助手记忆文件路径：`<DSH_HOME>/<namespace>/assistant-memory.json`。 */
export function pluginAssistantMemoryPath(namespace: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(pluginAssistantMemoryRoot(namespace, env), ASSISTANT_MEMORY_FILE)
}

function copyEntry(entry: AssistantMemoryEntry): AssistantMemoryEntry {
  return { key: entry.key, text: entry.text, createdAt: entry.createdAt, updatedAt: entry.updatedAt }
}

function parseStoredEntry(raw: unknown): AssistantMemoryEntry {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('记忆文件条目不是对象。')
  const record = raw as Record<string, unknown>
  const keyCheck = validateAssistantMemoryKey(record.key)
  if (!keyCheck.ok) throw new Error(`记忆文件条目 key 无效：${keyCheck.message}`)
  const textCheck = validateAssistantMemoryText(record.text)
  if (!textCheck.ok) throw new Error(`记忆文件条目 text 无效：${textCheck.message}`)
  if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)) throw new Error('记忆文件条目缺少 createdAt。')
  if (typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt)) throw new Error('记忆文件条目缺少 updatedAt。')
  return { key: keyCheck.value, text: textCheck.value, createdAt: record.createdAt, updatedAt: record.updatedAt }
}

function parseStoredFile(text: string): AssistantMemoryEntry[] {
  const parsed: unknown = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('记忆文件根节点不是对象。')
  const file = parsed as { version?: unknown; entries?: unknown }
  if (file.version !== ASSISTANT_MEMORY_VERSION) throw new Error('记忆文件版本不受支持。')
  if (!Array.isArray(file.entries)) throw new Error('记忆文件 entries 不是数组。')
  const entries: AssistantMemoryEntry[] = []
  const seen = new Set<string>()
  for (const raw of file.entries) {
    const entry = parseStoredEntry(raw)
    if (seen.has(entry.key)) continue
    seen.add(entry.key)
    entries.push(entry)
    if (entries.length >= MEMORY_MAX_ENTRIES) break
  }
  return entries
}

function requireKey(value: unknown): string {
  const check = validateAssistantMemoryKey(value)
  if (!check.ok) throw new Error(check.message)
  return check.value
}

function requireText(value: unknown): string {
  const check = validateAssistantMemoryText(value)
  if (!check.ok) throw new Error(check.message)
  return check.value
}

function oldestIndex(entries: readonly AssistantMemoryEntry[]): number {
  let index = 0
  for (let cursor = 1; cursor < entries.length; cursor += 1) {
    // 时间相同（测试注入同一时刻）时淘汰更早写入的那条：新条目在前，所以取靠后的。
    if (entries[cursor].updatedAt <= entries[index].updatedAt) index = cursor
  }
  return index
}

function persistMemorySnapshot(filePath: string, entries: readonly AssistantMemoryEntry[]): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${randomUUID()}.tmp`
  try {
    writeFileSync(tempPath, JSON.stringify({ version: ASSISTANT_MEMORY_VERSION, entries }), { mode: 0o600, flag: 'wx' })
    renameSync(tempPath, filePath)
  } finally {
    rmSync(tempPath, { force: true })
  }
}

function resolveStoreTarget(options: PluginAssistantMemoryStoreOptions): { namespace: string; filePath: string } {
  if (options.filePath !== undefined) {
    const namespace = options.namespace === undefined ? 'plugin' : normalizePluginNamespace(options.namespace)
    return { namespace, filePath: options.filePath }
  }
  if (options.namespace === undefined) throw new Error('助手记忆存储需要 namespace 或 filePath。')
  const namespace = normalizePluginNamespace(options.namespace)
  return { namespace, filePath: pluginAssistantMemoryPath(namespace, options.env) }
}

export function createPluginAssistantMemoryStore(options: PluginAssistantMemoryStoreOptions = {}): AssistantMemoryStore {
  const target = resolveStoreTarget(options)
  const filePath = target.filePath
  const now = options.now ?? Date.now
  const onError = options.onError ?? ((message: string) => { console.warn(`[${target.namespace}] 助手记忆：`, message) })
  let entries: AssistantMemoryEntry[] | undefined

  const load = (): AssistantMemoryEntry[] => {
    if (entries !== undefined) return entries
    if (!existsSync(filePath)) {
      entries = []
      return entries
    }
    try {
      entries = parseStoredFile(readFileSync(filePath, 'utf8'))
    } catch (error) {
      onError(`读取失败，已按空记忆启动：${error instanceof Error ? error.message : 'unknown'}`)
      entries = []
    }
    return entries
  }

  const persist = (next: readonly AssistantMemoryEntry[]): void => {
    try {
      persistMemorySnapshot(filePath, next)
    } catch (error) {
      onError(`写盘失败：${error instanceof Error ? error.message : 'unknown'}`)
      throw error
    }
    entries = next.map(copyEntry)
  }

  return {
    filePath,
    snapshot: () => load().map(copyEntry),
    list: () => load().map(copyEntry),
    remember(keyInput, textInput) {
      const key = requireKey(keyInput)
      const text = requireText(textInput)
      const current = load()
      const existing = current.find(item => item.key === key)
      const timestamp = now()
      const entry: AssistantMemoryEntry = {
        key,
        text,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      }
      const next = [entry, ...current.filter(item => item.key !== key)]
      let evicted: AssistantMemoryEntry | undefined
      while (next.length > MEMORY_MAX_ENTRIES) {
        const index = oldestIndex(next)
        evicted = next.splice(index, 1)[0]
      }
      persist(next)
      return { entry: copyEntry(entry), updated: existing !== undefined, ...(evicted === undefined ? {} : { evicted: copyEntry(evicted) }) }
    },
    forget(keyInput) {
      const key = requireKey(keyInput)
      const current = load()
      if (!current.some(item => item.key === key)) return { removed: false }
      persist(current.filter(item => item.key !== key))
      return { removed: true }
    },
    clear() {
      persist([])
    },
  }
}

const pluginStores = new Map<string, AssistantMemoryStore>()

/** 进程内单例（按记忆文件路径隔离）：同一插件的工具、记忆注入与管理接口共用同一份内存快照。 */
export function getPluginAssistantMemoryStore(options: PluginAssistantMemoryStoreOptions = {}): AssistantMemoryStore {
  const target = resolveStoreTarget(options)
  let store = pluginStores.get(target.filePath)
  if (store === undefined) {
    store = createPluginAssistantMemoryStore({ ...options, filePath: target.filePath, namespace: target.namespace })
    pluginStores.set(target.filePath, store)
  }
  return store
}