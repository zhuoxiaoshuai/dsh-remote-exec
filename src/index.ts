import { ViewStateStore } from './workspace/view-state.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-user-approval'
import { remoteExecDir } from './dsh-home.ts'
import z from 'schemastery'
import { DockerAdapter } from './docker-adapter.ts'
import { DEFAULT_MAX_OUTPUT_CHARS } from './adapter.ts'
import { SshRemoteAdapter } from './ssh-adapter.ts'
import { RemoteExecService } from './service.ts'
import { registerTools } from './tools.ts'
import { registerToolRouting } from './tool-routing.ts'
import { compileCommandPolicy } from './command-policy.ts'
import { AgentTransferManager } from './files/agent-transfer.ts'
import { SshProfiles } from './ssh-profiles.ts'
import { registerVisualization } from './visualization.ts'
import { SshHostTrust } from './ssh-host-trust.ts'
import { ConnectionStore } from './connection-store.ts'
import { AgentTraceStore } from './agent-trace-store.ts'
import { OperationStore } from './foundation/operation-store.ts'
import { loadHostOverlay, overlayConfigFields } from '#overlay'
import { registerRemoteWindow } from './host/window.ts'
import { effectWorksetDeclaration } from './workset.ts'
export { FileService } from './files/service.ts'
export type { FileServiceOptions } from './files/service.ts'
export type { FileHandle, FileCapabilities, FileEntry, FileWriteStage, FileRequest, FileTask, FileTransferTicket, FileTarget } from './files/contracts.ts'
export type { RemoteExecRuntime } from './adapter.ts'

/** Stable cordis plugin name. */
export const name = 'remote-exec'

/** Services required by the host half (see AGENTS.md → Host Route & Admission Conventions). */
// 不要把 connection.authentication 写进 inject：dsh 0.2.2-rc.5 的 connection 服务已没有该
// 嵌套服务，硬注入会让 cordis 判定依赖缺失而不加载整个宿主半（窗口路由与终端 WS 全部 404）。
// 需要 connection 时统一用 ctx.get('connection')，它不走 inject 校验，新旧宿主都能工作。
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
}

export const Config: z<Config> = z.object({
  denyPatterns: z.array(z.string()).default([]),
  execTimeoutMs: z.number().min(1000).default(120_000),
  maxOutputChars: z.number().min(1000).max(32_000).default(DEFAULT_MAX_OUTPUT_CHARS),
  allowTerminalInput: z.boolean().default(true),
  ...overlayConfigFields(),
} as Record<string, unknown>) as z<Config>

/**
 * Host entry: one shared workspace service (terminals span conversations), the
 * agent tools and the browser transport. Isolation comes from the host-injected
 * `actorKey`/`requestKey`, never from splitting service instances per chat.
 */
export function apply(ctx: Context, config?: Config): void {
  const dataDir = remoteExecDir()
  const overlay = loadHostOverlay(config, dataDir)
  const sshTrust = new SshHostTrust()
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

/** 只登记真正接受 `service` 的工具；没有目标参数的工具硬塞进来会被 guard 误拦。 */
function worksetTools(ctx: Context): readonly string[] {
  return ctx.tools.definitions()
    .filter(tool => {
      const schema = tool.parameters as { properties?: Record<string, unknown> } | undefined
      return schema?.properties !== undefined && Object.prototype.hasOwnProperty.call(schema.properties, 'service')
    })
    .map(tool => tool.name)
}
  const commandPolicy = compileCommandPolicy({
    denyPatterns: config?.denyPatterns ?? [],
  })
  agentTransfers = new AgentTransferManager({
    fileTarget: serviceId => service.fileTarget(serviceId),
  })
  registerTools(ctx, agent => {
    const session = (agent as {session?: {id?: string}})?.session
    return serviceFor(session?.id || '')
  }, commandPolicy, overlay?.available ? overlay : undefined, agentTransfers)
  effectWorksetDeclaration(ctx, {
    plugin: 'dsh-remote-exec',
    group: '代码与执行',
    label: '远程执行',
    category: '远程执行',
    order: 30,
    tools: worksetTools(ctx),
    instanceArg: 'service',
    instances: () => service.list().map(item => ({
      id: item.id,
      label: item.name || item.id,
      environment: item.status,
    })),
    fields: [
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
  disposeVisualization = registerVisualization(ctx, {
    sshProfiles,
    overlay,
    serviceFor,
    commandPolicy,
    allowTerminalInput: config?.allowTerminalInput ?? true,
  })
  disposeWindow = registerRemoteWindow(ctx as unknown as Parameters<typeof registerRemoteWindow>[0])

  console.log(`[remote-exec] host half mounted (SSH / Docker${overlay?.available ? ` / ${overlay.kind}` : ''})`)
}
