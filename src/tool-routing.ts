import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import type { HostOverlay } from './overlay-api.ts'

export const SSH_TOOL_GUIDANCE = `主机地址、IP 或 SSH 账号指 SSH：仅用户要求时 remote_connect，之后复用返回的 id。断线继续用原 id，插件会重连，不要 remote_connect。service=current 指用户当前可见终端。密码只放连接参数。指纹变更则停止，不要另开终端。Docker：有主机才带 host；本机省略 host。先 list 再按 containerId 创建，不要猜名或 127.0.0.1。
命令用 remote_exec，purpose 必填。human_control 立即停止，勿重试或另开终端；交还后续写前先读记录。步骤与参数见 remote_help。`

/** A narrow routing guard, not a general shell parser or a security boundary. */
export function externalRemoteCommand(name: string, args: unknown): boolean {
  if (!['pwsh', 'bash', 'shell', 'exec_command'].includes(name)) return false
  const value = args as { command?: unknown; cmd?: unknown } | null
  const command = value?.command ?? value?.cmd
  if (typeof command !== 'string') return false
  return /(?:^|[;&|\r\n])\s*(?:ssh(?:\.exe)?\s|kubectl(?:\.exe)?\s+(?:(?:--?[^\s]+)(?:\s+[^\s]+)?\s+)*exec\b)/i.test(command)
}

interface PromptAssembly {
  readonly contexts: readonly { name: string; text: string }[]
}

export function registerToolRouting(ctx: Context, overlay?: HostOverlay): void {
  const guidance = overlay?.routingText ? `${overlay.routingText}\n${SSH_TOOL_GUIDANCE}` : SSH_TOOL_GUIDANCE
  const host = ctx as unknown as {
    on(name: string, listener: (assembly: PromptAssembly, scope: unknown, next: () => Promise<PromptAssembly>) => Promise<PromptAssembly>): void
  }
  host.on('system-prompt/assemble', async (_assembly, _scope, next) => {
    const settled = await next()
    if (settled.contexts.some(item => item.name === 'remote-exec:remote-routing')) return settled
    return {
      ...settled,
      contexts: [...settled.contexts, { name: 'remote-exec:remote-routing', text: guidance }],
    }
  })
  ctx.on('tools/pre-execute', async (exec: ToolExecution, next: () => Promise<PreToolDecision>) => {
    if (!externalRemoteCommand(exec.name, exec.arguments)) return next()
    return { kind: 'deny', reason: overlay?.denyReason || 'Do not retry through another tool. 远程终端用本插件：SSH remote_connect，主机上的容器 docker_list_containers / docker_create_terminal。' }
  }, { prepend: true })
}
