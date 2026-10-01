import { TRUNCATED_MARKER, type ExecOutcome } from './adapter.ts'

export function stripTerminalControls(raw: string): string {
  return raw
    .replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '')
    .replace(/\u0007/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const token = () => Math.random().toString(36).slice(2, 12)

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
    const max = opts.maxOutputChars ?? 40_000
    return new Promise<ExecOutcome>((resolve, reject) => {
      const abort = () => this.settle(Object.assign(new Error('aborted'), { name: 'AbortError' }), true)
      this.active = {
        token: id, begin, end, text: '', max, truncated: false, resolve, reject, signal: opts.signal, abort,
        timer: opts.timeoutMs === 0 ? undefined : setTimeout(() => this.settle(Object.assign(new Error(`timed out after ${opts.timeoutMs ?? 120_000}ms`), { name: 'AbortError' }), true), opts.timeoutMs ?? 120_000),
      }
      opts.signal?.addEventListener('abort', abort, { once: true })
      // %s prevents a terminal echo of this line looking like a completed marker.
      const wrapper = `printf '__DSH_BEG_%s__\\n' ${id}; ${command} ; printf '__DSH_END_%s__%d__\\n' ${id} $?\r`
      this.beginDisplay?.(wrapper, command, id)
      this.write(wrapper)
    })
  }

  feed(text: string): void {
    const active = this.active
    if (!active) return
    active.text += text
    if (active.text.length > active.max + 512) {
      active.text = active.text.slice(-(active.max + 512))
      active.truncated = true
    }
    if (new RegExp(`${escapeRegExp(active.end)}\\d+__`).test(active.text)) this.complete()
  }

  detach(reason = new Error('Terminal taken over by human')): void { this.settle(reason, false) }

  private complete(): void {
    const active = this.active
    if (!active) return
    this.active = undefined
    clearTimeout(active.timer)
    active.signal?.removeEventListener('abort', active.abort)
    const afterBegin = active.text.slice(Math.max(0, active.text.indexOf(active.begin) + active.begin.length))
    const raw = afterBegin.slice(0, Math.max(0, afterBegin.indexOf(active.end)))
    const code = active.text.match(new RegExp(`${escapeRegExp(active.end)}(\\d+)__`))?.[1]
    const clean = stripTerminalControls(raw).trim()
    const output = active.truncated || clean.length > active.max
      ? `${clean.slice(0, Math.max(0, active.max - TRUNCATED_MARKER.length))}${TRUNCATED_MARKER}`
      : clean
    active.resolve({ output, exitCode: code === undefined ? null : Number(code), truncated: active.truncated || output.endsWith(TRUNCATED_MARKER) })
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
