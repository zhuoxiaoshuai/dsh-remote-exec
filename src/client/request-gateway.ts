/** 客户端请求的统一出口：连接可用性、等待就绪、发送期异常与请求登记只在这里处理一次。 */
import type { ControlInvocation } from '../control-contract.ts'
import type { ClientReply, ClientRequests } from './client-requests.ts'

export interface SendChannel {
  /** 控制通道已经握手且可承载业务请求；只看 socket OPEN 不够，协议协商完成前 sendRequest 会抛错。 */
  isReady(): boolean
  /** 同步订阅控制通道状态变化，返回取消订阅函数。 */
  onStateChange(listener: () => void): () => void
  sendRequest: (request: ControlInvocation) => void | (() => void)
}

export interface RequestOptions {
  scope?: string
  timeout?: number
  secret?: string | readonly string[]
  started?: (id: string) => void
  progress?: (reply: ClientReply) => void
}

export interface RequestGateway {
  /** 统一的发送路径：未就绪时先排队，握手完成后立即发送；超时、取消或发送失败都收敛成 error 回复。 */
  send(method: string, params?: Record<string, unknown>, options?: RequestOptions): Promise<ClientReply>
}

interface QueuedRequest {
  invocation: ControlInvocation
  cleanup?: () => void
  cancelled: boolean
}

export function createRequestGateway(channel: SendChannel, requests: () => ClientRequests): RequestGateway {
  const queue = new Map<string, QueuedRequest>()
  let unsubscribe: (() => void) | undefined

  const stopListening = (): void => {
    unsubscribe?.()
    unsubscribe = undefined
  }
  const flush = (): void => {
    if (!channel.isReady()) return
    for (const [id, entry] of [...queue]) {
      if (entry.cancelled) { queue.delete(id); continue }
      if (!channel.isReady()) break
      queue.delete(id)
      try {
        const cleanup = channel.sendRequest(entry.invocation)
        if (entry.cancelled) { if (typeof cleanup === 'function') cleanup(); continue }
        if (typeof cleanup === 'function') entry.cleanup = cleanup
      } catch (error) {
        requests().fail(id, error instanceof Error && error.message ? error.message : '与 DSH 的连接已断开，正在恢复')
      }
    }
    if (!queue.size) stopListening()
  }
  const dispatch = (invocation: ControlInvocation): (() => void) => {
    if (channel.isReady()) {
      const cleanup = channel.sendRequest(invocation)
      return typeof cleanup === 'function' ? cleanup : () => {}
    }
    const id = invocation.meta.requestId
    const entry: QueuedRequest = { invocation, cancelled: false }
    queue.set(id, entry)
    if (!unsubscribe) unsubscribe = channel.onStateChange(flush)
    return () => {
      entry.cancelled = true
      if (queue.delete(id)) {
        if (!queue.size) stopListening()
        return
      }
      const cleanup = entry.cleanup
      entry.cleanup = undefined
      cleanup?.()
    }
  }
  return {
    send(method, params = {}, options = {}) {
      try { return requests().request(dispatch, method, params, options) }
      catch (error) { return Promise.resolve({ error: error instanceof Error ? error.message : '请求发送失败，请重试' }) }
    },
  }
}
