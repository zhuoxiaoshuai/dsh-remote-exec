import { parseTree, type TreeSnapshot } from '../workspace/connection-tree.ts'
import type { ViewState } from '../workspace/view-state.ts'
import type { RosterService } from '../protocol.ts'
import { type ClientReply } from './client-requests.ts'
import type { AgentTraceRow } from './terminal-chrome.ts'
import type { BatchSnapshot } from '../terminal-batch.ts'
import { safeRoster, safeBatch, safeBatchHistory, safeAgentTraces, safeCommandRisk } from './protocol-guard.ts'
import { createBackoff } from './reconnect.ts'
import { HostAddressError, hostDiagnostics, hostOrigin } from './socket-url.ts'
import { ControlRegistry, controlObject, readControlReply, writeControlRequest, type ControlDefinition, type ControlInvocation, type ControlMeta, type ControlReply } from '../control-contract.ts'
import type { OperationRecord } from '../foundation/operation-store.ts'

export type HostLink = 'connecting' | 'up' | 'retrying' | 'failed' | 'unavailable'
/** 连续重连失败的结论，用于把「正在恢复」变成用户能看懂的明确失败。 */
export interface HostFailure {
  /** 已经排程过的重连次数。 */
  attempts: number
  /** 最后一次 WebSocket 关闭码（握手失败时可能没有）。 */
  code?: number
  /** 最后一次关闭原因或本地创建连接时的错误信息。 */
  reason?: string
  /** 排障现场：页面来源与当前宿主基址，端口/来源不匹配直接可见。 */
  detail?: string
}
/** 控制通道连续失败上限：2s/4s/8s/16s/30s/30s 六次之后给出结论，不再无限重试。 */
export const HOST_RETRY_LIMIT = 6
/** 控制快照超时后重发两次，仍无快照则断开并交给现有连接退避恢复。 */
export const CONTROL_SNAPSHOT_TIMEOUT_MS = 3000
export const CONTROL_SNAPSHOT_RETRIES = 2

/** ws:// → http://、wss:// → https://，便于与宿主 origin 直接比较。 */
function httpOriginOf(socketUrl: string): string | undefined {
  try {
    const url = new URL(socketUrl)
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return undefined
    return `${url.protocol === 'wss:' ? 'https:' : 'http:'}//${url.host}`
  } catch { return undefined }
}
export interface ConversationSnapshot {
  connectionTree?: TreeSnapshot
  viewState?: ViewState
  migration?: string[]
  services: RosterService[]
  hostLink: HostLink
  failure?: HostFailure
  terminalInput: boolean
  traces: Record<string, AgentTraceRow[]>
  batch?: BatchSnapshot
  batchHistory: BatchSnapshot[]
  notice: string
  /** 最近一次快照里的降级原因；roster-update 不带该字段时沿用，直到新的 hello 显式重建。 */
  degraded: string[]
  operations: Record<string, OperationRecord>
}

/** One control connection and one host entity projection per conversation.
 * View ownership keeps it alive while a native view is mounted; hiding or
 * closing the view releases it so no background socket keeps parsing frames. */
export class ConversationControl {
  private snapshot: ConversationSnapshot = { services: [], hostLink: 'connecting', terminalInput: true, traces: {}, notice: '', degraded: [], operations: {}, batchHistory: [] }
  /** 上一帧被逐条跳过的非法 roster 条目；apply 取走即清空，避免串到下一帧。 */
  private rosterIssues: { suspicious: string[]; json: string }[] = []
  private listeners = new Set<() => void>()
  /** 传输层状态同步回调：不合并到渲染帧，供请求网关在握手完成后立即冲刷排队请求。 */
  private stateListeners = new Set<() => void>()
  private receivers = new Set<(message: ClientReply) => void>()
  private controlReceivers = new Set<(reply: ControlReply) => boolean | void>()
  private inflight = new Map<string, ControlMeta>()
  private registry: ControlRegistry
  private owners = 0
  private socket?: WebSocket
  private sawHost = false
  private hello?: ClientReply
  private backoff: ReturnType<typeof createBackoff>
  private lastClose?: { code?: number; reason?: string }
  private failure?: HostFailure
  /** 本轮是否已为「宿主换了基址」主动重连过一次；握手成功后复位，允许下次再自愈。 */
  private handshakeRepaired = false
  private views = new Map<symbol, { serviceId?: string; visible: boolean; visibleIds?: string[] }>()
  private disposed = false
  private epoch?: string
  private sequence = 0
  /** 已落地树快照的 revision 基线；重连时清空，让宿主重启或回滚后的低 revision 快照仍被接受。 */
  private treeBaseline?: number
  private wireV2 = false
  private negotiated = false
  private awaitingSnapshot = false
  private snapshotTimer?: ReturnType<typeof setTimeout>
  private snapshotAttempts = 0
  private snapshotRequestId?: string
  private createSocket: () => WebSocket
  private retainStreams: (ids: string[]) => void
  /** 快照同步更新；订阅者按帧合并通知，避免命令期间每条事件都整树重渲染。 */
  private notifyScheduled = false
  private notifyFrame?: number
  private notifyTimer?: ReturnType<typeof setTimeout>
  constructor(createSocket: () => WebSocket, retainStreams: (ids: string[]) => void, definitions: readonly ControlDefinition[] = [], options: { maxRetries?: number } = {}) {
    this.createSocket = createSocket; this.retainStreams = retainStreams; this.registry = new ControlRegistry(definitions)
    this.backoff = createBackoff(() => this.connect(), { maxAttempts: options.maxRetries ?? HOST_RETRY_LIMIT, onExhausted: () => this.giveUp() })
  }
  getSnapshot = (): ConversationSnapshot => this.snapshot
  get socketView(): Pick<WebSocket, 'readyState' | 'send'> | undefined {
    return this.socket ? { readyState: this.socket.readyState, send: this.send } : undefined
  }
  /** 控制通道已经握合并收到 hello；只有此时 sendRequest 才能承载业务请求。 */
  isReady(): boolean {
    return !this.disposed && this.owners > 0 && this.socket?.readyState === WebSocket.OPEN && this.negotiated && this.snapshot.hostLink === 'up'
  }
  /** 同步订阅控制通道状态变化（连接、握手完成、断开），不经过 React 帧合并。 */
  onStateChange(listener: () => void): () => void {
    this.stateListeners.add(listener)
    return () => { this.stateListeners.delete(listener) }
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  retain(): () => void {
    if (this.disposed) return () => {}
    if (++this.owners === 1) this.connect()
    let released = false
    return () => { if (released || this.disposed) return; released = true; if (--this.owners === 0) this.stop() }
  }
  receive(listener: (message: ClientReply) => void): () => void {
    this.receivers.add(listener)
    if (this.hello) listener({ ...this.hello, services: this.snapshot.services, traces: this.snapshot.traces, terminalInput: this.snapshot.terminalInput })
    return () => { this.receivers.delete(listener) }
  }
  receiveControl(listener: (reply: ControlReply) => boolean | void): () => void {
    this.controlReceivers.add(listener)
    return () => { this.controlReceivers.delete(listener) }
  }
  send = (text: string): void => {
    if (!this.socket || this.socket.readyState !== 1) throw new Error('与 DSH 的连接已断开，正在恢复')
    const message = JSON.parse(text)
    if (!controlObject(message) || !['activate-conversation', 'active-terminal'].includes(String(message.type))) throw new Error('控制请求必须使用结构化接口')
    this.socket.send(text)
  }
  sendRequest = (request: ControlInvocation): (() => void) => {
    if (!this.socket || this.socket.readyState !== 1) throw new Error('与 DSH 的连接已断开，正在恢复')
    if (!this.negotiated) throw new Error('正在确认宿主控制协议，请稍后重试')
    const meta = { ...request.meta, wireVersion: this.wireV2 ? 2 as const : 1 as const }
    const frame = writeControlRequest({ meta, params: request.params }, this.registry)
    if (this.inflight.has(meta.requestId)) throw new Error('请求标识重复')
    this.inflight.set(meta.requestId, meta)
    try { this.socket.send(JSON.stringify(frame)) } catch (error) { this.inflight.delete(meta.requestId); throw error }
    return () => { this.inflight.delete(meta.requestId) }
  }
  upsert(service: RosterService): void {
    const row = safeRoster([service])?.[0]
    // A creation reply can arrive after a newer roster/status event. Existing
    // entities are authoritative; the reply only fills a missing entity.
    if (row && !this.snapshot.services.some(item => item.id === row.id)) this.publish({ services: [...this.snapshot.services, row] })
  }
  setView(key: symbol, serviceId: string | undefined, visible: boolean, visibleIds: string[] = serviceId ? [serviceId] : []): void {
    this.views.delete(key)
    this.views.set(key, { serviceId, visible, visibleIds })
    this.reportActive()
  }
  removeView(key: symbol): void { this.views.delete(key); this.reportActive() }
  /** 手动重试：清零连续失败计数，避免「一点就立刻再进死循环」。 */
  retry(): void {
    if (this.disposed || !this.owners) return
    this.backoff.cancel(); this.backoff.reset()
    this.failure = undefined; this.lastClose = undefined
    this.publish({ hostLink: this.sawHost ? 'retrying' : 'connecting', failure: undefined })
    this.connect()
  }
  private giveUp(): void {
    this.failure = { attempts: this.backoff.attempts(), ...this.lastClose, detail: hostDiagnostics() }
    this.publish({ hostLink: 'failed', failure: this.failure })
  }
  dispose(): void {
    this.disposed = true; this.owners = 0; this.stop()
    this.cancelNotify()
    this.retainStreams([])
    this.publish({ services: [], traces: {}, batch: undefined, operations: {}, degraded: [] })
    this.cancelNotify()
    this.listeners.clear(); this.stateListeners.clear(); this.receivers.clear(); this.controlReceivers.clear(); this.inflight.clear(); this.views.clear()
  }
  private reportActive(): void {
    if (this.snapshot.hostLink !== 'up') return
    const view = [...this.views.values()].reverse().find(row => row.visible)
    try { this.send(JSON.stringify({ type: 'active-terminal', serviceId: view?.serviceId, visibleIds: view?.visibleIds ?? [] })) } catch { this.socket?.close() }
  }
  private publish(patch: Partial<ConversationSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of [...this.stateListeners]) this.notify(listener)
    this.scheduleNotify()
  }
  private scheduleNotify(): void {
    if (this.disposed || this.notifyScheduled || !this.listeners.size) return
    this.notifyScheduled = true
    const flush = (): void => {
      this.notifyFrame = undefined
      this.notifyTimer = undefined
      this.notifyScheduled = false
      if (this.disposed) return
      for (const listener of [...this.listeners]) this.notify(listener)
    }
    if (typeof requestAnimationFrame === 'function') this.notifyFrame = requestAnimationFrame(flush)
    else this.notifyTimer = setTimeout(flush, 16)
  }
  private cancelNotify(): void {
    if (this.notifyFrame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.notifyFrame)
    if (this.notifyTimer !== undefined) clearTimeout(this.notifyTimer)
    this.notifyFrame = undefined
    this.notifyTimer = undefined
    this.notifyScheduled = false
  }
  private notify(listener: () => void): void {
    try { listener() } catch (error) { console.warn('[remote-exec] control subscriber failed', error) }
  }
  private patchService(id: string, patch: Partial<RosterService>): void {
    if (!this.snapshot.services.some(row => row.id === id)) return
    this.publish({ services: this.snapshot.services.map(row => row.id === id ? { ...row, ...patch } : row) })
  }
  private connect(): void {
    if (!this.owners || this.disposed) return
    let socket: WebSocket
    try { socket = this.createSocket() } catch (error) {
      if (error instanceof HostAddressError) { this.publish({ hostLink: 'unavailable', failure: undefined }); return }
      // 本地建连失败也要收敛成明确结论，否则退避链断在半路会一直停在旧文案。
      this.lastClose = { reason: error instanceof Error ? error.message : String(error) }
      this.giveUp()
      return
    }
    this.socket = socket
    let opened = false
    this.wireV2 = typeof socket.url === 'string' && new URL(socket.url).searchParams.get('controlVersion') === '2'
    this.epoch = undefined; this.sequence = 0; this.awaitingSnapshot = false; this.clearSnapshotTimer(); this.snapshotAttempts = 0; this.snapshotRequestId = undefined; this.negotiated = false; this.treeBaseline = undefined
    socket.onopen = () => {
      if (this.socket !== socket || !this.owners) return
      opened = true
      // 注意：这里不重置退避计数。握手成功但立刻被关闭（宿主侧快照失败）也算一次连续失败，
      // 只有真正收到 hello 才视为恢复，否则「连上就断」会永远达不到失败上限。
      this.sawHost = true
      // 握手成功说明基址是对的：基址自愈额度复位，供下一次宿主换端口再用。
      this.handshakeRepaired = false
      this.send(JSON.stringify({ type: 'activate-conversation' }))
    }
    socket.onmessage = event => {
      if (this.socket !== socket || !this.owners) return
      let message: ClientReply
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (!message || typeof message !== 'object' || Array.isArray(message)) return
      this.accept(message)
    }
    socket.onclose = event => {
      if (this.socket !== socket || !this.owners) return
      this.socket = undefined
      this.clearSnapshotTimer()
      this.awaitingSnapshot = false
      this.hello = undefined; this.inflight.clear()
      this.lastClose = {
        code: typeof event?.code === 'number' ? event.code : undefined,
        reason: typeof event?.reason === 'string' && event.reason ? event.reason : undefined,
      }
      // 安装包/宿主重启会换端口，页面里的 streamBaseUrl 可能还是旧值：直连只会被
      // Desktop 的 Host/Origin 围栏取消（表现为没有状态码的握手失败）。基址已变时
      // 立刻按新地址重连一次，不占失败次数，也不给用户看一轮「正在重试」。
      const fresh = hostOrigin()
      if (!opened && !this.handshakeRepaired && fresh !== undefined && httpOriginOf(socket.url) !== fresh) {
        this.handshakeRepaired = true
        this.backoff.cancel(); this.backoff.reset()
        this.publish({ hostLink: 'connecting', failure: undefined })
        this.connect()
        return
      }
      this.publish({ hostLink: this.sawHost ? 'retrying' : 'connecting', failure: undefined })
      // 达到连续失败上限时 onExhausted 会把状态切成 'failed'，不再继续排程。
      this.backoff.schedule()
    }
    socket.onerror = () => socket.close()
  }
  private accept(frame: ClientReply): void {
    let message = frame
    if (!this.negotiated) {
      if (frame.type === 'hello' && Array.isArray(frame.services)) { this.wireV2 = false; this.negotiated = true }
      else if (frame.version === 2 && frame.kind === 'snapshot' && controlObject(frame.snapshot)) { this.wireV2 = true; this.negotiated = true }
    }
    const snapshotFrame = this.wireV2 && frame.version === 2 && frame.kind === 'snapshot'
    if (!snapshotFrame && typeof frame.requestId === 'string') {
      if (this.inflight.has(frame.requestId)) this.acceptReply(frame)
      return
    }
    if (this.wireV2) {
      if (frame.version !== 2) { this.resynchronize(); return }
      this.wireV2 = true
      if (frame.kind === 'snapshot') {
        if (typeof frame.epoch !== 'string' || !Number.isSafeInteger(frame.sequence) || (frame.sequence as number) < 0 || !frame.snapshot || typeof frame.snapshot !== 'object') { this.resynchronize(); return }
        const snapshot = frame.snapshot as unknown as ClientReply
        // roster 逐条降级：一条不合规的数据不该把整份快照丢掉，否则窗口页会一直空着自愈。
        let services = safeRoster(snapshot.services)
        /** 被跳过的条目：原始 JSON 要留到界面上，不能只停留在控制台。 */
        const rejected: { suspicious: string[]; json: string }[] = []
        if (!services && Array.isArray(snapshot.services)) {
          // 每条只校验一次；去重与非法字段诊断复用同一份结果。
          const checked = snapshot.services.map(row => ({ row, safe: safeRoster([row])?.[0] }))
          const seen = new Set<string>()
          services = checked.flatMap(({ safe }) => {
            if (!safe || seen.has(safe.id)) return []
            seen.add(safe.id)
            return [safe]
          })
          console.warn('[remote-exec] roster 部分条目不合规，已跳过', snapshot.services.length - services.length, '条')
          // 逐条指出非法字段：只说"不合规"会让这类问题永远定位不到。
          for (const { row, safe } of checked) {
            if (safe) continue
            const fields = row && typeof row === 'object' ? Object.keys(row as object) : []
            const suspicious = fields.filter(key => {
              const value = (row as Record<string, unknown>)[key]
              return value === null || (['name', 'type', 'host', 'user', 'containerId', 'containerName', 'namespace', 'error'].includes(key) && typeof value !== 'string')
            })
            const json = JSON.stringify(diagnosticValue(row))
            console.warn('[remote-exec] 非法 roster 条目', json.slice(0, 400), '可疑字段', suspicious)
            rejected.push({ suspicious, json })
          }
        }
        if (!services) { this.resynchronize(); return }
        const operations: Record<string, OperationRecord> = {}
        // operations 缺失（JSON 序列化会直接丢 undefined 字段）按空处理，不视为协议违规。
        for (const raw of Array.isArray(snapshot.operations) ? snapshot.operations : []) {
          const record = this.operation(raw)
          if (!record) { console.warn('[remote-exec] 跳过非法操作记录'); continue }
          operations[record.id] = record
        }
        this.epoch = frame.epoch; this.sequence = frame.sequence as number; this.awaitingSnapshot = false
        this.clearSnapshotTimer(); this.snapshotAttempts = 0; this.snapshotRequestId = undefined
        for (const [id, meta] of this.inflight) if (meta.method === 'conversation.snapshot') this.inflight.delete(id)
        // 逐条降级的结果要写回帧：apply 还会再校验一次 roster，
        // 交回原始数组会让它把已经挑过的非法条目又判成整份无效。
        this.rosterIssues = rejected
        if (rejected.length) (snapshot as Record<string, unknown>).services = services
        const snapshotBatch = safeBatch(snapshot.batch)
        const snapshotHistory = safeBatchHistory(snapshot.batchHistory ?? (snapshotBatch ? [snapshotBatch] : []))
        this.publish({ operations, batch: snapshotBatch ?? snapshotHistory[0], batchHistory: snapshotHistory })
        message = snapshot
      } else if (frame.kind === 'event') {
        if (this.awaitingSnapshot) return
        if (frame.epoch !== this.epoch || frame.sequence !== this.sequence + 1 || !frame.change || typeof frame.change !== 'object') { this.resynchronize(); return }
        this.sequence = frame.sequence as number
        message = frame.change as ClientReply
      } else if (frame.kind === 'response' || frame.kind === 'progress') {
        return // An expired or foreign correlation cannot alter the entity projection.
      } else { this.resynchronize(); return }
    }
    this.apply(message)
    for (const receiver of this.receivers) this.notify(() => receiver(message))
  }
  private acceptReply(frame: ClientReply): void {
    const meta = this.inflight.get(String(frame.requestId))!
    const reply = readControlReply(frame, meta, this.registry)
    if (!reply) return
    let accepted = true
    for (const receiver of this.controlReceivers) this.notify(() => { if (receiver(reply) === false) accepted = false })
    if (!accepted) return
    if (reply.kind === 'response') this.inflight.delete(meta.requestId)
    this.apply(reply.data as ClientReply)
  }
  private resynchronize(): void {
    if (this.awaitingSnapshot) return
    this.awaitingSnapshot = true
    this.snapshotAttempts = 0
    this.sendSnapshotRequest()
  }

  private sendSnapshotRequest(): void {
    this.clearSnapshotTimer()
    if (this.snapshotRequestId) this.inflight.delete(this.snapshotRequestId)
    const requestId = crypto.randomUUID()
    this.snapshotRequestId = requestId
    try { this.sendRequest({ meta: { method: 'conversation.snapshot', requestId, wireVersion: 2 }, params: {} }) }
    catch { this.socket?.close(); return }
    const socket = this.socket
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = undefined
      if (this.disposed || this.socket !== socket || !this.awaitingSnapshot) return
      if (this.snapshotAttempts < CONTROL_SNAPSHOT_RETRIES) {
        this.snapshotAttempts++
        this.sendSnapshotRequest()
      } else {
        this.publish({ notice: '宿主快照多次超时，正在重新连接' })
        socket?.close()
      }
    }, CONTROL_SNAPSHOT_TIMEOUT_MS)
  }

  private clearSnapshotTimer(): void {
    clearTimeout(this.snapshotTimer)
    this.snapshotTimer = undefined
  }
  private operation(value: unknown): OperationRecord | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const row = value as OperationRecord
    return typeof row.id === 'string' && typeof row.serviceId === 'string' && typeof row.createdAt === 'string' && typeof row.kind === 'string' && Number.isSafeInteger(row.revision)
      && (row.reason === undefined || typeof row.reason === 'string') && (row.purpose === undefined || typeof row.purpose === 'string')
      && (row.via === undefined || row.via === 'temporary')
      && ['queued', 'checking', 'awaitingApproval', 'running', 'settled'].includes(row.phase)
      && (row.outcome === undefined || ['succeeded', 'failed', 'cancelled', 'not-run', 'unknown'].includes(row.outcome)) ? row : undefined
  }
  /** 树快照既随 hello / roster-update 广播，也随 workspace.tree.get 的点对点回复返回；统一在此落地。 */
  private applyConnectionTree(message: ClientReply): boolean {
    if (!message.connectionTree || typeof message.connectionTree !== 'object') return true
    try {
      const raw = message.connectionTree as TreeSnapshot
      // 点对点回复可能晚于更新的广播到达。树 revision 只增不减，旧快照直接丢弃，避免界面回退。
      // 基线只随连接重置（connect），因此宿主重启或树文件回滚后的低 revision 会被重新接受。
      const revision = raw.tree?.revision
      if (this.treeBaseline !== undefined && Number.isSafeInteger(revision) && revision < this.treeBaseline) return true
      this.publish({ connectionTree: { tree: parseTree(raw.tree), writable: raw.writable === true, warning: raw.warning } })
      if (Number.isSafeInteger(revision)) this.treeBaseline = revision
      return true
    } catch {
      this.resynchronize()
      return false
    }
  }
  private apply(message: ClientReply): void {
    if (!this.applyConnectionTree(message)) return
    if (message.type === 'hello' || message.type === 'roster-update') {
      const services = safeRoster(message.services)
      if (!services) { this.publish({ notice: '收到无效的终端列表，已保留当前界面' }); return }
      const traces = message.type === 'hello' && message.traces !== undefined ? safeAgentTraces(message.traces) : undefined
      const incoming = Array.isArray(message.degraded) ? message.degraded.filter((row): row is string => typeof row === 'string' && row.length > 0) : []
      // hello 是重建快照：未带 degraded 即表示降级已恢复。roster-update 等广播不带该字段时必须沿用上次值，
      // 否则用户开关一次终端就会把降级提示清空。
      const degraded = message.type === 'hello' || incoming.length ? incoming : this.snapshot.degraded
      // 被逐条跳过的非法条目：摘要挂在 notice 上，用户能直接看到并复制原始 JSON 去修上游。
      const rejected = this.rosterIssues
      this.rosterIssues = []
      const patch: Partial<ConversationSnapshot> = {
        services,
        degraded,
        notice: [message.warning, ...degraded, rejected.length ? describeRejectedServices(rejected) : ''].filter(Boolean).join('；'),
      }
      if (Array.isArray(message.migration)) patch.migration = message.migration.filter((row): row is string => typeof row === 'string')
      if (message.viewState && typeof message.viewState === 'object') patch.viewState = message.viewState as ViewState
      if (typeof message.terminalInput === 'boolean') patch.terminalInput = message.terminalInput
      patch.traces = Object.fromEntries(services.flatMap(row => {
        const entries = traces ? traces[row.id] : this.snapshot.traces[row.id]
        return entries ? [[row.id, entries]] : []
      }))
      if (message.type === 'hello') { this.backoff.reset(); this.hello = message; patch.hostLink = 'up'; patch.failure = undefined; this.failure = undefined }
      this.publish(patch)
      if (message.type === 'hello') this.reportActive()
      this.retainStreams(services.map(row => row.id))
    } else if (message.type === 'status' && typeof message.serviceId === 'string'
      && typeof message.status === 'string' && ['offline', 'connecting', 'online', 'error'].includes(message.status)
      && (message.error === undefined || typeof message.error === 'string')) {
      this.patchService(message.serviceId, { status: message.status as RosterService['status'], error: message.error ?? '' })
    } else if (message.type === 'control' && typeof message.serviceId === 'string') {
      const control = message.control as RosterService['control']
      if (control && typeof control.mode === 'string' && ['idle', 'human', 'agent'].includes(control.mode) && Number.isSafeInteger(control.version) && typeof control.needsRead === 'boolean') this.patchService(message.serviceId, { control })
    } else if (message.type === 'command-risk' && typeof message.serviceId === 'string') {
      const commandRisk = safeCommandRisk(message.notice)
      if (commandRisk) this.patchService(message.serviceId, { commandRisk })
    } else if (message.type === 'agent-trace' && typeof message.serviceId === 'string') {
      const traces = safeAgentTraces({ [message.serviceId]: message.entries })
      if (traces) this.publish({ traces: { ...this.snapshot.traces, ...traces } })
    } else if (message.type === 'batch-update' || message.type === 'batch-result') {
      const batch = safeBatch(message.snapshot)
      const history = message.history === undefined ? undefined : safeBatchHistory(message.history)
      if (history) this.publish({ batch: batch ?? history[0], batchHistory: history })
      else if (batch) {
        const merged = [batch, ...this.snapshot.batchHistory.filter(item => item.id !== batch.id)].slice(0, 100)
        this.publish({ batch, batchHistory: merged })
      }
    } else if (message.type === 'operation-update') {
      const record = this.operation(message.record)
      if (record && (!this.snapshot.operations[record.id] || this.snapshot.operations[record.id].revision < record.revision)) this.publish({ operations: { ...this.snapshot.operations, [record.id]: record } })
    } else if (message.type === 'operation-list-result' || message.type === 'operation-get-result') {
      const records = message.type === 'operation-list-result' && Array.isArray(message.records) ? message.records : [message.record]
      let operations: Record<string, OperationRecord> | undefined
      for (const raw of records) {
        const record = this.operation(raw)
        if (!record) continue
        const current = (operations ?? this.snapshot.operations)[record.id]
        if (current && current.revision > record.revision) continue
        operations ??= { ...this.snapshot.operations }
        operations[record.id] = record
      }
      if (operations) this.publish({ operations })
    }
  }
  private stop(): void {
    this.backoff.cancel()
    this.clearSnapshotTimer()
    this.awaitingSnapshot = false
    const socket = this.socket
    this.socket = undefined; this.hello = undefined; this.inflight.clear()
    socket?.close()
    this.publish({ hostLink: 'connecting', failure: undefined })
  }
}

/**
 * 非法 roster 条目的可读摘要：列出可疑字段并附脱敏后的原始 JSON（截断到 300 字符）。
 * 这条信息会显示在界面提示里，用户能直接复制给开发者，从上游修数据格式。
 */
function diagnosticValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(diagnosticValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    /password|passphrase|token|secret|cookie|authorization|credential|keyboardInteractive/i.test(key) ? '[已隐藏]' : diagnosticValue(item),
  ]))
}

function describeRejectedServices(rows: { suspicious: string[]; json: string }[]): string {
  const fields = [...new Set(rows.flatMap(row => row.suspicious))]
  const head = `${rows.length} 条连接数据不合规已跳过${fields.length ? `（可疑字段：${fields.join('、')}）` : ''}`
  return `${head}：${rows[0].json.slice(0, 300)}`
}

