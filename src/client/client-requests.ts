/** Request-local timers keep concurrent status, cancellation and login independent. */
import type { ClientOverlay } from '../overlay-api.ts'

export interface ClientReply {
  sshProfiles?: import('../ssh-profiles.ts').SshProfile[]
  passwordStorage?: boolean
  passwordSaved?: boolean
  warning?: string
  serviceId?: string
  newSession?: boolean
  confirmationRequired?: boolean
  snapshot?: import('../terminal-batch.ts').BatchSnapshot
  type?: string
  requestId?: string
  operationId?: string
  state?: string
  error?: string
  message?: string
  cancelled?: boolean
  authRequired?: boolean
  service?: import('../protocol.ts').RosterService
  success?: boolean
  browsers?: Array<{ path: string; label: string; current: boolean }>
  containers?: { id: string; name: string; image: string; status: string }[]
  [key: string]: unknown
}
interface RequestOptions {
  scope?: string
  timeout?: number
  secret?: string
  started?: (id: string) => void
  progress?: (reply: ClientReply) => void
}

export class ClientRequests {
  private overlay?: Pick<ClientOverlay, 'isLogin' | 'interceptReply' | 'extraReplyTypes' | 'requestTimeout'>
  constructor(overlay?: Pick<ClientOverlay, 'isLogin' | 'interceptReply' | 'extraReplyTypes' | 'requestTimeout'>) {
    this.overlay = overlay
  }
  private pending = new Map<string, { resolve(reply: ClientReply): void; timer: ReturnType<typeof setTimeout>; login: boolean; operationId?: string; started?: (id: string) => void; progress?: (reply: ClientReply) => void; deadline: number; scope: string; secret?: string }>()
  request(send: (text: string) => void, type: string, extra: Record<string, unknown> = {}, options: RequestOptions = {}): Promise<ClientReply> {
    const requestId = crypto.randomUUID()
    return new Promise(resolve => {
      const login = this.overlay?.isLogin?.(type) === true
      const timeout = options.timeout ?? this.overlay?.requestTimeout?.(type) ?? (type === 'docker-containers' ? 25000 : login ? 10000 : 15000)
      const timer = setTimeout(() => this.finish(requestId, { error: (type === 'create-ssh-session' || type === 'create-docker-session' || options.scope === 'form') ? '等待响应超时，请先检查终端列表' : login ? '启动登录等待超时，请重新校验状态后再试' : '请求等待超时，请重试当前步骤' }), timeout)
      this.pending.set(requestId, { resolve, timer, login, started: options.started, progress: options.progress, deadline: Date.now() + 305000, scope: options.scope ?? (type.startsWith('batch-') ? 'batch' : 'panel'), secret: options.secret })
      try { send(JSON.stringify({ type, requestId, ...extra })) } catch { this.finish(requestId, { error: '与 DSH 的连接已断开，正在恢复' }) }
    })
  }
  receive(reply: ClientReply): boolean {
    const entry = reply.requestId && this.pending.get(reply.requestId)
    if (!entry || !reply.requestId) return false
    const action = this.overlay?.interceptReply?.(reply, entry)
    if (action === 'progress') { entry.progress?.(reply); return true }
    if (action === 'started') {
      if (!reply.operationId) {
        this.finish(reply.requestId, { error: '登录协议错误：宿主未返回操作标识，请重试' })
        return true
      }
      if (entry.operationId) return true
      entry.operationId = reply.operationId
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => this.finish(reply.requestId!, { error: '等待平台登录超时，请重新校验状态后再试' }), Math.max(0, entry.deadline - Date.now()))
      entry.started?.(reply.operationId)
      return true
    }
    if (action === 'ignore') return true
    const types = ['ssh-history-result', 'ssh-test-result', 'docker-engine-test-result', 'control', 'reconnected', 'closed', 'batch-result', 'docker-containers-response', 'created', 'request-error', ...(this.overlay?.extraReplyTypes ?? [])]
    if (action === 'finish' || types.includes(reply.type || '')) {
      this.finish(reply.requestId, { ...reply, error: reply.error || (reply.type === 'request-error' ? reply.message : undefined) })
      return true
    }
    return false
  }
  clear(error: string, scope?: string): void { for (const [id, entry] of this.pending) if (!scope || entry.scope === scope) this.finish(id, { error }) }
  private finish(id: string, reply: ClientReply): void {
    const entry = this.pending.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(id)
    const safe = { ...reply }
    if (entry.secret) for (const key of ['error', 'message'] as const) if (safe[key]) safe[key] = String(safe[key]).split(entry.secret).join('[已隐藏]')
    entry.resolve({ requestId: id, ...safe })
  }
}
