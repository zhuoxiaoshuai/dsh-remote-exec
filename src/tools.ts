import { prepareBatchTarget, executeBatchTarget, runBatch, type ExecutableBatchTarget, type BatchTarget } from './batch-execution.ts'
import type { OperationPreparation } from './foundation/operation-store.ts'
import { connectionFolders, folderSummaries, resolveSelectors, searchServices } from './service-search.ts'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'
import type {} from '@deepseek-ai/dsh-user-approval'
import { STATS_SUMMARY_MIN_LINES, TRUNCATED_MARKER, type ExecStats } from './adapter.ts'
import { commandJobs, startCommandJob } from './command-job.ts'
import { advanceAgentLine, decideCommand, type CompiledCommandPolicyConfig } from './command-policy.ts'
import type { RemoteExecService } from './service.ts'
import type { AgentTransferManager, TransferPreview, TransferStatus } from './files/agent-transfer.ts'
import { waitWithSignal, TakenOverError, type Lease } from './terminal-control.ts'
import { parsePurpose } from './agent-trace-store.ts'
import {
  HUMAN_CONTROL_INSTRUCTION,
  PARTIAL_FAILURE_INSTRUCTION,
  toolFailure,
} from './receipt.ts'
import { readToolGuide } from './tool-guide.ts'
import { runRemoteExecHelp } from './ai-help.ts'
import { execCallView, execMeta, execResultView } from './exec-presentation.ts'
import { buildLogCommand, fitLogReceipt, parseLogOutput } from './log-query.ts'
import { optionalTaskId, resolveTaskId } from './task-id.ts'
import { batchRowBudget, fitPreviewBudget, fitText, TERMINAL_TOOL_CHARS } from './context-budget.ts'
import type { HostOverlay } from './overlay-api.ts'
import type { ExecutionLane } from './contracts.ts'

type Execution = { agent?: unknown; signal?: AbortSignal; callId?: string; rootCallId?: string }
export type ApprovalVerdict = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
interface ApprovalLike {
  request(req: { agent?: unknown; toolName: string; reason: string; signal?: AbortSignal }): Promise<ApprovalVerdict>
}
const TRACE_RETENTION = 'remote_trace_summary'
const TEMPORARY_NOTICE = '临时会话执行：在源连接传输上的独立 Shell 执行，从默认目录开始，不保留原终端 cwd/环境变量，输出未写入插件终端。'

/** 与 DSH createUserMessage 相同的消息形状；本地构造避免插件新增运行时依赖。 */
interface PluginMessage {
  readonly id: string
  readonly role: 'user'
  readonly content: ReadonlyArray<{ readonly type: 'text'; readonly text: string }>
  readonly source: { readonly kind: 'plugin'; readonly plugin: string }
}
function pluginMessage(text: string): PluginMessage {
  return Object.freeze({
    id: randomUUID(),
    role: 'user' as const,
    content: Object.freeze([Object.freeze({ type: 'text' as const, text })]),
    source: Object.freeze({ kind: 'plugin' as const, plugin: 'dsh-remote-exec' }),
  })
}

export function createToolHandlers(ctx: Context, service: RemoteExecService, policy: CompiledCommandPolicyConfig, overlay?: HostOverlay, transfers?: AgentTransferManager) {
  const approveTransfer = async (toolName: 'remote_file_upload' | 'remote_file_download', preview: TransferPreview, exec: Execution, overwrite: boolean): Promise<void> => {
    if (exec.signal?.aborted) throw exec.signal.reason
    const approval = ctx.approval as ApprovalLike | undefined
    if (!approval) throw new Error('FILE_APPROVAL_UNAVAILABLE: 宿主未提供人工审批服务，文件传输未获批准')
    const direction = preview.direction === 'upload' ? '上传' : '下载'
    const verdict = await approval.request({
      agent: exec.agent,
      toolName,
      reason: [
        `AI 请求${direction}文件，需要人工批准。`,
        `本地路径：${preview.localPath}`,
        `远端路径：${preview.remotePath}`,
        `大小：${preview.size} 字节`,
        `覆盖已有目标：${overwrite ? '是' : '否'}`,
      ].join('\n'),
      signal: exec.signal,
    })
    if (exec.signal?.aborted) throw exec.signal.reason
    if (verdict === 'rejected') throw new Error('FILE_APPROVAL_REJECTED: 用户拒绝文件传输')
    if (verdict === 'cancelled') throw new Error('FILE_APPROVAL_CANCELLED: 文件传输审批已取消')
    if (verdict !== 'allowed-once') throw new Error(`FILE_APPROVAL_UNAVAILABLE: 文件传输未获批准（${verdict}）`)
  }
  /** 连接树目录：终端摘要与批量展开共用，避免各处各自遍历树。 */
  const treeRoots = () => service.treeSnapshot?.()?.tree.roots
  const resolveTarget = async (args: { service?: string; serviceId?: string }, exec: Execution): Promise<string> => {
    if (exec.agent == null) throw new Error('Host agent identity is unavailable')
    if (exec.signal?.aborted) throw exec.signal.reason
    const requested = args.serviceId ?? args.service
    const rows = service.list().sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))
    const current = ['current','当前','当前终端','这个终端'].includes(requested || '')
    if (requested && !current) {
      const row = rows.find(row => row.id === requested)
      if (row) return row.id
      // 单目标工具也认名称片段与目录路径，但只在唯一命中时采用；多命中一律按歧义拒绝，不替用户挑机器。
      const hit = resolveSelectors(rows, [requested], connectionFolders(treeRoots())).resolved[0]
      if (hit?.ids.length === 1) return hit.ids[0]
      if (hit && hit.ids.length > 1) throw new Error(`TARGET_AMBIGUOUS: ${requested} 命中 ${hit.ids.length} 个目标（${hit.ids.slice(0, 8).join(', ')}）；批量下发用 remote_exec_many 的 serviceIds/folders，单条请给具体 id`)
      throw new Error(`Unknown service: ${requested}. Available: ${rows.map(row => row.id).join(', ') || 'none'}; list remote_services first`)
    }
    // 省略 service / 写 current：用户正在看的终端优先，其次唯一「在线」终端；都不满足才要求显式指定。
    // 离线终端不参与唯一回退，否则 1 在线 + 1 离线会被误判为含糊。
    const visible = service.activeService?.()
    if (visible && rows.some(row => row.id === visible)) return visible
    const online = rows.filter(row => row.status === 'online')
    if (online.length === 1) return online[0].id
    throw new Error(`TARGET_AMBIGUOUS: no unambiguous current terminal (visible: ${visible ?? 'none'}, terminals: ${rows.map(row => `${row.id}(${row.status ?? 'unknown'})`).join(', ')}). Ask the user to focus a terminal or pass service explicitly.`)
  }
  const denyCatastrophic = (id: string, text: string, focus = true): void => {
    // 仅灾难性命令被硬性拒绝，其余命令与交互输入一律放行，不再弹审批。
    if (decideCommand(text, policy) !== 'deny') return
    const updateRisk = service.showCommandRisk(id, text, focus)
    updateRisk('denied')
    throw Object.assign(
      new Error(`命令被策略硬性拒绝（毁灭性操作，无审批通道）：${JSON.stringify(text)}。不要重试、拆分或换终端绕过；如确需执行，请用户手动操作。`),
      { code: 'POLICY_DENIED', sent: false, layer: 'prepare' },
    )
  }
  const approve = async (id: string, text: string, exec: Execution, lease: Lease) => {
    service.checkLease(id, lease)
    if (exec.signal?.aborted) throw exec.signal.reason
    denyCatastrophic(id, text, true)
    service.checkLease(id, lease)
    if (exec.signal?.aborted) throw exec.signal.reason
  }
  /**
   * Approval step shared by one-shot and interactive runs: mark the operation as
   * awaiting approval, ask, and record a refusal as a not-run operation. A lease
   * thunk is acquired inside the guard so a failed acquire is recorded as well.
   */
  const approveOperation = async (operationId: string, id: string, text: string, exec: Execution, lease: Lease | (() => Lease)): Promise<Lease> => {
    let held: Lease | undefined
    try {
      held = typeof lease === 'function' ? lease() : lease
      await service.operationApproval(operationId, true)
      await approve(id, text, exec, held)
      await service.operationApproval(operationId, false)
      return held
    } catch (error) {
      if (held) { try { service.release(id, held) } catch { /* 已被接管或终端已关闭 */ } }
      await service.rejectOperation(operationId, error instanceof Error ? error.message : String(error))
      if (error && typeof error === 'object') Object.assign(error, { runId: operationId, outcome: 'not-run' })
      throw error
    }
  }
  /** Temporary-channel commands hold no lease on the shared shell; only policy + approval bookkeeping apply. */
  const approveTemporaryOperation = async (operationId: string, id: string, text: string, exec: Execution): Promise<void> => {
    try {
      await service.operationApproval(operationId, true)
      if (exec.signal?.aborted) throw exec.signal.reason
      denyCatastrophic(id, text, false)
      await service.operationApproval(operationId, false)
    } catch (error) {
      await service.rejectOperation(operationId, error instanceof Error ? error.message : String(error))
      if (error && typeof error === 'object') Object.assign(error, { runId: operationId, outcome: 'not-run' })
      throw error
    }
  }
  /** 传输转入后台后，结束时主动唤醒发起它的 agent，避免模型反复轮询。 */
  const notifyTransfer = (status: TransferStatus, exec: Execution): void => {
    const agent = exec.agent as { followup?: (message: unknown) => void } | undefined
    if (typeof agent?.followup !== 'function') return
    const direction = status.direction === 'upload' ? '上传' : '下载'
    const outcome = status.status === 'succeeded' ? '完成' : '失败'
    const arrow = status.direction === 'upload' ? '→' : '←'
    const text = [
      `【文件${direction}${outcome}】`,
      `${status.localPath} ${arrow} ${status.path}`,
      `字节：${status.bytes}/${status.total}`,
      `传输 ID：${status.transferId}`,
      status.error ? `错误：${status.error}` : '',
      '无需再查询 remote_file_transfer_status，直接按结果继续。',
    ].filter(Boolean).join('\n')
    try {
      agent.followup(pluginMessage(text))
    } catch { /* agent 已结束，忽略 */ }
  }
  const command = async (args: { service?: string; serviceId?: string; command: string; timeout_ms?: number; purpose?: unknown; requestKey?: string; taskId?: string }, exec: Execution, focus = true) => {
    if (typeof args.command !== 'string' || !args.command.trim()) throw new Error('Command is required')
    const purpose = parsePurpose(args.purpose)
    const taskId = resolveTaskId(args.taskId)
    const id = await resolveTarget(args, exec)
    const lane = service.executionLane(id, exec.agent)
    let operationId: string | undefined
    let acquired: Lease | undefined
    try {
      const options = { source: 'agent' as const, actorKey: service.actorKeyFor(exec.agent, 'agent'), focus, signal: exec.signal, timeoutMs: args.timeout_ms, purpose, requestKey: args.requestKey, taskId, temporary: lane.temporary }
      const prepared = await service.prepareExecution(id, args.command, options)
      operationId = prepared.record.id
      const temporary = prepared.record.via === 'temporary'
      const execOptions = { ...options, temporary }
      if (prepared.duplicate) return toExecResult(id, await service.exec(id, args.command, execOptions), lane)
      if (temporary) {
        await approveTemporaryOperation(prepared.record.id, id, args.command, exec)
      } else {
        const lease = await approveOperation(prepared.record.id, id, args.command, exec, () => service.acquire(id, exec.agent))
        acquired = lease
      }
      return toExecResult(id, await service.exec(id, args.command, { ...execOptions, ...(acquired ? { lease: acquired } : {}), operationId: prepared.record.id }), lane)
    } catch (error) {
      if (operationId) {
        const receipt = await service.operationRecord(operationId)
        const settled = receipt && receipt.phase !== 'settled' && receipt.dispatch === 'not-started'
          ? await service.rejectOperation(operationId, 'AUTHORIZATION_NOT_COMPLETED', error instanceof TakenOverError ? 'cancelled' : 'not-run') : receipt
        if (error && typeof error === 'object') {
          Object.assign(error, {
            runId: operationId, taskId, outcome: settled?.outcome, operation: settled,
            ...(settled?.via === 'temporary' ? { via: 'temporary', ...(lane.reason ? { temporaryReason: lane.reason } : {}) } : {}),
          })
        }
      }
      if (error instanceof TakenOverError) error.serviceId = id
      // 执行期失败（超时/传输中断）按数据返回：带部分输出，AI 才能先核实再决定是否重试。
      if (isExecFailure(error)) return toExecResult(id, error, lane)
      throw error
    } finally {
      // 一次性执行结束就交还控制权：另一个对话随后可以正常执行，而不是一直看到 another agent。
      if (acquired) { try { service.release(id, acquired) } catch { /* 已被接管或终端已关闭 */ } }
    }
  }
  interface BatchPendingRow { index: number; entry: any; purpose?: string; taskId?: string; id: string; actorKey: string; lane: ExecutionLane }
  interface BatchValidRow {
    index: number; entry: any; purpose?: string; operationId: string; actorKey: string; taskId?: string;
    id: string; generation: number; lease?: Lease; temporary?: boolean; temporaryReason?: string;
  }
  /** 批量准入成功后逐条处理：重复请求直接复用回执，未被策略拒绝的才进入执行队列。 */
  const settleBatchRow = async (row: BatchPendingRow, prepared: OperationPreparation, exec: Execution, results: unknown[], valid: BatchValidRow[]): Promise<void> => {
    if ('error' in prepared) {
      results[row.index] = notRunResult(row.entry?.serviceId ?? row.entry?.service, prepared.error.message, undefined, undefined, 'BATCH_PREPARATION_FAILED', row.taskId)
      return
    }
    const operationId = prepared.record.id
    try {
      const temporary = prepared.record.via === 'temporary'
      if (prepared.duplicate) {
        results[row.index] = toExecResult(row.id, await service.exec(row.id, row.entry.command, { source: 'agent', actorKey: row.actorKey, purpose: row.purpose, timeoutMs: row.entry.timeout_ms, requestKey: row.entry.requestKey, taskId: row.taskId, temporary }), row.lane)
        return
      }
      if (decideCommand(row.entry.command, policy) === 'deny') {
        service.showCommandRisk(row.id, row.entry.command, !temporary)('denied')
        await service.rejectOperation(operationId, '命令被策略硬性拒绝')
        results[row.index] = notRunResult(row.id, '命令被策略硬性拒绝', operationId, 'not-run', 'POLICY_DENIED', row.taskId)
        return
      }
      if (temporary) {
        valid.push({ index: row.index, entry: { ...row.entry, purpose: row.purpose }, id: row.id, generation: service.executionGeneration(row.id), operationId, actorKey: row.actorKey, taskId: row.taskId, temporary: true, temporaryReason: row.lane.reason })
        return
      }
      let target: BatchTarget | undefined
      try {
        target = prepareBatchTarget(service, row.id, exec.agent)
        valid.push({ index: row.index, entry: { ...row.entry, purpose: row.purpose }, id: row.id, generation: target.generation, lease: target.lease, operationId, actorKey: row.actorKey, taskId: row.taskId })
      } catch (error) {
        if (target) { try { service.release(row.id, target.lease) } catch { /* 已接管或关闭 */ } }
        throw error
      }
    } catch(error) {
      const receipt = await service.operationRecord(operationId)
      if (receipt && receipt.phase !== 'settled' && receipt.dispatch === 'not-started') await service.rejectOperation(operationId, 'BATCH_PREPARATION_FAILED')
      results[row.index] = notRunResult(row.entry?.serviceId ?? row.entry?.service, error instanceof Error ? error.message : String(error), operationId, 'not-run', 'BATCH_PREPARATION_FAILED', row.taskId)
    }
  }
  return {
    remote_help: async (args: { topic?: unknown } = {}) => readToolGuide(args.topic, overlay?.guide),
    remote_exec_help: async (args: { topic?: unknown; query?: unknown } = {}) => runRemoteExecHelp(args, REMOTE_EXEC_HELP_TOOL_NAMES),
    remote_connect: async (args: Record<string, unknown>, exec: Execution) => {
      const target = sshArgs(args)
      const reused = target.jump || target.identityFile || target.authKind === 'publickey' || target.authKind === 'keyboard-interactive'
        ? undefined
        : await reuseOfflineSsh(service, { ...target, rememberPassword: target.rememberPassword === true, signal: exec.signal })
      if (reused) return reused
      const row = await service.createSsh(target, exec.signal, true, target.password !== undefined, typeof args.requestKey === 'string' ? args.requestKey : undefined, service.actorKeyFor(exec.agent, 'agent'))
      const saved = target.rememberPassword === true ? await service.rememberSshPassword(row.id) : undefined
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
    docker_create_terminal: async (args: { host?: unknown; port?: unknown; user?: unknown; password?: unknown; name?: unknown; rememberPassword?: unknown; containerId?: unknown; containerName?: unknown; requestKey?: unknown }, exec: Execution) => {
      const requestKey = typeof args.requestKey === 'string' ? args.requestKey : undefined
      const actorKey = service.actorKeyFor(exec.agent, 'agent')
      if (typeof args.containerId !== 'string' || !/^[a-fA-F0-9]{64}$/.test(args.containerId.trim())) throw new Error('containerId is required；请使用 docker_list_containers 返回的完整 64 位容器 ID')
      if (args.containerName !== undefined && typeof args.containerName !== 'string') throw new Error('containerName must be text')
      if (args.name !== undefined && typeof args.name !== 'string') throw new Error('name must be text')
      if (args.host === undefined) {
        if (args.port !== undefined || args.user !== undefined || args.password !== undefined || args.rememberPassword === true) throw new Error('本机容器不要填写主机或密码')
        const reused = await reuseOfflineDocker(service, { engine: true, containerId: args.containerId, rememberPassword: false, signal: exec.signal })
        if (reused) return reused
        const row = await service.createDocker({ engine: true, name: typeof args.name === 'string' ? args.name : undefined, containerId: args.containerId, containerName: args.containerName }, exec.signal, true, undefined, requestKey, actorKey)
        return { ...row, reused: false, newSession: true, instruction: '用此 serviceId 执行，勿再创建' }
      }
      if (typeof args.host !== 'string' || !args.host.trim()) throw new Error('host is required；本机容器请省略 host，不要填 127.0.0.1')
      const target = sshArgs(args)
      const reused = await reuseOfflineDocker(service, { ...target, containerId: args.containerId, rememberPassword: args.rememberPassword === true, signal: exec.signal })
      if (reused) return reused
      const row = await service.createDocker({ ...target, containerId: args.containerId, containerName: args.containerName }, exec.signal, true, undefined, requestKey, actorKey)
      const saved = args.rememberPassword === true ? await service.rememberSshPassword(row.id) : undefined
      return { ...row, reused: false, newSession: true, ...saved, instruction: '用此 serviceId 执行，勿再创建' }
    },
    remote_remember_password: async (args: {serviceId?: string; service?: string}, exec: Execution) => {
      const id = await resolveTarget({ serviceId: args.serviceId, service: args.service ?? 'current' }, exec)
      return {serviceId:id,...await service.rememberSshPassword(id)}
    },
    remote_services: async (args: { query?: string; folder?: string } = {}) => {
      const roots = treeRoots()
      const found = searchServices(service.list(), args.query, 20, { folders: connectionFolders(roots), folder: args.folder })
      return {
        ...found,
        ...(roots ? { folders: folderSummaries(roots) } : {}),
        instruction: 'writable=false 表示终端正被人工或另一个 AI 会话占用；一次性命令会自动改走源连接上的临时会话（新 Shell，不写入该终端），交互任务需等对方交还。folder 是连接树里的目录路径，批量下发时可直接把它当 serviceIds/folders 的取值。',
        ...(found.total === 0 && args.folder
          ? { hint: roots ? `目录 ${args.folder} 下没有匹配的终端；用 folders 里的完整路径再试。` : '当前没有连接树数据，folder 无法过滤；改用 query。' }
          : found.truncated
            ? { next: [{ tool: 'remote_services', args: { query: args.query, folder: args.folder } }], hint: '结果已截断，用 query 或 folder 缩小范围。' }
            : {}),
      }
    },
    remote_history: async (args: any, exec: Execution) => {
      const taskId = optionalTaskId(args.taskId)
      if (taskId) {
        // 按任务编号回查持久化执行记录：终端关闭后仍能读到终态与输出摘要。
        const id = args.service || args.serviceId ? await resolveTarget(args, exec) : undefined
        const all = await service.operationRecords(id, taskId)
        const limit = Math.max(1, Math.min(50, Number.isInteger(args.limit) ? args.limit : 10))
        return {
          taskId,
          ...(id ? { serviceId: id } : {}),
          total: all.length,
          ...(all.length > limit ? { omitted: all.length - limit } : {}),
          operations: fitPreviewBudget(all.slice(0, limit).map(record => ({
            id: record.id,
            taskId: record.taskId,
            serviceId: record.serviceId,
            entrypoint: record.entrypoint,
            kind: record.kind,
            phase: record.phase,
            outcome: record.outcome,
            exitCode: record.exitCode,
            createdAt: record.createdAt,
            settledAt: record.settledAt,
            reason: record.reason,
            outputPreview: record.outputPreview,
            outputStart: record.outputStart,
            outputEnd: record.outputEnd,
            ...(record.via ? { via: record.via } : {}),
            resourceId: record.resourceId,
          }))),
        }
      }
      const id = await resolveTarget(args, exec)
      return service.historyOf(id, exec.agent, { cursor: args.cursor, revision: args.revision })
    },
    remote_trace_summary: async (args: any, exec: Execution) => {
      const id = await resolveTarget(args, exec)
      if (typeof args.runId !== 'string' || !args.runId.trim()) throw new Error('runId is required')
      const entries = service.summarizeAgentTrace(id, args.runId, args.summary)
      return { serviceId: id, runId: args.runId, saved: true, summary: entries.find(row => row.runId === args.runId)?.summary }
    },
    remote_exec: async (args: any, exec: Execution) => {
      if (args.background === true) {
        const jobs = commandJobs(ctx, exec)
        if (jobs !== undefined) {
          if (typeof args.command !== 'string' || !args.command.trim()) throw new Error('Command is required')
          const purpose = parsePurpose(args.purpose)
          const taskId = resolveTaskId(args.taskId)
          const serviceId = await resolveTarget(args, exec)
          exec.signal?.throwIfAborted()
          const resolved = { ...args, serviceId, purpose, taskId }
          const job = startCommandJob(jobs, { serviceId, taskId }, signal => command(resolved, { ...exec, signal }, false))
          if (job !== undefined) return job
          return command(resolved, exec)
        }
      }
      return command(args, exec)
    },
    remote_log: async (args: { service?: string; serviceId?: string; path: string; grep?: string; level?: string; tail?: number; maxSamples?: number; purpose?: unknown; timeout_ms?: number; taskId?: string }, exec: Execution) => {
      if (typeof args.path !== 'string' || !args.path.trim()) throw new Error('path is required（日志文件绝对路径）')
      const taskId = resolveTaskId(args.taskId)
      const built = buildLogCommand({ path: args.path, grep: args.grep, level: args.level, scanLines: args.tail, maxSamples: args.maxSamples })
      // 走 remote_exec 同一条通道：审批、灾难命令策略、租约都不旁路。
      const result = await command({
        service: args.service,
        serviceId: args.serviceId,
        command: built.command,
        purpose: args.purpose ?? `查日志 ${args.path}`,
        timeout_ms: args.timeout_ms,
        taskId,
      }, exec, false)
      const { output: raw, ...rest } = result as Record<string, unknown> & { output?: string }
      const parsed = parseLogOutput(String(raw ?? ''), built.maxSamples)
      // 只回设计约定的字段。`operation` 一次就占 700–900 字节，全量展开会让回执越过预算。
      const base = {
        serviceId: typeof rest.serviceId === 'string' ? rest.serviceId : undefined,
        taskId: typeof rest.taskId === 'string' ? rest.taskId : taskId,
        ok: rest.ok,
        sent: rest.sent,
        layer: rest.layer,
        ...(typeof rest.runId === 'string' ? { runId: rest.runId } : {}),
        ...(typeof rest.code === 'string' ? { code: rest.code } : {}),
        ...(typeof rest.error === 'string' ? { error: rest.error } : {}),
        ...(rest.via === 'temporary' ? {
          via: 'temporary' as const,
          ...(typeof rest.temporaryReason === 'string' ? { temporaryReason: rest.temporaryReason } : {}),
          notice: TEMPORARY_NOTICE,
        } : {}),
      }
      if ('missing' in parsed) {
        return fitLogReceipt({ ...base, ok: false, code: 'LOG_NOT_FOUND', matches: 0, samples: [] as string[], instruction: '日志文件不存在：先用 remote_exec 确认路径，别换着猜。' })
      }
      return fitLogReceipt({
        ...base,
        matches: parsed.matches,
        samples: parsed.samples,
        scanLines: built.scanLines,
        samplesTruncated: parsed.samplesTruncated,
        ...(parsed.samples.length === 0
          ? { instruction: '没有命中：扩大 tail 扫描行数或换 grep 关键字；别原样重复同一条查询。' }
          : parsed.samplesTruncated ? { instruction: `命中 ${parsed.matches} 条，只给前 ${parsed.samples.length} 条；需要更多就收窄 grep。` } : {}),
      })
    },
    remote_exec_many: async (args: any, exec: Execution) => {
      const grouped = args.serviceIds !== undefined || args.folders !== undefined
      if (args.commands !== undefined && grouped) throw new Error('commands 与 serviceIds/folders 不能混用')
      const selectors: unknown[] = [
        ...(Array.isArray(args.serviceIds) ? args.serviceIds : []),
        ...(Array.isArray(args.folders) ? args.folders : []),
      ]
      if (grouped && (!selectors.length || selectors.length > 32 || selectors.some((id: unknown) => typeof id !== 'string' || !id.trim()))) throw new Error('Provide 1–32 serviceIds/folders：终端 id、名称片段或目录路径')
      const taskId = resolveTaskId(args.taskId)
      // 选择器先展开成具体终端：目录按层级展开整棵子树，名称片段展开全部命中项，未命中的选择器单独留一条未执行记录。
      const expansion = grouped ? resolveSelectors(service.list(), selectors as string[], connectionFolders(treeRoots())) : undefined
      const entries = expansion
        ? [
          ...expansion.missed.map(miss => ({ selector: miss.selector, miss, command: args.command, purpose: args.purpose })),
          ...expansion.resolved.flatMap(hit => hit.ids.map(serviceId => ({ serviceId, command: args.command, purpose: args.purpose }))),
        ]
        : Array.isArray(args.commands) ? args.commands.map((entry: any) => ({ ...entry })) : args.commands
      if (!Array.isArray(entries) || !entries.length || entries.length > 32) throw new Error(expansion ? `批量上限 32 台：${selectors.length} 个选择器展开出 ${entries.length} 条，请拆分目录或缩小范围` : 'Provide 1–32 commands')
      for (const entry of entries) parsePurpose(entry?.purpose)
      const results = new Array(entries.length)
      // 先逐条解析目标与身份，再把整批交给一次账本写入，避免每条命令都全量重写账本。
      const pending: BatchPendingRow[] = []
      for (const [index, entry] of entries.entries()) {
        try {
          if (entry?.miss) throw Object.assign(new Error(`BATCH_TARGET_UNKNOWN: ${entry.miss.selector} 未匹配到终端；候选：${entry.miss.candidates.join(', ') || 'none'}`), { code: 'BATCH_TARGET_UNKNOWN' })
          if (typeof entry?.command !== 'string' || !entry.command.trim()) throw new Error('Command is required')
          const purpose = parsePurpose(entry.purpose)
          const entryTaskId = optionalTaskId(entry.taskId) ?? taskId
          const id = await resolveTarget(entry, exec)
          const actorKey = service.actorKeyFor(exec.agent, 'agent')
          const lane = service.executionLane(id, exec.agent)
          pending.push({index, entry, purpose, taskId: entryTaskId, id, actorKey, lane})
        } catch(error) {
          const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : 'BATCH_PREPARATION_FAILED'
          results[index] = notRunResult(entry?.serviceId ?? entry?.service ?? entry?.selector, error instanceof Error ? error.message : String(error), undefined, undefined, code, optionalTaskId(entry?.taskId) ?? taskId)
        }
      }
      let preparedRows: OperationPreparation[] | undefined
      if (pending.length) {
        try {
          preparedRows = await service.prepareExecutions(pending.map(row => ({
            id: row.id, command: row.entry.command,
            opts: {source:'agent' as const, actorKey: row.actorKey, purpose: row.purpose, timeoutMs: row.entry.timeout_ms, requestKey: row.entry.requestKey, taskId: row.taskId, temporary: row.lane.temporary},
          })))
        } catch (error) {
          const failure = error instanceof Error ? error : new Error(String(error))
          for (const row of pending) results[row.index] = notRunResult(row.entry?.serviceId ?? row.entry?.service, failure.message, undefined, undefined, 'BATCH_PREPARATION_FAILED', row.taskId)
        }
      }
      const valid: BatchValidRow[] = []
      for (const [offset, row] of pending.entries()) {
        if (!preparedRows) break
        const prepared = preparedRows[offset]
        if (!prepared) {
          results[row.index] = notRunResult(row.entry?.serviceId ?? row.entry?.service, 'BATCH_PREPARATION_FAILED', undefined, undefined, 'BATCH_PREPARATION_FAILED', row.taskId)
          continue
        }
        await settleBatchRow(row, prepared, exec, results, valid)
      }
      try {
        await runBatch(valid, async row => {
          const target: ExecutableBatchTarget = row.temporary
            ? { id: row.id, generation: row.generation, temporary: true, temporaryReason: row.temporaryReason }
            : { id: row.id, generation: row.generation, lease: row.lease! }
          const lane: ExecutionLane | undefined = row.temporary ? { temporary: true, reason: row.temporaryReason } : undefined
          try {
            const outcome = await executeBatchTarget(service, target, row.entry.command, {
              source:'agent', actorKey:row.actorKey, focus:row.index === 0 && !row.temporary, signal:exec.signal, timeoutMs:row.entry.timeout_ms, purpose:row.entry.purpose, operationId:row.operationId, requestKey:row.entry.requestKey, taskId: row.taskId,
            })
            results[row.index] = toExecResult(row.id, outcome, lane)
          } catch (error) { results[row.index] = pausedResult(error,service,row.entry) ?? toExecResult(row.id, error, lane) }
        })
      } finally {
        for (const row of valid) {
          if (!row.lease) continue
          try { service.release(row.id, row.lease) } catch { /* 已接管或关闭 */ }
        }
      }
      // 批量结果是单个工具返回值：按行数摊平总预算，并把 operation 收成决策字段。
      const perRow = batchRowBudget(results.length)
      for (let index = 0; index < results.length; index++) results[index] = compactBatchResult(results[index], perRow)
      return results
    },
    remote_file_upload: async (args: { service?: string; serviceId?: string; localPath?: unknown; remotePath?: unknown; overwrite?: unknown }, exec: Execution) => {
      if (!transfers) throw new Error('FILE_HOST_ACCESS_DISABLED: 未启用 AI 文件传输')
      if (typeof args.localPath !== 'string' || !args.localPath) throw new Error('localPath is required')
      if (typeof args.remotePath !== 'string' || !args.remotePath) throw new Error('remotePath is required')
      const id = await resolveTarget(args, exec)
      const actorKey = service.actorKeyFor(exec.agent, 'agent')
      const started = await transfers.start({
        actorKey, serviceId: id, direction: 'upload', localPath: args.localPath, remotePath: args.remotePath,
        overwrite: args.overwrite === true, signal: exec.signal,
        approve: preview => approveTransfer('remote_file_upload', preview, exec, args.overwrite === true),
        notify: status => notifyTransfer(status, exec),
      })
      return { serviceId: id, ...started, instruction: started.status === 'running' ? '传输已转入后台；完成时插件会自动通知，不需要轮询，也不要重复发起。' : '传输已结束；按 status 与 error 处理。' }
    },
    remote_file_download: async (args: { service?: string; serviceId?: string; localPath?: unknown; remotePath?: unknown; overwrite?: unknown }, exec: Execution) => {
      if (!transfers) throw new Error('FILE_HOST_ACCESS_DISABLED: 未启用 AI 文件传输')
      if (typeof args.localPath !== 'string' || !args.localPath) throw new Error('localPath is required')
      if (typeof args.remotePath !== 'string' || !args.remotePath) throw new Error('remotePath is required')
      const id = await resolveTarget(args, exec)
      const actorKey = service.actorKeyFor(exec.agent, 'agent')
      const started = await transfers.start({
        actorKey, serviceId: id, direction: 'download', localPath: args.localPath, remotePath: args.remotePath,
        overwrite: args.overwrite === true, signal: exec.signal,
        approve: preview => approveTransfer('remote_file_download', preview, exec, args.overwrite === true),
        notify: status => notifyTransfer(status, exec),
      })
      return { serviceId: id, ...started, instruction: started.status === 'running' ? '传输已转入后台；完成时插件会自动通知，不需要轮询，也不要重复发起。' : '传输已结束；按 status 与 error 处理。' }
    },
    remote_file_transfer_status: async (args: { transferId?: unknown }, exec: Execution) => {
      if (!transfers) throw new Error('FILE_HOST_ACCESS_DISABLED: 未启用 AI 文件传输')
      if (typeof args.transferId !== 'string' || !args.transferId) throw new Error('transferId is required')
      return transfers.status(args.transferId, service.actorKeyFor(exec.agent, 'agent'))
    },
    remote_terminal: async (args: any, exec: Execution) => {
      const id = await resolveTarget(args, exec)
      if (args.action === 'open') {
        const lease = service.acquire(id, exec.agent)
        try {
          await waitWithSignal(service.connect(id, exec.signal), lease.signal)
          service.checkLease(id, lease, false)
          service.focus(id)
          return terminalReadResult(await service.readTerminal(id, exec.agent))
        } finally {
          // open 只是等待连接的一次性动作，不该长期占着独占租约。
          try { service.release(id, lease) } catch { /* 已被接管或终端已关闭 */ }
        }
      }
      if (args.action === 'read') return terminalReadResult(await service.readTerminal(id, exec.agent, args.cursor, args.wait_ms ?? 0, exec.signal))
      if (!['release', 'start', 'input', 'interrupt'].includes(args.action)) throw new Error('Unknown terminal action')
      if (args.action === 'start') {
        if (typeof args.command !== 'string' || !args.command.trim()) throw new Error('command is required')
        const purpose = parsePurpose(args.purpose)
        const taskId = resolveTaskId(args.taskId)
        const actorKey = service.actorKeyFor(exec.agent, 'agent')
        const prepared = await service.prepareExecution(id, args.command, { source: 'agent', actorKey, interactive: true, purpose, requestKey: args.requestKey, taskId })
        if (prepared.duplicate) return { serviceId: id, taskId, runId: prepared.record.id, operation: prepared.record, outcome: prepared.record.outcome, exitCode: prepared.record.exitCode, duplicate: true, ok: prepared.record.outcome === 'succeeded', instruction: prepared.record.outcome === 'succeeded' ? '重复请求，未重新启动；用 read 轮询现有任务。' : '重复请求未重新启动；原任务未成功，先核实结果再决定是否重试。' }
        const lease = await approveOperation(prepared.record.id, id, args.command, exec, () => service.acquire(id, exec.agent))
        try {
          const started = await service.startInteractive(id, args.command, lease, purpose, exec.signal, { operationId: prepared.record.id, requestKey: args.requestKey, actorKey, taskId })
          if (started && typeof started === 'object' && (started as { duplicate?: boolean }).duplicate === true) {
            return { ...(started as Record<string, unknown>), ok: (started as { outcome?: string }).outcome === 'succeeded', instruction: '重复请求，未重新启动；按原任务 outcome 与 exitCode 判断结果。' }
          }
          return { ...terminalReadResult(started as TerminalRead & Record<string, unknown>), taskId }
        } catch (error) {
          // 启动失败时归还租约，避免把终端永久锁在 agent 名下。
          try { service.release(id, lease) } catch { /* 已被接管或终端已关闭 */ }
          throw error
        }
      }
      const withLease = async <T>(run: (lease: Lease) => Promise<T>): Promise<T> => {
        const lease = service.acquire(id, exec.agent)
        try { return await run(lease) } finally { try { service.release(id, lease) } catch { /* 已被接管或终端已关闭 */ } }
      }
      if (args.action === 'release') {
        const lease = service.acquire(id, exec.agent)
        service.release(id, lease)
        return { serviceId: id, control: service.controlOf(id) }
      }
      if (args.action === 'input') {
        if (typeof args.text !== 'string' || args.text.length > 40000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(args.text)) throw new Error('Input must be text without control keys; use interrupt for Ctrl+C')
        return withLease(async lease => {
          const enter = args.enter === true
          // 交互输入逐次下发会拆开一条命令：把未提交行累计起来，整行（含本次回车）复判后才发送。
          const progress = advanceAgentLine(service.pendingAgentLine(id), args.text, enter)
          const lines = progress.pending.trim() ? [...progress.completed, progress.pending] : progress.completed
          for (const line of lines) await approve(id, line, exec, lease)
          await service.agentInput(id, lease, args.text, enter)
          service.setPendingAgentLine(id, progress.pending)
          return terminalReadResult(await service.readTerminal(id, exec.agent, args.cursor, 1000, exec.signal))
        })
      }
      if (args.action === 'interrupt') {
        if (exec.signal?.aborted) throw exec.signal.reason
        return withLease(async lease => {
          service.interrupt(id, lease)
          return terminalReadResult(await service.readTerminal(id, exec.agent, args.cursor, 1000, exec.signal))
        })
      }
      throw new Error('Unknown terminal action')
    },
  }
}

export const TOOL_DESCRIPTIONS = {
  remote_help: '读取 AI 调用细则；省略 topic 返回目录。答疑请用 remote_exec_help。',
  remote_exec_help: '查插件是什么、怎么操作与常见问题（给用户答疑）。不执行命令。',
  remote_services: '查已有终端；返回 services/total/truncated/folders，含 writable 与 folder。',
  remote_connect: '新建 SSH 终端；仅用户要求连接时调用，已有同目标优先复用。',
  docker_list_containers: '列出运行中容器。省略 host 为本机；有地址才 SSH。',
  docker_create_terminal: '用列表返回的 containerId 进入容器。本机省略 host。',
  remote_remember_password: '保存当前 SSH 终端用过的密码。',
  remote_history: '命令记录；带 taskId 按任务回查，关终端可用。',
  remote_trace_summary: '可选。把结论写入该次 runId。',
  remote_exec: '执行命令，purpose 必填。后台设 background，用 job_output 查看。',
  remote_log: '远端查日志，回命中数与样本；taskId 可关联。',
  remote_exec_many: '批量：commands 或 serviceIds/folders+command，≤32；目标可用 id、名称或目录路径。',
  remote_file_upload: '上传宿主文件。localPath 绝对路径；需人工批准；overwrite 默认 false；60 秒后异步。',
  remote_file_download: '下载远端文件。localPath 绝对路径；需人工批准；overwrite 默认 false；60 秒后异步。',
  remote_file_transfer_status: '可选。结束会主动通知；仅用户要看进度时调用。',
  remote_terminal: '交互：open、start、read、input、interrupt、release。input 仅受灾难性命令硬拒；start 后用 read 轮询。',
} as const satisfies Record<keyof ReturnType<typeof createToolHandlers>, string>

/** 回执补两个呈现事实：本次耗时与实际目标。二者都进模型上下文，也随日志回放。 */
function withRunFacts(raw: unknown, durationMs: number, target: string): string {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw)
  try {
    const record: unknown = JSON.parse(text)
    if (record === null || typeof record !== 'object' || Array.isArray(record)) return text
    return JSON.stringify({ ...(record as Record<string, unknown>), durationMs, ...(target ? { target } : {}) })
  } catch { return text }
}

/** 人可读的目标：优先本次回执的 serviceId，其次入参，最后当前可见终端。 */
function targetLabel(service: RemoteExecService, args: Record<string, unknown> | undefined, raw: unknown): string {
  try {
    const receipt = ((): Record<string, unknown> | undefined => {
      try {
        const parsed: unknown = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw))
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
      } catch { return undefined }
    })()
    const requested = [receipt?.serviceId, args?.serviceId, args?.service]
      .find(value => typeof value === 'string' && value !== '' && value !== 'current')
    const rows = service.list()
    const row = typeof requested === 'string' ? rows.find(item => item.id === requested) : rows.find(item => item.id === service.activeService?.())
    if (!row) return ''
    const name = row.name || row.containerName
    const where = row.host ? `${row.user ? `${row.user}@` : ''}${row.host}` : ''
    return [name, where].filter(Boolean).join(' · ')
  } catch { return '' }
}

/** 本插件注册的全部 AI 工具名：内嵌助手白名单与构建自检共用这一份清单。 */
export const REMOTE_EXEC_AI_TOOL_NAMES = [
  'remote_help',
  'remote_exec_help',
  'remote_services',
  'remote_connect',
  'docker_list_containers',
  'docker_create_terminal',
  'remote_remember_password',
  'remote_history',
  'remote_trace_summary',
  'remote_exec',
  'remote_log',
  'remote_exec_many',
  'remote_terminal',
  'remote_file_upload',
  'remote_file_download',
  'remote_file_transfer_status',
] as const

/** 内嵌助手自动注册的记忆工具名（由插件 id `remote-exec` 推导：非字母数字转下划线 + `_memory`）。 */
export const REMOTE_EXEC_MEMORY_TOOL_NAME = 'remote_exec_memory'

/** 面向助手的工具目录：本插件注册的工具 + 自动注册的助手记忆工具。 */
export const REMOTE_EXEC_HELP_TOOL_NAMES = [...REMOTE_EXEC_AI_TOOL_NAMES, REMOTE_EXEC_MEMORY_TOOL_NAME] as const

export function registerTools(ctx: Context, source: RemoteExecService | ((agent: unknown) => RemoteExecService), policy: CompiledCommandPolicyConfig, overlay?: HostOverlay, transfers?: AgentTransferManager): readonly string[] {
  const worksetTools: string[] = []
  // concurrencySafe：纯读工具声明 isConcurrencySafe（contracts.d.ts:80），允许宿主并入并行工具组。
  // 纯函数分类器，只回 true；会改动共享状态的工具（连接/执行/传输/写摘要）一律不声明，缺省即互斥。
  // 处理器闭包按 service 缓存：此前每次 execute 都重建 15 个闭包，纯属每调用一次的额外分配。
  const handlerCache = new WeakMap<RemoteExecService, ReturnType<typeof createToolHandlers>>()
  const handlersFor = (service: RemoteExecService) => {
    const cached = handlerCache.get(service)
    if (cached) return cached
    const handlers = createToolHandlers(ctx, service, policy, overlay, transfers)
    handlerCache.set(service, handlers)
    return handlers
  }
  const register = (name: keyof ReturnType<typeof createToolHandlers>, description: string, parameters: ParameterSchemaSpec, concurrencySafe?: boolean) => {
    ctx.tools.register(defineTool({
      name, description, parameters,
      ...(concurrencySafe ? { isConcurrencySafe: () => true } : {}),
      output: {
        schema: { type: 'string' },
        render: (_args: unknown, value: string) => [{ type: 'text', text: value }],
        presentationMeta: execMeta,
      },
      presentCall: execCallView,
      presentResult: execResultView,
      async execute(request: unknown, exec: Execution): Promise<string> {
        const startedAt = Date.now()
        // 宿主 defineTool 已挡掉非对象入参（dsh-tools 抛 INVALID_ARGS），这里只需收敛成对象再按工具名分派；
        // 各处理器自己的参数类型在下方 dispatch 处收口，不再把 any 一路带进每个分支。
        const args = (request ?? {}) as Record<string, unknown>
        if (name === 'remote_help') return readToolGuide(args.topic, overlay?.guide)
        if (name === 'remote_exec_help') return JSON.stringify(runRemoteExecHelp(args, REMOTE_EXEC_HELP_TOOL_NAMES))
        let service: RemoteExecService
        try { service = typeof source === 'function' ? source(exec.agent) : source } catch (error) { return JSON.stringify({error: error instanceof Error ? error.message : String(error)}) }
        const handlers = handlersFor(service)
        // 回执补两个呈现事实：本次耗时与实际目标。二者都进模型上下文，也随日志回放。
        const emit = (raw: unknown): string => withRunFacts(raw, Date.now() - startedAt, targetLabel(service, args, raw))
        const dispatch = handlers[name] as unknown as (value: Record<string, unknown>, exec: Execution) => Promise<unknown>
        try { const value = await dispatch(args, exec); if (value && typeof value === 'object' && 'control' in value && (value as any).control?.mode === 'human') return emit({ ...value, ...pauseFor((value as any).serviceId, service) }); return emit(value) }
        catch (error) {
          const paused = pausedResult(error, service, args)
          if (paused) return emit(paused)
          // 兜底也要结构化：以前只回 { error }，没有 ok/sent/serviceId。
          const created = error && typeof error === 'object' && 'serviceId' in error
          return emit({
            ...toolFailure(error, args as { serviceId?: string; service?: string }),
            ...runIdFields(error),
            ...(created ? { serviceId: (error as { serviceId?: unknown }).serviceId, instruction: '创建未完成，先检查此终端，勿自动再创建。' } : {}),
          })
        }
      },
    }))
    if (Object.prototype.hasOwnProperty.call(parameters, 'service')) worksetTools.push(name)
  }
  register('remote_help', TOOL_DESCRIPTIONS.remote_help, { topic: { type: 'string' } }, true)
  register('remote_exec_help', TOOL_DESCRIPTIONS.remote_exec_help, {
    topic: { type: 'string', description: '帮助主题 id，如 ssh、files；省略返回能力概览与主题列表' },
    query: { type: 'string', description: '关键词，如「新建 SSH」「指纹变化」' },
  }, true)
  register('remote_services', TOOL_DESCRIPTIONS.remote_services, { query: { type: 'string' }, folder: { type: 'string' } }, true)
  register('remote_connect', TOOL_DESCRIPTIONS.remote_connect, {
    host: { type: 'string', required: true }, port: { type: 'number' }, user: { type: 'string' }, password: { type: 'string' }, name: { type: 'string' }, rememberPassword: {type:'boolean'}, requestKey: { type: 'string' },
    authKind: { type: 'string', enum: ['password', 'publickey', 'keyboard-interactive'] }, identityFile: { type: 'string' }, passphrase: { type: 'string' }, keyboardInteractive: { type: 'string' },
    jumpHost: { type: 'string' }, jumpPort: { type: 'number' }, jumpUser: { type: 'string' }, jumpPassword: { type: 'string' }, jumpAuthKind: { type: 'string', enum: ['password', 'publickey', 'keyboard-interactive'] }, jumpIdentityFile: { type: 'string' }, jumpPassphrase: { type: 'string' }, jumpKeyboardInteractive: { type: 'string' },
  })
  register('docker_list_containers', TOOL_DESCRIPTIONS.docker_list_containers, {
    host: { type: 'string' }, port: { type: 'number' }, user: { type: 'string' }, password: { type: 'string' },
  }, true)
  register('docker_create_terminal', TOOL_DESCRIPTIONS.docker_create_terminal, {
    host: { type: 'string' }, port: { type: 'number' }, user: { type: 'string' }, password: { type: 'string' }, name: { type: 'string' }, rememberPassword: { type: 'boolean' }, containerId: { type: 'string', required: true }, containerName: { type: 'string' }, requestKey: { type: 'string' },
  })
  register('remote_remember_password', TOOL_DESCRIPTIONS.remote_remember_password, { service: { type: 'string' } })
  register('remote_history', TOOL_DESCRIPTIONS.remote_history, { service: { type: 'string' }, cursor: { type: 'number' }, revision: { type: 'number' }, taskId: { type: 'string' }, limit: { type: 'number' } }, true)
  register('remote_trace_summary', TOOL_DESCRIPTIONS.remote_trace_summary, {
    service: { type: 'string' }, runId: { type: 'string', required: true }, summary: { type: 'string', required: true },
  })
  const command: ParameterSchemaSpec = { purpose: { type: 'string', required: true }, service: { type: 'string' }, requestKey: { type: 'string' }, taskId: { type: 'string' }, command: { type: 'string' as const, required: true }, timeout_ms: { type: 'number' as const } }
  register('remote_exec', TOOL_DESCRIPTIONS.remote_exec, {
    ...command,
    purpose: { type: 'string', required: true, description: '必填：本次命令目的' },
    service: { type: 'string', description: '终端 id，省略=当前' },
    timeout_ms: { type: 'number', description: '超时毫秒，至少 1000' },
    background: { type: 'boolean', description: 'true 则后台执行' },
  })
  register('remote_log', TOOL_DESCRIPTIONS.remote_log, {
    service: { type: 'string' }, serviceId: { type: 'string' },
    path: { type: 'string', required: true }, grep: { type: 'string' }, level: { type: 'string' },
    tail: { type: 'number' }, maxSamples: { type: 'number' },
    purpose: { type: 'string' }, timeout_ms: { type: 'number' }, taskId: { type: 'string' },
  }, true)
  register('remote_exec_many', TOOL_DESCRIPTIONS.remote_exec_many, {
    commands: { type: 'array', items: { type: 'object', properties: command, additionalProperties: false }, description: '每项一条命令，不能与分组混用' },
    serviceIds: { type: 'array', items: { type: 'string' }, description: '终端 id 或名称，≤32' },
    folders: { type: 'array', items: { type: 'string' }, description: '目录路径，展开整棵子树' },
    command: { type: 'string' },
    purpose: { type: 'string' },
    taskId: { type: 'string' },
  })
  register('remote_terminal', TOOL_DESCRIPTIONS.remote_terminal, {
    action: { type: 'string', required: true, enum: ['open', 'start', 'read', 'input', 'interrupt', 'release'], description: '动作：见指南 terminal' }, purpose: { type: 'string' }, service: { type: 'string', description: '终端 id，省略=当前' }, requestKey: { type: 'string' }, command: { type: 'string' }, text: { type: 'string', description: 'input 写入的纯文本' }, enter: { type: 'boolean' }, cursor: { type: 'number', description: 'read 续读偏移，原样传回' }, wait_ms: { type: 'number', description: 'read 等待毫秒，≤10000' }, taskId: { type: 'string' },
  })
  const fileTransfer: ParameterSchemaSpec = {
    service: { type: 'string' }, localPath: { type: 'string', required: true }, remotePath: { type: 'string', required: true }, overwrite: { type: 'boolean' },
  }
  register('remote_file_upload', TOOL_DESCRIPTIONS.remote_file_upload, fileTransfer)
  register('remote_file_download', TOOL_DESCRIPTIONS.remote_file_download, fileTransfer)
  register('remote_file_transfer_status', TOOL_DESCRIPTIONS.remote_file_transfer_status, { transferId: { type: 'string', required: true } }, true)
  return worksetTools
}

function userMustHandle(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /需要输入密码|需要选择容器|HOST_KEY_CHANGED|HOST_KEY_UNTRUSTED|HOST_KEY_STORE_FAILED/.test(message)
}

function sshArgs(args: Record<string, unknown>): { host: string; port?: number; user?: string; password?: string; name?: string; rememberPassword?: boolean; authKind?: 'password' | 'publickey' | 'keyboard-interactive'; identityFile?: string; passphrase?: string; keyboardInteractive?: string; jump?: { host: string; port?: number; user?: string; authKind?: 'password' | 'publickey' | 'keyboard-interactive'; password?: string; identityFile?: string; passphrase?: string; keyboardInteractive?: string } } {
  if (typeof args.host !== 'string') throw new Error('host is required')
  if (args.port !== undefined && (typeof args.port !== 'number' || !Number.isInteger(args.port))) throw new Error('port must be an integer')
  if (args.user !== undefined && typeof args.user !== 'string') throw new Error('user must be text')
  if (args.password !== undefined && typeof args.password !== 'string') throw new Error('password must be text')
  if (args.name !== undefined && typeof args.name !== 'string') throw new Error('name must be text')
  if (args.rememberPassword !== undefined && typeof args.rememberPassword !== 'boolean') throw new Error('rememberPassword must be boolean')
  const text = (value: unknown, message: string) => { if (value !== undefined && typeof value !== 'string') throw new Error(message); return typeof value === 'string' ? value : undefined }
  const authKind = text(args.authKind, 'authKind must be text')
  if (authKind !== undefined && authKind !== 'password' && authKind !== 'publickey' && authKind !== 'keyboard-interactive') throw new Error('authKind must be password, publickey, or keyboard-interactive')
  const jumpAuth = text(args.jumpAuthKind, 'jumpAuthKind must be text')
  if (jumpAuth !== undefined && jumpAuth !== 'password' && jumpAuth !== 'publickey' && jumpAuth !== 'keyboard-interactive') throw new Error('jumpAuthKind must be password, publickey, or keyboard-interactive')
  if (args.jumpPort !== undefined && (typeof args.jumpPort !== 'number' || !Number.isInteger(args.jumpPort))) throw new Error('jumpPort must be an integer')
  const jumpHost = text(args.jumpHost, 'jumpHost must be text')
  const secrets = [args.password, args.passphrase, args.keyboardInteractive, args.jumpPassword, args.jumpPassphrase, args.jumpKeyboardInteractive]
  if (args.rememberPassword === true && !secrets.some(value => typeof value === 'string')) throw new Error('记住密码需要密码认证；现有连接请使用 remote_remember_password')
  return {
    host: args.host, port: typeof args.port === 'number' ? args.port : undefined, user: typeof args.user === 'string' ? args.user : undefined,
    password: typeof args.password === 'string' ? args.password : undefined, name: typeof args.name === 'string' ? args.name : undefined,
    rememberPassword: args.rememberPassword === true ? true : undefined,
    authKind, identityFile: text(args.identityFile, 'identityFile must be text'), passphrase: text(args.passphrase, 'passphrase must be text'), keyboardInteractive: text(args.keyboardInteractive, 'keyboardInteractive must be text'),
    jump: jumpHost ? { host: jumpHost, port: typeof args.jumpPort === 'number' ? args.jumpPort : undefined, user: text(args.jumpUser, 'jumpUser must be text'), authKind: jumpAuth, password: text(args.jumpPassword, 'jumpPassword must be text'), identityFile: text(args.jumpIdentityFile, 'jumpIdentityFile must be text'), passphrase: text(args.jumpPassphrase, 'jumpPassphrase must be text'), keyboardInteractive: text(args.jumpKeyboardInteractive, 'jumpKeyboardInteractive must be text') } : undefined,
  }
}

async function reuseOfflineDocker(service: RemoteExecService, args: { engine?: true; host?: string; port?: number; user?: string; password?: string; rememberPassword: boolean; containerId: string; signal?: AbortSignal; authKind?: 'password' | 'publickey' | 'keyboard-interactive'; identityFile?: string; passphrase?: string; keyboardInteractive?: string; jump?: unknown }): Promise<Record<string, unknown> | undefined> {
  if (args.jump || args.identityFile || args.passphrase || args.keyboardInteractive || args.authKind === 'publickey' || args.authKind === 'keyboard-interactive') return undefined
  const containerId = args.containerId.trim().toLowerCase()
  const offline = (item: { type?: string; status?: string; engine?: boolean; host?: string; port?: number; user?: string; containerId?: string; authKind?: string }) => item.type === 'docker' && (item.status === 'offline' || item.status === 'error') && item.containerId === containerId
  const row = args.engine
    ? preferCurrent(service.list().filter(item => offline(item) && item.engine === true))
    : preferCurrent(service.list().filter(item => {
      const key = sshIdentity(args.host || '', args.port, args.user)
      return offline(item) && !item.engine && item.host === key.host && (item.port ?? 22) === key.port && (item.user || 'root') === key.user && (item.authKind ?? 'password') === (args.authKind ?? 'password')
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

interface ExecPayload {
  output?: string
  truncated?: boolean
  omittedChars?: number
  /** 全程统计：截断后仍能告诉模型跑了多少行、有多少错误行。 */
  stats?: ExecStats
  exitCode?: number | null
  runId?: string
  operation?: unknown
  outcome?: string
  sessionReset?: boolean
  duplicate?: boolean
  partialOutput?: string
  error?: string
  via?: string
  temporaryReason?: string
}
/** 工具返回值统一形状：成功与失败都带 serviceId/ok/exitCode/output，避免 AI 去解读异常文本。 */
export function toExecResult(serviceId: string, value: unknown, lane?: ExecutionLane): Record<string, unknown> {
  const payload: ExecPayload = value && typeof value === 'object' ? value as ExecPayload : {}
  const failed = value instanceof Error
  const temporary = payload.via === 'temporary'
    || (payload.operation as { via?: unknown } | undefined)?.via === 'temporary'
    || (failed && (value as { via?: unknown }).via === 'temporary')
  const temporaryReason = temporary && lane?.temporary ? lane.reason : undefined
  const temporaryNotice = temporary ? `${TEMPORARY_NOTICE}${temporaryReason ? `（原因：${temporaryReason}）` : ''}` : ''
  const exitCode = payload.exitCode ?? null
  const ok = !failed && exitCode === 0
  const error = failed ? value.message : payload.error
  // `sent` 按证据判定：拿到退出码、有部分输出、或 operation 已派发，才算真的下发过。
  // 批量路径会把未派发的失败（如连接失败）也送进来，写死 true 会把「没发出去」谎报成「发了」。
  const dispatch = (payload.operation as { dispatch?: string } | undefined)?.dispatch
  const dispatched = !failed
    || payload.partialOutput !== undefined
    || (dispatch !== undefined && dispatch !== 'not-started')
  const omittedChars = typeof payload.omittedChars === 'number' && payload.omittedChars > 0 ? payload.omittedChars : undefined
  const taskId = typeof (payload.operation as { taskId?: unknown } | undefined)?.taskId === 'string'
    ? (payload.operation as { taskId: string }).taskId
    : typeof (payload as { taskId?: unknown }).taskId === 'string' ? (payload as { taskId: string }).taskId : undefined
  // 失败时截断发生在 partialOutput 上，两处都要看，否则截断了却恒回 false。
  const truncated = payload.truncated === true || String(payload.output ?? '').includes(TRUNCATED_MARKER) || String(payload.partialOutput ?? '').includes(TRUNCATED_MARKER)
  const truncationHint = truncated
    ? `输出已截断${omittedChars ? `（省略约 ${omittedChars} 字符）` : ''}：在远端用 grep/awk 收窄，或改用 remote_log 聚合，别原样重跑。`
    : ''
  // 全程统计：截断只影响 output，不影响这里。模型据此判断「中间有没有出问题」，
  // 而不是看到最后几行正常就下结论。
  const stats = payload.stats
  const outputSummary = stats && (stats.lines >= STATS_SUMMARY_MIN_LINES || stats.errorHits > 0)
    ? [
      `共 ${stats.lines} 行`,
      stats.errorHits > 0 ? `其中 ${stats.errorHits} 行疑似错误` : '未见错误行',
      truncated ? '输出已截断' : '',
    ].filter(Boolean).join('，')
    : undefined
  const statsHint = stats && stats.errorHits > 0
    ? `全程有 ${stats.errorHits} 行疑似错误：先看 output 的 [error lines] 段；要完整原文用 remote_log 或读完整日志，别原样重跑。`
    : ''
  const baseInstruction = failed && dispatched ? PARTIAL_FAILURE_INSTRUCTION
    : failed ? '命令未下发；先按 error 排除连接或目标问题，再决定是否重试。'
      : !ok ? `命令退出码 ${exitCode ?? 'unknown'}；按 output 判断原因。` : ''
  const instruction = [baseInstruction, truncationHint, statsHint, temporaryNotice].filter(Boolean).join(' ')
  return {
    serviceId,
    ok,
    ...(ok ? {} : { code: failed ? 'EXEC_FAILED' : 'EXIT_NONZERO' }),
    sent: dispatched,
    layer: dispatched ? (exitCode === null ? 'transport' : 'upstream') : 'transport',
    exitCode,
    ...(temporary ? { via: 'temporary' as const, ...(temporaryReason ? { temporaryReason } : {}) } : {}),
    output: failed ? payload.partialOutput ?? '' : payload.output ?? '',
    truncated,
    ...(omittedChars ? { omittedChars } : {}),
    ...(outputSummary ? { outputSummary } : {}),
    ...(payload.outcome !== undefined ? { outcome: payload.outcome } : {}),
    ...(payload.runId ? { runId: payload.runId } : {}),
    ...(taskId ? { taskId } : {}),
    ...(payload.operation ? { operation: payload.operation } : {}),
    ...(payload.sessionReset === true ? { sessionReset: true } : {}),
    ...(payload.duplicate === true ? { duplicate: true } : {}),
    ...(error ? { error } : {}),
    ...(instruction ? { instruction } : {}),
  }
}

/** 批量行结果：输出按行预算、operation 只留决策字段，避免 32 行把上下文吃满。 */
function compactBatchResult(value: unknown, perRow: number): unknown {
  if (!value || typeof value !== 'object') return value
  const row = value as Record<string, unknown>
  const output = typeof row.output === 'string' ? row.output : ''
  if (output.length > perRow) {
    const fitted = fitText(output, perRow)
    row.output = fitted.text
    row.truncated = true
    row.omittedChars = fitted.omittedChars
    const hint = `批量输出按行预算 ${perRow} 字符截断；需要完整输出请单条执行或改用 remote_log。`
    row.instruction = typeof row.instruction === 'string' && row.instruction ? `${row.instruction} ${hint}` : hint
  }
  const operation = row.operation
  if (operation && typeof operation === 'object') {
    const op = operation as Record<string, unknown>
    row.operation = {
      id: op.id,
      phase: op.phase,
      outcome: op.outcome,
      dispatch: op.dispatch,
      ...(typeof op.taskId === 'string' ? { taskId: op.taskId } : {}),
    }
  }
  return row
}

/** 只有执行期失败（已派发后超时/中断）才转为数据返回；审批、接管与前置校验继续抛错。 */function isExecFailure(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof TakenOverError) return false
  if (error.name === 'AbortError' || error.name === 'InterruptedError') return false
  const payload = error as { partialOutput?: unknown; operation?: { dispatch?: string } }
  return typeof payload.partialOutput === 'string'
    || (payload.operation?.dispatch !== undefined && payload.operation.dispatch !== 'not-started')
}

function notRunResult(
  serviceId: unknown,
  error: string,
  runId?: string,
  outcome?: string,
  code = 'NOT_RUN',
  taskId?: string,
): Record<string, unknown> {
  return {
    ...(typeof serviceId === 'string' ? { serviceId } : {}),
    ...(taskId ? { taskId } : {}),
    ok: false,
    code,
    sent: false,
    layer: code === 'POLICY_DENIED' ? 'prepare' : 'validate',
    exitCode: null,
    output: '',
    truncated: false,
    ...(outcome ? { outcome } : {}),
    ...(runId ? { runId } : {}),
    error,
    instruction: '未执行；修正后重试，不要另开终端。',
  }
}

interface TerminalRead { serviceId: string; status: string; exitCode?: number | null; outcome?: string; error?: string; output?: string; cursor?: number; gap?: boolean }
function terminalReadResult<T extends TerminalRead>(read: T): T & { ok: boolean; code?: string; sent: boolean; layer: string; instruction: string; next?: unknown } {
  const running = read.status === 'running'
  const ok = running || read.status === 'idle' || (read.status === 'completed' && read.exitCode === 0)
  const fitted = typeof read.output === 'string' ? fitText(read.output, TERMINAL_TOOL_CHARS) : undefined
  const base = fitted
    ? { ...read, output: fitted.text, ...(fitted.truncated ? { truncated: true as const, omittedChars: fitted.omittedChars } : {}) }
    : read
  const truncatedHint = fitted?.truncated
    ? `输出超过 ${TERMINAL_TOOL_CHARS} 字符已截断；用 cursor=${read.cursor} 继续读，不要重复 start。`
    : ''
  return {
    ...base,
    ok,
    ...(ok ? {} : { code: read.status === 'completed' ? 'EXIT_NONZERO' : 'TERMINAL_FAILED' }),
    // 读取请求本身已经到达终端，output 就是远端真实状态。
    sent: true,
    layer: 'upstream',
    instruction: running ? '任务仍在运行；继续用 read/input 轮询，不要重复 start。'
      : read.status === 'completed' && ok ? '任务已成功结束。'
        : read.status === 'completed' ? `任务已结束但未成功（exitCode ${read.exitCode ?? 'unknown'}）；按 error 与 output 核实。`
          : read.status === 'idle' ? '当前没有进行中的交互任务。'
            : '任务未正常完成；按 error 与 output 核实远端状态。',
    ...(truncatedHint ? { instruction: truncatedHint } : {}),
    ...((running || read.gap === true) && typeof read.cursor === 'number'
      ? { next: { tool: 'remote_terminal', args: { action: 'read', cursor: read.cursor } } }
      : {}),
  }
}

function runIdFields(error: unknown): Record<string, unknown> {
  const runId = error && typeof error === 'object' && 'runId' in error && typeof error.runId === 'string' ? error.runId : ''
  const receipt = error && typeof error === 'object' ? error as {outcome?: unknown; operation?: unknown} : {}
  return runId ? { runId, retention: TRACE_RETENTION, outcome: receipt.outcome, operation: receipt.operation } : {}
}

function pauseFor(id: string | undefined, service: RemoteExecService) {
  const row = service.list().find(row => row.id === id)
  return {
    ok: false,
    code: 'HUMAN_CONTROL',
    // 人正在操作：命令没发出去，重试只会再被接管。
    sent: false,
    layer: 'prepare' as const,
    status: 'human_control',
    container: row?.containerName,
    serviceId: id,
    retryAfter: 'human_release',
    instruction: HUMAN_CONTROL_INSTRUCTION,
    ...(id ? { next: [{ tool: 'remote_terminal', args: { action: 'read', service: id }, note: '用户交还后先读输出，再决定是否继续。' }] } : {}),
  }
}
function pausedResult(error: unknown, service: RemoteExecService, args?: any) {
  const id = error instanceof TakenOverError ? error.serviceId ?? args?.serviceId ?? args?.service : undefined
  return error instanceof TakenOverError ? { ...pauseFor(id, service), ...runIdFields(error) } : undefined
}
