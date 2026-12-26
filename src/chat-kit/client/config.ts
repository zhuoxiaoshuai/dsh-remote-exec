import { BookOpen, Sparkles } from 'lucide-react'
import type { ChatTexts, PluginChatClientConfig, PluginChatClientOptions } from './types.ts'

/** 未提供业务文案时的通用中文文案：只引用助手显示名，不绑定任何具体插件。 */
export function createDefaultPluginChatTexts(assistantName: string): ChatTexts {
  return {
    assistantName,
    panelTitle: assistantName,
    panelBadge: '仅本插件工具',
    newChat: '新对话',
    newChatTitle: '新建一条空白会话',
    retry: '重试',
    creatingSession: `正在准备${assistantName}会话…`,
    openingSession: '正在打开会话…',
    createFailed: `创建${assistantName}会话失败，请稍后重试。`,
    loadFailed: `加载${assistantName}会话失败，请稍后重试。`,
    blockedTitle: '暂时无法开始对话',
    loadFailedTitle: '暂时无法加载会话',
    inputPlaceholder: `问${assistantName}…`,
    homeTitle: '有什么可以帮你？',
    homeDescription: ['这个助手只调用本插件的工具。', '可以先问我「你能做什么」或直接描述要处理的事。'],
    suggestions: [
      { icon: Sparkles, text: '你能做什么？' },
      { icon: BookOpen, text: '告诉我常用操作怎么用' },
    ],
  }
}

function normalizedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 把最小接入配置展开为组件所需的完整配置：
 * 只传插件 id 与显示名即可派生 presetId、会话/记忆端点、slotKey 与通用文案；
 * 需要业务文案或特殊端点时再按字段覆盖。
 */
export function resolvePluginChatClientConfig(options: PluginChatClientOptions): PluginChatClientConfig {
  if (options === null || typeof options !== 'object') throw new Error('createPluginChatClient 需要配置对象。')
  const id = normalizedText(options.id)
  if (id.length === 0) throw new Error('createPluginChatClient 需要非空插件标识 id。')
  const title = normalizedText(options.title) || `${id} 助手`
  const defaultTexts = createDefaultPluginChatTexts(title)
  const textOverrides = Object.fromEntries(
    Object.entries(options.texts ?? {}).filter(([, value]) => value !== undefined),
  ) as Partial<ChatTexts>
  const memory = options.memory === false
    ? undefined
    : (() => {
        const memoryOptions = options.memory ?? {}
        const listEndpoint = normalizedText(memoryOptions.listEndpoint) || `/plugins/${id}/assistant-memory`
        return {
          listEndpoint,
          ...(normalizedText(memoryOptions.forgetEndpoint) ? { forgetEndpoint: normalizedText(memoryOptions.forgetEndpoint) } : {}),
          ...(memoryOptions.texts === undefined ? {} : { texts: memoryOptions.texts }),
        }
      })()
  return {
    id,
    presetId: normalizedText(options.presetId) || `${id}-chat`,
    sessionEndpoint: normalizedText(options.sessionEndpoint) || `/plugins/${id}/chat/session`,
    slotKey: normalizedText(options.slotKey) || `${id}.chat.conversation`,
    texts: { ...defaultTexts, ...textOverrides },
    ...(memory === undefined ? {} : { memory }),
    ...(options.headerAction === undefined ? {} : { headerAction: options.headerAction }),
  }
}