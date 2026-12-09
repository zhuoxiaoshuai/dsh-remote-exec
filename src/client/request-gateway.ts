/** 客户端请求的统一出口：连接可用性、发送期异常与请求登记只在这里处理一次。 */
import type { ControlInvocation } from '../control-contract.ts'
import type { ClientReply, ClientRequests } from './client-requests.ts'

interface SocketView { readyState: number }
interface SendChannel {
  socketView: SocketView | undefined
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
  /** 当前有可用 socket 时返回它，否则 undefined。 */
  socket(): SocketView | undefined
  /** 统一的发送路径：未连接或发送抛出都收敛成 error 回复，不向调用方抛异常。 */
  send(method: string, params?: Record<string, unknown>, options?: RequestOptions): Promise<ClientReply>
}

export function createRequestGateway(channel: SendChannel, requests: () => ClientRequests): RequestGateway {
  const socket = () => {
    const ws = channel.socketView
    return ws && ws.readyState === WebSocket.OPEN ? ws : undefined
  }
  return {
    socket,
    send(method, params = {}, options = {}) {
      if (!socket()) return Promise.resolve({ error: '与 DSH 的连接已断开，正在恢复' })
      try { return requests().request(channel.sendRequest, method, params, options) }
      catch (error) { return Promise.resolve({ error: error instanceof Error ? error.message : '请求发送失败，请重试' }) }
    },
  }
}
