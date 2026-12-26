/** Request-local timers keep concurrent status, cancellation and login independent. */
import type { ClientOverlay } from '../overlay-api.ts'
import { ControlRegistry, type ControlInvocation, type ControlReply, type ControlOperationMap, type ControlResultMap } from '../control-contract.ts'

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
  secret?: string | readonly string[]
  started?: (id: string) => void
  progress?: (reply: ClientReply) => void
}

export class ClientRequests {
  private overlay?: Pick<ClientOverlay, 'isLogin' | 'interceptReply' | 'requestTimeout'>
  private registry: ControlRegistry
  constructor(overlay?: Pick<ClientOverlay, 'isLogin' | 'interceptReply' | 'requestTimeout'> & Partial<Pick<ClientOverlay, 'controlOperations'>>) {
    this.overlay = overlay
    this.registry = new ControlRegistry(overlay?.controlOperations)
  }
  private pending = new Map<string, { method: string; cleanup?: () => void; resolve(reply: ClientReply): void; timer: ReturnType<typeof setTimeout>; login: boolean; operationId?: string; started?: (id: string) => void; progress?: (reply: ClientReply) => void; deadline: number; scope: string; secret?: string | readonly string[] }>()
  request<K extends keyof ControlOperationMap & keyof ControlResultMap>(send: (request: ControlInvocation) => void | (() => void), method: K, params: ControlOperationMap[K], options?: RequestOptions): Promise<ControlResultMap[K] & ClientReply>
  request(send: (request: ControlInvocation) => void | (() => void), method: string, params?: Record<string, unknown>, options?: RequestOptions): Promise<ClientReply>
  request(send: (request: ControlInvocation) => void | (() => void), method: string, params: Record<string, unknown> = {}, options: RequestOptions = {}): Promise<ClientReply> {
    const definition = this.registry.byLegacy(method) ?? this.registry.byMethod(method)
    const type = definition.legacyType
    const requestId = crypto.randomUUID()
    return new Promise(resolve => {
      const login = this.overlay?.isLogin?.(type) === true
      // 原生目录选择窗口等待用户操作，宿主侧上限 300s；请求超时比它多留 10s。
      const timeout = options.timeout ?? this.overlay?.requestTimeout?.(type) ?? (type === 'docker-containers' ? 25000 : type === 'local-files-request' && params.action === 'pickDirectory' ? 310000 : type === 'local-files-request' && ['upload', 'download', 'retry'].includes(String(params.action)) ? 120000 : login ? 10000 : 15000)
      const timer = setTimeout(() => this.finish(requestId, { error: (type === 'create-ssh-session' || type === 'create-docker-session' || options.scope === 'form') ? '等待响应超时，请先检查终端列表' : login ? '启动登录等待超时，请重新校验状态后再试' : '请求等待超时，请重试当前步骤' }), timeout)
      this.pending.set(requestId, { method: definition.method, resolve, timer, login, started: options.started, progress: options.progress, deadline: Date.now() + 305000, scope: options.scope ?? (type.startsWith('batch-') ? 'batch' : 'panel'), secret: options.secret })
      try {
        const cleanup = send({ meta: { requestId, method: definition.method, wireVersion: 2 }, params })
        if (typeof cleanup === 'function') {
          const entry = this.pending.get(requestId)
          if (entry) entry.cleanup = cleanup
          else cleanup()
        }
      } catch (error) {
        // 发送阶段的失败（协议拒绝等）必须留痕，否则会被兜底文案伪装成连接问题。
        console.warn('[remote-exec] 请求发送失败', definition.method, error instanceof Error ? error.message : error)
        this.finish(requestId, { error: error instanceof Error && error.message ? error.message : '与 DSH 的连接已断开，正在恢复' })
      }
    })
  }
  receive(frame: ControlReply): boolean {
    const id = frame.meta.requestId
    const entry = this.pending.get(id)
    if (!entry || frame.meta.method !== entry.method) return false
    const reply = frame.error ? { ...frame.data, error: frame.error.message } as ClientReply : frame.data as ClientReply
    const action = this.overlay?.interceptReply?.(reply, entry)
    if (action === 'ignore') return false
    if (action === 'finish') { this.finish(id, reply); return true }
    if (action === 'started') {
      if (!reply.operationId) {
        this.finish(id, { error: '登录协议错误：宿主未返回操作标识，请重试' })
        return true
      }
      if (entry.operationId) return true
      entry.operationId = reply.operationId
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => this.finish(id, { error: '等待平台登录超时，请重新校验状态后再试' }), Math.max(0, entry.deadline - Date.now()))
      entry.started?.(reply.operationId)
      return true
    }
    if (frame.kind === 'progress') { entry.progress?.(reply); return true }
    this.finish(id, reply)
    return true
  }
  clear(error: string, scope?: string): void { for (const [id, entry] of this.pending) if (!scope || entry.scope === scope) this.finish(id, { error }) }
  /** 网关在异步发送阶段失败时按请求标识收敛对应条目，不影响同作用域的其他请求。 */
  fail(requestId: string, error: string): void { this.finish(requestId, { error }) }
  private finish(id: string, reply: ClientReply): void {
    const entry = this.pending.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(id)
    entry.cleanup?.()
    const safe = { ...reply }
    const secrets = typeof entry.secret === 'string' ? [entry.secret] : entry.secret ?? []
    if (secrets.length) for (const key of ['error', 'message'] as const) if (safe[key]) safe[key] = secrets.reduce((text, secret) => secret ? text.split(secret).join('[已隐藏]') : text, String(safe[key]))
    entry.resolve(safe)
  }
}
