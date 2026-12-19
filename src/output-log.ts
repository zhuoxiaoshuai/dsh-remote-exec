/**
 * 人侧完整输出日志：终端看到什么就落什么，不走模型预算。
 *
 * 与 context-budget 的分工：那边管「进模型上下文的量」，这里管「人回看的事实」。
 * 落盘失败只停记这一份，绝不影响命令本身。
 */
import { createWriteStream, mkdirSync, renameSync, rmSync, type WriteStream } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { remoteExecDir } from './dsh-home.ts'

/** 单文件上限；超过轮转一次，最多保留 LOG_KEEP 份历史。 */
export const LOG_MAX_BYTES = 32 * 1024 * 1024
/** 历史份数：当前 + .1 + .2。 */
export const LOG_KEEP = 3
/** 只看开头这么多字符判断是否二进制，避免每个 chunk 全量扫描。 */
const BINARY_PROBE_CHARS = 8_192
/** 不可打印字符比例超过它就停止记录该路终端。 */
const BINARY_RATIO_LIMIT = 0.3

/** 时间戳 + 随机后缀：同一秒内开两个终端也不会互相覆盖。 */
function logName(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${stamp}-${randomBytes(2).toString('hex')}`
}

/**
 * 一路终端的完整日志。只追加、只轮转，不做任何截断。
 *
 * 写入失败（磁盘满、权限、文件被占用）静默停记：远端命令的成败不能被本地日志影响。
 */
export class OutputLog {
  private stream?: WriteStream
  private bytes = 0
  private stopped = false
  private backpressured = false
  private probed = 0
  private bad = 0

  constructor(private readonly name: string = logName()) {}

  get path(): string {
    return join(remoteExecDir('logs'), `${this.name}.log`)
  }

  /** 返回 false 表示这一段被二进制判定丢弃或已停止。 */
  write(text: string): boolean {
    if (this.stopped || !text) return false
    if (!this.binaryGuard(text)) return false
    const stream = this.open()
    if (!stream) return false
    // Disk write lag must never grow the process heap without bound: drop
    // flood chunks while the stream is backpressured and resume on drain.
    if (this.backpressured) return true
    this.bytes += Buffer.byteLength(text)
    try {
      if (!stream.write(text)) {
        this.backpressured = true
        stream.once('drain', () => { this.backpressured = false })
      }
    } catch {
      this.stopped = true
      this.stream = undefined
      return false
    }
    if (this.bytes >= LOG_MAX_BYTES) this.rotate()
    return true
  }

  close(): void {
    this.backpressured = false
    try { this.stream?.end() } catch { /* already gone */ }
    this.stream = undefined
  }

  private open(): WriteStream | undefined {
    if (this.stream) return this.stream
    try {
      mkdirSync(remoteExecDir('logs'), { recursive: true })
      this.stream = createWriteStream(this.path, { flags: 'a' })
      this.stream.on('error', () => { this.stopped = true; this.stream = undefined })
      return this.stream
    } catch {
      this.stopped = true
      return undefined
    }
  }

  /**
   * 二进制保护只看开头一段：`cat` 一个 jar 包时把日志写成乱码毫无意义。
   * 判定为二进制后整路停止，不再尝试。
   */
  private binaryGuard(text: string): boolean {
    if (this.probed >= BINARY_PROBE_CHARS) return true
    for (let index = 0; index < text.length && this.probed < BINARY_PROBE_CHARS; index++, this.probed++) {
      const code = text.charCodeAt(index)
      // 允许 \t \n \r，其余 C0 控制字符与 NUL 计入不可打印。
      if (code === 0 || code === 8 || code < 9 || (code > 13 && code < 32)) this.bad++
    }
    if (this.probed >= BINARY_PROBE_CHARS && this.bad / this.probed > BINARY_RATIO_LIMIT) {
      this.stopped = true
      this.stream?.end('\n[remote-exec] 输出疑似二进制，其后内容不再记录\n')
      this.stream = undefined
      return false
    }
    return true
  }

  /** 当前文件转成 .1，旧的依次后移，超出 LOG_KEEP 的丢掉。 */
  private rotate(): void {
    this.backpressured = false
    try { this.stream?.end() } catch { /* already gone */ }
    this.stream = undefined
    this.bytes = 0
    try {
      rmSync(`${this.path}.${LOG_KEEP}`, { force: true })
      for (let index = LOG_KEEP - 1; index >= 1; index--) renameSync(`${this.path}.${index}`, `${this.path}.${index + 1}`)
      renameSync(this.path, `${this.path}.1`)
    } catch {
      // 轮转失败只影响历史份；继续写当前文件，下次再试。
    }
  }
}
