/**
 * 执行回执（attempt）：一次外部动作「到底发出去了什么」的唯一事实。
 *
 * 形状与 `dsh-api-workbench/src/attempt.ts`、`dsh-database/src/host/attempt.ts` 逐字一致，
 * 由 `contracts/attempt.contract.json` 与各自 `test/attempt.test.mjs` 守护。
 *
 * sent × layer 的五组合法语义：
 *   false/validate   参数或目标非法，没发，重试无意义
 *   false/prepare    校验过了但组装失败，没发
 *   false/transport  连接没建立，没发
 *   true /transport  已写入连接但没拿到响应，可能已生效，先核验
 *   true /upstream   拿到了对方响应（含非零退出码），看响应而非怀疑发送
 */
import { createHash } from 'node:crypto'

export type AttemptLayer = 'validate' | 'prepare' | 'transport' | 'upstream'

export type Attempt = {
  /** 连接目标：`user@host:port`，容器为 `engine:<name>`。 */
  target: string
  sent: boolean
  layer: AttemptLayer
  digest: string
  bytes: number
  preview: string
}

export const ATTEMPT_PREVIEW_LIMIT = 512
export const EMPTY_PAYLOAD_PREVIEW = '(空载荷)'

/** 命令行里可能带 `-p口令` 或内联密码，回执只做最保守的脱敏。 */
function scrub(text: string): string {
  return text
    .replace(/(\s-p)([^\s]+)/g, '$1***')
    .replace(/(["']?\b(?:password|passwd|pwd|secret|token)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;)]+)/gi, '$1***')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 ***')
}

export function canonicalPayload(input: {
  method: string
  target: string
  headers?: Record<string, string>
  body?: string | null
}): string {
  const headerLines = Object.entries(input.headers ?? {})
    .map(([key, value]) => `${key.toLowerCase()}: ${value}`)
    .sort()
    .join('\n')
  return `${input.method.toUpperCase()} ${input.target}\n${headerLines}\n\n${input.body ?? ''}`
}

export function buildAttempt(input: {
  method: string
  target: string
  headers?: Record<string, string>
  body?: string | null
  sent: boolean
  layer: AttemptLayer
}): Attempt {
  const raw = input.body ?? ''
  return {
    target: scrub(input.target),
    sent: input.sent,
    layer: input.layer,
    digest: createHash('sha256').update(canonicalPayload(input), 'utf8').digest('hex').slice(0, 16),
    bytes: Buffer.byteLength(raw, 'utf8'),
    preview: raw ? scrub(raw).slice(0, ATTEMPT_PREVIEW_LIMIT) : EMPTY_PAYLOAD_PREVIEW,
  }
}
