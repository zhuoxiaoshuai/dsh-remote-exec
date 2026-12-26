/**
 * 插件宿主路由的通用 JSON 响应辅助。
 * 写在 chat-kit 通用层，供聊天会话路由与插件自己的管理接口复用，避免各路由各写一份。
 */

export interface JsonResponseLike {
  writableEnded?: boolean
  destroyed?: boolean
  writeHead(status: number, headers: Record<string, string>): void
  end(body?: string): void
}

export function sendJson(res: JsonResponseLike, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}