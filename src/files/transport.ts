import type { Context } from '@deepseek-ai/cordis'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import type { HostConnectionHandle, PeerScope } from '@deepseek-ai/dsh-client-connection'
import { noteWindowRefusal, registerWindowSocket, windowAdmission } from '../host/window.ts'

export const FILE_ROUTE = '/plugins/remote-exec/files'
export const FILE_CHUNK_BYTES = 64 * 1024
const WAIT_MS = 30_000

/**
 * 文件传输 WS 需要的票据能力。
 *
 * 以前直接以 `RemoteExecService` 为参数，传输层因此反向依赖编排层；
 * 这里只声明它真正调用的四个方法，service 结构化满足。
 */
export interface FileTicketPort {
  fileTransferInfo(ticket: string): Promise<{ serviceId: string; actorKey: string; direction: 'upload' | 'download'; taskId: string; signal: AbortSignal }>
  uploadFile(ticket: string, chunks: AsyncIterable<Uint8Array>, serviceId: string): Promise<void>
  downloadFile(ticket: string, serviceId: string): AsyncIterable<Uint8Array>
  finishFileDownload(ticket: string, serviceId: string, success: boolean, error?: string): Promise<void>
}

interface Options {
  serviceFor(conversationId: string): FileTicketPort
  allowWrites: boolean
  /** 与主 WS、窗口路由同一个来源：宿主 connection 服务必须从注入过的 ctx 读，见 index.ts 的 connection()。 */
  connection?: () => HostConnectionHandle | undefined
}
interface Frame { type: 'binary' | 'ack' | 'end' | 'complete'; data?: Uint8Array }

/** One frame in flight. ACK follows the destination write, rather than receipt. */
class Exchange {
  readonly ws: WebSocket
  readonly direction: 'upload' | 'download'
  private next?: { resolve(frame: Frame): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
  private queued?: Frame
  private failure?: Error
  private receiving = false
  constructor(ws: WebSocket, direction: 'upload' | 'download') {
    this.ws = ws
    this.direction = direction
    ws.on('message', this.receive)
    ws.on('error', this.fail)
    ws.on('close', this.closed)
  }
  private closed = () => this.fail(new Error('TRANSFER_INTERRUPTED: 文件传输已断开'))
  fail = (error: Error) => {
    this.failure ??= error
    if (this.next) { clearTimeout(this.next.timer); this.next.reject(this.failure); this.next = undefined }
  }
  private receive = (raw: RawData, binary: boolean) => {
    try {
      let frame: Frame
      if (binary) {
        const buffer = Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : raw
        if (this.direction !== 'upload' || this.receiving || buffer.byteLength > FILE_CHUNK_BYTES || !buffer.byteLength) throw new Error('TRANSFER_PROTOCOL: 无效文件数据帧')
        this.receiving = true
        frame = { type: 'binary', data: buffer }
      } else {
        const value = JSON.parse(String(raw)) as { type?: string; error?: string }
        if (value.type === 'error' && this.direction === 'download') throw new Error(`LOCAL_FILE_FAILED: ${String(value.error ?? '本地保存失败').slice(0, 500)}`)
        if (this.direction === 'upload' && value.type === 'end' && !this.receiving) frame = { type: 'end' }
        else if (this.direction === 'download' && (value.type === 'ack' || value.type === 'complete')) frame = { type: value.type }
        else throw new Error('TRANSFER_PROTOCOL: 无效文件控制帧')
      }
      if (this.queued || this.failure) throw new Error('TRANSFER_PROTOCOL: 文件数据超出接收窗口')
      if (this.next) { const next = this.next; this.next = undefined; clearTimeout(next.timer); next.resolve(frame) }
      else this.queued = frame
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error('TRANSFER_PROTOCOL'))
      this.ws.close(1008, 'Invalid transfer frame')
    }
  }
  wait(): Promise<Frame> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.queued) { const frame = this.queued; this.queued = undefined; return Promise.resolve(frame) }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.fail(new Error('TRANSFER_TIMEOUT: 等待文件传输响应超时')); this.ws.close(1008, 'Transfer timeout') }, WAIT_MS)
      this.next = { resolve, reject, timer }
    })
  }
  send(value: object | Uint8Array): Promise<void> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('TRANSFER_INTERRUPTED'))
    return new Promise((resolve, reject) => this.ws.send(value instanceof Uint8Array ? value : JSON.stringify(value), error => error ? reject(error) : resolve()))
  }
  async *source(): AsyncIterable<Uint8Array> {
    while (true) {
      const frame = await this.wait()
      if (frame.type === 'end') return
      if (frame.type !== 'binary' || !frame.data) throw new Error('TRANSFER_PROTOCOL')
      yield frame.data
      this.receiving = false
      await this.send({ type: 'ack' })
    }
  }
  dispose(): void {
    this.fail(new Error('TRANSFER_CLOSED'))
    this.ws.off('message', this.receive); this.ws.off('error', this.fail); this.ws.off('close', this.closed)
  }
}

export function registerFileTransport(ctx: Context, opts: Options): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: FILE_CHUNK_BYTES })
  const sockets = new Map<WebSocket, string>()
  // 工作台与系统浏览器窗口共用：匿名进入 handler，再由 DSH Peer 或窗口会话双轨准入。
  const releaseRoute = ctx.webServer.registerUpgrade({
    path: FILE_ROUTE,
    auth: 'anonymous',
    handler(req, socket: Duplex, head, peer?: PeerScope) {
      // 宿主按 pathname 精确分发，能进到这里就一定是 FILE_ROUTE。
      const url = new URL(req.url || '/', 'http://localhost')
      // 拒绝必须带可核对的 detail：浏览器只报「握手失败」，服务端不写就无从定位。
      const reject = (status: number, detail?: string) => {
        const reason = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : status === 503 ? 'Service Unavailable' : 'Rejected'
        const extra = detail === undefined ? '' : `X-Remote-Exec-Rejection: ${detail.replace(/[^\x20-\x7e]/g, '').slice(0, 400)}\r\n`
        socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n${extra}\r\n`)
        socket.destroy()
      }
      const connection = opts.connection === undefined ? ctx.get('connection', false) as HostConnectionHandle | undefined : opts.connection()
      const auth = windowAdmission(connection, req, peer)
      if (!auth.granted) { noteWindowRefusal(FILE_ROUTE, auth); reject(auth.status, auth.detail); return }
      const conversationId = auth.conversationId || ''
      const ticket = url.searchParams.get('ticket') || ''
      if (url.searchParams.has('conversationId') || !ticket || ticket.length > 100 || url.searchParams.has('path')) { reject(403, 'bad-request'); return }
      void (async () => {
        const service = opts.serviceFor(conversationId)
        const metadata = await service.fileTransferInfo(ticket)
        if (metadata.signal.aborted) throw new Error('FILE_CANCELLED')
        if (metadata.actorKey !== 'host:user' || metadata.direction === 'upload' && !opts.allowWrites) throw new Error('FILE_SCOPE_MISMATCH')
        if (opts.serviceFor(conversationId) !== service || socket.destroyed) throw new Error('CONVERSATION_CHANGED')
        wss.handleUpgrade(req, socket, head, ws => {
          sockets.set(ws, conversationId)
          ws.once('close', () => sockets.delete(ws))
          const unregister = auth.windowId === undefined ? undefined : registerWindowSocket(auth.windowId, () => ws.terminate())
          if (auth.windowId !== undefined && unregister === undefined) return
          ws.once('close', () => unregister?.())
          const exchange = new Exchange(ws, metadata.direction)
          const abort = () => { exchange.fail(new Error('FILE_CANCELLED: 文件传输已取消')); ws.close(1000, 'Transfer cancelled') }
          metadata.signal.addEventListener('abort', abort, { once: true })
          const validate = () => { if (opts.serviceFor(conversationId) !== service) throw new Error('CONVERSATION_CHANGED') }
          void (async () => {
            validate()
            await exchange.send({ type: 'ready' })
            if (metadata.direction === 'upload') {
              const source = async function* () { for await (const chunk of exchange.source()) { validate(); yield chunk; validate() } }
              await service.uploadFile(ticket, source(), metadata.serviceId)
              validate()
              await exchange.send({ type: 'complete' })
            } else {
              const iterator = service.downloadFile(ticket, metadata.serviceId)[Symbol.asyncIterator]()
              try {
                while (true) {
                  validate()
                  const next = await iterator.next()
                  if (next.done) break
                  for (let offset = 0; offset < next.value.byteLength; offset += FILE_CHUNK_BYTES) {
                    await exchange.send(next.value.subarray(offset, offset + FILE_CHUNK_BYTES))
                    if ((await exchange.wait()).type !== 'ack') throw new Error('TRANSFER_PROTOCOL: 缺少写入确认')
                  }
                }
                await exchange.send({ type: 'end' })
                if ((await exchange.wait()).type !== 'complete') throw new Error('TRANSFER_PROTOCOL: 缺少保存确认')
                await service.finishFileDownload(ticket, metadata.serviceId, true)
              } finally { await iterator.return?.() }
            }
            ws.close(1000)
          })().catch(async error => {
            if (metadata.direction === 'download') await service.finishFileDownload(ticket, metadata.serviceId, false, error instanceof Error ? error.message : '本地保存失败').catch(() => {})
            if (ws.readyState === WebSocket.OPEN) await exchange.send({ type: 'error', error: error instanceof Error ? error.message : '文件传输失败' }).catch(() => {})
            ws.close(1011, 'Transfer failed')
          }).finally(() => { metadata.signal.removeEventListener('abort', abort); exchange.dispose() })
        })
      })().catch((error: unknown) => reject(403, `ticket:${error instanceof Error ? error.message : String(error)}`))
    },
  })
  return () => { releaseRoute(); for (const ws of sockets.keys()) ws.terminate(); sockets.clear(); wss.close() }
}
