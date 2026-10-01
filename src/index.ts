import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-user-approval'
import { homedir } from 'node:os'
import { join } from 'node:path'
import z from 'schemastery'
import { DockerAdapter } from './docker-adapter.ts'
import { SshRemoteAdapter } from './ssh-adapter.ts'
import { RemoteExecService } from './service.ts'
import { registerTools } from './tools.ts'
import { registerToolRouting } from './tool-routing.ts'
import { compileCommandPolicy, type CommandPolicy } from './command-policy.ts'
import { SshProfiles } from './ssh-profiles.ts'
import { registerVisualization } from './visualization.ts'
import { SshHostTrust } from './ssh-host-trust.ts'
import { ConnectionStore } from './connection-store.ts'
import { AgentTraceStore } from './agent-trace-store.ts'
import { loadHostOverlay, overlayConfigFields } from '#overlay'

/** Stable cordis plugin name. */
export const name = 'remote-exec'

/** Services required by the host half. */
export const inject = ['connection', 'webServer', 'tools', 'webRuntime', 'sessions']

export interface Config {
  /** Default: 'blacklist' (unlisted commands run); 'auto' (read-only runs, mutations need approval) | 'approve-all' | 'allow-all' */
  commandPolicy?: CommandPolicy
  /** Extra regexes treated as read-only (applied case-insensitively). */
  readOnlyPatterns?: string[]
  /** Extra regexes that always require approval (win over read-only). */
  dangerousPatterns?: string[]
  /** Extra regexes that hard-reject without an approval prompt (win over everything). */
  denyPatterns?: string[]
  /** Wall-clock budget for one command execution. */
  execTimeoutMs?: number
  /** Cap on the output kept per execution (truncated with a notice). */
  maxOutputChars?: number
  /** Accept keystrokes typed into the browser terminal (default: true). */
  allowTerminalInput?: boolean
}

export const Config: z<Config> = z.object({
  commandPolicy: z.union(['blacklist', 'auto', 'approve-all', 'allow-all'] as const).default('blacklist'),
  readOnlyPatterns: z.array(z.string()).default([]),
  dangerousPatterns: z.array(z.string()).default([]),
  denyPatterns: z.array(z.string()).default([]),
  execTimeoutMs: z.number().min(1000).default(120_000),
  maxOutputChars: z.number().min(1000).default(40_000),
  allowTerminalInput: z.boolean().default(true),
  ...overlayConfigFields(),
} as Record<string, unknown>) as z<Config>

/**
 * Host entry: isolated conversation services, agent tools and browser transport.
 */
export function apply(ctx: Context, config?: Config): void {
  const dataDir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'remote-exec')
  const overlay = loadHostOverlay(config, dataDir)
  const sshTrust = new SshHostTrust()
  const sshProfiles = new SshProfiles()
  const services = new Map<string, RemoteExecService>()
  const removed = new Set<string>()
  const serviceFor = (sessionId: string): RemoteExecService => {
    if (!sessionId || removed.has(sessionId)) throw new Error('请先选择有效的 DSH 对话')
    const existing = services.get(sessionId)
    if (existing) return existing
    const sessions = ctx.get('sessions') as { get(id: string): unknown }
    if (!sessions?.get(sessionId)) throw new Error('请先选择有效的 DSH 对话')
    const events = { emit(event: string, payload?: object) { (ctx.emit as Function)(event, { ...payload, conversationId: sessionId }) } } as Context
    const service = new RemoteExecService(events, {
      store: new ConnectionStore(sessionId), traces: new AgentTraceStore(sessionId), sshProfiles,
      execTimeoutMs: config?.execTimeoutMs,
      maxOutputChars: config?.maxOutputChars,
      sshTrust,
      overlay: overlay?.available ? overlay : undefined,
    })
    service.registerAdapter(new SshRemoteAdapter())
    service.registerAdapter(new DockerAdapter())
    if (overlay?.available) service.registerAdapter(overlay.createAdapter())
    services.set(sessionId, service)
    return service
  }
  const commandPolicy = compileCommandPolicy({
    policy: config?.commandPolicy ?? 'blacklist',
    readOnlyPatterns: config?.readOnlyPatterns ?? [],
    dangerousPatterns: config?.dangerousPatterns ?? [],
    denyPatterns: config?.denyPatterns ?? [],
  })
  registerTools(ctx, agent => {
    const session = (agent as {session?: {id?: string}})?.session
    return serviceFor(session?.id || '')
  }, commandPolicy, overlay?.available ? overlay : undefined)
  overlay?.registerTools(ctx, agent => {
    const session = (agent as {session?: {id?: string}})?.session
    return serviceFor(session?.id || '')
  })
  registerToolRouting(ctx, overlay?.available ? overlay : undefined)
  const disposeVisualization = registerVisualization(ctx, {
    sshProfiles,
    overlay,
    serviceFor,
    commandPolicy,
    allowTerminalInput: config?.allowTerminalInput ?? true,
  })

  const stopRemoved = (ctx.on as Function)('api-session/removed', (id: string) => {
    // 只清内存状态，**不删磁盘持久化文件**。
    // api-session/removed 可能发生在：用户关闭对话 / session 过期 / 插件被卸载或重装。
    // 其中后两种场景下删磁盘会导致重装丢连接记录——所以磁盘文件只在用户显式删除连接时才移除。
    removed.add(id); const service = services.get(id); services.delete(id); void service?.dispose()
  })
  ctx.effect(() => () => {
    stopRemoved()
    disposeVisualization()
    for (const service of services.values()) void service.dispose()
    services.clear()
    overlay?.dispose()
  }, 'remote-exec: dispose service and visualization')

  console.log(`[remote-exec] host half mounted (SSH / Docker${overlay?.available ? ` / ${overlay.kind}` : ''})`)
}
