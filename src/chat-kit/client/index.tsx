import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Plus, Sparkles } from 'lucide-react'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ConversationViewsProps, WorkspaceSelectedHandler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ensurePluginChatStyle } from './chat-style.ts'
import { AssistantMemoryAction } from './assistant-memory-dialog.tsx'
import { resolvePluginChatClientConfig } from './config.ts'
import {
  cancelChatSession,
  createChatSessionMemory,
  isChatSession,
} from './chat-state.ts'
import type {
  ChatHostRuntime,
  ChatHostValue,
  ChatPhase,
  ChatRenderSlot,
  ChatTexts,
  PluginChatClientConfig,
  PluginChatClientOptions,
} from './types.ts'

export type {
  ChatHostRuntime,
  ChatHostValue,
  ChatPhase,
  ChatRenderSlot,
  ChatSuggestion,
  ChatTexts,
  PluginChatClientConfig,
  PluginChatClientMemoryOptions,
  PluginChatClientOptions,
} from './types.ts'
export { createDefaultPluginChatTexts, resolvePluginChatClientConfig } from './config.ts'
export { ensurePluginChatStyle, PLUGIN_CHAT_CSS } from './chat-style.ts'
export { AssistantMemoryAction, DEFAULT_ASSISTANT_MEMORY_TEXTS } from './assistant-memory-dialog.tsx'
export type { AssistantMemoryDialogProps, AssistantMemoryDialogTexts } from './assistant-memory-dialog.tsx'
export { PluginChatDock } from './chat-dock.tsx'
export type { PluginChatDockProps } from './chat-dock.tsx'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** 插件内嵌聊天面板持有的会话引用。 */
    pluginChat: unknown
  }
}

interface ChatSlotsLike {
  inject(name: string, effect: () => (() => void) | void): () => void
  register(options: Record<string, unknown>, component: never): () => void
}

export interface PluginChatConversationProps {
  renderFactorySlot(name: string, input: Record<string, unknown>, options?: Record<string, unknown>): React.ReactNode
}

export interface PluginChatHostProviderProps {
  runtime: ChatHostRuntime
  children: React.ReactNode
}

export interface PluginChatPanelHostProps {
  /** 不在宿主运行时内（独立预览、旧宿主）时渲染的回退节点。 */
  fallback?: React.ReactNode
}

/** 一个插件聊天框实例的全部对外能力：组件、会话识别与槽位注册。 */
export interface PluginChatClient {
  readonly config: PluginChatClientConfig
  /** 注册 sidebar tab 时作为 children 声明值传给 `${slotKey}`。 */
  readonly conversationChild: { readonly kind: 'single'; readonly scope: 'session' }
  HostProvider: React.ComponentType<PluginChatHostProviderProps>
  PanelHost: React.ComponentType<PluginChatPanelHostProps>
  Conversation: React.ComponentType<PluginChatConversationProps>
  rememberSession(sessionId: string): void
  isSession(sessions: ChatHostRuntime['sessions'], sessionId: SessionId): boolean
  /** 注册原生输入框占位链与会话正文 slot；返回释放函数。 */
  registerSlots(ctx: unknown): () => void
}

/**
 * 创建插件内嵌聊天框（低耦合：只依赖宿主标准槽位 / 会话 API 与本目录类型）。
 * 插件侧最小只需 `{ id, title }`，其余端点、slot 与默认文案自动派生；
 * 会话正文与原生输入条都由宿主会话组件渲染，插件只保留面板壳、隔离与记忆。
 */
export function createPluginChatClient(options: PluginChatClientOptions): PluginChatClient {
  const config = resolvePluginChatClientConfig(options)
  const texts: ChatTexts = config.texts
  const memory = createChatSessionMemory()

  const ChatHostContext = createContext<ChatHostValue | undefined>(undefined)

  function errorText(error: unknown, fallback: string): string {
    return error instanceof Error && error.message ? error.message : fallback
  }

  const sessionStorageKey = `plugin-chat:${config.id}:session`
  const rememberSession = (sessionId: string): void => {
    memory.remember(sessionId)
    try {
      if (typeof window !== 'undefined' && window.localStorage !== undefined) window.localStorage.setItem(sessionStorageKey, sessionId)
    } catch {
      // 私密模式或存储不可用时只保留内存记忆。
    }
  }
  const readRememberedSession = (): SessionId | undefined => {
    try {
      if (typeof window === 'undefined' || window.localStorage === undefined) return undefined
      const saved = window.localStorage.getItem(sessionStorageKey)
      return saved !== null && saved.length > 0 ? saved as SessionId : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 挂在插件侧栏正文外层：保存当前聊天会话 id（右侧 dock 收起/切换不丢），
   * 并把宿主给正文的 SessionProvider / 子 slot renderSlot 能力传给右栏面板。
   */
  function HostProvider({ runtime, children }: PluginChatHostProviderProps): React.ReactElement {
    const [sessionId, setSessionId] = useState<SessionId | undefined>(undefined)
    const [phase, setPhase] = useState<ChatPhase>('idle')
    const [error, setError] = useState<string | undefined>(undefined)
    const aliveRef = useRef(true)
    const creatingRef = useRef(false)
    const requestRef = useRef(0)
    const stateRef = useRef({ sessionId, phase })
    stateRef.current = { sessionId, phase }

    useEffect(() => {
      ensurePluginChatStyle()
      aliveRef.current = true
      return () => {
        aliveRef.current = false
        requestRef.current += 1
      }
    }, [])

    const createSession = useCallback(async (): Promise<void> => {
      if (creatingRef.current) return
      creatingRef.current = true
      const request = ++requestRef.current
      setPhase('creating')
      setError(undefined)
      try {
        const response = await fetch(config.sessionEndpoint, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' }, body: '{}',
        })
        const payload = await response.json().catch(() => undefined) as { sessionId?: unknown; error?: unknown } | undefined
        if (!response.ok || typeof payload?.sessionId !== 'string' || payload.sessionId.length === 0) {
          const message = typeof payload?.error === 'string' && payload.error.length > 0 ? payload.error : texts.createFailed
          throw new Error(message)
        }
        if (!aliveRef.current || request !== requestRef.current) return
        rememberSession(payload.sessionId)
        setSessionId(payload.sessionId as SessionId)
        setPhase('ready')
        setError(undefined)
      } catch (reason) {
        if (!aliveRef.current || request !== requestRef.current) return
        setPhase('error')
        setError(errorText(reason, texts.createFailed))
      } finally {
        creatingRef.current = false
      }
    }, [])

    const ensureSession = useCallback((): void => {
      const current = stateRef.current
      if (current.sessionId !== undefined || current.phase !== 'idle') return
      const saved = readRememberedSession()
      if (saved !== undefined && isChatSession(runtime.sessions, saved, config.presetId, memory)) {
        memory.remember(saved)
        setSessionId(saved)
        setPhase('ready')
        return
      }
      void createSession()
    }, [createSession, runtime.sessions])

    const newChat = useCallback((): void => {
      const current = stateRef.current.sessionId
      // 新对话前先取消旧会话正在进行的生成：旧日志留盘，但不让旧回合在后台继续跑。
      if (current !== undefined) cancelChatSession(runtime.sessions, current)
      void createSession()
    }, [createSession, runtime.sessions])

    const value = useMemo<ChatHostValue>(() => ({
      sessionId, phase, error, ensureSession, newChat,
      sessions: runtime.sessions, SessionProvider: runtime.SessionProvider, renderSlot: runtime.renderSlot,
    }), [sessionId, phase, error, ensureSession, newChat, runtime.sessions, runtime.SessionProvider, runtime.renderSlot])

    return <ChatHostContext.Provider value={value}>{children}</ChatHostContext.Provider>
  }

  function Panel({ host }: { host: ChatHostValue }): React.ReactElement {
    const { ensureSession } = host
    useEffect(() => { ensureSession() }, [ensureSession])
    const creating = host.phase === 'creating'
    const showInitialLoading = host.sessionId === undefined && host.phase !== 'error'
    const showBlockingError = host.sessionId === undefined && host.phase === 'error'
    const HeaderAction = config.headerAction
    const memoryConfig = config.memory

    return <section className="plugin-chat-panel" aria-label={texts.panelTitle}>
      <header className="plugin-chat-head">
        <span className="plugin-chat-head-icon" aria-hidden="true"><Sparkles size={14}/></span>
        <span className="plugin-chat-title">{texts.panelTitle}</span>
        {texts.panelBadge !== undefined && <span className="plugin-chat-chip">{texts.panelBadge}</span>}
        <div className="plugin-chat-head-actions">
          {memoryConfig !== undefined && <AssistantMemoryAction {...memoryConfig}/>}
          {HeaderAction !== undefined && <HeaderAction/>}
          <button type="button" className="plugin-chat-new" onClick={host.newChat} disabled={creating} title={texts.newChatTitle}>
            <Plus size={13} aria-hidden="true"/>{texts.newChat}
          </button>
        </div>
      </header>
      {host.sessionId !== undefined && host.phase === 'error' && host.error !== undefined && <div className="plugin-chat-error-bar" role="alert">
        <span>{host.error}</span>
        <button type="button" onClick={host.newChat} disabled={creating}>{texts.retry}</button>
      </div>}
      <div className="plugin-chat-body">
        {showInitialLoading && <div className="plugin-chat-loading" role="status">
          <span className="plugin-chat-spinner" aria-hidden="true"/>
          <span>{texts.creatingSession}</span>
        </div>}
        {showBlockingError && <div className="plugin-chat-state" role="alert">
          <span className="plugin-chat-state-icon" aria-hidden="true"><Sparkles size={18}/></span>
          <strong>{texts.blockedTitle}</strong>
          <p>{host.error ?? texts.createFailed}</p>
          <button type="button" className="plugin-chat-state-btn" onClick={host.newChat} disabled={creating}>{texts.retry}</button>
        </div>}
        {host.sessionId !== undefined && <Session key={host.sessionId} sessionId={host.sessionId} host={host}/>}
      </div>
    </section>
  }

  function PanelHost({ fallback }: PluginChatPanelHostProps): React.ReactElement {
    const host = useContext(ChatHostContext)
    if (host === undefined) return <>{fallback ?? null}</>
    return <Panel host={host}/>
  }

  function Session({ sessionId, host }: { sessionId: SessionId; host: ChatHostValue }): React.ReactElement {
    const [reference, setReference] = useState<SessionReference | undefined>(undefined)
    const [failure, setFailure] = useState<string | undefined>(undefined)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
      let disposed = false
      setReference(undefined)
      setFailure(undefined)
      let owned: SessionReference
      try {
        owned = host.sessions.retain(sessionId, { source: 'pluginChat', facets: { conversation: true } })
      } catch (reason) {
        setFailure(errorText(reason, texts.loadFailed))
        return
      }
      if (disposed) { owned.release(); return }
      setReference(owned)
      void owned.ready.catch((reason: unknown) => {
        if (!disposed) setFailure(errorText(reason, texts.loadFailed))
      })
      return () => {
        disposed = true
        owned.release()
      }
    }, [sessionId, host.sessions, attempt])

    if (failure !== undefined) {
      return <div className="plugin-chat-state" role="alert">
        <span className="plugin-chat-state-icon" aria-hidden="true"><Sparkles size={18}/></span>
        <strong>{texts.loadFailedTitle}</strong>
        <p>{failure}</p>
        <div className="plugin-chat-state-actions">
          <button type="button" className="plugin-chat-state-btn" onClick={() => setAttempt(value => value + 1)}>{texts.retry}</button>
          <button type="button" className="plugin-chat-state-link" onClick={host.newChat}>{texts.newChat}</button>
        </div>
      </div>
    }
    if (reference === undefined) {
      return <div className="plugin-chat-loading" role="status">
        <span className="plugin-chat-spinner" aria-hidden="true"/>
        <span>{texts.openingSession}</span>
      </div>
    }
    const { SessionProvider, renderSlot } = host
    return <div className="plugin-chat-conversation">
      <SessionProvider session={reference}>{renderSlot(config.slotKey, {})}</SessionProvider>
    </div>
  }

  // 嵌入会话不归属任何工作区，宿主不会触发工作区选择；保留空实现以对齐 Factory 入参。
  const ignoreWorkspaceSelected: WorkspaceSelectedHandler = async () => {}

  /** session 作用域子 slot：把 DSH 的 conversation.content 以 embedded 形态嵌进面板。 */
  function Conversation(props: PluginChatConversationProps): React.ReactElement {
    return <>{props.renderFactorySlot('conversation.content', {
      variant: 'embedded',
      phase: 'active',
      hero: false,
      onWorkspaceSelected: ignoreWorkspaceSelected,
    }, { slots: { views: Views as never } })}</>
  }

  /**
   * embedded conversation 的本地 views：空白会话显示插件自己的空态与推荐问题，
   * 有消息后交给宿主默认聊天视图（与 FixedChatConversationView 同款）。
   */
  function Views(props: ConversationViewsProps): React.ReactElement {
    const { useSession, useConversation, sessionId, inputActions, renderSlot } = props
    const session = useSession(value => value)
    const conversation = useConversation(value => value)
    // 与宿主侧栏聊天同一套「已进入对话」判据；promptAttempted 避免首条发送瞬间闪回空态。
    const active = conversation.activeTargets.size > 0
      || (!session.blank && !session.awaitingFirstTurn)
      || session.running
      || session.promptAttempted
    if (active) return <>{renderSlot('conversation.session', { view: 'chat' })}</>
    const sendSuggestion = (text: string): void => {
      inputActions.setDraft(text)
      inputActions.submit()
    }
    return <Home sessionKey={sessionId} onPick={sendSuggestion}/>
  }

  function Home({ sessionKey, onPick }: { sessionKey: string; onPick(text: string): void }): React.ReactElement {
    return <div className="plugin-chat-home" data-session={sessionKey}>
      <div className="plugin-chat-home-inner">
        <span className="plugin-chat-hero-icon" aria-hidden="true"><Sparkles size={18}/></span>
        <h2>{texts.homeTitle}</h2>
        <p>{texts.homeDescription.map((line, index) => <React.Fragment key={index}>{index > 0 && <br/>}{line}</React.Fragment>)}</p>
        <div className="plugin-chat-suggests">
          {texts.suggestions.map(item => {
            const Icon = item.icon
            return <button key={item.text} type="button" className="plugin-chat-suggest" onClick={() => onPick(item.text)}>
              <span className="plugin-chat-suggest-icon" aria-hidden="true"><Icon size={13}/></span>
              <span className="plugin-chat-suggest-text">{item.text}</span>
              <ArrowRight size={13} className="plugin-chat-suggest-arrow" aria-hidden="true"/>
            </button>
          })}
        </div>
      </div>
    </div>
  }

  /** 原生输入框占位：由宿主 InputBar 的 placeholder 链按会话渲染。 */
  function PluginChatPlaceholder(): React.ReactElement {
    return <>{texts.inputPlaceholder}</>
  }

  const isSession = (sessions: ChatHostRuntime['sessions'], sessionId: SessionId): boolean =>
    isChatSession(sessions, sessionId, config.presetId, memory)

  const registerSlots = (ctx: unknown): (() => void) => {
    ensurePluginChatStyle()
    const target = ctx as { slots: ChatSlotsLike; sessions?: ChatHostRuntime['sessions'] }
    const slots = target.slots
    const disposePlaceholder = slots.inject('conversation.input.placeholder', () => slots.register({
      name: 'conversation.input.placeholder',
      priority: -10,
      select: (owner: { sessionId?: SessionId }): { sessionId: SessionId } | null => {
        const sessionId = owner.sessionId
        const sessions = target.sessions
        if (sessionId === undefined || sessions === undefined) return null
        return isChatSession(sessions, sessionId, config.presetId, memory) ? { sessionId } : null
      },
    }, PluginChatPlaceholder as never))
    const disposeConversation = slots.inject(config.slotKey, () => slots.register({ name: config.slotKey }, Conversation as never))
    return () => {
      disposePlaceholder()
      disposeConversation()
    }
  }

  return {
    config,
    conversationChild: { kind: 'single', scope: 'session' },
    HostProvider,
    PanelHost,
    Conversation,
    rememberSession,
    isSession,
    registerSlots,
  }
}

export type { ChatRenderSlot as PluginChatRenderSlot }