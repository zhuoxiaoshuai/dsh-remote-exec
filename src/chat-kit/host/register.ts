import type { Context } from '@deepseek-ai/cordis'
import { sendJson, type JsonResponseLike } from './http.ts'
import {
  createPluginChatSession,
  hidePluginChatPresetFromRoster,
  type ChatAgentCreatorLike,
  type ChatAgentDefaultModelLike,
  type ChatAgentPresetRegistryLike,
  type ChatSideSessionDeps,
} from './session.ts'

/**
 * 插件入口一行的宿主侧接入：注册 `POST` 会话路由（供内嵌聊天框取一条新会话）并隐藏专用 preset。
 * 聊天界面与工具策略分别在 `chat-kit/client` 与 `createPluginChatToolPolicy`；这里不碰具体插件业务。
 */
export interface PluginChatHostConfig {
  /** 聊天会话使用的宿主 agent preset id。 */
  presetId: string
  /** 创建聊天会话的 HTTP 路由（POST）。 */
  routePath: string
  /** 会话工作目录（绝对路径）。 */
  directory: () => string
  /** 文案中的助手称呼，如「示例助手」。 */
  assistant?: string
  /** 服务端日志前缀，如 `[demo]`。 */
  logPrefix?: string
  /** 创建会话前等待宿主准备事项（如动态 preset 注册完成）。 */
  beforeCreate?: () => void | Promise<void>
  /** 挂载 preset 后、发布 Agent 前按本会话绑定工具白名单与记忆上下文。 */
  configureAgent?: (agentCtx: unknown) => void | Promise<void>
}

interface PluginChatRouteRequest {
  method?: string
}

interface PluginChatHostContext {
  webServer: {
    register(route: {
      kind: 'exact'
      path: string
      handler: (req: PluginChatRouteRequest, res: JsonResponseLike) => void
    }): () => void
  }
  get(name: string, strict?: boolean): unknown
  effect(callback: () => (() => void) | void, label?: string): unknown
  inject?(deps: string[], callback: (scope: Context) => void): unknown
}

export function registerPluginChatHost(ctx: Context, config: PluginChatHostConfig): void {
  const host = ctx as unknown as PluginChatHostContext
  const assistant = config.assistant ?? '插件助手'
  const logPrefix = config.logPrefix ?? '[plugin-chat]'

  host.effect(() => host.webServer.register({
    kind: 'exact',
    path: config.routePath,
    handler: (req, res) => {
      if (req.method !== 'POST') { sendJson(res, 405, { error: '仅支持 POST。' }); return }
      // 宿主 side 会话服务按需取用：旧宿主缺服务时路由返回 503，不回退普通会话。
      const agents = host.get('agents', false) as ChatAgentCreatorLike | undefined
      const agentPresets = host.get('agentPresets', false) as ChatAgentPresetRegistryLike | undefined
      const agentDefaultModel = host.get('agentDefaultModel', false) as ChatAgentDefaultModelLike | undefined
      const side: ChatSideSessionDeps = { agents, agentPresets, agentDefaultModel }
      const onError = (message: string): void => { console.warn(`${logPrefix} 创建${assistant}会话失败。`, message) }
      void createPluginChatSession({
        presetId: config.presetId,
        directory: config.directory,
        assistant,
        ...(config.beforeCreate === undefined ? {} : { beforeCreate: config.beforeCreate }),
        ...(config.configureAgent === undefined ? {} : { configureAgent: config.configureAgent }),
      }, { side, onError })
        .then(result => { sendJson(res, result.status, result.body) })
        .catch(error => {
          onError(error instanceof Error ? error.message : 'unknown')
          sendJson(res, 503, { error: `创建${assistant}会话失败，请稍后重试。` })
        })
    },
  }), `${config.presetId}: chat session route`)

  // 插件自带聊天框的 preset 只供面板内部使用：从普通会话 preset 列表隐藏，
  // resolve/mount 保持可用；宿主缺少 agentPresets 或旧宿主没有 ctx.inject 时静默跳过。
  const injectService = host.inject
  if (typeof injectService === 'function') {
    injectService.call(ctx, ['agentPresets'], scope => {
      const restore = hidePluginChatPresetFromRoster(scope.get('agentPresets', false), config.presetId)
      if (restore !== undefined) scope.effect(() => restore, `${config.presetId}: hide chat preset from roster`)
    })
  }
}