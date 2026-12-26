import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** 本页面创建过的聊天会话 id：在宿主投影到达前即可识别本插件的会话。 */
export interface ChatSessionMemory {
  remember(sessionId: string): void
  isRemembered(sessionId: string): boolean
}

export function createChatSessionMemory(): ChatSessionMemory {
  const ids = new Set<string>()
  return {
    remember: sessionId => { ids.add(sessionId) },
    isRemembered: sessionId => ids.has(sessionId),
  }
}

export function isChatSession(
  sessions: ISessions,
  sessionId: SessionId,
  presetId: string,
  memory: ChatSessionMemory,
): boolean {
  if (memory.isRemembered(sessionId)) return true
  const summary = sessions.list.getSnapshot().byId[sessionId] as { projectionValues?: { agentPreset?: unknown } } | undefined
  return summary?.projectionValues?.agentPreset === presetId
}

/** 取消一条聊天会话正在进行的生成；会话已销毁或宿主接口不可用时静默忽略。 */
export function cancelChatSession(sessions: ISessions, sessionId: SessionId): void {
  try {
    const scope = (sessions as unknown as {
      scope?(sessionId: SessionId): { get(name: string): unknown } | undefined
    }).scope?.(sessionId)
    const conversation = scope?.get('conversation') as { cancel?: () => unknown } | undefined
    const result = conversation?.cancel?.()
    if (result !== undefined && typeof (result as { catch?: unknown }).catch === 'function') {
      void (result as Promise<unknown>).catch(() => {})
    }
  } catch {
    // 会话已销毁或宿主接口不可用时静默忽略。
  }
}