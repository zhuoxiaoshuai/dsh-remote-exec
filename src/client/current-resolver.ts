/**
 * 当前会话的跨运行时解析：
 * - 旧版宿主：sessions.list 快照带 `current`（全局唯一活动会话）。
 * - 新版宿主（0.1.7+）：`current` 移入 `uiSession.adapter.current`，
 *   其快照含 `key`；宿主按 retainedBy.mainView 判定主视图会话。
 * - 组件 prop：键控 seat standardProps 的 `sessionId`。
 * 本模块只做能力探测，不判断版本号。
 */

type SessionListShape = {
  current?: unknown
  byId?: unknown
}

/** 新版宿主 uiSession.adapter.current 的 binding source。 */
export type UiCurrentFeed = {
  subscribe(fn: () => void): () => void
  getSnapshot(): UiCurrentShape
}

/** 新版宿主 uiSession 服务（只依赖 adapter.current）。 */
export type UiSessionLike = {
  adapter: {
    current: UiCurrentFeed
  }
}

type UiCurrentShape = {
  key?: unknown
}

/**
 * 安全获取宿主 uiSession 服务。
 * cordis 对未在 inject 声明的服务属性访问会抛错，且旧版宿主无此服务、
 * 不能声明进 inject（否则旧版激活会挂起）；用 try-catch 做能力探测。
 */
export function getUiSession(ctx: unknown): UiSessionLike | undefined {
  try {
    return (ctx as { uiSession?: UiSessionLike }).uiSession
  } catch {
    return undefined
  }
}

/** 解析器输入（对象传参，避免位置参数膨胀）。 */
export type CurrentIdInputs = {
  /** sessions.list 快照（旧版 current 权威来源）。 */
  sessionList: unknown
  /** uiSession.adapter.current 快照（新版权威来源）。 */
  uiCurrent?: unknown
  /** 键控 seat standardProps 的 sessionId（兜底来源）。 */
  propSessionId?: unknown
}

function nonEmptyId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** byId 存在时校验会话有效；byId 缺失时不拦截（信任该来源）。 */
function idKnown(byId: unknown, id: string): boolean {
  if (!byId || typeof byId !== 'object') return true
  if (typeof (byId as { has?: unknown }).has === 'function') {
    return (byId as Map<string, unknown>).has(id)
  }
  return Object.hasOwn(byId as Record<string, unknown>, id)
}

/**
 * 解析当前活动会话 id：旧版 current → 新版 uiSession.key → 组件 prop。
 * 来源值若能在 byId 中验证但未命中即跳过；byId 缺失时信任该来源。
 */
export function resolveCurrentConversationId(inputs: CurrentIdInputs): string | undefined {
  const sessionList = inputs.sessionList as SessionListShape | null | undefined
  const byId = sessionList?.byId
  const take = (value: unknown): string | undefined =>
    nonEmptyId(value) && idKnown(byId, value) ? value : undefined

  return take(sessionList?.current)
    ?? take((inputs.uiCurrent as UiCurrentShape | undefined)?.key)
    ?? take(inputs.propSessionId)
}
