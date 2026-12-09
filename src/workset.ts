/**
 * 工作集注册接缝（插件侧最小实现，不依赖工作集包）。
 *
 * 工作集服务可能晚于本插件加载，也可能在本插件运行中被替换；这里同时处理
 * 首次 attach 和 `internal/service` 刷新，卸载时注销登记。
 */
import type { Context } from '@deepseek-ai/cordis'

export type WorksetFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'switch'
  | 'select'
  | 'multi-select'
  | 'radio'
  | 'checkbox'
  | 'json'

export interface WorksetFieldLike {
  readonly key: string
  readonly label: string
  readonly type: WorksetFieldType
  readonly description?: string
  readonly placeholder?: string
  readonly options?: readonly { readonly value: string; readonly label: string }[]
  readonly default?: string | number | boolean | readonly string[]
  readonly required?: boolean
  readonly min?: number
  readonly max?: number
  readonly maxLength?: number
  readonly pattern?: string
  readonly section?: string
  readonly order?: number
  readonly span?: 1 | 2
  readonly arg?: string
  readonly tools?: readonly string[]
  readonly expose?: 'prompt' | 'none'
}

export interface WorksetInstanceLike {
  readonly id: string
  readonly label: string
  readonly environment?: string
  readonly kind?: string
  readonly sensitive?: boolean
  readonly children?: readonly { readonly id: string; readonly label: string; readonly kind?: string }[]
}

export interface WorksetDeclarationLike {
  readonly plugin: string
  readonly group: string
  readonly label?: string
  readonly category?: string
  readonly order?: number
  readonly tools: readonly string[]
  readonly instanceArg?: string
  readonly childArg?: string
  readonly instances?: readonly WorksetInstanceLike[] | (() => readonly WorksetInstanceLike[])
  readonly fields?: readonly WorksetFieldLike[]
}

interface WorksetEntriesLike {
  register(declaration: WorksetDeclarationLike): () => void
}

export function registerWorksetDeclaration(ctx: Context, declaration: WorksetDeclarationLike): () => void {
  let dispose: (() => void) | undefined
  let bound: WorksetEntriesLike | undefined

  const attach = (): void => {
    const reflect = (ctx as { reflect?: { get?: (name: string, strict?: boolean) => unknown } }).reflect
    const entries = reflect?.get?.('worksetEntries', false) as WorksetEntriesLike | undefined
    if (entries === undefined || entries === null || typeof entries.register !== 'function') return
    if (entries === bound && dispose !== undefined) return
    dispose?.()
    bound = entries
    dispose = entries.register(declaration)
  }

  attach()
  const stopListening = (ctx as { on?: (event: string, listener: (name: string, value: unknown) => void) => (() => void) | void }).on?.('internal/service', (name, value) => {
    if (name !== 'worksetEntries') return
    if (value === undefined) {
      dispose?.()
      dispose = undefined
      bound = undefined
      return
    }
    attach()
  })
  return () => {
    if (typeof stopListening === 'function') stopListening()
    dispose?.()
    dispose = undefined
  }
}

/** 用 ctx.effect 绑定生命周期；旧宿主/测试桩没有 effect 时直接 attach，避免启动崩溃。 */
export function effectWorksetDeclaration(
  ctx: Context,
  declaration: WorksetDeclarationLike,
  label: string,
): () => void {
  const effect = (ctx as { effect?: (fn: () => () => void, label?: string) => () => void }).effect
  if (typeof effect === 'function') return effect(() => registerWorksetDeclaration(ctx, declaration), label)
  return registerWorksetDeclaration(ctx, declaration)
}
