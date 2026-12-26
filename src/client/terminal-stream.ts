import { createBackoff } from './reconnect.ts'
import { openPluginSocket } from './socket-url.ts'

/**
 * 一个渲染视口对一条流的订阅接口。xterm 实例是实现方：底层只有一条
 * WebSocket 和一份 transcript，多个视口（下方主面板 / 右侧 sidebar）
 * 各自挂一个渲染器，内容保持字节级一致。
 */
export interface StreamViewer {
  /** 重置渲染器并回放 transcript（首次挂上、流重连后都会调用）。 */
  replay(transcript: string): void
  write(data: string): void
  /** 会话状态变化（connecting/online/offline/error），仅用于状态展示。 */
  status(status: string, error?: string): void
  /** Renderer-local failure; the transport and sibling viewers remain alive. */
  error?(message: string): void
  /** 视口当前可见（隐藏/收起的视口不能推动 PTY 尺寸）。 */
  visible?(): boolean
  /** 视口当前尺寸，用于权威视口断开后把尺寸移交给剩余视口。 */
  size?(): { cols: number; rows: number } | undefined
}

/** 本地回放缓冲上限：晚加入的视口最多回放这么多字符。 */
const TRANSCRIPT_CAP = 256 * 1024

const STATUS_LINE_OFFLINE = '\r\n[remote-exec] Remote session disconnected\r\n'

/** 快照请求迟迟没有 attached 时先重试，仍无响应才换一条连接。 */
export const STREAM_SNAPSHOT_TIMEOUT_MS = 3000
export const STREAM_SNAPSHOT_RETRIES = 2
export const STREAM_ATTACHMENT_TIMEOUT_MS = 5000
export const STREAM_PENDING_INPUT_BYTES = 64 * 1024
/** 池内键的唯一构造入口，避免 retain 的前缀与 stream 的真实键漂移。 */
export function terminalStreamKey(conversationId: string | undefined, serviceId: string): string {
  return `${conversationId ?? ''}\u0000${serviceId}`
}

/**
 * 一条终端数据流 = 一条 WebSocket + 一份 transcript，与任何视口解耦：
 * 视口全部隐藏时流仍在收数据，重新挂上的视口立即回放续显。
 */
export class TerminalStream {
  private socket?: WebSocket
  private backoff = createBackoff(() => this.connect())
  private stopped = false
  /** 隐藏/非当前终端不保持连接：suspend 关掉 socket 与重连，resume 重新 attach 取服务端快照。 */
  private suspended = false
  /** transcript 分块存储：均摊 O(1) 追加，超限从头部丢弃。 */
  private chunks: string[] = []
  private chunkLen = 0
  /** 是否已收到过 attached 帧（决定晚到视口是否立即回放）。 */
  private attachedOnce = false
  private viewers = new Set<StreamViewer>()
  /** 活跃顺序：最近聚焦/点击的视口在前；权威视口断开后按此顺序回退。 */
  private activity: StreamViewer[] = []
  /** resize 权威：活跃顺序里第一个仍挂载的视口，其余视口只做本地渲染。 */
  private get preferred(): StreamViewer | undefined {
    return this.activity.find(viewer => this.viewers.has(viewer))
  }
  private sent?: { cols: number; rows: number }
  private desired?: { cols: number; rows: number }
  private streamV2 = false
  private generation?: number
  private cursor = 0
  private syncing = false
  /** 只有当前 socket 完成 attached 后才允许把输入发给 PTY。 */
  private attachmentReady = false
  private pendingInput: string[] = []
  private pendingInputBytes = 0
  private attachmentTimer?: ReturnType<typeof setTimeout>
  private snapshotTimer?: ReturnType<typeof setTimeout>
  private snapshotAttempts = 0
  private readonly url: string
  private readonly serviceId: string
  private readonly inputEncoder = new TextEncoder()
  constructor(url: string, serviceId: string) {
    this.url = url
    this.serviceId = serviceId
    this.connect()
  }

  private get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN
  }

  private connect(): void {
    if (this.stopped || this.suspended) return
    // 与官方通道同一条路：宿主给了 createWebSocket 就用它，握手才带得上凭据。
    const socket = openPluginSocket(this.url)
    this.socket = socket
    this.generation = undefined
    this.streamV2 = false
    this.attachmentReady = false
    this.clearSnapshotTimer()
    this.clearAttachmentTimer()
    this.snapshotAttempts = 0
    socket.onopen = () => {
      if (this.socket !== socket || this.stopped) return
      this.sent = undefined
      this.syncing = false
      try { socket.send(JSON.stringify({ type: 'open', serviceId: this.serviceId, streamVersion: 2 })) }
      catch { socket.close(); return }
      this.attachmentTimer = setTimeout(() => {
        this.attachmentTimer = undefined
        if (this.socket !== socket || this.attachmentReady || this.stopped) return
        this.eachViewer(viewer => viewer.error?.('终端回放连接超时，正在重新连接'))
        socket.close()
      }, STREAM_ATTACHMENT_TIMEOUT_MS)
    }
    socket.onmessage = event => {
      if (this.stopped || this.socket !== socket) return
      let message: any
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (!message || typeof message !== 'object' || Array.isArray(message)) return
      if (message.type === 'attached') {
        if (typeof message.transcript !== 'string') { this.protocolError('终端回放数据格式无效'); return }
        const v2 = message.streamVersion === 2
        if (v2 && (!Number.isSafeInteger(message.generation) || message.generation < 0 || !Number.isSafeInteger(message.cursor) || message.cursor < 0)) { this.requestSnapshot('终端回放游标无效'); return }
        if (v2 && this.generation !== undefined && message.generation < this.generation) return
        this.streamV2 = v2
        this.generation = v2 ? message.generation : undefined
        this.cursor = v2 ? message.cursor : 0
        this.syncing = false
        this.attachmentReady = true
        this.backoff.reset()
        this.clearAttachmentTimer()
        this.clearSnapshotTimer()
        this.snapshotAttempts = 0
        this.sent = undefined
        // 服务端回放为准，整体替换本地 transcript。
        this.chunks = []
        this.chunkLen = 0
        this.append(message.truncated ? '\r\n[remote-exec] Earlier output was truncated; showing the retained tail\r\n' + message.transcript : message.transcript)
        this.attachedOnce = true
        const text = this.transcript()
        this.eachViewer(viewer => viewer.replay(text))
        if (this.desired) this.sendResize(this.desired.cols, this.desired.rows)
        this.flushPendingInput()
      } else if (message.type === 'output') {
        if (typeof message.data !== 'string') { this.protocolError('终端输出数据格式无效'); return }
        if (this.streamV2) {
          if (this.syncing) return
          if (Number.isSafeInteger(message.generation) && message.generation < this.generation!) return
          if (message.generation === this.generation && Number.isSafeInteger(message.cursor) && message.cursor <= this.cursor) return
          if (message.generation !== this.generation || !Number.isSafeInteger(message.cursor) || message.cursor !== this.cursor + message.data.length) {
            this.requestSnapshot('终端输出出现缺口，正在恢复回放'); return
          }
          this.cursor = message.cursor
        }
        this.append(message.data)
        this.eachViewer(viewer => viewer.write(message.data))
      } else if (message.type === 'status' && typeof message.status === 'string') {
        if (!['offline', 'connecting', 'online', 'error'].includes(message.status) || (message.error !== undefined && typeof message.error !== 'string')) {
          this.protocolError('终端状态数据格式无效'); return
        }
        // 断开/错误行也进 transcript，保证后挂视口能看到完整结尾。
        if (message.status === 'offline') this.emitWithTranscript(STATUS_LINE_OFFLINE, viewer => viewer.status(message.status))
        else if (message.status === 'error' && message.error) this.emitWithTranscript(`\r\n[remote-exec] ${message.error}\r\n`, viewer => viewer.status(message.status, message.error))
        else this.eachViewer(viewer => viewer.status(message.status, message.error))
      } else if (message.type === 'error') {
        if (message.message !== undefined && typeof message.message !== 'string') { this.protocolError('终端错误数据格式无效'); return }
        const error = message.message ?? 'error'
        const line = `\r\n[remote-exec] ${error}\r\n`
        this.append(line)
        this.eachViewer(viewer => {
          viewer.write(line)
          viewer.status('error', error)
        })
      }
    }
    socket.onclose = () => {
      if (!this.stopped && this.socket === socket) {
        this.attachmentReady = false
        this.discardPendingInput('终端连接已断开，未发送的输入已丢弃；请重连后重新输入')
        this.clearSnapshotTimer()
        this.clearAttachmentTimer()
        this.eachViewer(viewer => viewer.error?.('终端显示连接已断开，正在恢复回放'))
        this.backoff.schedule()
      }
    }
    socket.onerror = () => socket?.close()
  }
  /** 本地渲染积压超限时由视口发起：请服务端重发当前屏幕快照并整体回放。 */
  resync(message = '终端输出积压，正在恢复回放'): void {
    this.requestSnapshot(message)
  }

  /** 隐藏/切走时断开连接并释放本地缓冲；xterm 实例仍由视口保活。 */
  suspend(): void {
    if (this.stopped || this.suspended) return
    this.suspended = true
    this.backoff.cancel()
    this.clearSnapshotTimer()
    this.clearAttachmentTimer()
    this.attachmentReady = false
    this.syncing = false
    this.pendingInput = []
    this.pendingInputBytes = 0
    const socket = this.socket
    this.socket = undefined
    if (socket) {
      socket.onopen = null; socket.onmessage = null; socket.onclose = null; socket.onerror = null
      try { socket.close() } catch { /* already gone */ }
    }
    this.attachedOnce = false
    this.chunks = []
    this.chunkLen = 0
    this.sent = undefined
    this.desired = undefined
    this.generation = undefined
    this.cursor = 0
    this.streamV2 = false
  }

  /** 重新可见时建立新连接：宿主 attached 帧会回放最新 16k 快照。 */
  resume(): void {
    if (this.stopped || !this.suspended) return
    this.suspended = false
    this.backoff.cancel()
    this.backoff.reset()
    this.connect()
  }

  private requestSnapshot(message: string): void {
    if (this.syncing || !this.isOpen || this.suspended) return
    this.syncing = true
    this.snapshotAttempts = 0
    this.eachViewer(viewer => viewer.error?.(message))
    this.sendSnapshot()
  }

  private sendSnapshot(): void {
    this.clearSnapshotTimer()
    try { this.socket?.send(JSON.stringify({ type: 'stream-sync' })) }
    catch { this.socket?.close(); return }
    const socket = this.socket
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = undefined
      if (this.stopped || this.socket !== socket || !this.syncing) return
      if (this.snapshotAttempts < STREAM_SNAPSHOT_RETRIES) {
        this.snapshotAttempts++
        this.eachViewer(viewer => viewer.error?.('终端快照响应超时，正在重试'))
        this.sendSnapshot()
      } else {
        this.eachViewer(viewer => viewer.error?.('终端快照多次超时，正在重新连接'))
        socket?.close()
      }
    }, STREAM_SNAPSHOT_TIMEOUT_MS)
  }

  private clearSnapshotTimer(): void {
    clearTimeout(this.snapshotTimer)
    this.snapshotTimer = undefined
  }

  private clearAttachmentTimer(): void {
    clearTimeout(this.attachmentTimer)
    this.attachmentTimer = undefined
  }

  private discardPendingInput(message: string): void {
    if (!this.pendingInput.length) return
    this.pendingInput = []
    this.pendingInputBytes = 0
    this.eachViewer(viewer => viewer.error?.(message))
  }

  private flushPendingInput(): void {
    while (this.pendingInput.length && this.attachmentReady && this.isOpen && !this.syncing) {
      const data = this.pendingInput[0]
      try {
        this.socket!.send(JSON.stringify({ type: 'input', data, ...(this.streamV2 ? { generation: this.generation } : {}) }))
      } catch { this.socket?.close(); return }
      this.pendingInput.shift()
      this.pendingInputBytes -= this.inputEncoder.encode(data).byteLength
    }
  }

  /** 追加一行提示到 transcript 并分发给所有视口。 */
  private emitWithTranscript(line: string, notify: (viewer: StreamViewer) => void): void {
    this.append(line)
    this.eachViewer(viewer => {
      viewer.write(line)
      notify(viewer)
    })
  }

  private eachViewer(deliver: (viewer: StreamViewer) => void): void {
    for (const viewer of [...this.viewers]) {
      try { deliver(viewer) }
      catch (error) {
        const message = error instanceof Error ? error.message : '终端渲染失败'
        console.error('[remote-exec] terminal viewer failed', error)
        try { viewer.error?.(message) } catch { /* keep sibling viewers alive */ }
      }
    }
  }

  private protocolError(message: string): void {
    console.error(`[remote-exec] ${message}`)
    this.eachViewer(viewer => viewer.error?.(message))
    this.socket?.close()
  }

  private append(data: string): void {
    if (!data) return
    this.chunks.push(data)
    this.chunkLen += data.length
    // 超限 1.25 倍才整理，均摊拷贝成本。
    if (this.chunkLen > TRANSCRIPT_CAP + TRANSCRIPT_CAP / 4) {
      const merged = this.chunks.join('')
      this.chunks = [merged.slice(merged.length - TRANSCRIPT_CAP)]
      this.chunkLen = this.chunks[0].length
    }
  }

  transcript(): string {
    return this.chunks.join('')
  }

  /** 注册一个渲染视口；首个视口自动成为 resize 权威。 */
  attach(viewer: StreamViewer): void {
    this.viewers.add(viewer)
    if (!this.activity.includes(viewer)) this.activity.push(viewer)
    if (this.attachedOnce) this.eachViewer(row => { if (row === viewer) row.replay(this.transcript()) })
  }

  detach(viewer: StreamViewer): void {
    const wasPreferred = this.preferred === viewer
    this.viewers.delete(viewer)
    this.activity = this.activity.filter(row => row !== viewer)
    if (!wasPreferred) return
    // 权威视口断开：回退到剩余最近活跃且可见的视口，并把它的尺寸重新上报。
    const fallback = this.activity.find(row => this.viewers.has(row) && row.visible?.() !== false) ?? this.preferred
    if (!fallback || fallback.visible?.() === false) return
    const size = fallback.size?.()
    if (size) this.sendResize(size.cols, size.rows, true)
  }

  /**
   * 声明该视口为 resize 权威（视口获得焦点/首次输入时调用）。
   * force=true 表示这是真实焦点/点击：即使尺寸没变也强制定向重发一次。
   * 非权威视口的 focus 只更新本地活跃顺序，不会覆盖活跃视图；隐藏视口直接忽略。
   */
  focus(viewer: StreamViewer, cols?: number, rows?: number, force = false): void {
    if (this.stopped || !this.viewers.has(viewer)) return
    // 隐藏/收起的视口不能抢占权威：它的尺寸不代表当前可见布局。
    if (viewer.visible?.() === false) return
    const wasPreferred = this.preferred === viewer
    this.promote(viewer)
    if (typeof cols === 'number' && typeof rows === 'number') this.sendResize(cols, rows, force || !wasPreferred)
  }

  /**
   * 窗口重新聚焦/切回终端时由当前权威视口重发尺寸：不改变活跃顺序、不抢占权威。
   * 尺寸没变也重发一次，让服务端对齐当前活跃文档；非权威或隐藏视口直接忽略。
   */
  reassert(viewer: StreamViewer, cols: number, rows: number): void {
    if (this.stopped || !this.viewers.has(viewer) || this.preferred !== viewer) return
    if (viewer.visible?.() === false) return
    this.sendResize(cols, rows, true)
  }

  private promote(viewer: StreamViewer): void {
    const index = this.activity.indexOf(viewer)
    if (index > 0) this.activity.splice(index, 1)
    if (index !== 0) this.activity.unshift(viewer)
  }

  /** 仅 resize 权威且可见的视口可以推动 PTY 尺寸，避免多视口互搏。 */
  requestResize(viewer: StreamViewer, cols: number, rows: number): void {
    if (this.stopped || this.preferred !== viewer || viewer.visible?.() === false) return
    this.sendResize(cols, rows)
  }

  /** 只有当前文档持有焦点时才推送尺寸：后台窗口/iframe 不能覆盖活跃视图。 */
  private get canDrive(): boolean {
    return typeof document === 'undefined' || typeof document.hasFocus !== 'function' || document.hasFocus()
  }

  private sendResize(cols: number, rows: number, force = false): void {
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return
    cols = Math.floor(cols); rows = Math.floor(rows)
    // desired 始终跟随权威视口：重连/attached 时补发，但不代表现在就能发。
    this.desired = { cols, rows }
    if (!force && this.sent?.cols === cols && this.sent?.rows === rows) return
    if (!this.canDrive) return
    if (this.isOpen && !this.syncing) {
      this.sent = { cols, rows }
      try { this.socket!.send(JSON.stringify({ type: 'resize', cols, rows, ...(this.streamV2 ? { generation: this.generation } : {}) })) }
      catch { this.socket?.close() }
    }
  }

  input(data: string): void {
    if (!data || this.stopped || this.suspended) return
    // 仅首次 open → attached 握手允许缓冲；断线后的新 shell generation 绝不接收旧输入。
    if (!this.attachmentReady) {
      if (this.attachedOnce || !this.socket || this.socket.readyState === WebSocket.CLOSING || this.socket.readyState === WebSocket.CLOSED) {
        this.eachViewer(viewer => viewer.error?.('终端尚未连接，输入已丢弃；请连接恢复后重试'))
        return
      }
      const bytes = this.inputEncoder.encode(data).byteLength
      if (bytes > STREAM_PENDING_INPUT_BYTES || this.pendingInputBytes + bytes > STREAM_PENDING_INPUT_BYTES) {
        this.eachViewer(viewer => viewer.error?.('终端尚未连接，待发送输入过多已丢弃；请连接恢复后重试。'))
        return
      }
      this.pendingInput.push(data)
      this.pendingInputBytes += bytes
      return
    }
    // cursor gap 期间输入不能排进新快照：那可能把字符发给错误的 shell generation。
    if (!this.isOpen || this.syncing) return
    try { this.socket!.send(JSON.stringify({ type: 'input', data, ...(this.streamV2 ? { generation: this.generation } : {}) })) }
    catch { this.socket?.close() }
  }

  /** 手动重连（页面上的"重新连接"按钮），立即建新连接。 */
  reconnect(): void {
    if (this.stopped || this.suspended) return
    this.backoff.cancel()
    this.attachmentReady = false
    this.discardPendingInput('终端连接已重置，未发送的输入已丢弃；请重连后重新输入')
    this.clearSnapshotTimer()
    this.clearAttachmentTimer()
    const socket = this.socket
    this.socket = undefined
    if (socket) { socket.onclose = null; socket.onerror = null; try { socket.close() } catch { /* already gone */ } }
    this.connect()
  }

  dispose(): void {
    this.stopped = true
    this.backoff.cancel()
    this.attachmentReady = false
    this.clearSnapshotTimer()
    this.clearAttachmentTimer()
    const socket = this.socket
    this.socket = undefined
    if (socket) { socket.onclose = null; socket.onerror = null; try { socket.close() } catch { /* already gone */ } }
    this.viewers.clear()
    this.activity = []
    this.pendingInput = []
    this.pendingInputBytes = 0
    this.chunks = []
    this.chunkLen = 0
    this.sent = undefined
    this.desired = undefined
  }
}

/**
 * 按 (conversationId, serviceId) 复用的流池：同一个终端无论开几个视口
 * 都只有一条底层连接。由插件激活时创建，随插件卸载整体释放。
 */
export class TerminalStreamPool {
  private streams = new Map<string, TerminalStream>()
  private readonly makeUrl: (conversationId: string) => string
  constructor(makeUrl: (conversationId: string) => string) {
    this.makeUrl = makeUrl
  }

  stream(conversationId: string | undefined, serviceId: string): TerminalStream {
    const key = terminalStreamKey(conversationId, serviceId)
    let stream = this.streams.get(key)
    if (!stream) {
      stream = new TerminalStream(this.makeUrl(conversationId ?? ''), serviceId)
      this.streams.set(key, stream)
    }
    return stream
  }

  /** roster 同步：关闭已从终端列表消失的流。 */
  retain(conversationId: string | undefined, serviceIds: readonly string[]): void {
    const prefix = terminalStreamKey(conversationId, '')
    const alive = new Set(serviceIds.map(id => terminalStreamKey(conversationId, id)))
    for (const [key, stream] of [...this.streams]) {
      if (key.startsWith(prefix) && !alive.has(key)) {
        stream.dispose()
        this.streams.delete(key)
      }
    }
  }

  /** 仅保留给定服务的活动连接；隐藏的终端/工作台其他视图断开终端流，重新可见时再回放。 */
  suspendInactive(conversationId: string | undefined, activeServiceIds: readonly string[]): void {
    const prefix = terminalStreamKey(conversationId, '')
    const active = new Set(activeServiceIds.map(id => terminalStreamKey(conversationId, id)))
    for (const [key, stream] of this.streams) {
      if (!key.startsWith(prefix)) continue
      if (active.has(key)) stream.resume()
      else stream.suspend()
    }
  }

  disposeAll(): void {
    for (const stream of this.streams.values()) stream.dispose()
    this.streams.clear()
  }
}
