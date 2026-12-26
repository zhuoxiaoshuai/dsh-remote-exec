import type { Context } from '@deepseek-ai/cordis'
import {
  getPluginAssistantMemoryStore,
  normalizePluginNamespace,
  type AssistantMemoryStore,
} from './assistant-memory.ts'
import { registerPluginAssistantMemoryRoutes } from './assistant-memory-routes.ts'
import { createPluginAssistantMemoryTool } from './assistant-memory-tool.ts'
import { pluginChatDirectory } from './dsh-home.ts'
import { applyPluginAssistantMemoryContext } from './memory-context.ts'
import { applyPluginChatToolPolicy } from './policy.ts'
import { createPluginChatPresetDefinition, registerPluginChatPreset } from './preset.ts'
import { registerPluginChatHost } from './register.ts'

/**
 * 插件内嵌聊天框的宿主侧统一安装入口：
 * 业务插件只需给出插件标识与工具白名单，其余（专用 preset、会话路由、工具白名单策略、
 * 助手记忆的存储/路由/工具/上下文）都由公共层按插件标识自动装配。
 */

export interface PluginChatInstallMemoryOptions {
  /** 记忆工具名；默认由插件标识推导为 `<id>_memory`。 */
  toolName?: string
  /** 是否由安装入口自动注册记忆工具；默认 true；插件已自己注册时设为 false。 */
  registerTool?: boolean
  /** 记忆存储；默认按插件命名空间使用进程内单例。 */
  store?: AssistantMemoryStore
  /** 记忆工具调用归属校验；不传则不校验。 */
  authorize?: (execution: unknown) => void
  /** 注入到 systemPrompt 的上下文字段名；默认 `<id>-assistant-memory`。 */
  contextName?: string
}

export interface PluginChatInstallConfig {
  /** 插件标识，也是助手记忆命名空间与默认路由/preset 前缀，如 `database`。 */
  id: string
  /** 助手显示名，如「数据库助手」；默认「插件助手」。 */
  title?: string
  /** 工具白名单；不传时从 `toolService` 服务提供的 `aiToolNames` 读取。 */
  allowedTools?: readonly string[]
  /** 暴露 `aiToolNames` 的插件服务名；默认与 `id` 相同。 */
  toolService?: string
  /** 专用 preset id；默认 `<id>-chat`。 */
  presetId?: string
  /** preset 说明。 */
  description?: string
  /** 最小中性身份句；默认 `你是<助手名>。`。 */
  personaPrefix?: string
  /** 会话工作目录；默认 `<DSH_HOME>/<id>-chat`。 */
  directory?: () => string
  /** 会话创建路由；默认 `/plugins/<id>/chat/session`。 */
  sessionRoute?: string
  /** 记忆管理路由前缀；默认 `/plugins/<id>/assistant-memory`。 */
  memoryRoutePrefix?: string
  /** 助手记忆配置；传 false 关闭记忆能力（路由、工具与上下文都不注册）。 */
  memory?: false | PluginChatInstallMemoryOptions
  /** 服务端日志前缀；默认 `[<id>]`。 */
  logPrefix?: string
  /** 拒绝与报错文案中的称呼；默认使用助手显示名与「插件工具」。 */
  labels?: { assistant?: string; tool?: string }
  /** 是否在启动时动态注册专用 preset；默认 true。旧宿主或已静态声明时可设 false。 */
  registerPreset?: boolean
}

export interface PluginChatInstallation {
  readonly id: string
  readonly presetId: string
  readonly sessionRoute: string
  readonly memoryRoutePrefix: string | undefined
  readonly memoryToolName: string | undefined
  /** 动态 preset 注册完成（或跳过）的 Promise。 */
  readonly presetReady: Promise<void>
  /** 读取当前生效的工具白名单（含自动注册的记忆工具）。 */
  resolveAllowedTools(): string[]
}

interface InstallContextHost {
  get?: (name: string, strict?: boolean) => unknown
  effect?: (callback: () => (() => void) | void, label?: string) => unknown
  tools?: {
    register?: (tool: unknown) => () => void
  }
}

interface AllowlistService {
  readonly aiToolNames?: readonly string[]
}

function safeGet(ctx: unknown, name: string): unknown {
  const host = ctx as InstallContextHost
  try {
    if (typeof host.get === 'function') return host.get(name, false)
  } catch { /* 回退到直接属性读取 */ }
  return undefined
}

function safeEffect(ctx: unknown, callback: () => (() => void) | void, label: string): void {
  const host = ctx as InstallContextHost
  if (typeof host.effect === 'function') host.effect(callback, label)
  else callback()
}

function defaultMemoryToolName(namespace: string): string {
  const base = namespace.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase()
  return `${base || 'plugin'}_memory`
}

function normalizeToolNames(names: readonly unknown[] | undefined): string[] {
  if (!Array.isArray(names)) return []
  return [...new Set(names
    .filter((name): name is string => typeof name === 'string')
    .map(name => name.trim())
    .filter(name => name.length > 0))]
}

export function installPluginChat(ctx: Context, config: PluginChatInstallConfig): PluginChatInstallation {
  if (config === null || typeof config !== 'object') throw new Error('installPluginChat 需要配置对象。')
  const namespace = normalizePluginNamespace(config.id)
  const title = config.title?.trim() || '插件助手'
  const presetId = config.presetId?.trim() || `${namespace}-chat`
  const sessionRoute = config.sessionRoute?.trim() || `/plugins/${namespace}/chat/session`
  const logPrefix = config.logPrefix ?? `[${namespace}]`
  const onError = (message: string): void => { console.warn(`${logPrefix} ${message}`) }
  const serviceName = config.toolService?.trim() || namespace
  const memoryConfig = config.memory === false ? undefined : (config.memory ?? {})
  const memoryRoutePrefix = memoryConfig === undefined
    ? undefined
    : (config.memoryRoutePrefix?.trim() || `/plugins/${namespace}/assistant-memory`)
  const memoryToolName = memoryConfig === undefined
    ? undefined
    : (memoryConfig.toolName?.trim() || defaultMemoryToolName(namespace))
  const autoRegisterMemoryTool = memoryConfig !== undefined && memoryConfig.registerTool !== false
  const memoryStore = memoryConfig === undefined
    ? undefined
    : (memoryConfig.store ?? getPluginAssistantMemoryStore({ namespace }))

  const resolveAllowedTools = (): string[] => {
    const fromConfig = normalizeToolNames(config.allowedTools)
    const fromService = normalizeToolNames((safeGet(ctx, serviceName) as AllowlistService | undefined)?.aiToolNames)
    const names = config.allowedTools !== undefined ? fromConfig : fromService
    if (memoryToolName !== undefined && autoRegisterMemoryTool && !names.includes(memoryToolName)) {
      names.push(memoryToolName)
    }
    return names
  }

  if (autoRegisterMemoryTool && memoryToolName !== undefined) {
    let tools: InstallContextHost['tools']
    try {
      tools = (safeGet(ctx, 'tools') as InstallContextHost['tools'] | undefined)
      if (tools === undefined) tools = (ctx as unknown as InstallContextHost).tools
    } catch {
      tools = undefined
    }
    if (tools !== undefined && typeof tools.register === 'function') {
      const memoryTool = createPluginAssistantMemoryTool({
        name: memoryToolName,
        namespace,
        store: memoryStore,
        ...(memoryConfig?.authorize === undefined ? {} : { authorize: memoryConfig.authorize }),
      })
      safeEffect(ctx, () => tools.register!.call(tools, memoryTool), `${namespace}: assistant memory tool`)
    } else {
      onError('未找到 tools.register，助手记忆工具未自动注册。')
    }
  }

  if (memoryConfig !== undefined && memoryRoutePrefix !== undefined) {
    registerPluginAssistantMemoryRoutes(ctx, {
      namespace,
      routePrefix: memoryRoutePrefix,
      ...(memoryStore === undefined ? {} : { store: memoryStore }),
      onError: message => { console.warn(`${logPrefix} 助手记忆接口：`, message) },
    })
  }

  const presetDefinition = createPluginChatPresetDefinition({
    presetId,
    name: title,
    ...(config.description === undefined ? {} : { description: config.description }),
    ...(config.personaPrefix === undefined ? {} : { personaPrefix: config.personaPrefix }),
  })
  let presetReady: Promise<void> = Promise.resolve()
  if (config.registerPreset !== false) {
    try {
      presetReady = registerPluginChatPreset(ctx, presetDefinition, { logPrefix, onError }).ready
    } catch (error) {
      onError(`注册${title} preset 失败：${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  const configureAgent = (agentCtx: unknown): void => {
    const allowedTools = resolveAllowedTools()
    applyPluginChatToolPolicy(agentCtx as Context, {
      allowedTools,
      presetId,
      labels: {
        assistant: config.labels?.assistant ?? title,
        ...(config.labels?.tool === undefined ? {} : { tool: config.labels.tool }),
      },
    })
    if (memoryConfig !== undefined && memoryStore !== undefined) {
      applyPluginAssistantMemoryContext(agentCtx as Context, {
        namespace,
        ...(memoryConfig.contextName === undefined ? {} : { contextName: memoryConfig.contextName }),
        store: () => memoryStore,
      })
    }
  }

  registerPluginChatHost(ctx, {
    presetId,
    routePath: sessionRoute,
    directory: config.directory ?? (() => pluginChatDirectory(namespace)),
    assistant: title,
    logPrefix,
    beforeCreate: () => presetReady,
    configureAgent,
  })

  return {
    id: namespace,
    presetId,
    sessionRoute,
    memoryRoutePrefix,
    memoryToolName,
    presetReady,
    resolveAllowedTools,
  }
}