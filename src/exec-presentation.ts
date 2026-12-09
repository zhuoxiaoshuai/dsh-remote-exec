/**
 * 呈现投影：同一次远程执行，向三个消费者交三份数据。
 *
 * - `render`（在 tools.ts 内联）：模型上下文，保持既有纯文本不动。
 * - `presentationMeta`：随 `tool/result` 落进会话日志的精简载荷，回放时不必重新解析整段回执。
 * - `presentCall` / `presentResult`：声明式卡片意图，宿主 presenter 按
 *   `TerminalCallView` / `TerminalResultView` 渲染，不再只能退化成一段文本。
 *
 * 三个函数都必须是纯函数（宿主会在流式阶段和会话回放时反复调用），也不做 IO。
 */
import type { TerminalCallView, TerminalResultView, ToolResult } from '@deepseek-ai/dsh-tools'

/** meta 里保留的输出上限：与 Config.maxOutputChars 的默认值同量级，回放够用又不撑日志。 */
const META_OUTPUT_LIMIT = 2_000
/** 卡片标题上限：多行 heredoc 只取首行，再兜一层长度。 */
const TITLE_LIMIT = 160

type Receipt = Record<string, unknown>

/** execute 的 canonical value 是 JSON 字符串；解析失败按「没有回执」处理，绝不抛。 */
function receiptOf(value: unknown): Receipt | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Receipt : undefined
  } catch { return undefined }
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function integerOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined
}

function firstLine(value: string): string {
  const line = (value.split(/\r?\n/, 1)[0] ?? '').trim()
  return line.length > TITLE_LIMIT ? `${line.slice(0, TITLE_LIMIT - 3)}...` : line
}

/**
 * 待执行态卡片：命令即标题，用途即描述。
 *
 * 不填 `cwd`：那是远端路径，UI 会按本地工作区解析，写成相对路径只会误导。
 * 没有命令的工具（remote_help / remote_services 等）返回 undefined，退回通用卡片。
 */
export function execCallView(args: unknown): TerminalCallView | undefined {
  const record = args !== null && typeof args === 'object' ? args as Receipt : undefined
  const command = stringOf(record?.command) ?? stringOf(record?.text)
  if (!command) return undefined
  const purpose = stringOf(record?.purpose)
  return {
    card: 'terminal',
    title: firstLine(command),
    ...(purpose ? { description: purpose } : {}),
  }
}

/**
 * 持久化 meta：只留卡片需要的字段。
 *
 * 不塞 `error` / `instruction`：那些已经在模型可见的 render 里，重复进日志只是双倍体积。
 * `presentationMeta` 的契约不允许返回 undefined，所以拿不到回执时返回空对象——
 * `execResultView` 据此退回通用卡片，与「没有 meta」等价。
 */
export function execMeta(_args: unknown, value: unknown): { ok?: boolean; output?: string; exitCode?: number; truncated?: true; target?: string; durationMs?: number } {
  const receipt = receiptOf(value)
  if (!receipt) return {}
  const output = stringOf(receipt.output)
  const exitCode = integerOf(receipt.exitCode)
  const target = stringOf(receipt.target)
  const durationMs = integerOf(receipt.durationMs)
  return {
    ok: receipt.ok === true,
    ...(output ? { output: output.length > META_OUTPUT_LIMIT ? output.slice(0, META_OUTPUT_LIMIT) : output } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(receipt.truncated === true ? { truncated: true as const } : {}),
    ...(target ? { target } : {}),
    ...(durationMs !== undefined && durationMs >= 0 ? { durationMs } : {}),
  }
}

/**
 * 完成态卡片：读自己投影出来的 meta，不再二次解析回执。
 *
 * 失败路径（未下发、被策略拒、需人接管）没有 meta，返回 undefined：
 * 错误文本已经由 render 产出，让它走通用卡片比伪造一张空终端卡更准确。
 */
export function execResultView(_args: unknown, result: ToolResult): TerminalResultView | undefined {
  const meta = result.meta
  if (meta === null || meta === undefined || typeof meta !== 'object' || Array.isArray(meta)) return undefined
  const record = meta as Receipt
  const output = stringOf(record.output)
  const exitCode = integerOf(record.exitCode)
  if (!output && exitCode === undefined) return undefined
  return {
    card: 'terminal',
    ...(output ? { output } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  }
}
