import { ViewStateStore } from './workspace/view-state.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-user-approval'
import { remoteExecDir } from './dsh-home.ts'
import z from 'schemastery'
import { DockerAdapter } from './docker-adapter.ts'
import { DEFAULT_MAX_OUTPUT_CHARS } from './adapter.ts'
import { setStreamLogging } from './pty-stream.ts'
import { SshRemoteAdapter } from './ssh-adapter.ts'
import { RemoteExecService } from './service.ts'
import { registerTools, REMOTE_EXEC_AI_TOOL_NAMES } from './tools.ts'
import { installPluginChat } from './chat-kit/host/index.ts'
import { registerToolRouting } from './tool-routing.ts'
import { compileCommandPolicy } from './command-policy.ts'
import { AgentTransferManager } from './files/agent-transfer.ts'
import { SshProfiles } from './ssh-profiles.ts'
import { registerVisualization } from './visualization.ts'
import { SshHostTrust, type HostKeyPolicy } from './ssh-host-trust.ts'
import { ConnectionStore } from './connection-store.ts'
import { AgentTraceStore } from './agent-trace-store.ts'
import { OperationStore } from './foundation/operation-store.ts'
import { loadHostOverlay, overlayConfigFields } from '#overlay'
import { registerRemoteWindow } from './host/window.ts'
import { declareWorksetEntry } from './workset-declaration.ts'
import { connectionOptionTree } from './workset-connection-options.ts'
export { FileService } from './files/service.ts'
export type { FileServiceOptions } from './files/service.ts'
export type { FileHandle, FileCapabilities, FileEntry, FileWriteStage, FileRequest, FileTask, FileTransferTicket, FileTarget } from './files/contracts.ts'
export type { RemoteExecRuntime } from './adapter.ts'

/** Stable cordis plugin name. */
export const name = 'remote-exec'

/** Services required by the host half (see AGENTS.md → Host Route & Admission Conventions). */
// connection.authentication 是可选的子服务。注册路由时探测它，避免旧宿主因缺少子服务而无法启动。
export const inject = ['connection', 'webServer', 'tools', 'approval']

export interface Config {
  /** Extra regexes that hard-reject without an approval prompt (win over everything). */
  denyPatterns?: string[]
  /** Wall-clock budget for one command execution. */
  execTimeoutMs?: number
  /** Cap on the output kept per execution (truncated with a notice). 默认 4000：单次命令的输出直接进模型上下文，40k 会一次吃满。 */
  maxOutputChars?: number
  /** Accept keystrokes typed into the browser terminal (default: true). */
  allowTerminalInput?: boolean
  /** 给人侧保留完整输出日志（不截断，默认开）。只是回看副本，模型那份仍按 maxOutputChars。 */
  humanLog?: boolean
  /**
   * 未知主机策略。tofu（默认）与 OpenSSH 的 accept-new 一致：首次连接记录指纹。
   * strict 要求主机已在 known_hosts 或插件信任库里，否则直接拒绝。
   * 两种策略都会读取 ~/.ssh/known_hosts：命中即信任，指纹不一致直接拒绝（HOST_KEY_MISMATCH）。
   */
  hostKeyPolicy?: HostKeyPolicy
}

export const Config: z<Config> = z.object({
  denyPatterns: z.array(z.string()).default([]),
  execTimeoutMs: z.number().min(1000).default(120_000),
  maxOutputChars: z.number().min(1000).max(32_000).default(DEFAULT_MAX_OUTPUT_CHARS),
  allowTerminalInput: z.boolean().default(true),
  humanLog: z.boolean().default(true),
  hostKeyPolicy: z.union([z.const('tofu'), z.const('strict')]).default('tofu'),
  ...overlayConfigFields(),
} as Record<string, unknown>) as z<Config>

/**
 * Host entry: one shared workspace service (terminals span conversations), the
 * agent tools and the browser transport. Isolation comes from the host-injected
 * `actorKey`/`requestKey`, never from splitting service instances per chat.
 */
export function apply(ctx: Context, config?: Config): void {
  const dataDir = remoteExecDir()
  setStreamLogging(config?.humanLog !== false)
  const overlay = loadHostOverlay(config, dataDir)
  const sshTrust = new SshHostTrust(undefined, { policy: config?.hostKeyPolicy })
  const sshProfiles = new SshProfiles()
  const service = new RemoteExecService(ctx, {
    viewState: new ViewStateStore(), store: new ConnectionStore(), traces: new AgentTraceStore(), operations: new OperationStore(), sshProfiles,
    execTimeoutMs: config?.execTimeoutMs, maxOutputChars: config?.maxOutputChars, sshTrust,
    overlay: overlay?.available ? overlay : undefined,
  })
  service.registerAdapter(new SshRemoteAdapter())
  service.registerAdapter(new DockerAdapter())
  if (overlay?.available) service.registerAdapter(overlay.createAdapter())
  let agentTransfers: AgentTransferManager | undefined
  let disposeVisualization: (() => void) | undefined
  let disposeWindow: (() => void) | undefined
  const disposeStep = async (label: string, run: () => unknown): Promise<void> => {
    try { await run() }
    catch (error) { console.error(`[remote-exec] 释放失败（${label}）: ${error instanceof Error ? error.message : String(error)}`) }
  }
  ctx.effect(() => async () => {
    await disposeStep('window', () => disposeWindow?.())
    await disposeStep('visualization', () => disposeVisualization?.())
    await disposeStep('agent-transfers', () => agentTransfers?.dispose())
    await disposeStep('service', () => service.dispose())
    await disposeStep('overlay', () => overlay?.dispose())
  }, 'remote-exec: dispose service and visualization')

  const serviceFor = (_sessionId?: string): RemoteExecService => service

  const commandPolicy = compileCommandPolicy({
    denyPatterns: config?.denyPatterns ?? [],
  })
  agentTransfers = new AgentTransferManager({
    fileTarget: serviceId => service.fileTarget(serviceId),
  })
  const worksetTools = registerTools(ctx, agent => {
    const session = (agent as {session?: {id?: string}})?.session
    return serviceFor(session?.id || '')
  }, commandPolicy, overlay?.available ? overlay : undefined, agentTransfers)
  // 插件内嵌聊天框：公共装配层按插件标识与工具白名单自动注册 preset、会话路由和助手记忆。
  installPluginChat(ctx, {
    id: 'remote-exec',
    title: '远程终端助手',
    description: '查看终端连接与主机健康、执行远程命令、读写文件并检索执行记录，面向远程终端工作的助手。',
    personaPrefix: '你是远程终端插件内置的远程终端助手。',
    labels: { assistant: '远程终端助手', tool: '远程终端工具' },
    allowedTools: REMOTE_EXEC_AI_TOOL_NAMES,
    memory: {},
  })
  declareWorksetEntry(ctx, {
    plugin: 'dsh-remote-exec',
    group: '代码与执行',
    label: '远程执行',
    category: '远程执行',
    order: 30,
    tools: worksetTools,
    fields: [
      {
        // 连接目录作为业务字段：文件夹是纯分组，连接叶子带连接状态；值就是 service id。
        key: 'service',
        label: '终端连接',
        type: 'tree-select',
        description: '按连接目录选目标终端；括号里是该终端当前的连接状态。',
        arg: 'service',
        order: 0,
        options: () => connectionOptionTree({
          tree: service.treeSnapshot()?.tree,
          connections: service.list(),
        }),
      },
      {
        key: 'timeout_ms',
        label: '超时（毫秒）',
        type: 'number',
        description: '单条命令的墙钟预算；留空用插件默认。',
        min: 1000,
        max: 600_000,
        default: 120_000,
        arg: 'timeout_ms',
        tools: ['remote_exec'],
        order: 1,
      },
      {
        key: 'tail',
        label: '日志尾部行数',
        type: 'number',
        description: 'remote_log 默认读取的尾部行数。',
        min: 1,
        max: 5000,
        default: 200,
        arg: 'tail',
        tools: ['remote_log'],
        order: 2,
      },
      {
        key: 'purpose',
        label: '执行目的',
        type: 'text',
        description: '写入执行轨迹的用途说明。',
        maxLength: 200,
        arg: 'purpose',
        tools: ['remote_exec'],
        order: 3,
      },
    ],
  }, 'remote-exec: workset entry')
  overlay?.registerTools(ctx, agent => {
    const session = (agent as {session?: {id?: string}})?.session
    return serviceFor(session?.id || '')
  })
  registerToolRouting(ctx, overlay?.available ? overlay : undefined)
  let connectionContext = ctx
  ctx.inject?.(['connection', 'connection.authentication'], scope => {
    scope.effect(() => {
      connectionContext = scope
      return () => { if (connectionContext === scope) connectionContext = ctx }
    }, 'remote-exec: connection admission')
  })
  const connection = () => connectionContext.get('connection', false) as HostConnectionHandle | undefined
  disposeVisualization = registerVisualization(ctx, {
    connection,
    sshProfiles,
    overlay,
    serviceFor,
    commandPolicy,
    allowTerminalInput: config?.allowTerminalInput ?? true,
  })
  disposeWindow = registerRemoteWindow(ctx as unknown as Parameters<typeof registerRemoteWindow>[0], { connection })

  console.log(`[remote-exec] host half mounted (SSH / Docker${overlay?.available ? ` / ${overlay.kind}` : ''})`)
}
