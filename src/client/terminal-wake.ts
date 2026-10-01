import { createBackoff } from './reconnect.ts'
import { HostAddressError } from './socket-url.ts'
/** Listen for AI activity independently of whether a terminal view is mounted. */
export function startTerminalWake(createSocket: () => WebSocket, reveal: (id: string) => void): () => void {
  let stopped = false
  let socket: WebSocket | undefined
  const connect = () => {
    if (stopped) return
    try { socket = createSocket() } catch (error) {
      if (error instanceof HostAddressError) return
      throw error
    }
    socket.onopen = () => { backoff.reset(); socket?.send(JSON.stringify({type:'activate-conversation'})) }
    socket.onmessage = event => {
      if (stopped) return
      let message
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (message.type !== 'open-request' || typeof message.serviceId !== 'string') return
      if (message.serviceId) reveal(message.serviceId)
    }
    socket.onclose = () => {
      if (!stopped) backoff.schedule()
    }
    socket.onerror = () => socket?.close()
  }
  const backoff = createBackoff(connect)
  connect()
  return () => {
    stopped = true
    backoff.cancel()
    socket?.close()
  }
}
