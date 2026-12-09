/**
 * 日志聚合查询：把「grep 整份日志」换成「远端先聚合，只回计数与少量样本」。
 *
 * 为什么在远端聚合：一次 grep 的全文动辄几十 KB，拉回宿主再截断等于把上下文预算交给日志大小决定。
 * 这里只构造一条只读命令并解析它的输出，不自己连远端——审批、策略、租约仍走 remote_exec 那条通道。
 */

export type LogCommandOptions = {
  /** 日志文件绝对路径。 */
  path: string
  /** 关键字或正则（grep -E）。 */
  grep?: string
  /** 级别过滤（如 ERROR），与 grep 是「或」关系。 */
  level?: string
  /** 只扫描最后 N 行，默认 5000。 */
  scanLines?: number
  /** 最多回几条样本，默认 5。 */
  maxSamples?: number
}

export const LOG_META_MARKER = '__DSH_LOGMETA__'
export const LOG_MISSING_MARKER = '__DSH_LOGMISSING__'
const DEFAULT_SCAN_LINES = 5_000
const DEFAULT_MAX_SAMPLES = 5
/** 单条样本的字节上限：中文 3 字节/字符，按字符截断会让 5 条样本直接超预算。 */
const MAX_SAMPLE_BYTES = 200
/** 全部样本的合计字节上限。终稿回执预算 2 KB，键名与计数另占约 100 字节。 */
const TOTAL_SAMPLE_BYTES = 1_000

/** 单引号包裹，内部的单引号按 POSIX 惯例断开再转义。 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** 按 UTF-8 字节裁剪，且不切断多字节字符（否则会解码出 U+FFFD 反而变大）。 */
export function clampUtf8Bytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.length <= maxBytes) return text
  let end = Math.max(0, maxBytes - 3)
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end--
  return `${buffer.subarray(0, end).toString('utf8')}…`
}

function assertPlain(value: string, field: string): string {
  if (/[\n\r\0]/.test(value)) throw new Error(`${field} 不能包含换行或 NUL：换行会被当成新命令`)
  return value
}

function clampInt(value: number | undefined, fallback: number, max: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(max, Math.floor(value as number)))
}

/** 组装远端只读命令；返回命令与最终生效的参数，供回执说明「扫了多少行」。 */
export function buildLogCommand(options: LogCommandOptions): { command: string; scanLines: number; maxSamples: number } {
  const path = assertPlain(options.path, 'path')
  if (!path.trim()) throw new Error('path 不能为空')
  const scanLines = clampInt(options.scanLines, DEFAULT_SCAN_LINES, 200_000)
  const maxSamples = clampInt(options.maxSamples, DEFAULT_MAX_SAMPLES, 50)
  const parts: string[] = []
  if (options.grep?.trim()) parts.push(assertPlain(options.grep.trim(), 'grep'))
  if (options.level?.trim()) parts.push(`\\b${assertPlain(options.level.trim(), 'level')}\\b`)
  const pattern = shellQuote(parts.length ? parts.join('|') : '.')
  const file = shellQuote(path)
  const command = [
    `f=${file}`,
    // 不要用 exit：这条命令在共享交互 shell 里执行，exit 会把用户的 shell 一起关掉。
    `if [ ! -f "$f" ]; then printf '${LOG_MISSING_MARKER}\\n'; else`,
    `  m=$(tail -n ${scanLines} "$f" | grep -c -E -- ${pattern} 2>/dev/null || true)`,
    `  printf '${LOG_META_MARKER}%s__\\n' "\${m:-0}"`,
    `  if [ "\${m:-0}" -gt 0 ]; then tail -n ${scanLines} "$f" | grep -E -- ${pattern} 2>/dev/null | tail -n ${maxSamples}; fi`,
    'fi',
  ].join('\n')
  return { command, scanLines, maxSamples }
}

export type LogParseResult =
  | { missing: true }
  | { matches: number; samples: string[]; samplesTruncated: boolean }

/** 回执总预算：超过就按「先裁样本、再裁提示、最后夹标识」的顺序收回。 */
export const LOG_RECEIPT_BUDGET_BYTES = 2_048
/** serviceId / error 是标识不是内容，真超预算时夹到这两个硬上限。 */
const SERVICE_ID_MAX_BYTES = 200
const ERROR_MAX_BYTES = 300

/**
 * 出口兜底：不管上游塞了什么字段，序列化后超过预算就依次丢掉尾部样本、
 * 重写提示、再夹 serviceId/error。宁可少看一条样本，也不让一条日志把上下文顶穿。
 */
export function fitLogReceipt<T extends {
  samples: string[]
  instruction?: string
  samplesTruncated?: boolean
  matches?: number
  serviceId?: string
  error?: string
  // 允许回执带其它约定字段（ok/sent/layer/runId/scanLines…），过宽检查由字节预算兜底。
  [key: string]: unknown
}>(receipt: T, limit = LOG_RECEIPT_BUDGET_BYTES): T {
  const copy = { ...receipt, samples: [...receipt.samples] }
  const size = () => Buffer.byteLength(JSON.stringify(copy), 'utf8')
  let dropped = false
  while (copy.samples.length > 0 && size() > limit) {
    copy.samples.pop()
    dropped = true
  }
  // 只要样本数不等于真实命中数，就必须标 truncated，并把提示里的 N 改成实际展示条数。
  if (dropped || copy.samplesTruncated) {
    copy.samplesTruncated = true
    copy.instruction = dropped
      ? `预算所限，只展示前 ${copy.samples.length} 条匹配样本；需要更多请收窄 grep。`
      : `命中 ${copy.matches ?? copy.samples.length} 条，只展示前 ${copy.samples.length} 条；需要更多请收窄 grep。`
  }
  // 样本与提示都收干后仍超：说明是 serviceId/error 这类标识异常长，继续夹到硬上限。
  if (size() > limit && typeof copy.serviceId === 'string') copy.serviceId = clampUtf8Bytes(copy.serviceId, SERVICE_ID_MAX_BYTES)
  if (size() > limit && typeof copy.error === 'string') copy.error = clampUtf8Bytes(copy.error, ERROR_MAX_BYTES)
  if (size() > limit && typeof copy.instruction === 'string') copy.instruction = ''
  return copy
}

/** 解析远端输出：计数取标记行，样本取其余行并按上限裁剪，单行过长也截断。 */
export function parseLogOutput(output: string, maxSamples: number): LogParseResult {
  if (output.includes(LOG_MISSING_MARKER)) return { missing: true }
  const meta = new RegExp(`${LOG_META_MARKER}(\\d+)__`).exec(output)
  if (!meta) throw new Error('LOG_OUTPUT_UNRECOGNIZED: 远端没有回计数标记，按 error 判断是否命令不可用')
  const matches = Number(meta[1])
  const samples: string[] = []
  let usedBytes = 0
  for (const line of output.split(/\r?\n/)) {
    if (samples.length >= Math.max(1, maxSamples)) break
    if (!line.trim() || line.includes(LOG_META_MARKER)) continue
    const sample = clampUtf8Bytes(line, MAX_SAMPLE_BYTES)
    const bytes = Buffer.byteLength(sample, 'utf8')
    if (usedBytes + bytes > TOTAL_SAMPLE_BYTES) break
    usedBytes += bytes
    samples.push(sample)
  }
  return {
    matches,
    samples,
    samplesTruncated: matches > samples.length,
  }
}
