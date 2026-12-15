/**
 * 工作集「终端连接」字段的选项树。
 *
 * 连接目录（文件夹 + 连接）折成工作集的树形选项：
 * - 文件夹 → `selectable:false` 的纯分组节点，能展开、不能选中，永远不进值；
 * - 连接 → 可选叶子，`value` 就是 service id（方案里存它，执行时原样作为工具参数）；
 * - 叶子 label 带上连接状态：同一棵树里既能选目标，也能看出这台终端是否还连着。
 *
 * 目录快照缺失、损坏或漏收录连接时，剩下的连接平铺补在根上：宁可少一层分组，
 * 也不能让已保存的终端在这个字段里选不到。
 */
import type { ServiceStatus } from './contracts.ts'
import type { ConnectionTree, TreeNode } from './workspace/connection-tree.ts'

/** 工作集树节点：label 必填，children 可省；selectable:false 表示纯分组。 */
export interface WorksetOptionNode {
  readonly value: string
  readonly label: string
  readonly children?: readonly WorksetOptionNode[]
  readonly selectable?: boolean
}

export interface ConnectionChoice {
  readonly id: string
  readonly name?: string
  readonly status: ServiceStatus
}

export interface ConnectionOptionInput {
  /** 连接目录快照；服务没装配目录（tree store 缺省）时传 undefined。 */
  readonly tree: ConnectionTree | undefined
  readonly connections: readonly ConnectionChoice[]
}

/** 与终端页头同一套叫法，避免同一个状态在界面里出现两种写法。 */
const STATUS_TEXT: Record<ServiceStatus, string> = {
  online: '已连接',
  connecting: '连接中',
  offline: '已断开',
  error: '连接失败',
}

/**
 * 文件夹的 value 只在本字段内用于建树，不会进方案：它是 selectable:false 的分组，
 * 工作集不允许它出现在值里。加前缀是为了和连接 id 分开——连接 id 由创建流程生成
 * `<type>-<uuid>`（见 foundation/creation-flow.ts），不会撞上 `folder:`。
 */
const folderValue = (id: string): string => `folder:${id}`

function connectionNode(choice: ConnectionChoice): WorksetOptionNode {
  const name = choice.name?.trim() || choice.id
  return { value: choice.id, label: `${name}（${STATUS_TEXT[choice.status]}）` }
}

export function connectionOptionTree(input: ConnectionOptionInput): readonly WorksetOptionNode[] {
  const byId = new Map(input.connections.map(choice => [choice.id, choice]))
  const placed = new Set<string>()
  // 目录层级由 ConnectionTree 自己收敛在 TREE_MAX_DEPTH 内（parseTree/indexTree 校验），递归深度有界。
  const walk = (nodes: readonly TreeNode[]): WorksetOptionNode[] => {
    const out: WorksetOptionNode[] = []
    for (const node of nodes) {
      if (node.kind === 'folder') {
        out.push({ value: folderValue(node.id), label: node.name, selectable: false, children: walk(node.children) })
        continue
      }
      const choice = byId.get(node.serviceId)
      // 目录里残留已删除的连接：不渲染，免得把用户引到一个不存在的终端上。
      if (choice === undefined || placed.has(choice.id)) continue
      placed.add(choice.id)
      out.push(connectionNode(choice))
    }
    return out
  }
  const roots = walk(input.tree?.roots ?? [])
  for (const choice of input.connections) {
    if (placed.has(choice.id)) continue
    placed.add(choice.id)
    roots.push(connectionNode(choice))
  }
  return roots
}