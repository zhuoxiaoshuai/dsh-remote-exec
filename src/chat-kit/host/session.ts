import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session/types'

/**
 * 插件内嵌聊天框的通用宿主侧会话创建：
 * - 只按宿主 `origin: 'side'` 侧会话创建（不进入左侧会话列表、不归属工作区，只带插件专用 preset）；
 * - 宿主缺少 side 创建服务或创建失败时明确返回 503，不再回退普通会话（避免静默出现在左侧列表）；
 * - 把插件专用 preset 从普通会话的 preset 列表里隐藏。
 *
 * 插件侧只提供 preset id、工作目录与文案称呼；不依赖任何具体业务的存储或界面。
 */

export interface PluginChatSessionConfig {
  /** 聊天会话使用的宿主 agent preset id。 */
  presetId: string
  /** 会话工作目录（绝对路径）；用函数延迟求值，跟随宿主运行环境变化。 */
  directory: () => string
  /** 文案中的助手称呼，如「示例助手」。 */
  assistant?: string
  /** 创建会话前等待宿主准备事项（如动态 preset 注册完成）。 */
  beforeCreate?: () => void | Promise<void>
  /** 挂载 preset 后、发布 Agent 前按本会话绑定工具白名单与记忆上下文。 */
  configureAgent?: (agentCtx: unknown) => void | Promise<void>
}

export interface ChatAgentCreatorLike {
  create(options: {
    sessionId: string
    agentOptions?: Record<string, unknown>
    meta?: { cwd?: string; origin?: string; agentPreset?: string }
    setup?: (agentCtx: unknown) => void | Promise<void>
  }): Promise<{ agent?: { id?: unknown } }>
}

export interface ChatAgentPresetRegistryLike {
  resolve(id?: string): Promise<{ id?: unknown }>
  mount(agentCtx: unknown, id: string): Promise<void>
  list?: (...args: unknown[]) => Promise<unknown>
}

export interface ChatAgentDefaultModelLike {
  currentSelection(): { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
}

/** 宿主侧创建「侧会话」所需服务；缺任一项时返回 503（不支持插件内嵌会话）。 */
export interface ChatSideSessionDeps {
  agents?: ChatAgentCreatorLike
  agentPresets?: ChatAgentPresetRegistryLike
  agentDefaultModel?: ChatAgentDefaultModelLike
}

export type ChatSessionResult =
  | { status: 200; body: { sessionId: string } }
  | { status: 405 | 503; body: { error: string } }

export interface PluginChatSessionOptions {
  onError?: (message: string) => void
  side?: ChatSideSessionDeps
  newSessionId?: () => string
}

interface PresetRosterTarget {
  list?: (...args: unknown[]) => Promise<unknown>
}

/**
 * 把插件专用 preset 从宿主的 preset 列表里隐藏（普通新建会话的 preset 选择器、设置页 roster）。
 * 只包装 `list()`；`resolve()` / `mount()` 不受影响，聊天面板仍可按 id 创建会话。
 * @returns 恢复原方法的 disposer；服务形状不符或不可写时返回 undefined。
 */
export function hidePluginChatPresetFromRoster(service: unknown, presetId: string): (() => void) | undefined {
  if (service === null || typeof service !== 'object') return undefined
  const target = service as PresetRosterTarget
  const original = target.list
  if (typeof original !== 'function') return undefined
  const ownDescriptor = Object.getOwnPropertyDescriptor(target, 'list')
  const wrapped = async (...args: unknown[]): Promise<unknown> => {
    const rows = await original.apply(target, args)
    return Array.isArray(rows)
      ? rows.filter(row => (row as { id?: unknown } | null)?.id !== presetId)
      : rows
  }
  try {
    target.list = wrapped
  } catch {
    return undefined
  }
  if (target.list !== wrapped) return undefined
  return () => {
    if (target.list !== wrapped) return
    if (ownDescriptor !== undefined) Object.defineProperty(target, 'list', ownDescriptor)
    else delete target.list
  }
}

function hasSideChatServices(side: ChatSideSessionDeps | undefined): side is Required<ChatSideSessionDeps> {
  if (side === undefined) return false
  const { agents, agentPresets, agentDefaultModel } = side
  return agents !== undefined && typeof agents.create === 'function'
    && agentPresets !== undefined && typeof agentPresets.resolve === 'function' && typeof agentPresets.mount === 'function'
    && agentDefaultModel !== undefined && typeof agentDefaultModel.currentSelection === 'function'
}

const SIDE_SESSION_UNSUPPORTED = '当前宿主版本不支持插件内嵌会话。'

async function createSideChatSession(
  side: Required<ChatSideSessionDeps>,
  config: PluginChatSessionConfig,
  options: PluginChatSessionOptions,
): Promise<string> {
  const { agents, agentPresets, agentDefaultModel } = side
  await config.beforeCreate?.()
  const cwd = config.directory()
  const resolved = await agentPresets.resolve(config.presetId)
  const presetId = typeof resolved?.id === 'string' && resolved.id.length > 0 ? resolved.id : config.presetId
  await mkdir(cwd, { recursive: true })
  const handle = await agents.create({
    sessionId: SessionId(options.newSessionId?.() ?? `session-${randomUUID()}`),
    agentOptions: {
      get provider() { return agentDefaultModel.currentSelection().provider },
      get model() { return agentDefaultModel.currentSelection().model },
      get reasoningEffort() { return agentDefaultModel.currentSelection().reasoningEffort },
    },
    meta: { cwd, origin: 'side', agentPreset: presetId },
    setup: async (agentCtx) => {
      installModelSelection(agentCtx as Context)
      await agentPresets.mount(agentCtx, presetId)
      await config.configureAgent?.(agentCtx)
    },
  })
  const sessionId = handle?.agent?.id
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error('side 会话创建结果缺少 sessionId。')
  }
  return sessionId
}

/**
 * 创建一条插件聊天会话：只走宿主侧会话路径，返回值与 HTTP 路由一一对应（200 / 503）。
 * 缺 side 服务或创建失败时写日志并返回明确中文文案，绝不回退普通会话。
 */
export async function createPluginChatSession(
  config: PluginChatSessionConfig,
  options: PluginChatSessionOptions = {},
): Promise<ChatSessionResult> {
  const assistant = config.assistant ?? '插件助手'
  if (!hasSideChatServices(options.side)) {
    options.onError?.('side 会话创建失败：宿主缺少 side 会话创建服务。')
    return { status: 503, body: { error: SIDE_SESSION_UNSUPPORTED } }
  }
  try {
    const sessionId = await createSideChatSession(options.side, config, options)
    return { status: 200, body: { sessionId } }
  } catch (error) {
    options.onError?.(`side 会话创建失败：${error instanceof Error ? error.message : 'unknown'}`)
    return { status: 503, body: { error: `创建${assistant}会话失败，请稍后重试。` } }
  }
}