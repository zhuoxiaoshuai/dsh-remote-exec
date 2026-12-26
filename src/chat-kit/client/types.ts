import type React from 'react'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssistantMemoryDialogProps } from './assistant-memory-dialog.tsx'

/**
 * 插件内嵌聊天框的公共类型：组件只认这里声明的配置与宿主运行时，
 * 不依赖任何具体插件的业务模块。
 */

export type ChatPhase = 'idle' | 'creating' | 'ready' | 'error'

/** 宿主为声明了子 slot 的会话作用域组件注入的子槽渲染函数。 */
export type ChatRenderSlot = (name: string, props: Record<string, unknown>, opts?: { children?: React.ReactNode }) => React.ReactNode

export interface ChatHostRuntime {
  sessions: ISessions
  SessionProvider: SessionProviderComponent
  renderSlot: ChatRenderSlot
}

/** 宿主会话上下文：Provider 持有当前会话状态，面板只读它。 */
export interface ChatHostValue {
  sessionId: SessionId | undefined
  phase: ChatPhase
  error: string | undefined
  ensureSession(): void
  newChat(): void
  sessions: ISessions
  SessionProvider: SessionProviderComponent
  renderSlot: ChatRenderSlot
}

export interface ChatSuggestion {
  icon: React.ComponentType<{ size?: number | string }>
  text: string
}

/** 聊天框全部文案与推荐问题：由插件配置传入，组件不写死任何业务名词。 */
export interface ChatTexts {
  /** 报错 / 加载文案里的助手名称，如「示例助手」。 */
  assistantName: string
  panelTitle: string
  panelBadge?: string
  newChat: string
  newChatTitle: string
  retry: string
  creatingSession: string
  openingSession: string
  createFailed: string
  loadFailed: string
  blockedTitle: string
  loadFailedTitle: string
  /** 宿主原生输入框的占位提示（通过 conversation.input.placeholder 链按会话注入）。 */
  inputPlaceholder: string
  homeTitle: string
  /** 空态说明，多行以换行连接。 */
  homeDescription: readonly string[]
  suggestions: readonly ChatSuggestion[]
}

/** 记忆弹层配置：省略端点时按插件标识派生，传 false 可关闭整个「记忆」入口。 */
export interface PluginChatClientMemoryOptions {
  /** GET 记忆列表端点；默认 `/plugins/<id>/assistant-memory`。 */
  listEndpoint?: string
  /** POST 删除端点；默认 `${listEndpoint}/forget`。 */
  forgetEndpoint?: string
  texts?: Partial<import('./assistant-memory-dialog.tsx').AssistantMemoryDialogTexts>
}

/** 插件聊天框的最小接入配置：只需 id 与显示名，其余全部可派生。 */
export interface PluginChatClientOptions {
  /** 插件标识：派生 presetId、会话/记忆端点、slotKey 与默认文案。 */
  id: string
  /** 助手显示名；默认 `<id> 助手`。 */
  title?: string
  /** 覆盖派生的 preset id（默认 `<id>-chat`）。 */
  presetId?: string
  /** 覆盖派生的会话创建端点（默认 `/plugins/<id>/chat/session`）。 */
  sessionEndpoint?: string
  /** 覆盖派生的会话正文 slot 名（默认 `<id>.chat.conversation`）。 */
  slotKey?: string
  /** 文案与推荐问题的局部覆盖；未传字段使用通用默认文案。 */
  texts?: Partial<ChatTexts>
  /** 默认启用「记忆」按钮与弹层；传 false 关闭，或传对象覆盖端点/文案。 */
  memory?: false | PluginChatClientMemoryOptions
  /** 面板头部自定义操作（渲染在记忆按钮与「新对话」按钮之前）。 */
  headerAction?: React.ComponentType
}

/** 展开后的插件聊天框客户端配置（由 resolvePluginChatClientConfig 生成）。 */
export interface PluginChatClientConfig {
  /** 插件标识（用于派生端点、slotKey 与本地会话恢复键）。 */
  id: string
  /** 聊天会话的宿主 agent preset id（须与动态注册/静态声明的 preset id 一致）。 */
  presetId: string
  /** 创建聊天会话的 HTTP 路由（POST）。 */
  sessionEndpoint: string
  /** 会话正文子 slot 名；需与该插件在 sidebar.right.pane.tab children 中声明的 key 一致。 */
  slotKey: string
  texts: ChatTexts
  /**
   * 配置后直接在面板头部启用「记忆」按钮与弹层（渲染在「新对话」之前）。
   * 不传则不显示记忆入口。
   */
  memory?: AssistantMemoryDialogProps
  /** 面板头部自定义操作（渲染在记忆按钮与「新对话」按钮之前）；由插件自己提供按钮与弹层。 */
  headerAction?: React.ComponentType
}