import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

/**
 * 插件内嵌聊天框的通用工具白名单策略：
 * 把该会话可见、可执行的工具收窄为插件自己的工具。
 *
 * 三道防线：
 * 1. setRoot：会话作用域的根注册表在 get/getAll 最终阶段按白名单过滤，盖住继承工具
 *    与宿主 CUA 等直接注入 Agent 自身作用域的工具（restrict 对 own 层不生效）。
 *    读取包含的注册源时不传 agent scope：白名单只服务本聊天会话，不能受 agent 级
 *    restrict 影响（宿主 dsh-tool-search 会把 schema 大于阈值的工具在 agent/created 时
 *    逐个 deny，若按 scope 读取，插件工具只剩未折叠的少量入口）。
 * 2. restrict：保留作用域级白名单，匹配宿主原生约定。
 * 3. guard：兜底拒绝白名单之外的任何实际调用。
 *
 * 这里只做工具面控制，不改写系统提示词、不注入能力清单：
 * 「能做什么 / 怎么操作」由插件自己的帮助工具回答，内容归工具实现维护。
 */

export interface PluginChatToolPolicyOptions {
  /** cordis 插件模块名（兼容旧 preset 静态挂载；新接入直接由安装入口按会话绑定）。 */
  name: string
  /** 提供 `aiToolNames` 的插件服务名（如 `demo`）。 */
  serviceName: string
  /** 会话 preset id，同时作为过滤后工具根注册表的名称。 */
  presetId: string
  /** 拒绝与报错文案中的称呼；默认「插件助手」「插件工具」。 */
  labels?: { assistant?: string; tool?: string }
}

export interface PluginChatToolPolicyModule {
  name: string
  inject: string[]
  apply(ctx: Context): void
}

/** 直接对给定作用域应用白名单策略（常用于会话 setup，不依赖静态 preset 模块）。 */
export interface PluginChatToolPolicyApplyOptions {
  /** 允许本次会话调用的工具名。 */
  allowedTools: readonly string[]
  /** 会话 preset id，用作根注册表名称与 effect 标签前缀。 */
  presetId?: string
  /** 拒绝与报错文案中的称呼；默认「插件助手」「插件工具」。 */
  labels?: { assistant?: string; tool?: string }
}

interface ChatAllowlistService {
  readonly aiToolNames?: readonly string[]
}

interface ToolRegistryLike {
  setRoot(root: Record<string, unknown>): () => void
  restrict(options: { allow: string[] }): () => void
  guard(fn: (execution: { name: string }) => string | undefined): () => void
}

interface ToolPolicyContext {
  get?: (name: string, strict?: boolean) => unknown
  effect?: (callback: () => (() => void) | void, label?: string) => unknown
  tools?: ToolRegistryLike
}

function resolveTools(ctx: ToolPolicyContext): ToolRegistryLike | undefined {
  try {
    const fromGet = typeof ctx.get === 'function' ? ctx.get('tools', false) as ToolRegistryLike | undefined : undefined
    if (fromGet !== undefined && fromGet !== null) return fromGet
  } catch { /* 回退到直接属性读取 */ }
  try {
    return ctx.tools
  } catch {
    return undefined
  }
}

function normalizedAllowlist(names: readonly string[]): string[] {
  return [...new Set(names.filter(name => typeof name === 'string' && name.trim().length > 0).map(name => name.trim()))]
}

export function applyPluginChatToolPolicy(ctx: Context, options: PluginChatToolPolicyApplyOptions): void {
  const presetId = options.presetId?.trim() || 'plugin-chat'
  const names = normalizedAllowlist(options.allowedTools)
  if (names.length === 0) {
    throw new Error(`${presetId} preset 无法启动：插件尚未注册任何 AI 工具。`)
  }
  const host = ctx as unknown as ToolPolicyContext
  const tools = resolveTools(host)
  if (tools === undefined) {
    throw new Error(`${presetId} preset 无法启动：宿主缺少 tools 服务。`)
  }
  const assistant = options.labels?.assistant ?? '插件助手'
  const toolLabel = options.labels?.tool ?? '插件工具'
  const allowed = new Set(names)
  const root = new NativeToolRegistry(presetId)
  const apply = (run: () => (() => void) | void, label: string): void => {
    if (typeof host.effect === 'function') host.effect(run, label)
    else run()
  }
  apply(() => tools.setRoot({
    register: root.register.bind(root),
    include: root.include.bind(root),
    get: (name: string) => allowed.has(name) ? root.get(name) : undefined,
    getAll: () => root.getAll().filter(tool => allowed.has(tool.name)),
  }), `${presetId}: filter tool root`)
  apply(() => tools.restrict({ allow: names }), `${presetId}: restrict tools`)
  apply(() => tools.guard(execution => allowed.has(execution.name) ? undefined : `${assistant}只允许调用${toolLabel}（已拒绝 ${execution.name}）。`), `${presetId}: guard tools`)
}

export function createPluginChatToolPolicy(options: PluginChatToolPolicyOptions): PluginChatToolPolicyModule {
  const apply = (ctx: Context): void => {
    const service = ctx.get(options.serviceName, false) as ChatAllowlistService | undefined
    const names = [...new Set(service?.aiToolNames ?? [])]
    applyPluginChatToolPolicy(ctx, {
      allowedTools: names,
      presetId: options.presetId,
      labels: options.labels,
    })
  }

  return { name: options.name, inject: ['tools', options.serviceName], apply }
}