import { prepareBatchTarget, executeBatchTarget, runBatch, type BatchTarget } from './batch-execution.ts'
import { searchServices } from './service-search.ts'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import { decideAgentCommand, type CompiledCommandPolicyConfig } from './command-policy.ts'
import type { RemoteExecService } from './service.ts'
import { waitWithSignal, TakenOverError, type Lease } from './terminal-control.ts'
import { parsePurpose } from './agent-trace-store.ts'
import { readToolGuide } from './tool-guide.ts'
import type { HostOverlay } from './overlay-api.ts'

type Execution = { agent?: unknown; signal?: AbortSignal }
export type ApprovalVerdict = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
interface ApprovalLike { effectivePolicy?(session: unknown): string; request(req: { agent?: unknown; toolName: string; reason: string; signal?: AbortSignal }): Promise<ApprovalVerdict> }
const TRACE_RETENTION = 'remote_trace_summary'

/** Only authoritative host services may grant full access, never tool arguments. */
export function hostFullAccess(ctx: Context, agent: unknown, approval: ApprovalLike): boolean {
  const session = (agent as { session?: unknown } | undefined)?.session
  if (!session) return false
  try {
    const sandbox = ctx.get('sandboxPolicy') as { resolve?(request: { session: unknown }): { mode?: string } } | undefined
    return approval.effectivePolicy?.(session) === 'never'
      && sandbox?.resolve?.({ session }).mode === 'danger-full-access'
  } catch { return false }
}

export function createToolHandlers(ctx: Context, service: RemoteExecService, policy: CompiledCommandPolicyConfig, overlay?: HostOverlay) {
  const resolveTarget = async (args: { service?: string; serviceId?: string }, exec: Execution): Promise<string> => {
    if (exec.agent == null) throw new Error('Host agent identity is unavailable')
    if (exec.signal?.aborted) throw exec.signal.reason
    const requested = args.serviceId ?? args.service
    const rows = service.list().sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))
    const current = ['current','当前','当前终端','这个终端'].includes(requested || '')
    if (requested && !current) {
      const row = rows.find(row => row.id === requested)
      if (!row) throw new Error('Unknown service; list remote_services first')
      return row.id
    }
    const active = rows.find(row => row.active)
    if (active) return active.id
    if (current) throw new Error('当前没有可见终端，请先在此对话显示目标终端')
    if (rows.length === 1) return rows[0].id
    throw new Error('No unambiguous current terminal. Use remote_services and specify service; ask the user if target is unclear.')
  }
  const approve = async (id: string, text: string, exec: Execution, lease: Lease, raw = false, aiRisk = false) => {
    service.checkLease(id, lease)
    if (exec.signal?.aborted) throw exec.signal.reason
    // AI can raise risk, but cannot bypass the code's read-only classification.
    // The strict verdict drops administrator-supplied read-only patterns so a
    // misconfigured allowlist cannot whitelist a destructive command.
    const verdict = decideAgentCommand(text, policy)
    // Destructive commands are rejected outright: no approval prompt, no execution.
    if (verdict === 'deny') {
      const updateRisk = service.showCommandRisk(id, text)
      updateRisk('denied')
      throw new Error(`命令被策略硬性拒绝（毁灭性操作，无审批通道）：${JSON.stringify(text)}。不要重试、拆分或换终端绕过；如确需执行，请用户手动操作。`)
    }
    if ((policy.policy !== 'blacklist' && (raw || aiRisk)) || verdict === 'approve') {
      const updateRisk = service.showCommandRisk(id, text)
      try {
      let approval: ApprovalLike | undefined
      try { approval = ctx.get('approval') as ApprovalLike | undefined } catch { /* unavailable */ }
      if (!approval) throw new Error('Approval service unavailable; nothing was executed')
      const signal = exec.signal ? AbortSignal.any([exec.signal, lease.signal]) : lease.signal
      const fullAccess = hostFullAccess(ctx, exec.agent, approval)
      const verdict = fullAccess ? 'allowed-once' : await waitWithSignal(approval.request({ agent: exec.agent, toolName: raw ? 'remote_terminal' : 'remote_exec', reason: `【需人工确认：批量或递归删除】${raw ? 'terminal input' : 'run'} on ${id}: ${JSON.stringify(text)}`, signal }), signal)
      if (verdict !== 'allowed-once') throw new Error(`Command not approved (${verdict})`)
      service.checkLease(id, lease)
      updateRisk(fullAccess ? 'full-access' : 'approved')
      } catch (error) { updateRisk('blocked'); throw error }
    }
    service.checkLease(id, lease)
    if (exec.signal?.aborted) throw exec.signal.reason
  }
  const command = async (args: { service?: string; serviceId?: string; command: string; timeout_ms?: number; risk?: string; purpose?: unknown }, exec: Execution, focus = true) => {
    if (typeof args.command !== 'string' || !args.command.trim()) throw new Error('Command is required')
    const purpose = parsePurpose(args.purpose)
    const id = await resolveTarget(args, exec)
    try {
      const lease = service.acquire(id, exec.agent)
      await approve(id, args.command, exec, lease, false, args.risk !== undefined && args.risk !== 'read-only')
      return { serviceId: id, ...(await service.exec(id, args.command, { source: 'agent', lease, focus, signal: exec.signal, timeoutMs: args.timeout_ms, purpose })) }
    } catch (error) { if (error instanceof TakenOverError) error.serviceId = id; throw error }
  }
  return {
    remote_help: async (args: { topic?: unknown } = {}) => readToolGuide(args.topic, overlay?.guide),
    remote_connect: async (args: { host?: unknown; port?: unknown; user?: unknown; password?: unknown; name?: unknown; rememberPassword?: unknown }, exec: Execution) => {
      if (typeof args.host !== 'string') throw new Error('host is required')
      if (args.port !== undefined && (typeof args.port !== 'number' || !Number.isInteger(args.port))) throw new Error('port must be an integer')
      if (args.user !== undefined && typeof args.user !== 'string') throw new Error('user must be text')
      if (args.password !== undefined && typeof args.password !== 'string') throw new Error('password must be text')
      if (args.name !== undefined && typeof args.name !== 'string') throw new Error('name must be text')
      if (args.rememberPassword !== undefined && typeof args.rememberPassword !== 'boolean') throw new Error('rememberPassword must be boolean')
      if (args.rememberPassword === true && typeof args.password !== 'string') throw new Error('记住密码需要密码认证；现有连接请使用 remote_remember_password')
      const host = args.host
      const port = args.port as number | undefined
      const user = args.user as string | undefined
      const password = args.password as string | undefined
      const name = args.name as string | undefined
      const reused = await reuseOfflineSsh(service, { host, port, user, password, rememberPassword: args.rememberPassword === true, signal: exec.signal })
      if (reused) return reused
      const row = await service.createSsh({ host, port, user, password, name }, exec.signal, true)
      const saved = args.rememberPassword === true ? await service.rememberSshPassword(row.id) : undefined
      return { ...row, reused: false, newSession: true, ...saved }
    },
    docker_list_containers: async (args: { host?: unknown; port?: unknown; user?: unknown; password?: unknown }, exec: Execution) => {
      if (args.host === undefined) {
        if (args.port !== undefined || args.user !== undefined || args.password !== undefined) throw new Error('本机容器不要填写主机；远程请提供 host')
        const containers = await service.listDockerContainers({ engine: true }, exec.signal)
        return { engine: true, containers, instruction: '用返回的 containerId 调用 docker_create_terminal，不要猜容器名' }
      }
      if (typeof args.host !== 'string' || !args.host.trim()) throw new Error('host is required；本机容器请省略 host，不要填 127.0.0.1')
      const target = sshArgs(args)
      const containers = await service.listDockerContainers(target, exec.signal)
      return { host: target.host, port: target.port ?? 22, user: target.user, containers, instruction: '用返回的 containerId 调用 docker_create_terminal，不要猜容器名' }
    },
    docker_create_terminal: async (args: { host?: unknown; port?: unknown; user?: unknown; password?: unknown; name?: unknown; rememberPassword?: unknown; containerId?: unknown; containerName?: unknown }, exec: Execution) => {
      if (typeof args.containerId !== 'string' || !args.containerId.trim()) throw new Error('containerId is required；先 docker_list_containers')
      if (args.containerName !== undefined && typeof args.containerName !== 'string') throw new Error('containerName must be text')
      if (args.name !== undefined && typeof args.name !== 'string') throw new Error('name must be text')
      if (args.host === undefined) {
        if (args.port !== undefined || args.user !== undefined || args.password !== undefined || args.rememberPassword === true) throw new Error('本机容器不要填写主机或密码')
        const reused = await reuseOfflineDocker(service, { engine: true, containerId: args.containerId, rememberPassword: false, signal: exec.signal })
        if (reused) return reused
        const row = await service.createDocker({ engine: true, name: typeof args.name === 'string' ? args.name : undefined, containerId: args.containerId, containerName: args.containerName }, exec.signal, true)
        return { ...row, reused: false, newSession: true, instruction: '用此 serviceId 执行，勿再创建' }
      }
      if (typeof args.host !== 'string' || !args.host.trim()) throw new Error('host is required；本机容器请省略 host，不要填 127.0.0.1')
      const target = sshArgs(args)
      const reused = await reuseOfflineDocker(service, { ...target, containerId: args.containerId, rememberPassword: args.rememberPassword === true, signal: exec.signal })
      if (reused) return reused
      const row = await service.createDocker({ ...target, containerId: args.containerId, containerName: args.containerName }, exec.signal, true)
      const saved = args.rememberPassword === true ? await service.rememberSshPassword(row.id) : undefined
      return { ...row, reused: false, newSession: true, ...saved, instruction: '用此 serviceId 执行，勿再创建' }
    },
    remote_remember_password: async (args: {serviceId?: string; service?: string}, exec: Execution) => {
      const id = await resolveTarget({ serviceId: args.serviceId, service: args.service ?? 'current' }, exec)
      return {serviceId:id,...await service.rememberSshPassword(id)}
    },
    remote_services: async (args: { query?: string } = {}) => searchServices(service.list(), args.query),
    remote_history: async (args: any, exec: Execution) => {
      const id = await resolveTarget(args, exec)
      return service.historyOf(id, exec.agent, args.cursor)
    },
    remote_trace_summary: async (args: any, exec: Execution) => {
      const id = await resolveTarget(args, exec)
      if (typeof args.runId !== 'string' || !args.runId.trim()) throw new Error('runId is required')
      const entries = service.summarizeAgentTrace(id, args.runId, args.summary)
      return { serviceId: id, runId: args.runId, saved: true, summary: entries.find(row => row.runId === args.runId)?.summary }
    },
    remote_exec: async (args: any, exec: Execution) => {
      const result = await command(args, exec)
      return { serviceId: result.serviceId, runId: result.runId, output: result.output, exitCode: result.exitCode ?? null }
    },
    remote_exec_many: async (args: any, exec: Execution) => {
      if (args.commands !== undefined && args.serviceIds !== undefined) throw new Error('commands 与 serviceIds 不能混用')
      if (args.serviceIds !== undefined && (!Array.isArray(args.serviceIds) || args.serviceIds.length > 32 || args.serviceIds.some((id: unknown) => typeof id !== 'string' || !id.trim()))) throw new Error('Provide 1–32 terminal IDs')
      const entries = args.serviceIds !== undefined
        ? [...new Set(args.serviceIds as string[])].map(serviceId => ({serviceId,command:args.command,risk:args.risk,purpose:args.purpose})) : Array.isArray(args.commands) ? args.commands.map((entry: any) => ({...entry})) : args.commands
      if (!Array.isArray(entries) || !entries.length || entries.length > 32) throw new Error('Provide 1–32 commands')
      const results = new Array(entries.length)
      const valid: (BatchTarget & {index:number; entry:any; risky:boolean})[] = []
      for (const [index, entry] of entries.entries()) {
        try {
          if (typeof entry?.command !== 'string' || !entry.command.trim()) throw new Error('Command is required')
          const purpose = parsePurpose(entry.purpose)
          const id = await resolveTarget(entry, exec)
          const verdict = decideAgentCommand(entry.command, policy)
          if (verdict === 'deny') { service.showCommandRisk(id,entry.command)('denied'); throw new Error('命令被策略硬性拒绝') }
          valid.push({index,entry:{...entry,purpose},...prepareBatchTarget(service,id,exec.agent),risky:verdict !== 'run' || (policy.policy !== 'blacklist' && entry.risk !== undefined && entry.risk !== 'read-only')})
        } catch(error) { if (error instanceof Error && /purpose/.test(error.message)) throw error; results[index] = {error:error instanceof Error ? error.message : String(error),serviceId:entry?.serviceId ?? entry?.service} }
      }
      const risky = valid.filter(row=>row.risky)
      if (risky.length) {
        const updates = risky.map(row=>service.showCommandRisk(row.id,row.entry.command))
        try {
          const approval = ctx.get('approval') as ApprovalLike | undefined
          if (!approval) throw new Error('Approval service unavailable; nothing was executed')
          const full = hostFullAccess(ctx,exec.agent,approval)
          const signal = AbortSignal.any([...valid.map(row=>row.lease.signal), ...(exec.signal ? [exec.signal] : [])])
          const verdict = full ? 'allowed-once' : await waitWithSignal(approval.request({agent:exec.agent,toolName:'remote_exec_many',reason:'批量执行，请确认以下目标与命令：\n'+risky.map(row=>JSON.stringify({serviceId:row.id,command:row.entry.command})).join('\n'),signal}),signal)
          if (verdict !== 'allowed-once') throw new Error(`Command not approved (${verdict})`)
          updates.forEach(update=>update(full?'full-access':'approved'))
        } catch(error) {
          updates.forEach(update=>update('blocked'))
          for(const row of valid) results[row.index]={serviceId:row.id,error:error instanceof Error?error.message:String(error)}
          return results
        }
      }
      await runBatch(valid, async row => {
        try {
          const outcome = await executeBatchTarget(service, row, row.entry.command, {
            source:'agent', focus:row.index === 0, signal:exec.signal, timeoutMs:row.entry.timeout_ms, purpose:row.entry.purpose,
          })
          results[row.index] = {serviceId:row.id, ...outcome}
        } catch (error) { results[row.index] = pausedResult(error,service,row.entry) ?? {serviceId:row.id,error:error instanceof Error ? error.message : String(error),...runIdFields(error)} }
      })
      return results
    },
    remote_terminal: async (args: any, exec: Execution) => {
      const id = await resolveTarget(args, exec)
      if (args.action === 'open') {
        const lease = service.acquire(id, exec.agent)
        await waitWithSignal(service.connect(id, exec.signal), lease.signal)
        service.checkLease(id, lease, false)
        service.focus(id)
        return service.readTerminal(id, exec.agent)
      }
      if (args.action === 'read') return service.readTerminal(id, exec.agent, args.cursor, args.wait_ms ?? 0, exec.signal)
      if (!['release', 'start', 'input', 'interrupt'].includes(args.action)) throw new Error('Unknown terminal action')
      const lease = service.acquire(id, exec.agent)
      if (args.action === 'release') { service.release(id, lease); return { serviceId: id, control: service.controlOf(id) } }
      if (args.action === 'start') {
        if (typeof args.command !== 'string' || !args.command.trim()) throw new Error('command is required')
        const purpose = parsePurpose(args.purpose)
        await approve(id, args.command, exec, lease, false, args.risk !== undefined && args.risk !== 'read-only')
        return service.startInteractive(id, args.command, lease, purpose, exec.signal)
      }
      if (args.action === 'input') {
        if (typeof args.text !== 'string' || args.text.length > 40000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(args.text)) throw new Error('Input must be text without control keys; use interrupt for Ctrl+C')
        await approve(id, args.text + (args.enter ? '\r' : ''), exec, lease, true)
        await service.agentInput(id, lease, args.text, args.enter === true)
        return service.readTerminal(id, exec.agent, args.cursor, 1000, exec.signal)
      }
      if (args.action === 'interrupt') {
        if (exec.signal?.aborted) throw exec.signal.reason
        service.interrupt(id, lease)
        return service.readTerminal(id, exec.agent, args.cursor, 1000, exec.signal)
      }
      throw new Error('Unknown terminal action')
    },
  }
}

export const TOOL_DESCRIPTIONS = {
  remote_help: '读取调用细则。省略 topic 返回目录。',
  remote_services: '查本对话已有终端。query 可选。',
  remote_connect: '新建 SSH 终端。仅用户要求连接时调用。',
  docker_list_containers: '列出运行中的容器。省略 host 为本机；有地址才 SSH。',
  docker_create_terminal: '用列表返回的 containerId 进入容器。本机省略 host。',
  remote_remember_password: '保存当前 SSH 终端已使用的密码。',
  remote_history: '读取该终端的共用命令记录。',
  remote_trace_summary: '可选。把结论写入该次 runId。',
  remote_exec: '执行一条完整命令。purpose 必填。',
  remote_exec_many: '用 commands 对多个终端执行，最多 32 条。',
  remote_terminal: '交互动作：open、start、read、input、interrupt、release。',
} as const satisfies Record<keyof ReturnType<typeof createToolHandlers>, string>

export function registerTools(ctx: Context, source: RemoteExecService | ((agent: unknown) => RemoteExecService), policy: CompiledCommandPolicyConfig, overlay?: HostOverlay): void {
  const register = (name: keyof ReturnType<typeof createToolHandlers>, description: string, parameters: ParameterSchemaSpec) => ctx.tools.register(defineTool({
    name, description, parameters,
    output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
    async execute(args: any, exec: Execution): Promise<string> {
      if (name === 'remote_help') return readToolGuide(args?.topic, overlay?.guide)
      let service: RemoteExecService
      try { service = typeof source === 'function' ? source(exec.agent) : source } catch (error) { return JSON.stringify({error: error instanceof Error ? error.message : String(error)}) }
      const handlers = createToolHandlers(ctx, service, policy, overlay)
      try { const value = await handlers[name](args, exec); if (value && typeof value === 'object' && 'control' in value && (value as any).control?.mode === 'human') return JSON.stringify({ ...value, ...pauseFor((value as any).serviceId, service) }); return typeof value === 'string' ? value : JSON.stringify(value) }
      catch (error) { return JSON.stringify(pausedResult(error, service, args) ?? { error: error instanceof Error ? error.message : String(error), ...runIdFields(error), ...(error && typeof error === 'object' && 'serviceId' in error ? { serviceId: error.serviceId, instruction: '创建未完成，先检查此终端，勿自动再创建。' } : {}) }) }
    },
  }))
  register('remote_help', TOOL_DESCRIPTIONS.remote_help, { topic: { type: 'string' } })
  register('remote_services', TOOL_DESCRIPTIONS.remote_services, { query: { type: 'string' } })
  register('remote_connect', TOOL_DESCRIPTIONS.remote_connect, {
    host: { type: 'string', required: true }, port: { type: 'number' }, user: { type: 'string' }, password: { type: 'string' }, name: { type: 'string' }, rememberPassword: {type:'boolean'},
  })
  register('docker_list_containers', TOOL_DESCRIPTIONS.docker_list_containers, {
    host: { type: 'string' }, port: { type: 'number' }, user: { type: 'string' }, password: { type: 'string' },
  })
  register('docker_create_terminal', TOOL_DESCRIPTIONS.docker_create_terminal, {
    host: { type: 'string' }, port: { type: 'number' }, user: { type: 'string' }, password: { type: 'string' }, name: { type: 'string' }, rememberPassword: { type: 'boolean' }, containerId: { type: 'string', required: true }, containerName: { type: 'string' },
  })
  register('remote_remember_password', TOOL_DESCRIPTIONS.remote_remember_password, { service: { type: 'string' } })
  register('remote_history', TOOL_DESCRIPTIONS.remote_history, { service: { type: 'string' }, cursor: { type: 'number' } })
  register('remote_trace_summary', TOOL_DESCRIPTIONS.remote_trace_summary, {
    service: { type: 'string' }, runId: { type: 'string', required: true }, summary: { type: 'string', required: true },
  })
  const command: ParameterSchemaSpec = { purpose: { type: 'string', required: true }, risk: { type: 'string' }, service: { type: 'string' }, command: { type: 'string' as const, required: true }, timeout_ms: { type: 'number' as const } }
  register('remote_exec', TOOL_DESCRIPTIONS.remote_exec, command)
  register('remote_exec_many', TOOL_DESCRIPTIONS.remote_exec_many, {
    commands: { type: 'array', items: { type: 'object', properties: command, additionalProperties: false } },
  })
  register('remote_terminal', TOOL_DESCRIPTIONS.remote_terminal, {
    action: { type: 'string', required: true }, purpose: { type: 'string' }, service: { type: 'string' }, risk: { type: 'string' }, command: { type: 'string' }, text: { type: 'string' }, enter: { type: 'boolean' }, cursor: { type: 'number' }, wait_ms: { type: 'number' },
  })
}

function userMustHandle(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /需要输入密码|需要选择容器|HOST_KEY_CHANGED|HOST_KEY_UNTRUSTED|HOST_KEY_STORE_FAILED/.test(message)
}

function sshArgs(args: { host?: unknown; port?: unknown; user?: unknown; password?: unknown; name?: unknown; rememberPassword?: unknown }): { host: string; port?: number; user?: string; password?: string; name?: string; rememberPassword?: boolean } {
  if (typeof args.host !== 'string') throw new Error('host is required')
  if (args.port !== undefined && (typeof args.port !== 'number' || !Number.isInteger(args.port))) throw new Error('port must be an integer')
  if (args.user !== undefined && typeof args.user !== 'string') throw new Error('user must be text')
  if (args.password !== undefined && typeof args.password !== 'string') throw new Error('password must be text')
  if (args.name !== undefined && typeof args.name !== 'string') throw new Error('name must be text')
  if (args.rememberPassword !== undefined && typeof args.rememberPassword !== 'boolean') throw new Error('rememberPassword must be boolean')
  if (args.rememberPassword === true && typeof args.password !== 'string') throw new Error('记住密码需要密码认证；现有连接请使用 remote_remember_password')
  return { host: args.host, port: args.port, user: args.user, password: args.password, name: args.name, rememberPassword: args.rememberPassword }
}

async function reuseOfflineDocker(service: RemoteExecService, args: { engine?: true; host?: string; port?: number; user?: string; password?: string; containerId: string; rememberPassword: boolean; signal?: AbortSignal }): Promise<Record<string, unknown> | undefined> {
  const containerId = args.containerId.trim().toLowerCase()
  const offline = (item: { type?: string; status?: string; engine?: boolean; host?: string; port?: number; user?: string; containerId?: string }) => item.type === 'docker' && (item.status === 'offline' || item.status === 'error') && (item.containerId === containerId || item.containerId?.startsWith(containerId))
  const row = args.engine
    ? preferCurrent(service.list().filter(item => offline(item) && item.engine === true))
    : preferCurrent(service.list().filter(item => {
      const key = sshIdentity(args.host || '', args.port, args.user)
      return offline(item) && !item.engine && item.host === key.host && (item.port ?? 22) === key.port && (item.user || 'root') === key.user
    }))
  if (!row) return undefined
  try {
    if (typeof args.password === 'string') service.supplyConnection(row.id, { password: args.password })
    service.focus(row.id)
    await service.connect(row.id, args.signal)
    const saved = args.rememberPassword ? await service.rememberSshPassword(row.id) : undefined
    return { ...service.list().find(item => item.id === row.id), reused: true, newSession: false, ...saved, instruction: '用此 serviceId 执行，勿再创建' }
  } catch (error) {
    if (userMustHandle(error)) throw error
    return undefined
  }
}

function sshIdentity(host: string, port?: number, user?: string): { host: string; port: number; user: string } {
  return { host: host.trim().replace(/^\[|\]$/g, '').toLowerCase(), port: port ?? 22, user: user?.trim() || 'root' }
}

function preferCurrent<T extends { active?: boolean; lastUsed?: number }>(rows: T[]): T | undefined {
  return rows.sort((a, b) => Number(!!b.active) - Number(!!a.active) || (b.lastUsed || 0) - (a.lastUsed || 0))[0]
}

async function reuseOfflineSsh(service: RemoteExecService, args: { host: string; port?: number; user?: string; password?: string; rememberPassword: boolean; signal?: AbortSignal }): Promise<Record<string, unknown> | undefined> {
  const key = sshIdentity(args.host, args.port, args.user)
  const row = preferCurrent(service.list().filter(item => item.type === 'ssh' && (item.status === 'offline' || item.status === 'error') && item.host === key.host && (item.port ?? 22) === key.port && (item.user || 'root') === key.user))
  if (!row) return undefined
  try {
    if (typeof args.password === 'string') service.supplyConnection(row.id, { password: args.password })
    service.focus(row.id)
    await service.connect(row.id, args.signal)
    const saved = args.rememberPassword ? await service.rememberSshPassword(row.id) : undefined
    return { ...service.list().find(item => item.id === row.id), reused: true, newSession: false, ...saved }
  } catch (error) {
    if (userMustHandle(error)) throw error
    return undefined
  }
}

function runIdFields(error: unknown): Record<string, string> {
  const runId = error && typeof error === 'object' && 'runId' in error && typeof error.runId === 'string' ? error.runId : ''
  return runId ? { runId, retention: TRACE_RETENTION } : {}
}

function pauseFor(id: string | undefined, service: RemoteExecService) {
  const row = service.list().find(row => row.id === id)
  return { status: 'human_control', container: row?.containerName, serviceId: id, retryAfter: 'human_release',
    instruction: '用户正在操作。不要自动重试或另开终端；交还并要求继续后先读记录和输出。' }
}
function pausedResult(error: unknown, service: RemoteExecService, args?: any) {
  const id = error instanceof TakenOverError ? error.serviceId ?? args?.serviceId ?? args?.service : undefined
  return error instanceof TakenOverError ? { ...pauseFor(id, service), ...runIdFields(error) } : undefined
}
