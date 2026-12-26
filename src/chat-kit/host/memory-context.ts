import type { Context } from '@deepseek-ai/cordis'
import { renderAssistantMemoryContext } from '../shared/assistant-memory.ts'
import { getPluginAssistantMemoryStore, normalizePluginNamespace, type AssistantMemoryStore } from './assistant-memory.ts'

/**
 * 插件助手记忆运行时上下文：
 * 每轮请求把本插件自己的长期记忆作为必选上下文注入。
 * 新接入由安装入口在会话 setup 中直接注册；旧的 preset 模块工厂继续保留给兼容场景。
 * 这里是「用户记忆」而不是能力/操作帮助——能力与操作说明仍只由插件自己的帮助工具回答。
 */

export interface PluginAssistantMemoryContextOptions {
  /** 插件命名空间；默认用于推导 context 名、模块名与默认存储。 */
  namespace: string
  /** 注入到 systemPrompt 的上下文字段名；默认 `${namespace}-assistant-memory`。 */
  contextName?: string
  /** cordis 模块名；默认 `${namespace}-memory-context`。 */
  name?: string
  /** 注入顺序；默认 150（落在 WORKING_DIRECTORY=100 与 HARNESS_SOURCE=200 之间）。 */
  order?: number
  /** 是否必选上下文；默认 true，确保 includeRuntimeContext:false 的 persona 也保留记忆段。 */
  required?: boolean
  /** 记忆存储读取器；默认按 namespace 取进程内单例（每次求值，跟随当前 DSH_HOME）。 */
  store?: () => AssistantMemoryStore
}

export interface PluginAssistantMemoryContextModule {
  name: string
  inject: string[]
  contextName: string
  apply(ctx: Context): void
}

interface SystemPromptContextDefinition {
  name: string
  order: number
  required: boolean
  interpolate: boolean
  text: () => string
}

interface SystemPromptService {
  context(definition: SystemPromptContextDefinition): unknown
}

interface MemoryContextHost {
  get?: (name: string, strict?: boolean) => unknown
  effect?: (callback: () => (() => void) | void, label?: string) => unknown
  systemPrompt?: SystemPromptService
}

function resolveSystemPrompt(ctx: MemoryContextHost): SystemPromptService | undefined {
  try {
    const fromGet = typeof ctx.get === 'function' ? ctx.get('systemPrompt', false) as SystemPromptService | undefined : undefined
    if (fromGet !== undefined && fromGet !== null) return fromGet
  } catch { /* 回退到直接属性读取 */ }
  try {
    return ctx.systemPrompt
  } catch {
    return undefined
  }
}

function normalizedMemoryContextOptions(options: PluginAssistantMemoryContextOptions) {
  const namespace = normalizePluginNamespace(options.namespace)
  return {
    namespace,
    name: options.name?.trim() || `${namespace}-memory-context`,
    contextName: options.contextName?.trim() || `${namespace}-assistant-memory`,
    order: options.order ?? 150,
    required: options.required ?? true,
    readStore: options.store ?? (() => getPluginAssistantMemoryStore({ namespace })),
  }
}

/** 直接对给定作用域注册记忆上下文（常用于会话 setup，不依赖静态 preset 模块）。 */
export function applyPluginAssistantMemoryContext(ctx: Context, options: PluginAssistantMemoryContextOptions): void {
  const { contextName, order, required, readStore, name } = normalizedMemoryContextOptions(options)
  const host = ctx as unknown as MemoryContextHost
  const systemPrompt = resolveSystemPrompt(host)
  if (systemPrompt === undefined) return
  const definition: SystemPromptContextDefinition = {
    name: contextName,
    order,
    required,
    interpolate: false,
    text: () => renderAssistantMemoryContext(readStore().snapshot()),
  }
  const install = (): (() => void) | void => {
    const dispose = systemPrompt.context(definition)
    return typeof dispose === 'function' ? dispose as () => void : undefined
  }
  if (typeof host.effect === 'function') host.effect(install, `${name}: register memory context`)
  else install()
}

export function createPluginAssistantMemoryContext(options: PluginAssistantMemoryContextOptions): PluginAssistantMemoryContextModule {
  const { name, contextName } = normalizedMemoryContextOptions(options)
  return {
    name,
    inject: ['systemPrompt'],
    contextName,
    apply(ctx: Context): void {
      applyPluginAssistantMemoryContext(ctx, options)
    },
  }
}