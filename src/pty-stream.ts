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
export function attachPtyStream(stream: PtyByteStream, options: { log?: boolean } = {}): RemoteExecSession {
  let closing = false
  let warned = false
  let lifecycle: ((event: SessionLifecycleEvent) => void) | undefined
  const warn = (label: string, error: unknown): void => {
    if (warned) return
    warned = true
    console.warn(`[remote-exec] ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const close = () => {
    closing = true
    try { stream.close() } catch (error) { warn('关闭终端流失败', error) }
  }
  let outputHandler: ((chunk: { stream: 'stdout' | 'stderr'; text: string }) => void) | undefined
  let pending: Array<{ stream: 'stdout' | 'stderr'; text: string }> = []
  const display = new TerminalDisplay()
  const log = options.log !== false && streamLogging ? new OutputLog() : undefined
  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
  // Listener failures must stay inside this connection: an exception thrown out
  // of socket/channel 'data' would become a process-wide uncaughtException.
  const publish = (frame: { stream: 'stdout' | 'stderr'; text: string }) => {
    if (!frame.text) return
    if (outputHandler) {
      try { outputHandler(frame) } catch (error) { warn('终端输出处理失败', error) }
    } else if (pending.length < 512) pending.push(frame)
  }
  const marker = new PtyMarker(data => {
    try { stream.write(data) } catch (error) { warn('终端控制序列写入失败', error) }
  }, (wrapper, command, token) => display.begin(wrapper, command, token),
    () => {
      try { return publish({ stream: 'stdout', text: display.finish() }) }
      catch (error) { warn('终端输出刷新失败', error) }
    })
  const emit = (name: 'stdout' | 'stderr', data: Buffer | string) => {
    try {
      const text = typeof data === 'string' ? data : decoders[name].write(data)
      if (!text) return
      marker.feed(text)
      const visible = display.write(text)
      // 人看到什么就落什么：已是去协议行、已上色的文本。
      if (visible) {
        try { log?.write(visible) } catch (error) { warn('终端日志写入失败', error) }
      }
      publish({ stream: name, text: visible })
    } catch (error) {
      warn('终端输出解析失败', error)
    }
  }
  stream.onStdout(data => emit('stdout', data))
  stream.onStderr?.(data => emit('stderr', data))
  const lost = (event: SessionLifecycleEvent) => {
    if (closing) return
    const error = event.error ?? new Error('CONNECTION_LOST: terminal closed')
    emit('stdout', decoders.stdout.end())
    emit('stderr', decoders.stderr.end())
    try { marker.detach(error) } catch (failure) { warn('终端标记清理失败', failure) }
    close()
    try { lifecycle?.({ type: event.type, error }) } catch (failure) { warn('终端断线回调失败', failure) }
  }
  stream.onEnd(lost)
  return {
    setOutputHandler(handler) {
      outputHandler = handler
      for (const item of pending) {
        try { handler(item) } catch (error) { warn('终端输出处理失败', error) }
      }
      pending = []
    },
    setLifecycleHandler(handler) { lifecycle = handler },
    exec: (command, opts) => marker.exec(command, opts),
    detachExec: reason => marker.detach(reason),
    input: data => stream.write(data),
    resize: (cols, rows) => stream.resize(cols, rows),
    async close() {
      try { marker.detach(abortError()) } catch (error) { warn('终端标记清理失败', error) }
      try { log?.close() } catch (error) { warn('终端日志关闭失败', error) }
      close()
    },
  }
}
