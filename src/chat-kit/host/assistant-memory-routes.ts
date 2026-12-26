import type { IncomingMessage, ServerResponse } from 'node:http'
import { sendJson } from './http.ts'
import { assistantMemoryLimits, validateAssistantMemoryKey } from '../shared/assistant-memory.ts'
import { getPluginAssistantMemoryStore, normalizePluginNamespace, type AssistantMemoryStore } from './assistant-memory.ts'

/**
 * 插件助手记忆管理接口（供聊天面板头部「记忆」弹层使用）：
 * - GET  <routePrefix>          查看全部记忆与上限
 * - POST <routePrefix>/forget   删除单条 { key } 或清空全部 { all: true }
 *
 * 路由不写 auth 字段：沿用宿主默认 required 认证；错误只回通用中文文案，详情写服务端日志。
 */

const MEMORY_REQUEST_MAX_BYTES = 4 * 1024

interface PluginAssistantMemoryRouteHost {
  webServer: {
    register(route: {
      kind: 'exact'
      path: string
      handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void
    }): () => void
  }
  effect(callback: () => (() => void) | void, label?: string): unknown
}

export interface PluginAssistantMemoryRouteOptions {
  /** 插件命名空间（如 database）；用于默认存储实例、日志前缀与 effect 标签。 */
  namespace: string
  /** 列表路由前缀（如 `/plugins/database/assistant-memory`）；删除路由固定为 `${routePrefix}/forget`。 */
  routePrefix: string
  store?: AssistantMemoryStore
  onError?: (message: string) => void
}

export interface PluginAssistantMemoryRoutePaths {
  list: string
  forget: string
}

function normalizeRoutePrefix(value: string): string {
  if (typeof value !== 'string') throw new Error('助手记忆路由前缀须为字符串。')
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed.startsWith('/') || /\s/.test(trimmed)) throw new Error('助手记忆路由前缀必须以 / 开头且不能包含空白。')
  return trimmed
}

async function readJsonObject(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const iterator = req as IncomingMessage & { iterator?: (options: { destroyOnReturn: boolean }) => AsyncIterable<unknown> }
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of iterator.iterator?.({ destroyOnReturn: false }) ?? req) {
    size += Buffer.byteLength(chunk as Buffer | string)
    if (size > MEMORY_REQUEST_MAX_BYTES) return undefined
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string))
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

export function registerPluginAssistantMemoryRoutes(ctx: unknown, options: PluginAssistantMemoryRouteOptions): PluginAssistantMemoryRoutePaths {
  const host = ctx as PluginAssistantMemoryRouteHost
  const namespace = normalizePluginNamespace(options.namespace)
  const listPath = normalizeRoutePrefix(options.routePrefix)
  const forgetPath = `${listPath}/forget`
  const store = options.store ?? getPluginAssistantMemoryStore({ namespace })
  const onError = options.onError ?? ((message: string) => { console.warn(`[${namespace}] 助手记忆接口：`, message) })

  const listHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'GET') { sendJson(res, 405, { error: '仅支持 GET。' }); return }
    try {
      sendJson(res, 200, { entries: store.list(), limits: assistantMemoryLimits() })
    } catch (error) {
      onError(`读取失败：${error instanceof Error ? error.message : 'unknown'}`)
      sendJson(res, 500, { error: '读取助手记忆失败，请稍后重试。' })
    }
  }

  const forgetHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'POST') { sendJson(res, 405, { error: '仅支持 POST。' }); return }
    if (!req.headers?.['content-type']?.startsWith('application/json')) {
      sendJson(res, 415, { error: '需要 JSON 请求。' })
      return
    }
    if (Number(req.headers['content-length']) > MEMORY_REQUEST_MAX_BYTES) {
      sendJson(res, 413, { error: '请求过大。' })
      return
    }
    const body = await readJsonObject(req)
    if (body === undefined) { sendJson(res, 400, { error: '请求格式不正确。' }); return }
    try {
      if (body.all === true) {
        store.clear()
        sendJson(res, 200, { ok: true, entries: store.list() })
        return
      }
      const keyCheck = validateAssistantMemoryKey(body.key)
      if (!keyCheck.ok) { sendJson(res, 400, { error: '请求参数不正确。' }); return }
      store.forget(keyCheck.value)
      sendJson(res, 200, { ok: true, entries: store.list() })
    } catch (error) {
      onError(`保存失败：${error instanceof Error ? error.message : 'unknown'}`)
      sendJson(res, 500, { ok: false, error: '保存助手记忆失败，请稍后重试。' })
    }
  }

  const register = (path: string, handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>): void => {
    host.effect(() => host.webServer.register({
      kind: 'exact',
      path,
      handler: (req, res) => {
        void handle(req, res).catch(error => {
          onError(`${path} 处理失败：${error instanceof Error ? error.message : 'unknown'}`)
          sendJson(res, 500, { error: '助手记忆暂时不可用，请稍后重试。' })
        })
      },
    }), `${namespace}: ${path}`)
  }

  register(listPath, listHandler)
  register(forgetPath, forgetHandler)
  return { list: listPath, forget: forgetPath }
}