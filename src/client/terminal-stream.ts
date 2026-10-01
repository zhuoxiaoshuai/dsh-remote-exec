import { createBackoff } from './reconnect.ts'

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
}

/** 本地回放缓冲上限：晚加入的视口最多回放这么多字符。 */
const TRANSCRIPT_CAP = 256 * 1024

const STATUS_LINE_OFFLINE = '\r\n[remote-exec] Remote session disconnected\r\n'

/**
 * 一条终端数据流 = 一条 WebSocket + 一份 transcript，与任何视口解耦：
 * 视口全部隐藏时流仍在收数据，重新挂上的视口立即回放续显。
 */
export class TerminalStream {
  private socket?: WebSocket
  private backoff = createBackoff(() => this.connect())
  private stopped = false
  /** transcript 分块存储：均摊 O(1) 追加，超限从头部丢弃。 */
  private chunks: string[] = []
  private chunkLen = 0
  /** 是否已收到过 attached 帧（决定晚到视口是否立即回放）。 */
  private attachedOnce = false
  private viewers = new Set<StreamViewer>()
  /** resize 权威：最近聚焦/打字的视口，其余视口只做本地渲染。 */
  private preferred?: StreamViewer
  private sent?: { cols: number; rows: number }
  private readonly url: string
  private readonly serviceId: string
  constructor(url: string, serviceId: string) {
    this.url = url
    this.serviceId = serviceId
    this.connect()
  }

  private get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN
  }

  private connect(): void {
    if (this.stopped) return
    const socket = new WebSocket(this.url)
    this.socket = socket
    socket.onopen = () => {
      this.backoff.reset()
      this.sent = undefined
      try { socket.send(JSON.stringify({ type: 'open', serviceId: this.serviceId })) }
      catch { socket.close() }
    }
    socket.onmessage = event => {
      if (this.stopped) return
      let message: any
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (message.type === 'attached') {
        if (typeof message.transcript !== 'string') { this.protocolError('终端回放数据格式无效'); return }
        // 服务端回放为准，整体替换本地 transcript。
        this.chunks = []
        this.chunkLen = 0
        this.append(message.transcript)
        this.attachedOnce = true
        const text = this.transcript()
        this.eachViewer(viewer => viewer.replay(text))
      } else if (message.type === 'output') {
        if (typeof message.data !== 'string') { this.protocolError('终端输出数据格式无效'); return }
        this.append(message.data)
        this.eachViewer(viewer => viewer.write(message.data))
      } else if (message.type === 'status' && typeof message.status === 'string') {
        // 断开/错误行也进 transcript，保证后挂视口能看到完整结尾。
        if (message.status === 'offline') this.emitWithTranscript(STATUS_LINE_OFFLINE, viewer => viewer.status(message.status))
        else if (message.status === 'error' && message.error) this.emitWithTranscript(`\r\n[remote-exec] ${message.error}\r\n`, viewer => viewer.status(message.status, message.error))
        else this.eachViewer(viewer => viewer.status(message.status, message.error))
      } else if (message.type === 'error') {
        const line = `\r\n[remote-exec] ${message.message ?? 'error'}\r\n`
        this.append(line)
        this.eachViewer(viewer => {
          viewer.write(line)
          viewer.status('error', message.message ?? 'error')
        })
      }
    }
    socket.onclose = () => { if (!this.stopped) this.backoff.schedule() }
    socket.onerror = () => socket?.close()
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
    if (!this.preferred) this.preferred = viewer
    if (this.attachedOnce) this.eachViewer(row => { if (row === viewer) row.replay(this.transcript()) })
  }

  detach(viewer: StreamViewer): void {
    this.viewers.delete(viewer)
    if (this.preferred === viewer) this.preferred = [...this.viewers][0]
  }

  /** 声明该视口为 resize 权威（视口获得焦点/首次输入时调用）。 */
  focus(viewer: StreamViewer, cols?: number, rows?: number): void {
    if (this.stopped || this.preferred === viewer) return
    this.preferred = viewer
    if (typeof cols === 'number' && typeof rows === 'number') this.sendResize(cols, rows)
  }

  /** 仅 resize 权威的视口可以推动 PTY 尺寸，避免多视口互搏。 */
  requestResize(viewer: StreamViewer, cols: number, rows: number): void {
    if (this.stopped || this.preferred !== viewer) return
    this.sendResize(cols, rows)
  }

  private sendResize(cols: number, rows: number): void {
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return
    cols = Math.floor(cols); rows = Math.floor(rows)
    if (this.sent?.cols === cols && this.sent?.rows === rows) return
    this.sent = { cols, rows }
    if (this.isOpen) {
      try { this.socket!.send(JSON.stringify({ type: 'resize', cols, rows })) }
      catch { this.socket?.close() }
    }
  }

  input(data: string): void {
    if (data && this.isOpen) {
      try { this.socket!.send(JSON.stringify({ type: 'input', data })) }
      catch { this.socket?.close() }
    }
  }

  /** 手动重连（页面上的"重新连接"按钮），立即建新连接。 */
  reconnect(): void {
    if (this.stopped) return
    this.backoff.cancel()
    const socket = this.socket
    this.socket = undefined
    if (socket) { socket.onclose = null; socket.onerror = null; try { socket.close() } catch { /* already gone */ } }
    this.connect()
  }

  dispose(): void {
    this.stopped = true
    this.backoff.cancel()
    const socket = this.socket
    this.socket = undefined
    if (socket) { socket.onclose = null; socket.onerror = null; try { socket.close() } catch { /* already gone */ } }
    this.viewers.clear()
    this.chunks = []
    this.chunkLen = 0
    this.preferred = undefined
    this.sent = undefined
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
    const conv = conversationId ?? ''
    const key = `${conv}\u0000${serviceId}`
    let stream = this.streams.get(key)
    if (!stream) {
      stream = new TerminalStream(this.makeUrl(conv), serviceId)
      this.streams.set(key, stream)
    }
    return stream
  }

  /** roster 同步：关闭已从终端列表消失的流。 */
  retain(conversationId: string | undefined, serviceIds: readonly string[]): void {
    const prefix = `${conversationId ?? ''}\u0000`
    const alive = new Set(serviceIds.map(id => prefix + id))
    for (const [key, stream] of [...this.streams]) {
      if (key.startsWith(prefix) && !alive.has(key)) {
        stream.dispose()
        this.streams.delete(key)
      }
    }
  }

  disposeAll(): void {
    for (const stream of this.streams.values()) stream.dispose()
    this.streams.clear()
  }
}
