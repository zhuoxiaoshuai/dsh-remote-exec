import { randomBytes } from 'node:crypto'
import { STATS_SUMMARY_MIN_LINES, DEFAULT_MAX_OUTPUT_CHARS, TRUNCATED_MARKER, type ExecOutcome, type ExecStats } from './adapter.ts'

/** 疑似错误行：宁可多报，让模型自己复核原文。 */
const ERROR_LINE = /\b(error|failed|failure|exception|traceback|fatal|panic|denied|cannot|no such file)\b/i
/** 「0 errors」「no failures」是结论，不是问题。 */
const FALSE_POSITIVE = /(^|[^0-9])(0|no)\s+(errors?|failures?|problems?)\b/i
/** 进统计的单行最长长度：超长的多半是二进制或整段 JSON，计入行数但不取样。 */
const STATS_LINE_CHARS = 400
/** 错误样本条数与单条长度：只够模型判断方向，不占上下文。 */
const SAMPLE_LIMIT = 3
const SAMPLE_CHARS = 200
/** 没有换行的输出（printf 无 \n、dd 二进制）不能让 partial 无限涨。 */
const PARTIAL_LIMIT = 4_000

/** 增量统计状态；partial 保存跨 chunk 的半行。 */
interface StatsAccumulator {
  lines: number
  errorHits: number
  errorSamples: string[]
  partial: string
}

export function stripTerminalControls(raw: string): string {
  return raw
    .replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '')
    .replace(/\u0007/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Unpredictable and fixed-length: remote output must not be able to guess the
// marker, and `Math.random().toString(36)` can yield a one-character token.
const token = () => randomBytes(8).toString('hex')

/**
 * 扫描单行 shell 文本，返回未闭合的引号与「最后一行有效内容」（去掉尾部注释）。
 * closeShellCommand 与 shellCommandProblem 共用这一份扫描，避免两套正则漂移。
 */
function scanShell(command: string): { quote: string | null; body: string } {
  let quote: string | null = null
  // ANSI-C 引号（$'...'）里的 \' 是转义，不结束字符串。
  let ansiQuote = false
  let comment = -1
  let wordStart = true
  for (let index = 0; index < command.length; index++) {
    const char = command[index]
    if (comment >= 0) {
      // A comment ends at the newline; only one on the final line matters.
      if (char === '\n') { comment = -1; wordStart = true }
      continue
    }
    if (quote) {
      if (char === '\\' && (quote === '"' || ansiQuote)) index++
      else if (char === quote) { quote = null; ansiQuote = false }
      wordStart = false
      continue
    }
    if (char === '\\') { index++; wordStart = false; continue }
    if (char === '$' && command[index + 1] === '\'') { quote = '\''; ansiQuote = true; index++; wordStart = false; continue }
    if (char === '"' || char === '\'') { quote = char; ansiQuote = false; wordStart = false; continue }
    if (char === '#' && wordStart) { comment = index; continue }
    wordStart = /[\s;&|()<>]/.test(char)
  }
  // An unterminated quote is left alone: the shell decides what it means.
  return { quote, body: quote ? command : comment >= 0 ? command.slice(0, comment) : command }
}

/**
 * 抹掉引号内容、ANSI-C 引号与 $((...)) 算术，保留其余文本。
 * `<<` 只有出现在裸文本里才是 heredoc：`"fix << parser"`、`1<<3` 都不算。
 * filler 用来选择掩码字符：结构判定用空格，分词时用非空白占位符，
 * 这样 `cat "my file.txt"` 的引号内容仍算一个参数。
 */
function maskQuoted(command: string, filler = ' '): string {
  const chars = command.split('')
  const blank = (start: number, end: number) => { for (let i = start; i < end && i < chars.length; i++) chars[i] = filler }
  for (let index = 0; index < command.length; index++) {
    const char = command[index]
    if (char === '\\') { index++; continue }
    if (char === '$' && command[index + 1] === '(' && command[index + 2] === '(') {
      let depth = 0
      let end = index + 1
      for (; end < command.length; end++) {
        if (command[end] === '(') depth++
        else if (command[end] === ')' && --depth === 0) { end++; break }
      }
      blank(index, end)
      index = end - 1
      continue
    }
    if (char === '$' && command[index + 1] === '\'') {
      let end = index + 2
      while (end < command.length && command[end] !== '\'') end += command[end] === '\\' ? 2 : 1
      blank(index, Math.min(end + 1, command.length))
      index = end
      continue
    }
    if (char === '\'' || char === '"') {
      let end = index + 1
      while (end < command.length) {
        if (char === '"' && command[end] === '\\') { end += 2; continue }
        if (command[end] === char) { end++; break }
        end++
      }
      blank(index, Math.min(end, command.length))
      index = end - 1
      continue
    }
  }
  return chars.join('')
}

/**
 * Make `command` safe to follow with ` ; printf <end marker>` on the same line.
 * A trailing `# comment` would swallow the end marker, and a trailing `;` or
 * `&` turns the appended `;` into a syntax error; either way the marker never
 * prints and the execution hangs until it times out. Returns the command body
 * and the separator to place before the end marker.
 */
export function closeShellCommand(command: string): { body: string; separator: string } {
  const { quote, body: raw } = scanShell(command)
  let body = raw.trimEnd()
  if (quote) return { body, separator: ' ; ' }
  while (body.endsWith(';') && !body.endsWith('\\;') && !body.endsWith(';;')) body = body.slice(0, -1).trimEnd()
  if (!body) return { body: ':', separator: ' ; ' }
  // A heredoc delimiter must end its line. Starting the marker on a fresh line
  // also keeps multiline commands from swallowing it into a comment or body.
  if (body.includes('\n')) return { body, separator: '\n' }
  // `cmd &` already terminates the command; `cmd & ; next` is a syntax error.
  const background = body.endsWith('&') && !body.endsWith('&&') && !body.endsWith('\\&')
  return { body, separator: background ? ' ' : ' ; ' }
}

/** 整屏交互程序：一次性执行没有 TTY，必挂。 */
const SCREEN_COMMANDS = new Set(['less', 'more', 'vi', 'vim', 'nano', 'top', 'htop', 'man'])
/** 能确定性改写成非交互形式的，直接给命令；改不了的一律回交互终端。 */
const SCREEN_REWRITE: Record<string, string> = {
  less: 'less -F',
  top: 'top -b -n 1',
}
const UNSUPPORTED_HINT = '一次性执行无法提供 stdin/无法补全符号；请改用 remote_terminal start，或改成非交互形式（heredoc → printf/tee，尾部 | → 补全右侧命令，交互程序 → 加 -y/--batch 等参数）。'

export type CommandProblemReason =
  | 'unterminated-quote'
  | 'trailing-operator'
  | 'heredoc'
  | 'stdin-wait'
  | 'screen-program'

export type CommandAlternative =
  /** 能确定性改写：照抄执行即可。 */
  | { kind: 'command'; command: string; note?: string }
  /** 必须交互：改用 remote_terminal start。 */
  | { kind: 'terminal'; args: { action: 'start'; command: string }; note: string }

export type CommandProblem = {
  code: 'UNSUPPORTED_COMMAND'
  reason: CommandProblemReason
  message: string
  alternative: CommandAlternative
}

/** 单引号安全包装，供 printf 拼参数用。 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/** 从 heredoc 里取正文行；取不到返回 undefined。 */
function heredocLines(command: string): string[] | undefined {
  const match = /<<-?\s*['"]?([A-Za-z_]\w*)['"]?\s*\r?\n([\s\S]*?)\r?\n\1\b/.exec(command)
  if (!match) return undefined
  return match[2].split(/\r?\n/)
}

/**
 * 一次性执行（无 stdin、无续行）下「必然挂到超时」的命令形态。
 *
 * 返回结构化结论：错误码、原因、文案，以及一条**能直接照抄**的替代写法。
 * message 仍以 `UNSUPPORTED_COMMAND:` 开头 —— 日志与既有断言依赖这个前缀。
 * 只拦确定性挂死集合；sudo/ssh/tail -f/watch 等靠超时兜底，避免误伤。
 */
export function shellCommandProblem(command: string): CommandProblem | undefined {
  const { quote, body } = scanShell(command)
  const problem = (
    reason: CommandProblemReason,
    detail: string,
    alternative: CommandAlternative,
  ): CommandProblem => ({
    code: 'UNSUPPORTED_COMMAND',
    reason,
    message: `UNSUPPORTED_COMMAND: ${detail}。${UNSUPPORTED_HINT}`,
    alternative,
  })
  const toTerminal = (
    detail: string,
    note: string,
    reason: CommandProblemReason = 'stdin-wait',
    source = command,
  ): CommandProblem =>
    problem(reason, detail, { kind: 'terminal', args: { action: 'start', command: source }, note })

  if (quote) return toTerminal('引号或括号未闭合', '引号没闭合时整行都会被当成字符串；交互终端才能补全。', 'unterminated-quote')
  const trimmed = body.trim()
  if (!trimmed) return undefined
  if (/(\|\||&&|\|)$/.test(trimmed)) {
    const head = trimmed.replace(/(\|\||&&|\|)$/, '').trim()
    return problem('trailing-operator', '命令以未完成的管道或连接符结尾', {
      kind: 'command',
      command: head,
      note: '右侧命令被截断了：补全后再执行；不确定就把整行贴进交互终端。',
    })
  }
  // `<<` 才是 heredoc；`<<<` 是 herestring，一次性执行完全可用。先抹掉引号与算术内容。
  const masked = maskQuoted(trimmed)
  if (/(?<!<)<<(?!<)/.test(masked)) {
    const lines = heredocLines(trimmed)
    if (lines && lines.length) {
      return problem('heredoc', 'heredoc 需要标准输入', {
        kind: 'command',
        command: `printf '%s\\n' ${lines.map(shellQuote).join(' ')}`,
        note: '要写文件就在后面接 `| tee <路径>`；heredoc 本身需要 stdin，一次性执行拿不到。',
      })
    }
    return toTerminal('heredoc 需要标准输入', '正文没解析出来：在交互终端里粘贴 heredoc 更稳。')
  }
  // 分词用占位符掩码：引号里的路径仍算参数，但其中的 `<<`/重定向不参与结构判定。
  const tokenText = maskQuoted(trimmed, 'x')
  // 只看管道第一段：`cat | grep foo` 的 cat 没有文件名，仍在等终端 stdin。
  const firstText = tokenText.split(/\|\||&&|[|;]/)[0]?.trim() ?? ''
  const words = firstText.split(/\s+/).filter(Boolean)
  const first = words[0]
  const args = words.slice(1)
  const redirected = firstText.includes('<')
  // read 只有带重定向/herestring 才有输入源，`read x` 会等 stdin。
  if (first === 'read' && !redirected) {
    return toTerminal('read 需要标准输入', '要读文件用 `read x < 文件`；要交互就开终端，一次性执行没有 stdin。')
  }
  if (first === 'cat') {
    // `-n` 这类是选项不是文件名；`cat -n` / `cat -` 仍在等 stdin。
    const files = args.filter(word => !word.startsWith('-'))
    if (!files.length && !redirected) {
      return toTerminal('cat 未提供文件参数，会等待标准输入', '补上文件名，例如 `cat /etc/hostname`；要读管道内容就开终端。')
    }
  }
  if (first === 'tee' && !redirected) {
    return toTerminal('tee 从标准输入读取，会等待输入', '前面接一个 `echo xxx |`，或改成 `>> 文件` 直接追加。')
  }
  if (first === 'sort') {
    const files = args.filter(word => !word.startsWith('-'))
    if (!files.length && !redirected) {
      return toTerminal('sort 未提供文件参数，会等待标准输入', '补上文件名，例如 `sort data.txt`；要排管道内容就开终端。')
    }
  }
  if (SCREEN_COMMANDS.has(first)) {
    const batch = (first === 'top' || first === 'htop') && args.some(arg => arg === '--batch' || /^-[A-Za-z]*b/.test(arg))
    const oneScreen = (first === 'less' || first === 'more') && args.some(arg => arg === '--quit-if-one-screen' || /^-[A-Za-z]*F/.test(arg))
    if (!batch && !oneScreen) {
      const rewrite = SCREEN_REWRITE[first]
      if (rewrite) {
        return problem('screen-program', `${first} 是整屏交互程序`, {
          kind: 'command',
          command: args.length ? `${rewrite} ${args.join(' ')}` : rewrite,
          note: '加这些参数后不会再占屏；需要翻阅时再开交互终端。',
        })
      }
      return toTerminal(`${first} 是整屏交互程序`, '整屏编辑器/手册页需要 TTY：开终端操作，或改成 `cat 文件` 查看内容。', 'screen-program')
    }
  }
  return undefined
}

/**
 * 超限时保留「开头摘要 + 标记 + 错误样本 + 最新尾部」，尾部通常才是报错与退出位置。
 * 错误样本单独成块，避免“中间报错、结尾正常”被尾部掩盖。
 * 小预算先给头部留 1/4，保证既有「以首行开头」的断言仍然成立。
 */
export function truncateSmart(text: string, max: number, stats?: ExecStats): string {
  if (text.length <= max) return text
  const body = text.split(TRUNCATED_MARKER).join('')
  const budget = Math.max(0, max - TRUNCATED_MARKER.length)
  const headMin = Math.min(200, Math.floor(budget / 4))
  const samples = stats?.errorSamples ?? []
  const excerpt = samples.length ? `\n[error lines]\n${samples.join('\n')}\n` : ''
  const tail = Math.min(budget - headMin - excerpt.length, Math.max(512, Math.floor(max * 0.3)))
  const head = Math.max(headMin, budget - tail - excerpt.length)
  return `${body.slice(0, head)}${TRUNCATED_MARKER}${excerpt}${tail > 0 ? body.slice(-tail) : ''}`
}

/**
 * 超限时保留「开头摘要 + 标记 + 最新尾部」，尾部通常才是报错与退出位置。
 * 小预算先给头部留 1/4，保证既有「以首行开头」的断言仍然成立。
 */
export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text
  const body = text.split(TRUNCATED_MARKER).join('')
  const budget = Math.max(0, max - TRUNCATED_MARKER.length)
  const headMin = Math.min(200, Math.floor(budget / 4))
  const tail = Math.min(budget - headMin, Math.max(512, Math.floor(max * 0.3)))
  const head = budget - tail
  return `${body.slice(0, head)}${TRUNCATED_MARKER}${tail > 0 ? body.slice(-tail) : ''}`
}

/**
 * Turns a long-lived POSIX PTY into bounded command executions without hiding
 * its output from the attached terminal. Call feed() with every raw PTY chunk.
 */
export class PtyMarker {
  private readonly write: (data: string) => void
  private active?: {
    token: string
    begin: string
    end: string
    text: string
    max: number
    truncated: boolean
    /** 本次执行累计收到的字符数，用于在窗口丢弃数据时判断「省略了多少」。 */
    seen: number
    /** 全程统计：按收到的每个 chunk 累计，不随窗口滑动丢失。 */
    stats: StatsAccumulator
    timer?: ReturnType<typeof setTimeout>
    signal?: AbortSignal
    abort: () => void
    resolve: (value: ExecOutcome) => void
    reject: (error: Error) => void
  }

  private readonly beginDisplay?: (wrapper: string, command: string, token: string) => void
  private readonly endDisplay?: () => void

  constructor(write: (data: string) => void, beginDisplay?: (wrapper: string, command: string, token: string) => void, endDisplay?: () => void) {
    this.write = write
    this.beginDisplay = beginDisplay
    this.endDisplay = endDisplay
  }

  exec(command: string, opts: { timeoutMs?: number; maxOutputChars?: number; signal?: AbortSignal } = {}): Promise<ExecOutcome> {
    if (opts.signal?.aborted) return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    if (this.active) return Promise.reject(new Error('A command is already running'))
    const id = token()
    const begin = `__DSH_BEG_${id}__`
    const end = `__DSH_END_${id}__`
    const max = opts.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
    return new Promise<ExecOutcome>((resolve, reject) => {
      const abort = () => this.settle(Object.assign(new Error('aborted'), { name: 'AbortError' }), true)
      this.active = {
        token: id, begin, end, text: '', max, truncated: false, seen: 0, resolve, reject, signal: opts.signal, abort,
        stats: { lines: 0, errorHits: 0, errorSamples: [], partial: '' },
        timer: opts.timeoutMs === 0 ? undefined : setTimeout(() => this.settle(Object.assign(new Error(`timed out after ${opts.timeoutMs ?? 120_000}ms`), { name: 'AbortError' }), true), opts.timeoutMs ?? 120_000),
      }
      opts.signal?.addEventListener('abort', abort, { once: true })
      // %s prevents a terminal echo of this line looking like a completed marker.
      const closed = closeShellCommand(command)
      const wrapper = `printf '__DSH_BEG_%s__\\n' ${id}; ${closed.body}${closed.separator}printf '__DSH_END_%s__%d__\\n' ${id} $?\r`
      this.beginDisplay?.(wrapper, command, id)
      this.write(wrapper)
    })
  }

  feed(text: string): void {
    const active = this.active
    if (!active) return
    active.seen += text.length
    this.countStats(active.stats, text)
    const combined = active.text + text
    const match = new RegExp(`${escapeRegExp(active.end)}\\d+__`).exec(combined)
    // Handle END before applying the output window. A large chunk can contain
    // both the marker and enough later output to otherwise clip the marker.
    if (match) active.text = combined.slice(0, match.index + match[0].length)
    else active.text = combined
    if (active.text.length > active.max + 512) {
      active.text = active.text.slice(-(active.max + 512))
      active.truncated = true
    }
    if (match) this.complete()
  }

  detach(reason = new Error('Terminal taken over by human')): void { this.settle(reason, false) }

  /**
   * 按收到的原始文本累计，而不是 active.text：后者是被窗口裁过的那一段，
   * 长输出的前段滑出后统计会跟着变小，模型就会看到“只跑了 500 行”。
   * 协议行（__DSH_*）不计行、不计错误。
   */
  private countStats(stats: StatsAccumulator, text: string): void {
    const lines = (stats.partial + text).split('\n')
    // 最后一段可能只是半行，留到下一个 chunk 再判，避免把一个错误行拆成两条样本。
    stats.partial = lines.pop() ?? ''
    for (const line of lines) {
      if (line.includes('__DSH_')) continue
      stats.lines++
      if (line.length > STATS_LINE_CHARS) continue
      if (!ERROR_LINE.test(line) || FALSE_POSITIVE.test(line)) continue
      stats.errorHits++
      if (stats.errorSamples.length < SAMPLE_LIMIT) stats.errorSamples.push(line.trim().slice(0, SAMPLE_CHARS))
    }
    // 无换行输出（printf、二进制）不能让 partial 无限增长。
    if (stats.partial.length > PARTIAL_LIMIT) {
      stats.lines++
      stats.partial = ''
    }
  }

  private complete(): void {
    const active = this.active
    if (!active) return
    this.active = undefined
    clearTimeout(active.timer)
    active.signal?.removeEventListener('abort', active.abort)
    // A truncated window may have dropped the begin marker; keep the whole tail then.
    const beginAt = active.text.indexOf(active.begin)
    const afterBegin = beginAt < 0 ? active.text : active.text.slice(beginAt + active.begin.length)
    const raw = afterBegin.slice(0, Math.max(0, afterBegin.indexOf(active.end)))
    const code = active.text.match(new RegExp(`${escapeRegExp(active.end)}(\\d+)__`))?.[1]
    const clean = stripTerminalControls(raw).trim()
    const clipped = active.truncated || clean.length > active.max
    // 末行没有换行时也要算一行，否则「单行输出」会被统计成 0 行。
    const stats: ExecStats = {
      lines: active.stats.lines + (active.stats.partial.trim() ? 1 : 0),
      errorHits: active.stats.errorHits,
      errorSamples: active.stats.errorSamples,
    }
    // 尾部通常才是报错与退出位置；错误样本单独成块，防止「中间报错、结尾正常」被尾部掩盖。
    const output = clipped
      ? clean.length > active.max ? truncateSmart(clean, active.max, stats) : `${clean}${TRUNCATED_MARKER}`
      : clean
    // 省略量：完整文本还在时精确；窗口已丢数据时给累计下界（含标记与转义，只作方向判断）。
    const omitted = clean.length > active.max
      ? Math.max(0, clean.length - output.length)
      : active.truncated ? Math.max(0, active.seen - output.length) : undefined
    active.resolve({
      output,
      exitCode: code === undefined ? null : Number(code),
      truncated: active.truncated || output.endsWith(TRUNCATED_MARKER),
      ...(omitted !== undefined ? { omittedChars: omitted } : {}),
      // 短输出不给摘要：`echo a; echo b` 这种带统计只会变成噪声。
      ...(stats.lines >= STATS_SUMMARY_MIN_LINES || stats.errorHits > 0 ? { stats } : {}),
    })
  }

  private settle(error: Error, interrupt: boolean): void {
    const active = this.active
    if (!active) return
    this.active = undefined
    clearTimeout(active.timer)
    active.signal?.removeEventListener('abort', active.abort)
    if (interrupt) { try { this.write('\u0003') } catch { /* transport already closed */ } }
    this.endDisplay?.()
    active.reject(error)
  }
}
