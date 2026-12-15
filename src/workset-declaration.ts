/**
 * 工作集声明里的类型补丁。
 *
 * 工作集 0.1.69 的字段类型已经包含 `tree-select` / `tree-multi-select`，树节点也支持
 * `selectable`；dsh-plugin-kit 的 `WorksetFieldType` 还落后一版，只到 `tree-multi-select`
 * 且没有 `selectable`。这里按工作集的实际契约补齐，注册时按字符串原样透传：
 * 工作集用自己的类型表校验，写错会在注册时抛错，不会静默降级成文本输入框。
 */
import { effectWorksetDeclaration } from 'dsh-plugin-kit/host'
import type { WorksetDeclarationLike, WorksetFieldLike } from 'dsh-plugin-kit/host'
import type { WorksetOptionNode } from './workset-connection-options.ts'

/** 工作集支持、kit 类型尚未收录的树形字段。 */
type WorksetTreeFieldType = 'tree-select' | 'tree-multi-select'

/** 现查选项的上下文：工作集只告诉插件「哪个插件的哪个字段」。 */
export interface WorksetFieldOptionContext {
  readonly plugin: string
  readonly field: string
}

export interface WorksetFieldDeclaration extends Omit<WorksetFieldLike, 'type' | 'options'> {
  readonly type: WorksetFieldLike['type'] | WorksetTreeFieldType
  /** 静态数组，或现查函数（目前只对树形字段开放）。 */
  readonly options?:
    | readonly WorksetOptionNode[]
    | ((context: WorksetFieldOptionContext) => readonly WorksetOptionNode[] | Promise<readonly WorksetOptionNode[]>)
}

/**
 * 工作集 0.1.69 不再有「目标 / 实例」维度：连接一类的范围由业务字段表达，
 * 所以这里显式去掉 kit 还留着的 instanceArg/childArg/instances，避免又被写回去。
 */
export interface WorksetDeclaration extends Omit<WorksetDeclarationLike, 'fields' | 'instanceArg' | 'childArg' | 'instances'> {
  readonly fields?: readonly WorksetFieldDeclaration[]
}

/** 注册到工作集；kit 与工作集的类型差异只在这一处收口。 */
export function declareWorksetEntry(context: unknown, declaration: WorksetDeclaration, label: string): () => void {
  return effectWorksetDeclaration(context, declaration as unknown as WorksetDeclarationLike, label)
}