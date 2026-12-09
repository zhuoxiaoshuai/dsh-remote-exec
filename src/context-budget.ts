/**
 * 模型上下文预算：所有会进入工具返回值的输出都必须经过这里。
 *
 * 预算只在工具边界生效；远端 transcript、文件与执行回执仍按各自上限保留，
 * 需要更多内容时用 cursor / 分页参数继续取，而不是一次全量吐给模型。
 */
import { TRUNCATED_MARKER } from './adapter.ts'

/** 一次 `remote_exec_many` 所有行加起来的输出预算。 */
export const BATCH_TOTAL_CHARS = 24_000
/** 批量里单行最低保留量：再少就看不出命令是否成功。 */
export const BATCH_MIN_PER_ROW = 800
/** 单行批量结果仍接受单条执行的默认上限，避免小批量被过度截断。 */
export const BATCH_MAX_PER_ROW = 4_000
/** `remote_history` 单次响应预算（含条目元数据）。 */
export const HISTORY_REPLY_CHARS = 12_000
/** `remote_history` 带 taskId 时所有 preview 合计预算。 */
export const HISTORY_TASK_PREVIEW_CHARS = 8_000
/** `remote_terminal read` 单次返回给模型的输出预算。 */
export const TERMINAL_TOOL_CHARS = 12_000
/** 执行轨迹里单条命令的保留上限：用于回看，不用于重放。 */
export const TRACE_COMMAND_CHARS = 4_000

export function fitText(text: string, limit: number): { text: string; truncated: boolean; omittedChars: number } {
  if (text.length <= limit) return { text, truncated: false, omittedChars: 0 }
  const keep = Math.max(0, limit - TRUNCATED_MARKER.length)
  return { text: text.slice(0, keep) + TRUNCATED_MARKER, truncated: true, omittedChars: text.length - keep }
}

/** 按行数把批量总预算摊平，保证 N 行不会随 N 线性膨胀。 */
export function batchRowBudget(rows: number): number {
  const count = Math.max(1, rows)
  return Math.min(BATCH_MAX_PER_ROW, Math.max(BATCH_MIN_PER_ROW, Math.floor(BATCH_TOTAL_CHARS / count)))
}

/** 任务回查时把每条 outputPreview 按总预算等比收口，决策字段不动。 */
export function fitPreviewBudget<T extends { outputPreview?: string }>(rows: T[], total = HISTORY_TASK_PREVIEW_CHARS): T[] {
  if (!rows.length) return rows
  const overhead = 260
  const per = Math.max(120, Math.floor((total - overhead * rows.length) / rows.length))
  return rows.map(row => {
    const preview = row.outputPreview
    if (typeof preview !== 'string' || preview.length <= per) return row
    return { ...row, outputPreview: fitText(preview, per).text }
  })
}
