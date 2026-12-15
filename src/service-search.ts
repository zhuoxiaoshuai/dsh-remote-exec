/**
 * 终端列表摘要与目标解析：`remote_services` 以前把整行 `ServiceSnapshot` 原样吐出
 * （含 log / forwards / trustChallenge / operation），列表一长就变成噪声墙，
 * 而「这台能不能直接下命令」这个真正的决策点埋在最里面。
 *
 * 现在只留决策需要的字段，并把 `control.mode` 直接映射成 `writable`。
 *
 * 目标解析也放在这里：`serviceIds` 既能写 id，也能写名称片段或连接树里的目录路径，
 * 目录按层级展开成子树里的全部连接。连接树只以 `TreeNode[]` 形态进来，
 * 本模块不认识编排层，也不读文件。
 */
import type { ServiceSnapshot } from './contracts.ts'
import type { TreeNode } from './workspace/connection-tree.ts'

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
  /** 连接树里的目录路径（`生产/北京`）；没有进树的连接不出现这个字段。 */
  folder?: string
  /** `control.mode === 'human'` 时为 false：用户正在操作，执行会被接管。 */
  writable: boolean
  matches?: { field: string; value: string; tokens: string[] }[]
}

export interface SearchOptions {
  /** 连接 id → 目录路径，由 connectionFolders() 产出。 */
  folders?: ReadonlyMap<string, string>
  /** 只看某个目录（含子目录）下的连接：完整路径或末级目录名。 */
  folder?: string
}

export function summarizeService(row: ServiceSnapshot, folder?: string): ServiceSummary {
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
    ...(folder ? { folder } : {}),
    writable: mode !== 'human',
  }
}

export function searchServices(
  rows: ServiceSnapshot[],
  query?: string,
  limit = 20,
  options: SearchOptions = {},
): { services: ServiceSummary[]; total: number; truncated: boolean } {
  const summaries = rows.map(row => summarizeService(row, options.folders?.get(row.id)))
  const folder = options.folder?.trim()
  const scoped = folder ? summaries.filter(summary => folderMatches(summary.folder, folder)) : summaries
  const matched = query?.trim() ? filterServices(scoped, query.trim()) : scoped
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
      folder: summary.folder,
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

/** 路径统一成 `A/B` 小写形态：反斜杠、多余斜杠与首尾斜杠都不影响匹配。 */
const normalizePath = (value: string): string => value.trim().replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '').toLocaleLowerCase()
const pathSegments = (value: string): string[] => normalizePath(value).split('/').filter(Boolean)

/** 目录选择器命中该目录自身与整棵子树；只写末级名时在任意层级找同名的连续片段。 */
function pathWithin(path: string, wanted: string): boolean {
  const segments = pathSegments(path), target = pathSegments(wanted)
  if (!segments.length || !target.length || target.length > segments.length) return false
  for (let start = 0; start + target.length <= segments.length; start++) {
    if (target.every((segment, index) => segments[start + index] === segment)) return true
  }
  return false
}

function folderMatches(path: string | undefined, selector: string): boolean {
  if (!path) return false
  return pathWithin(path, selector)
}

/**
 * 连接 id → 目录路径。只走连接树：自动目录（集群/命名空间）与手工目录在这里一视同仁，
 * 因为路径本来就是从根到该连接所在文件夹的名称串。
 */
export function connectionFolders(roots?: readonly TreeNode[]): Map<string, string> {
  const index = new Map<string, string>()
  const walk = (nodes: readonly TreeNode[], prefix: string[]): void => {
    for (const node of nodes) {
      if (node.kind === 'connection') { index.set(node.serviceId, prefix.join('/')); continue }
      walk(node.children, [...prefix, node.name])
    }
  }
  if (roots) walk(roots, [])
  return index
}

export interface FolderSummary {
  path: string
  /** 整棵子树里的连接数，不只是直接子项。 */
  connections: number
}

/** 目录清单：够模型照着挑路径，不需要再读整棵树。 */
export function folderSummaries(roots?: readonly TreeNode[], limit = 20): FolderSummary[] {
  if (!roots) return []
  const rows: FolderSummary[] = []
  const count = (nodes: readonly TreeNode[]): number => nodes.reduce((sum, node) => sum + (node.kind === 'connection' ? 1 : count(node.children)), 0)
  const walk = (nodes: readonly TreeNode[], prefix: string[]): void => {
    for (const node of nodes) {
      if (node.kind === 'connection') continue
      const path = [...prefix, node.name]
      rows.push({ path: path.join('/'), connections: count(node.children) })
      walk(node.children, path)
    }
  }
  walk(roots, [])
  return rows.slice(0, Math.max(0, limit))
}

export type SelectorKind = 'service' | 'folder' | 'fuzzy'

export interface ResolvedSelector { selector: string; kind: SelectorKind; ids: string[] }
export interface MissedSelector { selector: string; candidates: string[] }
export interface SelectorResolution {
  /** 命中的选择器与展开出的连接 id，保持入参顺序。 */
  resolved: ResolvedSelector[]
  /** 一个都没命中的选择器；candidates 是给模型改写的候选。 */
  missed: MissedSelector[]
  /** 展开后去重的连接 id，按命中选择器与树顺序排列。 */
  ids: string[]
}

/**
 * 把 id、名称片段、目录路径解析成连接 id 集合。
 *
 * 顺序是「精确 id → 目录路径 → 模糊字段」，只有前面的都没命中才往后走：
 * 这样 `web` 这种既是 id 前缀又是目录名的输入不会因为层级变化而换目标。
 * 目录命中会整棵子树展开，模糊命中会展开全部匹配项 —— 两种都需要调用方决定
 * 是批量下发还是按歧义拒绝。
 */
export function resolveSelectors(
  rows: ServiceSnapshot[],
  selectors: readonly string[],
  folders: ReadonlyMap<string, string> = new Map(),
): SelectorResolution {
  const summaries = rows.map(row => summarizeService(row, folders.get(row.id)))
  // 目录命中即整棵子树：只写 `生产` 也会带上 `生产/北京` 里的连接。
  const folderHits = (selector: string): string[] => {
    const hit: string[] = []
    for (const [id, path] of folders) if (pathWithin(path, selector)) hit.push(id)
    return hit
  }
  const folderPaths = [...new Set(folders.values())].filter(Boolean)
  const lower = new Map(summaries.map(summary => [summary.id.toLocaleLowerCase(), summary.id]))
  const resolved: ResolvedSelector[] = []
  const missed: MissedSelector[] = []
  const seen = new Set<string>()
  const ids: string[] = []
  const push = (selector: string, kind: SelectorKind, hit: string[]): void => {
    const unique = [...new Set(hit)]
    resolved.push({ selector, kind, ids: unique })
    for (const id of unique) if (!seen.has(id)) { seen.add(id); ids.push(id) }
  }
  for (const raw of selectors) {
    const selector = typeof raw === 'string' ? raw.trim() : ''
    if (!selector) continue
    const exact = rows.some(row => row.id === selector) ? selector : lower.get(selector.toLocaleLowerCase())
    if (exact) { push(selector, 'service', [exact]); continue }
    const fromFolder = folderHits(selector)
    if (fromFolder.length) { push(selector, 'folder', fromFolder); continue }
    const matched = filterServices(summaries, selector).map(summary => summary.id)
    if (matched.length) { push(selector, 'fuzzy', matched); continue }
    missed.push({ selector, candidates: candidatesFor(summaries, folderPaths) })
  }
  return { resolved, missed, ids }
}

/** 未命中时给模型改写用的候选：目录路径在前，连接名在后，最多 5 条。 */
function candidatesFor(summaries: readonly ServiceSummary[], folderPaths: readonly string[]): string[] {
  const labels = summaries.map(summary => summary.folder ? `${summary.folder}/${summary.name ?? summary.id}` : summary.name ?? summary.id)
  return [...new Set([...folderPaths, ...labels])].slice(0, 5)
}