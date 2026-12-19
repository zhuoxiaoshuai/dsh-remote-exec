/** 终端输出导出：只读 xterm 当前回滚缓冲，不读取宿主日志文件。 */
import { downloadTextFile } from './download-text.ts'

export { downloadTextFile }

export interface BufferLineLike {
  translateToString(trimRight?: boolean): string
}

export interface BufferLike {
  readonly length: number
  getLine(index: number): BufferLineLike | undefined
}

/** 把回滚缓冲按行拼成文本，并裁掉尾部空行；空缓冲返回空字符串。 */
export function serializeTerminalBuffer(buffer: BufferLike | undefined): string {
  if (!buffer) return ''
  const lines: string[] = []
  for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index)?.translateToString(true) ?? '')
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  return lines.join('\n')
}

export function terminalExportFileName(name: string, now = new Date()): string {
  const safe = name.trim().replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'terminal'
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `terminal-${safe}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.txt`
}