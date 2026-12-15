import { existsSync, readFileSync } from 'node:fs'
import { remoteExecDir } from '../dsh-home.ts'
import { createHash, randomUUID } from 'node:crypto'
import { parseTree, indexTree, moveNodes, fail, TREE_MAX_DEPTH, type ConnectionTree, type TreeNode, type FolderNode, type NodeRef, type TreeSnapshot } from './connection-tree.ts'
import type { TreePlacement, TreePlacementLevel } from '../connection-store.ts'
import { withFileLock } from '../foundation/file-lock.ts'
import { atomicWrite } from '../foundation/atomic-json.ts'

const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const pathKey = (path: readonly string[]): string => path.join('\u0000')
/** 树文件不可读或不可信时复用同一条只读提示，避免内存继续显示可写。 */
const TREE_FILE_WARNING = '连接分组文件损坏或版本不支持，原文件已保留'
export type TreeEntry = string | { id: string; placement?: TreePlacement }

/** 只保留仍然存在的连接；文件夹（含空目录）全部保留，不再自动回收。 */
function cleanTree(nodes: TreeNode[], ids: ReadonlySet<string>): TreeNode[] {
  return nodes.flatMap((node): TreeNode[] => {
    if (node.kind === 'connection') return ids.has(node.serviceId) ? [node] : []
    return [{ ...node, children: cleanTree(node.children, ids) }]
  })
}

function cleanName(value: string): string {
  const text = value.trim().normalize('NFC')
  return [...text].slice(0, 80).join('') || '未命名'
}

/** 手工新建/重命名的名称校验：只接受非空字符串，避免把 undefined 当成目录名写入。 */
function folderName(value: unknown): string {
  if (typeof value !== 'string') fail('TREE_INVALID_NAME')
  const name = value.trim().normalize('NFC')
  if (!name || [...name].length > 80) fail('TREE_INVALID_NAME')
  return name
}

function uniqueName(siblings: TreeNode[], wanted: string): string {
  const taken = new Set(siblings.flatMap(node => node.kind === 'folder' ? [node.name.toLowerCase()] : []))
  const free = (name: string): boolean => !taken.has(name.toLowerCase())
  if (free(wanted)) return wanted
  // 拼接序号前先给后缀留出码点空间，避免 80 码点同名时截断后候选名不变。
  const suffixFor = (suffix: string): string => `${[...wanted].slice(0, Math.max(0, 80 - [...suffix].length)).join('')}${suffix}`
  for (let number = 2; number < 1000; number++) {
    const name = suffixFor(` (${number})`)
    if (free(name)) return name
  }
  return suffixFor(` (${randomUUID().slice(0, 4)})`)
}

function levelOf(value: unknown): TreePlacementLevel | undefined {
  if (!value || typeof value !== 'object') return
  const level = value as TreePlacementLevel
  if (typeof level.key !== 'string' || !level.key.trim() || level.key.length > 200) return
  if (typeof level.name !== 'string' || !level.name.trim()) return
  return { key: level.key.trim(), name: level.name.trim() }
}

function placementOf(value: unknown): TreePlacement | undefined {
  if (!value || typeof value !== 'object') return
  const placement = value as TreePlacement
  const cluster = levelOf(placement.cluster), namespace = levelOf(placement.namespace)
  return cluster && namespace ? { cluster, namespace } : undefined
}

export class ConnectionTreeStore {
  private state: ConnectionTree = { version: 1, revision: 0, roots: [] }
  private warning?: string
  private ids?: Set<string>
  private savedHash?: string
  /** 新建连接的期望分组：reconcile 首次插入时直接落进去，不再先落根目录。 */
  private pendingPlacement = new Map<string, string>()
  readonly path: string
  constructor(path = remoteExecDir('workspace', 'connection-tree.json')) {
    this.path = path
    if (existsSync(path)) try {
      const bytes = readFileSync(path)
      this.state = parseTree(JSON.parse(bytes.toString('utf8')))
      this.savedHash = hash(bytes)
    } catch { this.warning = TREE_FILE_WARNING }
  }
  snapshot(): TreeSnapshot { return { tree: structuredClone(this.state), writable: !this.warning && !!this.ids, warning: this.warning } }
  /**
   * 登记新建连接的目标分组。只影响「首次进树」那一次插入：连接已在树中、
   * 目标文件夹不存在或树只读时，都退回原有规则（落根目录）。
   */
  placeOnInsert(serviceId: string, folderId: string): void {
    if (!serviceId || !folderId) return
    this.pendingPlacement.set(serviceId, folderId)
  }
  /** 同步连接与目录；返回因层级已满而未能自动归类的连接数（这些连接会留在根目录）。 */
  reconcile(entries: ReadonlyArray<TreeEntry>): number {
    const placements = new Map<string, TreePlacement>()
    const ids = new Set<string>()
    for (const entry of entries) {
      const id = typeof entry === 'string' ? entry : entry?.id
      if (typeof id !== 'string' || !id) continue
      ids.add(id)
      if (typeof entry === 'string') continue
      const placement = placementOf(entry.placement)
      if (placement) placements.set(id, placement)
    }
    this.ids = ids
    if (this.warning) return 0
    let skipped = 0
    withFileLock(this.path, () => {
      const disk = this.read()
      const next = structuredClone(disk.tree)
      next.roots = cleanTree(next.roots, ids)

      // 在整棵树里按归属标记登记已有文件夹与深度：改名、移动后仍然找得到。
      const locations = new Set<string>()
      const folders = new Map<string, { node: FolderNode; depth: number }>()
      const walk = (nodes: TreeNode[], depth: number): void => {
        for (const node of nodes) {
          if (node.kind === 'connection') { locations.add(node.serviceId); continue }
          if (node.group) folders.set(pathKey(node.group.path), { node, depth })
          walk(node.children, depth + 1)
        }
      }
      walk(next.roots, 0)

      const create = (levels: TreePlacementLevel[], parentChildren: TreeNode[], depth: number): FolderNode => {
        const path = levels.map(level => level.key)
        const name = uniqueName(parentChildren, cleanName(levels[levels.length - 1].name))
        const folder: FolderNode = { kind: 'folder', id: randomUUID(), name, children: [], group: { path } }
        parentChildren.push(folder)
        folders.set(pathKey(path), { node: folder, depth })
        return folder
      }
      /** 按标记复用目录；不存在时在给定父级的末尾新建。 */
      const ensure = (levels: TreePlacementLevel[], parentChildren: TreeNode[], depth: number): FolderNode => {
        const existing = folders.get(pathKey(levels.map(level => level.key)))
        return existing ? existing.node : create(levels, parentChildren, depth)
      }

      // 只在连接第一次进入连接树时插入；已存在的节点不因同步被搬动、改名或回收。
      for (const [id, placement] of placements) {
        if (locations.has(id)) continue
        const namespacePath = [placement.cluster.key, placement.namespace.key]
        const namespaceFolder = folders.get(pathKey(namespacePath))?.node
        if (namespaceFolder) {
          namespaceFolder.children.push({ kind: 'connection', serviceId: id })
          locations.add(id)
          continue
        }
        const clusterKey = pathKey([placement.cluster.key])
        // 集群目录已被用户拖到最深层时无法再建命名空间子目录；跳过这一条，让其他记录正常落位。
        if ((folders.get(clusterKey)?.depth ?? 0) >= TREE_MAX_DEPTH - 1) { skipped++; continue }
        const clusterFolder = ensure([placement.cluster], next.roots, 0)
        const leaf = create([placement.cluster, placement.namespace], clusterFolder.children, (folders.get(clusterKey)?.depth ?? 0) + 1)
        leaf.children.push({ kind: 'connection', serviceId: id })
        locations.add(id)
      }
      // 后面的插入只加连接叶子，不改文件夹结构，因此索引建一次就够。
      const index = indexTree(next)
      for (const id of ids) {
        if (locations.has(id)) {
          // 已经在树里的连接不受期望分组影响，顺手清掉可能残留的登记。
          this.pendingPlacement.delete(id)
          continue
        }
        const folderId = this.pendingPlacement.get(id)
        this.pendingPlacement.delete(id)
        const target = folderId ? index.get(`folder:${folderId}`)?.node : undefined
        // 目标分组还在：一次插入就到位，客户端不需要再发 move；否则按原规则落根目录。
        if (target?.kind === 'folder') target.children.push({ kind: 'connection', serviceId: id })
        else next.roots.push({ kind: 'connection', serviceId: id })
      }

      this.write(next)
    })
    return skipped
  }
  /** Validate against the latest disk state before any asynchronous record cleanup. */
  assertRevision(expectedRevision: unknown): void {
    if (!this.snapshot().writable) fail('TREE_READ_ONLY')
    withFileLock(this.path, () => {
      const disk = this.read()
      if (expectedRevision !== disk.tree.revision) fail('TREE_REVISION_CONFLICT')
      this.state = disk.tree
    })
  }
  private read(): { tree: ConnectionTree } {
    let bytes: Buffer
    try { bytes = readFileSync(this.path) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && this.savedHash === undefined) return { tree: structuredClone(this.state) }
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.warning = '连接分组文件已被外部删除，已保持只读'
      fail('TREE_FILE_CHANGED')
    }
    let tree: ConnectionTree
    try { tree = parseTree(JSON.parse(bytes.toString('utf8'))) }
    catch { this.warning = TREE_FILE_WARNING; fail('TREE_FILE_CHANGED') }
    const current = hash(bytes)
    if (current !== this.savedHash) {
      // 外部改动先校验已知连接，避免接纳后被后续同步当成未知节点删掉。
      if (this.ids) try { indexTree(tree, this.ids) }
      catch { this.warning = '连接分组文件包含未知连接，已保持只读'; fail('TREE_FILE_CHANGED') }
      // 接纳前先落回内存并更新指纹；本次仍报冲突，下一次请求即可在外部状态上继续。
      this.state = tree
      this.savedHash = current
      fail('TREE_FILE_CHANGED')
    }
    return { tree }
  }
  private write(next: ConnectionTree): void {
    indexTree(next, this.ids)
    if (JSON.stringify(next.roots) === JSON.stringify(this.state.roots)) return
    if (this.state.revision === Number.MAX_SAFE_INTEGER) fail('TREE_REVISION_LIMIT')
    next.revision = this.state.revision + 1
    const bytes = Buffer.from(JSON.stringify(next))
    atomicWrite(this.path, bytes)
    this.savedHash = hash(bytes)
    this.state = next
  }
  // The lock covers re-reading, validation, replacement and in-memory publication.
  mutate(action: string, params: Record<string, unknown>): TreeSnapshot {
    if (!this.snapshot().writable) fail('TREE_READ_ONLY')
    return withFileLock(this.path, () => {
      const disk = this.read()
      if (params.expectedRevision !== disk.tree.revision) fail('TREE_REVISION_CONFLICT')
      let next = structuredClone(disk.tree)
      const index = indexTree(next)
      if (action === 'move') {
        next = moveNodes(next, params.nodes as NodeRef[], params.parentId as string | null, params.before as NodeRef | null)
      }
      else if (action === 'createFolder') {
        const parent = params.parentId === null ? undefined : index.get(`folder:${params.parentId}`)?.node
        if (params.parentId !== null && parent?.kind !== 'folder') fail('TREE_PARENT_NOT_FOUND')
        const children = parent?.kind === 'folder' ? parent.children : next.roots
        children.push({ kind: 'folder', id: randomUUID(), name: folderName(params.name), children: [] })
      } else {
        const loc = index.get(`folder:${params.id}`)
        if (!loc || loc.node.kind !== 'folder') fail('TREE_NODE_NOT_FOUND')
        if (action === 'renameFolder') {
          loc.node.name = folderName(params.name)
        }
        else if (action === 'deleteFolder') {
          // 默认只删分组：子项按原顺序提升到上一级，不丢连接记录；withChildren 才整棵子树删除。
          const at = loc.siblings.indexOf(loc.node)
          if (params.withChildren === true) loc.siblings.splice(at, 1)
          else loc.siblings.splice(at, 1, ...loc.node.children)
        }
        else fail('TREE_INVALID_ACTION')
      }
      this.write(next)
      return this.snapshot()
    })
  }
}
