import type { SavedConnection, SavedOverlay } from '../connection-store.ts'
import type { EditableConnection, TreeResult } from '../contracts.ts'
import type { TreeNode } from '../workspace/connection-tree.ts'
import type { ConnectionTreeStore } from '../workspace/connection-tree-store.ts'

export interface TreeOpsPort {
  treeStore?: ConnectionTreeStore
  admin: { rename(params: Record<string, unknown>): void; update(params: Record<string, unknown>): void; clone(params: Record<string, unknown>): void }
  records: Map<string, SavedConnection>
  creating: Set<string>
  editable(): EditableConnection[]
  removeConnections(ids: string[], options?: { strict?: boolean }): Promise<void>
  saveConnections(strict?: boolean): void
  warn(message: string | undefined): void
  emitRoster(): void
}

/**
 * 树操作入口：结构变更走 store 的 revision 互斥，记录/克隆等只改记录的事件直接返回快照。
 */
export function treeRequest(port: TreeOpsPort, action: string, params: Record<string, unknown>): TreeResult | Promise<TreeResult> {
  const store = port.treeStore
  if (!store) throw new Error('TREE_READ_ONLY: 连接分组不可用')
  if (action === 'renameConnection') { port.admin.rename(params); port.emitRoster(); return store.snapshot() }
  // 编辑连接与克隆记录都不改变树的结构，直接在记录层完成，避免走树 revision 的互斥。
  if (action === 'updateConnection') { port.admin.update(params); port.emitRoster(); return store.snapshot() }
  if (action === 'cloneConnection') { port.admin.clone(params); port.emitRoster(); return store.snapshot() }
  // 删除记录要先拆掉离线残留的运行态，这条链路是异步的。
  if (action === 'removeConnection') return port.removeConnections(Array.isArray(params.ids) ? params.ids.filter((id): id is string => typeof id === 'string') : []).then(() => store.snapshot())
  // get 同时带回可编辑的连接配置，供编辑弹窗预填；密码等凭据永不进入快照。
  if (action === 'get') return { ...store.snapshot(), connections: port.editable() }
  if (action === 'deleteFolder') {
    if (params.withChildren !== true) {
      const result = store.mutate(action, params)
      port.emitRoster()
      return result
    }
    // 先同步锁定并重读树，任何 revision/文件冲突都不能触发记录删除。
    store.assertRevision(params.expectedRevision)
    if (typeof params.id !== 'string') throw new Error('TREE_NODE_NOT_FOUND: 连接目录操作无效')
    const ids = folderConnectionIds(port, params.id)
    if (!ids) throw new Error('TREE_NODE_NOT_FOUND: 连接目录操作无效')
    // 记录必须先持久化；随后 reconcile 可能推进 revision，所以删树使用最新 revision。
    return (async () => {
      for (let offset = 0; offset < ids.length; offset += 64) await port.removeConnections(ids.slice(offset, offset + 64), { strict: true })
      store.mutate(action, { ...params, expectedRevision: store.snapshot().tree.revision })
      // 清理期间被并发加入子树（或复用 id）的记录仍然有效，重新挂到根目录。
      const skipped = store.reconcile(treeEntries([...port.records.values()].filter(row => !port.creating.has(row.id))))
      if (skipped) port.warn(`有 ${skipped} 条连接未能自动归类（分组层级已满），已放在根目录`)
      port.emitRoster()
      return store.snapshot()
    })()
  }
  const result = store.mutate(action, params)
  port.emitRoster()
  return result
}

/** 收集分组子树里的全部连接 id，供「连同子项删除」清理保存记录。 */
export function folderConnectionIds(port: TreeOpsPort, folderId: string): string[] | undefined {
  const collect = (node: TreeNode): string[] => node.kind === 'folder' ? node.children.flatMap(collect) : [node.serviceId]
  const locate = (nodes: TreeNode[]): TreeNode | undefined => {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue
      if (node.id === folderId) return node
      const hit = locate(node.children)
      if (hit) return hit
    }
    return undefined
  }
  const folder = locate(port.treeStore?.snapshot().tree.roots ?? [])
  return folder ? collect(folder) : undefined
}

/** 保存记录只需要 id 与分组位置；其余字段由记录本身持有。 */
export function treeEntries(rows: SavedConnection[]): Array<{ id: string; placement?: SavedOverlay['placement'] }> {
  return rows.map(row => ({ id: row.id, placement: (row as { placement?: SavedOverlay['placement'] }).placement }))
}
