import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  MEMORY_MAX_ENTRIES,
  MEMORY_MAX_TEXT_LENGTH,
  validateAssistantMemoryKey,
  validateAssistantMemoryText,
} from '../shared/assistant-memory.ts'
import { getPluginAssistantMemoryStore, normalizePluginNamespace, type AssistantMemoryStore } from './assistant-memory.ts'

/**
 * 插件助手长期记忆工具的通用实现：参数校验、回执构造与 defineTool 定义工厂。
 * 纯逻辑不触碰插件业务数据、不登录连接；store 可注入，便于单测直接验证回执与存储副作用。
 */

export const ASSISTANT_MEMORY_ACTIONS = ['remember', 'forget', 'list'] as const
export type AssistantMemoryAction = (typeof ASSISTANT_MEMORY_ACTIONS)[number]

export interface PluginAssistantMemoryToolInput {
  action?: unknown
  key?: unknown
  text?: unknown
}

const memoryFailure = (code: string, category: string, message: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ ok: false, category, code, retryable: true, error: message, message, ...extra })

const invalid = (message: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  memoryFailure('INVALID_ARGUMENTS', 'validation', message, extra)

/** 插件助手记忆工具的纯执行逻辑（与具体工具名无关）。 */
export function executePluginAssistantMemoryTool(store: AssistantMemoryStore, input: PluginAssistantMemoryToolInput): Record<string, unknown> {
  const action = input.action
  if (typeof action !== 'string' || !(ASSISTANT_MEMORY_ACTIONS as readonly string[]).includes(action)) {
    return invalid('action 须为 remember、forget 或 list。', { allowed: [...ASSISTANT_MEMORY_ACTIONS] })
  }

  if (action === 'list') {
    const entries = store.list()
    return {
      ok: true,
      action: 'list',
      entries,
      count: entries.length,
      limits: { maxEntries: MEMORY_MAX_ENTRIES, maxTextLength: MEMORY_MAX_TEXT_LENGTH },
    }
  }

  const keyCheck = validateAssistantMemoryKey(input.key)
  if (!keyCheck.ok) return invalid(keyCheck.message, { field: 'key' })

  if (action === 'forget') {
    try {
      const result = store.forget(keyCheck.value)
      return { ok: true, action: 'forget', key: keyCheck.value, removed: result.removed, count: store.snapshot().length }
    } catch {
      return memoryFailure('MEMORY_WRITE_FAILED', 'internal', '保存助手记忆失败，请稍后重试。')
    }
  }

  const textCheck = validateAssistantMemoryText(input.text)
  if (!textCheck.ok) return invalid(textCheck.message, { field: 'text' })
  try {
    const result = store.remember(keyCheck.value, textCheck.value)
    const count = store.snapshot().length
    return {
      ok: true,
      action: 'remember',
      key: result.entry.key,
      updated: result.updated,
      count,
      ...(result.evicted === undefined ? {} : { evicted: result.evicted.key }),
    }
  } catch {
    return memoryFailure('MEMORY_WRITE_FAILED', 'internal', '保存助手记忆失败，请稍后重试。')
  }
}

const MEMORY_TOOL_DESCRIPTION = '管理助手长期记忆：记住用户偏好、口径、命名与环境约束，也可查看或删除。不记一次性结果或凭据。'
const MEMORY_TOOL_ARGS = ['action', 'key', 'text'] as const

function rejectMemoryArgs(toolName: string, args: Record<string, unknown>): Record<string, unknown> | undefined {
  const unknown = Object.keys(args).filter(key => !(MEMORY_TOOL_ARGS as readonly string[]).includes(key) && args[key] !== undefined)
  if (unknown.length === 0) return undefined
  return memoryFailure('INVALID_ARGUMENTS', 'validation', `${toolName} 不接受参数：${unknown.join('、')}。`, {
    rejected: unknown,
    accepted: [...MEMORY_TOOL_ARGS],
  })
}

export interface PluginAssistantMemoryToolOptions {
  /** 工具名：database 用 `db_memory`，其它插件如 `api_memory` / `remote_memory`。 */
  name: string
  /** 插件命名空间；未显式传 store 时按它取进程内单例。 */
  namespace?: string
  /** 记忆存储；不传时按 namespace 取单例（每次执行时解析，便于测试切换 DSH_HOME）。 */
  store?: AssistantMemoryStore
  /** 工具描述；默认使用通用中文说明。 */
  description?: string
  /** 调用归属校验，如插件自己的 toolOwner(execution, validOwner)；不传则不校验。 */
  authorize?: (execution: unknown) => void
}

/**
 * 生成插件助手记忆工具的标准 defineTool 定义。
 * 插件通过自己的工具注册链路注册它（与其它工具同一处收集 aiToolNames），工具名因此自动进入聊天 preset 白名单。
 */
export function createPluginAssistantMemoryTool(options: PluginAssistantMemoryToolOptions) {
  const toolName = typeof options.name === 'string' ? options.name.trim() : ''
  if (!toolName) throw new Error('助手记忆工具需要非空工具名。')
  if (options.store === undefined && options.namespace === undefined) throw new Error('助手记忆工具需要 namespace 或 store。')
  const namespace = options.namespace === undefined ? undefined : normalizePluginNamespace(options.namespace)
  const description = options.description?.trim() || MEMORY_TOOL_DESCRIPTION

  return defineTool({
    name: toolName,
    description,
    parameters: {
      action: { type: 'string', enum: [...ASSISTANT_MEMORY_ACTIONS], description: 'remember 记住或更新；forget 删除一条；list 查看全部。' },
      key: { type: 'string', description: '记忆键；remember/forget 必填，仅字母数字点下划线连字符，≤40 字。' },
      text: { type: 'string', description: '记忆正文；remember 必填，trim 后 1–200 字；同 key 覆盖更新。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args, execution) {
      options.authorize?.(execution)
      const rawArgs = (args ?? {}) as Record<string, unknown>
      const rejected = rejectMemoryArgs(toolName, rawArgs)
      if (rejected !== undefined) return JSON.stringify(rejected)
      const store = options.store ?? getPluginAssistantMemoryStore({ namespace: namespace as string })
      return JSON.stringify(executePluginAssistantMemoryTool(store, {
        action: rawArgs.action,
        key: rawArgs.key,
        text: rawArgs.text,
      }))
    },
  })
}