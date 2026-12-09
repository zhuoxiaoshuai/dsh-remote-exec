export type NodeRef = { kind: 'folder'; id: string } | { kind: 'connection'; serviceId: string }
/** 自动目录的归属标记：path 是一到两级稳定 key（[集群] 或 [集群, 命名空间]）。 */
export interface FolderGroup { path: string[] }
export interface FolderNode {
  kind: 'folder'
  id: string
  name: string
  children: TreeNode[]
  /** 自动文件夹才有；手工文件夹没有。 */
  group?: FolderGroup
}
export interface ConnectionNode { kind: 'connection'; serviceId: string }
export type TreeNode = FolderNode | ConnectionNode
export interface ConnectionTree { version: 1; revision: number; roots: TreeNode[] }
export interface MoveNodes { expectedRevision: number; nodes: NodeRef[]; parentId: string | null; before: NodeRef | null }
export interface TreeSnapshot { tree: ConnectionTree; writable: boolean; warning?: string }
/** 文件夹的最大嵌套层数；连接叶子不计入。 */
export const TREE_MAX_DEPTH = 4
export const nodeKey = (node: NodeRef): string => node.kind === 'folder' ? `folder:${node.id}` : `connection:${node.serviceId}`
export function fail(code: string): never { throw new Error(`${code}: 连接目录操作无效`) }
export function parseTree(value: unknown): ConnectionTree {
  const tree = value as ConnectionTree
  if (!tree || tree.version !== 1 || !Number.isSafeInteger(tree.revision) || tree.revision < 0) fail('TREE_INVALID')
  indexTree(tree)
  return structuredClone(tree)
}
export function indexTree(tree: ConnectionTree, ids?: ReadonlySet<string>) {
  const result = new Map<string, { node: TreeNode; siblings: TreeNode[]; parentId: string | null }>()
  let count = 0
  const visit = (nodes: TreeNode[], parentId: string | null, depth: number): void => {
    if (!Array.isArray(nodes)) fail('TREE_INVALID')
    const names = new Set<string>()
    for (const node of nodes) {
      if (++count > 10000 || !node || !['folder', 'connection'].includes(node.kind)) fail('TREE_INVALID')
      const id = node.kind === 'folder' ? node.id : node.serviceId
      if (typeof id !== 'string' || !id || id.length > 200) fail('TREE_INVALID_ID')
      const key = nodeKey(node)
      if (result.has(key)) fail('TREE_DUPLICATE')
      result.set(key, { node, siblings: nodes, parentId })
      if (node.kind === 'connection') {
        if (ids && !ids.has(id)) fail('TREE_UNKNOWN_CONNECTION')
        continue
      }
      if (depth >= TREE_MAX_DEPTH) fail('TREE_DEPTH_LIMIT')
      if (typeof node.name !== 'string' || !node.name || node.name !== node.name.trim().normalize('NFC') || [...node.name].length > 80) fail('TREE_INVALID_NAME')
      const name = node.name.toLowerCase()
      if (names.has(name)) fail('TREE_NAME_CONFLICT')
      names.add(name)
      if (node.group !== undefined) {
        if (!node.group || typeof node.group !== 'object' || !Array.isArray(node.group.path) || node.group.path.length < 1 || node.group.path.length > 2) fail('TREE_INVALID')
        if (node.group.path.some(value => typeof value !== 'string' || !value.trim() || value.length > 200)) fail('TREE_INVALID')
      }
      visit(node.children, node.id, depth + 1)
    }
  }
  visit(tree.roots, null, 0)
  return result
}

/**
 * 从某个节点向上查找最近的两层归属标记。
 * 节点自身是带标记的文件夹时直接返回；手工文件夹或连接继续查父级。
 */
export function nearestGroupPath(index: ReadonlyMap<string, { node: TreeNode; parentId: string | null }>, key: string): string[] | undefined {
  let loc = index.get(key)
  while (loc) {
    if (loc.node.kind === 'folder' && loc.node.group) return loc.node.group.path
    loc = loc.parentId === null ? undefined : index.get(`folder:${loc.parentId}`)
  }
}
export function moveNodes(tree: ConnectionTree, refs: NodeRef[], parentId: string | null, before: NodeRef | null): ConnectionTree {
  const next = structuredClone(tree), index = indexTree(next)
  const keys = new Set(refs.map(nodeKey))
  if (!keys.size || keys.size > 64 || keys.size !== refs.length) fail('TREE_INVALID_SELECTION')
  for (const key of keys) if (!index.has(key)) fail('TREE_NODE_NOT_FOUND')
  const moving = [...index].filter(([key]) => keys.has(key)).map(([, loc]) => loc.node)
  if (moving.length > 1 && moving.some(node => node.kind === 'folder')) fail('TREE_INVALID_SELECTION')
  let parent = parentId
  while (parent !== null) {
    if (keys.has(`folder:${parent}`)) fail('TREE_CYCLE')
    const loc = index.get(`folder:${parent}`)
    if (!loc) fail('TREE_PARENT_NOT_FOUND')
    parent = loc.parentId
  }
  const folder = parentId === null ? undefined : index.get(`folder:${parentId}`)?.node
  const destination = parentId === null ? next.roots : folder?.kind === 'folder' ? folder.children : fail('TREE_PARENT_NOT_FOUND')
  if (before && keys.has(nodeKey(before))) fail('TREE_INVALID_ANCHOR')
  for (const node of moving) { const siblings = index.get(nodeKey(node))!.siblings; siblings.splice(siblings.indexOf(node), 1) }
  const offset = before === null ? destination.length : destination.findIndex(node => nodeKey(node) === nodeKey(before))
  if (offset < 0) fail('TREE_INVALID_ANCHOR')
  destination.splice(offset, 0, ...moving)
  indexTree(next)
  return next
}
/**
 * 拖拽预览的轻量校验：只检查选择、环、父级/锚点存在性、深度与同级重名，
 * 不复制整棵树，也不分配新树；传入已算好的 index 复用遍历结果。
 * 返回 false 当且仅当 moveNodes 会抛错。
 */
export function canMoveNodes(tree: ConnectionTree, refs: NodeRef[], parentId: string | null, before: NodeRef | null, index = indexTree(tree)): boolean {
  const keys = new Set(refs.map(nodeKey))
  if (!keys.size || keys.size > 64 || keys.size !== refs.length) return false
  for (const key of keys) if (!index.has(key)) return false
  const moving = [...index].filter(([key]) => keys.has(key)).map(([, loc]) => loc.node)
  if (moving.length > 1 && moving.some(node => node.kind === 'folder')) return false
  let parent = parentId, depth = 0
  while (parent !== null) {
    if (keys.has(`folder:${parent}`)) return false
    const loc = index.get(`folder:${parent}`)
    if (!loc) return false
    parent = loc.parentId
    depth++
  }
  const folder = parentId === null ? undefined : index.get(`folder:${parentId}`)?.node
  if (parentId !== null && folder?.kind !== 'folder') return false
  const destination = folder?.kind === 'folder' ? folder.children : tree.roots
  if (before && keys.has(nodeKey(before))) return false
  if (before && !destination.some(node => nodeKey(node) === nodeKey(before))) return false
  const targetDepth = parentId === null ? 0 : depth
  const taken = new Set(destination.flatMap(node => node.kind === 'folder' && !keys.has(nodeKey(node)) ? [node.name.toLowerCase()] : []))
  for (const node of moving) {
    if (node.kind !== 'folder') continue
    if (targetDepth + folderHeight(node) >= TREE_MAX_DEPTH) return false
    if (taken.has(node.name.toLowerCase())) return false
  }
  return true
}

/** 文件夹子树向下最多还有几层文件夹（叶子文件夹为 0）。 */
function folderHeight(node: TreeNode): number {
  if (node.kind === 'connection') return -1
  let height = 0
  for (const child of node.children) if (child.kind === 'folder') height = Math.max(height, 1 + folderHeight(child))
  return height
}

export function connectionOrder(nodes: TreeNode[]): string[] { return nodes.flatMap(node => node.kind === 'connection' ? [node.serviceId] : connectionOrder(node.children)) }
