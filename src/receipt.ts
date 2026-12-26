/**
 * 工具回执：成功、非零退出、未执行、被策略拒、被人接管这几条路径以前各有各的字段集合，
 * 调用方每次都要重新理解「这次到底跑没跑」。这里收敛成同一骨架。
 *
 * 约定：所有构造函数只做加法，旧键名一个不动；`ok / code / sent / layer` 四条恒在。
 */
import type { AttemptLayer } from './attempt.ts'

export type ToolReceipt = {
  ok: boolean
  code?: string
  /** 命令是否真的下发到了远端。 */
  sent: boolean
  layer: AttemptLayer
  serviceId?: string
  runId?: string
  exitCode?: number | null
  output?: string
  truncated?: boolean
  error?: string
  instruction: string
  next?: { tool: string; args?: Record<string, unknown>; note?: string }[]
  [extra: string]: unknown
}

export const HUMAN_CONTROL_INSTRUCTION = '用户正在操作。不要自动重试或另开终端；交还并要求继续后先读记录和输出。'
export const UNSUPPORTED_INSTRUCTION = '按 alternative 里给出的命令改写后重试，不要原样重发。'
export const PARTIAL_FAILURE_INSTRUCTION = '命令可能已部分执行；先按 output 与远端状态核实，再决定是否重试。'

/**
 * 兜底出口：把抛出的错误变成结构化回执。
 * 以前这里只回 `{ error: string }`，没有 ok / sent / serviceId，调用方只能靠文本猜。
 */
export function toolFailure(error: unknown, args?: { serviceId?: string; service?: string }): ToolReceipt {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {}
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : String(error)
  const code = typeof record.code === 'string' && record.code ? record.code : 'TOOL_ERROR'
  const serviceId = typeof record.serviceId === 'string'
    ? record.serviceId
    : typeof args?.serviceId === 'string' ? args.serviceId
      : typeof args?.service === 'string' ? args.service : undefined
  const temporary = record.via === 'temporary'
  return {
    ok: false,
    code,
    sent: record.sent === true,
    layer: (typeof record.layer === 'string' ? record.layer : 'validate') as AttemptLayer,
    ...(serviceId ? { serviceId } : {}),
    ...(temporary ? { via: 'temporary', ...(typeof record.temporaryReason === 'string' ? { temporaryReason: record.temporaryReason } : {}) } : {}),
    error: message,
    instruction: code === 'UNSUPPORTED_COMMAND'
      ? UNSUPPORTED_INSTRUCTION
      : temporary
        ? '先按 error 与远端状态核验，再决定是否重试；临时会话使用独立新 Shell，不改变共享终端。'
        : '先按 error 与远端状态核验，再决定是否重试。',
    ...(record.reason !== undefined ? { reason: record.reason } : {}),
    ...(record.alternative !== undefined ? { alternative: record.alternative } : {}),
  }
}
