import { StringDecoder } from 'node:string_decoder'
import { abortError, type RemoteExecSession, type SessionLifecycleEvent } from './adapter.ts'
import { OutputLog } from './output-log.ts'
import { PtyMarker } from './pty-marker.ts'
import { TerminalDisplay } from './terminal-display.ts'

/**
 * 人侧完整日志的部署开关，由 apply() 按 config 设置一次。
 * 关掉只影响「人回看的日志」，模型拿到的边界输出与统计不受影响。
 */
let streamLogging = true

export function setStreamLogging(enabled: boolean): void {
  streamLogging = enabled
}

/** A raw PTY byte stream. SSH channels and Docker hijack sockets both fit. */
export interface PtyByteStream {
  write(data: string): void
  onStdout(listener: (data: Buffer) => void): void
  onStderr?(listener: (data: Buffer) => void): void
  onEnd(listener: (event: SessionLifecycleEvent) => void): void
  resize(cols: number, rows: number): void
  close(): void
}

/** Marker, display and resize shared by every long-lived POSIX PTY. */
export function attachPtyStream(stream: PtyByteStream): RemoteExecSession {
  let closing = false
  let lifecycle: ((event: SessionLifecycleEvent) => void) | undefined
  const close = () => { closing = true; stream.close() }
  let outputHandler: ((chunk: { stream: 'stdout' | 'stderr'; text: string }) => void) | undefined
  let pending: Array<{ stream: 'stdout' | 'stderr'; text: string }> = []
  const display = new TerminalDisplay()
  const log = streamLogging ? new OutputLog() : undefined
  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
  const publish = (frame: { stream: 'stdout' | 'stderr'; text: string }) => {
    if (!frame.text) return
    if (outputHandler) outputHandler(frame)
    else if (pending.length < 512) pending.push(frame)
  }
  const marker = new PtyMarker(data => stream.write(data), (wrapper, command, token) => display.begin(wrapper, command, token),
    () => publish({ stream: 'stdout', text: display.finish() }))
  const emit = (name: 'stdout' | 'stderr', data: Buffer | string) => {
    const text = typeof data === 'string' ? data : decoders[name].write(data)
    if (!text) return
    marker.feed(text)
    const visible = display.write(text)
    // 人看到什么就落什么：已是去协议行、已上色的文本。
    if (visible) log?.write(visible)
    publish({ stream: name, text: visible })
  }
  stream.onStdout(data => emit('stdout', data))
  stream.onStderr?.(data => emit('stderr', data))
  const lost = (event: SessionLifecycleEvent) => {
    if (closing) return
    const error = event.error ?? new Error('CONNECTION_LOST: terminal closed')
    emit('stdout', decoders.stdout.end())
    emit('stderr', decoders.stderr.end())
    marker.detach(error)
    close()
    lifecycle?.({ type: event.type, error })
  }
  stream.onEnd(lost)
  return {
    setOutputHandler(handler) { outputHandler = handler; for (const item of pending) handler(item); pending = [] },
    setLifecycleHandler(handler) { lifecycle = handler },
    exec: (command, opts) => marker.exec(command, opts),
    detachExec: reason => marker.detach(reason),
    input: data => stream.write(data),
    resize: (cols, rows) => stream.resize(cols, rows),
    async close() { marker.detach(abortError()); log?.close(); close() },
  }
}
