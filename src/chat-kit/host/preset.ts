import type { Context } from '@deepseek-ai/cordis'

/** 插件内嵌聊天框的专用 preset 定义与运行时注册。 */

export interface PluginChatPresetOptions {
  /** preset id，如 `demo-chat`。 */
  presetId: string
  /** 助手显示名，如「示例助手」。 */
  name?: string
  /** preset 说明。 */
  description?: string
  /** preset 排序，默认 20。 */
  order?: number
  /** 最小中性身份句；默认 `你是<助手名>。`，不要写能力清单或操作说明。 */
  personaPrefix?: string
}

export interface PluginChatPresetDefinition {
  id: string
  name: string
  description: string
  order: number
  plugins: readonly Record<string, unknown>[]
}

export interface PluginChatPresetRegistration {
  /** preset 注册完成（或不支持注册时立即完成）的 Promise。 */
  ready: Promise<void>
}

interface PresetRegistryLike {
  register?: (definition: PluginChatPresetDefinition) => Promise<(() => void) | void> | (() => void) | void
}

interface PresetRegisterContext {
  get?: (name: string, strict?: boolean) => unknown
  effect?: (callback: () => (() => void) | void, label?: string) => unknown
  inject?: (deps: string[], callback: (scope: unknown) => void) => unknown
}

/**
 * 构建与具体业务无关的专用 preset：最小中性 persona + 工作目录上下文 + 压缩/结果裁剪。
 * 工具白名单与助手记忆由会话 setup 按插件绑定，不再放进 preset 的子模块列表。
 */
export function createPluginChatPresetDefinition(options: PluginChatPresetOptions): PluginChatPresetDefinition {
  const presetId = options.presetId?.trim()
  if (!presetId) throw new Error('插件聊天 preset 需要非空 presetId。')
  const name = options.name?.trim() || '插件助手'
  const prefix = options.personaPrefix?.trim() || `你是${name}。`
  return {
    id: presetId,
    name,
    description: options.description?.trim() || `${name}内嵌会话。`,
    order: options.order ?? 20,
    plugins: [
      {
        id: 'persona',
        name: '@deepseek-ai/dsh-persona',
        config: {
          prefix,
          complete: true,
          includeRuntimeContext: false,
        },
      },
      {
        id: 'optional-working-directory-context',
        name: '@deepseek-ai/dsh-working-directory-context',
        config: { required: false },
      },
      {
        id: 'compaction',
        name: 'cordis:group',
        group: true,
        isolate: {
          compaction: true,
          toolResultPruner: true,
        },
        config: [
          { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
          { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
          {
            id: 'tool-result-pruner',
            name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
            config: {
              thresholdChars: 8192,
              headChars: 4096,
              tailChars: 1024,
            },
          },
        ],
      },
    ],
  }
}

/**
 * 在插件启动时向宿主注册专用 preset，并挂到当前插件的生命周期内。
 * 宿主提供 `agentPresets.register` 时无需再在 `cordis.patch.yml` 声明 preset；
 * 旧宿主没有该能力时静默跳过，由调用方可选地保留静态声明。
 */
export function registerPluginChatPreset(
  ctx: Context,
  definition: PluginChatPresetDefinition,
  options: { logPrefix?: string; onError?: (message: string) => void } = {},
): PluginChatPresetRegistration {
  const logPrefix = options.logPrefix ?? '[plugin-chat]'
  const report = options.onError ?? ((message: string) => { console.warn(`${logPrefix} 注册${definition.name} preset 失败。`, message) })
  let resolveReady: () => void = () => {}
  const ready = new Promise<void>(resolve => { resolveReady = resolve })
  let settled = false
  const settle = (): void => {
    if (settled) return
    settled = true
    resolveReady()
  }
  const host = ctx as unknown as PresetRegisterContext

  const bind = (scope: unknown): void => {
    const target = scope as PresetRegisterContext
    let service: PresetRegistryLike | undefined
    try {
      service = typeof target.get === 'function' ? target.get('agentPresets', false) as PresetRegistryLike | undefined : undefined
    } catch {
      service = undefined
    }
    const register = service?.register
    if (typeof register !== 'function') {
      settle()
      return
    }
    const runEffect = (callback: () => (() => void) | void, label: string): void => {
      if (typeof target.effect === 'function') target.effect(callback, label)
      else callback()
    }
    try {
      runEffect(() => {
        let cancelled = false
        let disposePreset: (() => void) | undefined
        let pending: Promise<void>
        try {
          pending = Promise.resolve(register.call(service, definition))
            .then(dispose => {
              if (typeof dispose !== 'function') return
              if (cancelled) {
                try { dispose() } catch { /* 已取消，忽略释放失败 */ }
              } else {
                disposePreset = dispose
              }
            })
            .catch(error => {
              report(error instanceof Error ? error.message : 'unknown')
            })
        } catch (error) {
          report(error instanceof Error ? error.message : 'unknown')
          pending = Promise.resolve()
        }
        void pending.finally(settle)
        return async () => {
          cancelled = true
          await pending
          if (disposePreset !== undefined) {
            try { await disposePreset() } catch (error) {
              report(error instanceof Error ? error.message : 'unknown')
            }
            disposePreset = undefined
          }
        }
      }, `${definition.id}: register plugin chat preset`)
    } catch (error) {
      report(error instanceof Error ? error.message : 'unknown')
      settle()
    }
  }

  if (typeof host.inject === 'function') {
    try {
      host.inject.call(ctx, ['agentPresets'], scope => bind(scope))
    } catch (error) {
      report(error instanceof Error ? error.message : 'unknown')
      settle()
    }
  } else {
    bind(host)
  }
  return { ready }
}