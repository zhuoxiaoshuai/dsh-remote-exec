/**
 * Shared-session terminal host protocol.
 *
 * Each accepted socket attaches to ONE RemoteExecService session and mirrors
 * its live PTY stream; the shared session outlives any browser connection, so
 * the agent's executions and a human's keystrokes land in the same terminal.
 * Frame shapes live in ./protocol.ts. Admission follows the dsh ≥ 0.2.2-rc.2
 * conventions (AGENTS.md → Host Route & Admission Conventions): webServer-owned
 * auth, with the browser-window token dual check for the system-browser route.
 */
import { randomUUID } from 'node:crypto'
import { ControlRegistry, controlObject, readControlRequest, readLegacyControlRequest, writeControlReply, type ControlInvocation } from './control-contract.ts'
import { registerFileTransport } from './files/transport.ts'
import type { FileRequest } from './files/contracts.ts'
import type { LocalFilesRequest } from './files/local-contracts.ts'
import { LocalFilesHost } from './files/local.ts'
import { LocalTransferBroker } from './files/local-transfer.ts'
import type { OperationRecord } from './foundation/operation-store.ts'
import { compileCommandPolicy, type CompiledCommandPolicyConfig } from './command-policy.ts'
import { readSshFields, type SshProfiles, type SshProfileInput } from './ssh-profiles.ts'
import type { Duplex } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { HostConnectionHandle, PeerScope } from '@deepseek-ai/dsh-client-connection'
import { WebSocket, WebSocketServer } from 'ws'
import type { RemoteExecService } from './service.ts'
import type { IncomingMessage } from 'node:http'
import { noteWindowRefusal, registerWindowSocket, windowAdmission, type WindowAdmissionVerdict } from './host/window.ts'
import type { TerminalClientFrame, TerminalHelloFrame, TerminalServerFrame } from './protocol.ts'
import type { HostOverlay, OverlayProgress, OverlayControlContext } from './overlay-api.ts'

export const ROUTE = '/plugins/remote-exec'

/** Reasonable terminal viewport ceiling; larger values are client bugs. */
const MAX_DIMENSION = 10_000
const MAX_SOCKET_BUFFER_BYTES = 1024 * 1024

export interface VisualizationOptions {
  /** Accept keystrokes from the browser terminal (default: true). */
  commandPolicy?: CompiledCommandPolicyConfig
  sshProfiles?: SshProfiles
  overlay?: HostOverlay
  connection?: () => HostConnectionHandle | undefined
  serviceFor(sessionId: string): RemoteExecService
  allowTerminalInput?: boolean
  /** 测试替换宿主本地文件能力；缺省按当前宿主环境创建。 */
  localFilesHost?: LocalFilesHost
}

interface AttachedSocket {
  ws: WebSocket
  conversationId?: string
  service: RemoteExecService
  serviceId?: string
  v2?: boolean
  syncing?: boolean
  buffered?: Array<{ sequence: number; change: Record<string, unknown> }>
  requests?: Set<string>
  streamV2?: boolean
  pendingOutput?: { text: string; generation: number; cursor: number; timer?: ReturnType<typeof setTimeout> }
}

/** 终端输出合帧上限：按流 socket 合并小片段，避免每条 PTY chunk 都触发一次 IPC/JSON 解析。 */
export const OUTPUT_BATCH_CHARS = 16 * 1024
export const OUTPUT_BATCH_MS = 16

/** Message types routed to the control handler; everything else is a terminal frame. */


export function registerVisualization(ctx: Context, opts: VisualizationOptions): () => void {
  const allowTerminalInput = opts.allowTerminalInput !== false
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 })
  const attached = new Set<AttachedSocket>()
  const epoch = randomUUID()
  const sequences = new Map<string, number>()
  const rawSend = (ws: WebSocket, frame: unknown): void => {
    const row = frame as { type?: string; result?: { type?: string } }
    sendBounded(ws, frame, row.type === 'files-result' || row.result?.type === 'files-result' || row.type === 'local-files-result' || row.result?.type === 'local-files-result' ? 32 * 1024 * 1024 : MAX_SOCKET_BUFFER_BYTES)
  }
  const send = (ws: WebSocket, frame: TerminalServerFrame): void => {
    rawSend(ws, frame)
  }
  const flushPendingOutput = (socket: AttachedSocket): void => {
    const pending = socket.pendingOutput
    if (!pending) return
    socket.pendingOutput = undefined
    if (pending.timer) clearTimeout(pending.timer)
    try { send(socket.ws, { type: 'output', data: pending.text, generation: pending.generation, cursor: pending.cursor }) }
    catch (error) { console.warn(`[remote-exec] 终端输出发送失败（output）: ${error instanceof Error ? error.message : String(error)}`) }
  }
  const queueOutputStream = (socket: AttachedSocket, text: string, generation: number, cursor: number): void => {
    if (!text) return
    const pending = socket.pendingOutput
    const contiguous = pending && pending.generation === generation && pending.cursor === cursor - text.length
    if (pending && (!contiguous || pending.text.length + text.length > OUTPUT_BATCH_CHARS)) flushPendingOutput(socket)
    const next = socket.pendingOutput
    if (next) {
      next.text += text
      next.cursor = cursor
      if (next.text.length >= OUTPUT_BATCH_CHARS) flushPendingOutput(socket)
      return
    }
    socket.pendingOutput = {
      text,
      generation,
      cursor,
      timer: setTimeout(() => { if (socket.pendingOutput) flushPendingOutput(socket) }, OUTPUT_BATCH_MS),
    }
    if (text.length >= OUTPUT_BATCH_CHARS) flushPendingOutput(socket)
  }
  const clearPendingOutput = (socket: AttachedSocket): void => {
    const pending = socket.pendingOutput
    socket.pendingOutput = undefined
    if (pending?.timer) clearTimeout(pending.timer)
  }
  const publish = (conversationId: string | undefined, change: Record<string, unknown>): void => {
    const key = conversationId ?? ''
    const sequence = (sequences.get(key) ?? 0) + 1
    sequences.set(key, sequence)
    for (const socket of attached) {
      if (socket.conversationId !== conversationId) continue
      // 事件顺序必须稳定：先冲刷该连接尚未发送的终端输出，再发状态/控制/记录帧。
      flushPendingOutput(socket)
      if (!socket.v2 && socket.serviceId !== undefined && ['status', 'command-risk'].includes(String(change.type)) && socket.serviceId !== change.serviceId) continue
      if (socket.v2) {
        if (socket.syncing) socket.buffered?.push({ sequence, change })
        else rawSend(socket.ws, { version: 2, kind: 'event', epoch, sequence, change })
      } else send(socket.ws, change as unknown as TerminalServerFrame)
    }
  }
  const registry = new ControlRegistry(opts.overlay?.controlOperations)
  const localFilesHost = opts.localFilesHost ?? new LocalFilesHost()
  const localTransferBrokers = new WeakMap<RemoteExecService, LocalTransferBroker>()
  const localTransferFor = (service: RemoteExecService): LocalTransferBroker => {
    let broker = localTransferBrokers.get(service)
    if (!broker) {
      broker = new LocalTransferBroker({
        fileRequest: (serviceId, request, key) => service.fileRequest(serviceId, request, key),
        uploadFile: (ticket, chunks, serviceId) => service.uploadFile(ticket, chunks, serviceId),
        downloadFile: (ticket, serviceId) => service.downloadFile(ticket, serviceId),
        finishDownload: (ticket, serviceId, success, error, skipped) => service.finishFileDownload(ticket, serviceId, success, error, skipped),
        skipDownload: (ticket, serviceId) => service.skipFileDownload(ticket, serviceId),
        taskSignal: taskId => service.fileTaskSignal(taskId),
      })
      localTransferBrokers.set(service, broker)
    }
    return broker
  }
  const commandPolicy = opts.commandPolicy || compileCommandPolicy()
  const matches = (socket: AttachedSocket, payload: unknown) => socket.conversationId === (payload as {conversationId?: string})?.conversationId
  const conversationOf = (payload: unknown): string | undefined => (payload as { conversationId?: string })?.conversationId
  const roster = (service: RemoteExecService) => service.list().map(row => {
    const skip = new Set(['recovery','id','name','control','type','host','port','user','shellGeneration','status','error','commandRisk','namespace','containerId','containerName','engine','active','lastUsed'])
    const extra = Object.fromEntries(Object.entries(row).filter(([key, value]) => !skip.has(key) && value !== undefined))
    return { recovery: row.recovery, id: row.id, name: row.name, control: row.control, type: row.type, host: row.host, port: row.port, user: row.user, shellGeneration: row.shellGeneration, status: row.status, error: row.error, commandRisk: row.commandRisk, ...(row.namespace ? { namespace: row.namespace } : {}), ...(row.containerId ? { containerId: row.containerId, containerName: row.containerName } : {}), ...(row.engine ? { engine: true } : {}), ...extra }
  })
  const broadcastRoster = () => {
    const byConversation = new Map<string | undefined, AttachedSocket>()
    for (const socket of attached) byConversation.set(socket.conversationId, socket)
    // 同一服务被多个会话共享：名册与树快照只计算一次，按会话各发一份。
    const frames = new Map<RemoteExecService, Record<string, unknown>>()
    for (const [id, socket] of byConversation) {
      let frame = frames.get(socket.service)
      if (!frame) {
        frame = { type: 'roster-update', services: roster(socket.service), warning: socket.service.persistenceWarning, migration: socket.service.migrationDetails?.() ?? [], connectionTree: socket.service.treeSnapshot?.() }
        frames.set(socket.service, frame)
      }
      publish(id, frame)
    }
  }
  /** 快照里的单项读取失败只降级这一项，并留一条带文件名的宿主警告。 */
  const degradeCollector = (): { notes: string[]; isolate: (label: string, error: unknown) => void } => {
    const notes: string[] = []
    return {
      notes,
      isolate: (label, error) => {
        const detail = error instanceof Error ? error.message : String(error)
        notes.push(`${label}：${detail}`)
        console.warn(`[remote-exec] 快照降级 ${label}: ${detail}`)
      },
    }
  }
  /** 快照里每个字段单独兜底：一项坏数据只降级这一项，其余字段照常下发。 */
  interface SnapshotParts {
    services: TerminalHelloFrame['services']
    viewState?: ReturnType<RemoteExecService['viewSnapshot']>
    connectionTree?: ReturnType<RemoteExecService['treeSnapshot']>
    migration: string[]
    traces: TerminalHelloFrame['traces']
    providerCapabilities: unknown[]
    helloFields: Record<string, unknown>
    batch?: RemoteExecService['batchSnapshot']
    batchHistory: import('./terminal-batch.ts').BatchSnapshot[]
    records: OperationRecord[]
    degraded: string[]
  }
  /** v2 首帧、旧协议首帧与 v1 conversation.snapshot 共用同一套逐项隔离。 */
  const collectSnapshot = async (service: RemoteExecService): Promise<SnapshotParts> => {
    const { notes: degraded, isolate } = degradeCollector()
    // 操作记录读不出来时给空列表 + 降级原因，客户端会显示「历史记录暂不可用」。
    const records: OperationRecord[] = []
    try { for (const record of await (service.operationRecords?.() ?? [])) records.push(compactOperation(record)) }
    catch (error) { isolate('操作记录（operations.json）', error) }
    try { const note = service.operationDegradation?.(); if (note) degraded.push(note) } catch (error) { isolate('操作记录状态', error) }
    let services: TerminalHelloFrame['services'] = []
    try { services = roster(service) } catch (error) { isolate('连接列表（connections.json）', error) }
    // 视状态/分组读取失败时不下发该字段：客户端保留已有树，避免用空树覆盖用户的本地视图。
    let viewState: SnapshotParts['viewState']
    try {
      viewState = service.viewSnapshot?.()
      const warning = viewState && 'warning' in viewState ? viewState.warning : undefined
      if (typeof warning === 'string' && warning) degraded.push(warning)
    } catch (error) { isolate('视图状态（view-state.json）', error) }
    let connectionTree: SnapshotParts['connectionTree']
    try { connectionTree = service.treeSnapshot?.() } catch (error) { isolate('连接分组（connection-tree.json）', error) }
    let migration: string[] = []
    try { migration = service.migrationDetails?.() ?? [] } catch (error) { isolate('迁移记录（migration.json）', error) }
    let traces: TerminalHelloFrame['traces'] = {}
    try { traces = service.agentTraces?.() ?? {} } catch (error) { isolate('执行记录（agent-traces.json）', error) }
    let providerCapabilities: unknown[] = []
    try { providerCapabilities = service.providerCapabilities?.() ?? [] } catch (error) { isolate('provider 能力', error) }
    let helloFields: Record<string, unknown> = {}
    try { helloFields = opts.overlay?.helloFields(service) ?? {} } catch (error) { isolate('宿主浮层握手', error) }
    let batch: SnapshotParts['batch']
    let batchHistory: SnapshotParts['batchHistory'] = []
    try {
      if (typeof service.ensureBatch === 'function') {
        const runner = await service.ensureBatch(commandPolicy)
        batch = runner.snapshot
        batchHistory = runner.history.slice()
      } else {
        batch = service.batchSnapshot
        batchHistory = Array.isArray(service.batchHistory) ? service.batchHistory.slice() : batch ? [batch] : []
      }
    } catch (error) { isolate('批量队列', error) }
    return { services, viewState, connectionTree, migration, traces, providerCapabilities, helloFields, batch, batchHistory, records, degraded }
  }
  const synchronize = async (socket: AttachedSocket, requestId?: string): Promise<void> => {
    if (socket.syncing) {
      if (requestId) {
        socket.requests?.delete(requestId)
        rawSend(socket.ws, { version: 2, kind: 'response', requestId, ok: false, error: { code: 'SNAPSHOT_BUSY', message: '对话快照正在同步' } })
      }
      return
    }
    socket.syncing = true; socket.buffered = []
    try {
      const parts = await collectSnapshot(socket.service)
      // records 缺省时必须按空数组处理：这里裸调 .map 会让整个 v2 快照同步抛错，
      // 表现为窗口页永远收不到 hello（列表恒空）而 v1 路径不受影响。
      const records = Array.isArray(parts.records) ? parts.records : []
      const operations = new Map(records.map(record => [record.id, record]))
      for (const event of socket.buffered) if (event.change.type === 'operation-update') {
        const record = event.change.record as OperationRecord
        operations.set(record.id, record)
      }
      const snapshot = {
        type: 'hello', services: parts.services, warning: socket.service.persistenceWarning, migration: parts.migration,
        ...(parts.viewState === undefined ? {} : { viewState: parts.viewState }),
        ...(parts.connectionTree === undefined ? {} : { connectionTree: parts.connectionTree }),
        terminalInput: allowTerminalInput, ...parts.helloFields,
        providerCapabilities: parts.providerCapabilities, traces: parts.traces, operations: [...operations.values()], batch: parts.batch, batchHistory: parts.batchHistory,
        ...(parts.degraded.length ? { degraded: parts.degraded } : {}),
      }
      rawSend(socket.ws, { version: 2, kind: 'snapshot', requestId, epoch, sequence: sequences.get(socket.conversationId ?? '') ?? 0, snapshot })
    } catch (error) {
      rawSend(socket.ws, { version: 2, kind: 'response', requestId: requestId ?? 'snapshot', ok: false, error: { code: 'SNAPSHOT_FAILED', message: error instanceof Error ? error.message : '无法读取对话快照' } })
      socket.ws.close(1011, 'Snapshot unavailable')
    } finally { socket.syncing = false; socket.buffered = []; if (requestId) socket.requests?.delete(requestId) }
  }
  const disposeBatch = ctx.on('remote-exec/batch', payload => {
    publish(conversationOf(payload), {type:'batch-update', snapshot:payload.snapshot, history:payload.history})
  })
  const disposeRoster = ctx.on('remote-exec/roster', broadcastRoster)
  const disposeControl = ctx.on('remote-exec/control', payload => {
    publish(conversationOf(payload), { type: 'control', ...payload })
  })
  const disposeAgentTrace = ctx.on('remote-exec/agent-trace', payload => {
    publish(conversationOf(payload), { type: 'agent-trace', serviceId: payload.serviceId, entries: payload.entries })
  })
  const disposeOperation = (ctx.on as Function)('remote-exec/operation', (payload: { conversationId?: string; record: OperationRecord }) => publish(conversationOf(payload), { type: 'operation-update', record: compactOperation(payload.record) }))
  const disposeFiles = (ctx.on as Function)('remote-exec/files', (payload: { conversationId?: string; task: import('./files/contracts.ts').FileTask }) => publish(conversationOf(payload), { type: 'files-update', task: { ...payload.task, items: payload.task.items.slice(0, 100), totalItems: payload.task.totalItems ?? payload.task.items.length } }))
  const scans = new WeakMap<WebSocket, { abort: AbortController; scanId?: string }>()
  const handleControl = async (context: OverlayControlContext, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const { service, ws, meta } = context
    const requestId = meta.requestId
    let diagnostic: OverlayProgress | undefined
    let sshSecrets: string[] = []
    try {
      if (meta.method === 'files.request') {
        if (typeof params.action !== 'string') throw new Error('PROTOCOL_INVALID: invalid action')
        if (typeof params.serviceId !== 'string' || !params.serviceId || params.serviceId.length > 100) throw new Error('PROTOCOL_INVALID: invalid service')
        const readOnly = ['capabilities', 'list', 'stat', 'readText', 'prepareDownload', 'planDelete', 'task', 'cancel', 'rejectTransfer', 'completeEntry']
        if (params.action === 'retry') {
          const original = await service.operationRecord(String(params.taskId))
          if (original && original.serviceId === params.serviceId && original.kind === 'files:prepareDownload') readOnly.push('retry')
        }
        if (!allowTerminalInput && !readOnly.includes(params.action)) throw new Error('FILE_WRITE_DISABLED: 当前配置禁止人工文件修改')
        const { serviceId, ...fileParams } = params
        let result = await service.fileRequest(serviceId, { ...fileParams, action: params.action } as FileRequest, requestId)
        if (!allowTerminalInput && result && typeof result === 'object') {
          const value = result as Record<string, unknown>
          const readonly = { write: false, mkdir: false, rename: false, remove: false }
          result = params.action === 'capabilities' ? { ...value, ...readonly } : value.capabilities ? { ...value, capabilities: { ...(value.capabilities as object), ...readonly } } : value
        }
        return { result }
      }
      if (meta.method === 'localFiles.request') {
        if (typeof params.action !== 'string') throw new Error('PROTOCOL_INVALID: invalid action')
        const action = params.action
        const readOnly = ['roots', 'list', 'icons', 'pickDirectory']
        if (!allowTerminalInput && !readOnly.includes(action)) throw new Error('FILE_WRITE_DISABLED: 当前配置禁止人工文件修改')
        const request = params as unknown as LocalFilesRequest
        if (action === 'roots') return { result: localFilesHost.roots() }
        if (action === 'list') return { result: await localFilesHost.list(request.path ?? '') }
        if (action === 'icons') return { result: await localFilesHost.icons(request.extensions) }
        if (action === 'pickDirectory') return { result: await localFilesHost.pickDirectory(request.path) }
        if (action === 'open' || action === 'reveal' || action === 'properties') {
          await localFilesHost[action](request.path ?? '')
          return { result: { success: true } }
        }
        const serviceId = typeof request.serviceId === 'string' ? request.serviceId : ''
        if (!serviceId || serviceId.length > 100) throw new Error('PROTOCOL_INVALID: invalid service')
        const broker = localTransferFor(service)
        if (action === 'upload') return { result: await broker.upload({ serviceId, paths: request.paths ?? [], targetDir: request.targetDir ?? '', overwrite: request.overwrite === 'replace' ? 'replace' : 'skip' }, requestId) }
        if (action === 'download') return { result: await broker.download({ serviceId, paths: request.paths ?? [], targetDir: request.targetDir ?? '', overwrite: request.overwrite === 'replace' ? 'replace' : 'skip' }, requestId) }
        if (action === 'retry') return { result: await broker.retry({ serviceId, taskId: request.taskId ?? '' }, requestId) }
        throw new Error('PROTOCOL_INVALID: action')
      }
      if (meta.method === 'operations.list') {
        if (params.serviceId !== undefined && typeof params.serviceId !== 'string') throw new Error('PROTOCOL_INVALID: invalid service')
        return { records: (await service.operationRecords(params.serviceId)).map(compactOperation) }
      }
      if (meta.method.startsWith('workspace.tree.')) {
        const action = meta.method.slice('workspace.tree.'.length)
        if (action !== 'get' && !allowTerminalInput) throw new Error('Human terminal input is disabled')
        return { connectionTree: await service.treeRequest(action, params) }
      }
      if (meta.method === 'workspace.listPreferences.update') { service.saveListPreferences(String(params.key), params.preferences); return { success: true } }
      if (meta.method === 'workspace.view') {
        service.saveView(String(params.key), params.layout); return { success: true }
      }
      if (meta.method === 'workspace.migrationRetry') {
        if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
        await service.retryConnectionMigration(); return { migration: service.migrationDetails() }
      }
      if (meta.method === 'operations.get') {
        if (typeof params.operationId !== 'string' || !params.operationId || params.operationId.length > 100) throw new Error('PROTOCOL_INVALID: invalid operation')
        const record = await service.operationRecord(params.operationId)
        return { record: record && compactOperation(record) }
      }
      if (meta.method === 'operations.retryPersistence') {
        if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
        await service.retryOperationPersistence()
        return { success: true }
      }
      if (meta.method.startsWith('provider.')) return opts.overlay!.handleControl(context, params)
      if (meta.method === 'profiles.list' || meta.method === 'profiles.delete' || meta.method === 'profiles.forgetSecret') {
        if (meta.method !== 'profiles.list') {
          if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
          if (typeof params.profileId !== 'string' || !/^[a-f0-9]{64}$/.test(params.profileId)) throw new Error('Invalid SSH profile')
          await opts.sshProfiles?.forget(params.profileId, meta.method === 'profiles.forgetSecret')
        }
        return {...(opts.sshProfiles?.list() ?? {sshProfiles:[],passwordStorage:false})}
      } else if (meta.method === 'batches.submit' || meta.method === 'batches.cancel' || meta.method === 'batches.delete' || meta.method === 'batches.clear') {
        if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
        const batch = await service.ensureBatch(commandPolicy)
        if (meta.method === 'batches.submit') batch.start(params.serviceIds, params.command as string, requestId)
        else if (meta.method === 'batches.cancel') batch.cancel(params.batchId as string)
        else if (meta.method === 'batches.delete') return { deleted: batch.deleteBatch(params.batchId as string), snapshot: batch.snapshot, history: batch.history }
        else return { cleared: batch.clearHistory(), snapshot: batch.snapshot, history: batch.history }
        return {snapshot: batch.snapshot, history: batch.history}
      } else if (meta.method === 'ssh.open' || meta.method === 'ssh.test') {
        if (meta.wireVersion === 2 && meta.method === 'ssh.test' && params.fingerprint !== undefined) throw new Error('CHALLENGE_REQUIRED: 请从已有 SSH 终端确认绑定的指纹挑战')
        for (const flag of ['useSavedPassword', 'rememberPassword']) if (params[flag] !== undefined && typeof params[flag] !== 'boolean') throw new Error('Invalid SSH preference')
        if (params.profileId !== undefined && typeof params.profileId !== 'string') throw new Error('Invalid SSH profile')
        if (typeof params.host !== 'string' || (params.port !== undefined && (typeof params.port !== 'number' || !Number.isInteger(params.port) || params.port < 1 || params.port > 65535)) || (params.user !== undefined && typeof params.user !== 'string') || (params.password !== undefined && typeof params.password !== 'string') || (params.name !== undefined && typeof params.name !== 'string')) throw new Error('Invalid SSH session request')
        if (params.useSavedPassword && !allowTerminalInput) throw new Error('Human terminal input is disabled')
        if (params.useSavedPassword && !opts.sshProfiles) throw new Error('SSH password storage is unavailable')
        const requested: SshProfileInput = { ...params, host: params.host, ...readSshFields(params) }
        const target: SshProfileInput = opts.sshProfiles ? await opts.sshProfiles.resolve(requested) : requested
        sshSecrets = secretTexts(target)
        if (meta.method === 'ssh.test') {
          if (params.fingerprint !== undefined && typeof params.fingerprint !== 'string') throw new Error('Invalid SSH fingerprint')
          const abort = new AbortController()
          const cancel = () => abort.abort()
          ws.once('close', cancel)
          try {
            await service.testSsh(target, abort.signal, params.fingerprint)
            return { success: true }
          } finally { ws.off('close', cancel) }
        }
        const created = await service.createSsh(target, undefined, false, undefined, requestId, undefined, typeof params.parentId === 'string' ? params.parentId : undefined)
        let warning: string | undefined
        try { warning = await opts.sshProfiles?.save(target) } catch { warning = '连接已成功，但无法保存连接历史' }
        return { service: created, warning }
      } else if (meta.method === 'docker.test') {
        const abort = new AbortController()
        const cancel = () => abort.abort()
        ws.once('close', cancel)
        try {
          await service.pingDockerEngine(abort.signal)
          return { success: true }
        } finally { ws.off('close', cancel) }
      } else if (meta.method === 'docker.discover' || meta.method === 'docker.open') {
        if (params.engine !== undefined && typeof params.engine !== 'boolean') throw new Error('Invalid Docker target')
        if (params.engine === true) {
          if (params.host !== undefined || params.user !== undefined || params.password !== undefined || params.port !== undefined) throw new Error('本机容器不要填写主机')
          const abort = new AbortController()
          const cancel = () => abort.abort()
          ws.once('close', cancel)
          try {
            if (meta.method === 'docker.discover') {
              const containers = await service.listDockerContainers({ engine: true }, abort.signal)
              return { containers }
            }
            if (typeof params.containerId !== 'string') throw new Error('请先选择容器')
            if (params.containerName !== undefined && typeof params.containerName !== 'string') throw new Error('Invalid container name')
            if (params.name !== undefined && typeof params.name !== 'string') throw new Error('Invalid Docker session request')
            const created = await service.createDocker({ engine: true, name: params.name, containerId: params.containerId, containerName: params.containerName }, abort.signal, false, undefined, requestId, undefined, typeof params.parentId === 'string' ? params.parentId : undefined)
            return { service: created }
          } finally { ws.off('close', cancel) }
        }
        for (const flag of ['useSavedPassword', 'rememberPassword']) if (params[flag] !== undefined && typeof params[flag] !== 'boolean') throw new Error('Invalid SSH preference')
        if (params.profileId !== undefined && typeof params.profileId !== 'string') throw new Error('Invalid SSH profile')
        if (meta.method === 'docker.discover' && typeof params.serviceId === 'string') {
          const abort = new AbortController()
          const cancel = () => abort.abort()
          ws.once('close', cancel)
          try {
            const containers = await service.listDockerFor(params.serviceId, abort.signal)
            return { containers }
          } finally { ws.off('close', cancel) }
        }
        if (typeof params.host !== 'string' || (params.port !== undefined && (typeof params.port !== 'number' || !Number.isInteger(params.port) || params.port < 1 || params.port > 65535)) || (params.user !== undefined && typeof params.user !== 'string') || (params.password !== undefined && typeof params.password !== 'string') || (params.name !== undefined && typeof params.name !== 'string')) throw new Error('Invalid Docker session request')
        if (params.useSavedPassword && !allowTerminalInput) throw new Error('Human terminal input is disabled')
        if (params.useSavedPassword && !opts.sshProfiles) throw new Error('SSH password storage is unavailable')
        const requested: SshProfileInput = { ...params, host: params.host, ...readSshFields(params) }
        const target: SshProfileInput = opts.sshProfiles ? await opts.sshProfiles.resolve(requested) : requested
        sshSecrets = secretTexts(target)
        const abort = new AbortController()
        const cancel = () => abort.abort()
        ws.once('close', cancel)
        try {
          if (meta.method === 'docker.discover') {
            const containers = await service.listDockerContainers(target, abort.signal)
            return { containers }
          }
          if (typeof params.containerId !== 'string') throw new Error('请先选择容器')
          if (params.containerName !== undefined && typeof params.containerName !== 'string') throw new Error('Invalid container name')
          const created = await service.createDocker({ ...target, containerId: params.containerId, containerName: typeof params.containerName === 'string' ? params.containerName : undefined }, abort.signal, false, undefined, requestId, undefined, typeof params.parentId === 'string' ? params.parentId : undefined)
          let warning: string | undefined
          try { warning = await opts.sshProfiles?.save(target) } catch { warning = '连接已成功，但无法保存连接历史' }
          return { service: created, warning }
        } finally { ws.off('close', cancel) }
      } else if (meta.method === 'ssh.confirmHost') {
        if (typeof params.serviceId !== 'string' || typeof params.fingerprint !== 'string') throw new Error('Invalid SSH host confirmation')
        const bound = params.challengeId !== undefined || params.attempt !== undefined || params.generation !== undefined
        if (meta.wireVersion === 2 && !bound) throw new Error('CHALLENGE_REQUIRED: SSH 指纹确认需要有效的连接挑战')
        if (bound && (typeof params.challengeId !== 'string' || !Number.isSafeInteger(params.attempt) || !Number.isSafeInteger(params.generation))) throw new Error('PROTOCOL_INVALID: invalid SSH challenge')
        service.confirmSshHost(params.serviceId, params.fingerprint, bound ? { challengeId: params.challengeId as string, attempt: params.attempt as number, generation: params.generation as number } : undefined)
        await service.connect(params.serviceId)
        return { serviceId: params.serviceId, newSession: true }
      } else if (meta.method === 'ssh.trustHost') {
        // 指纹变化后由表单显式确认；服务端只接受当前 pending 的指纹。
        if (typeof params.host !== 'string' || !params.host.trim() || params.host.length > 255) throw new Error('Invalid SSH host')
        if (typeof params.port !== 'number' || !Number.isInteger(params.port) || params.port < 1 || params.port > 65535) throw new Error('Invalid SSH port')
        if (typeof params.user !== 'string' || !params.user || params.user.length > 128 || /[\x00-\x1f\x7f/:@]/.test(params.user)) throw new Error('Invalid SSH user')
        if (typeof params.fingerprint !== 'string' || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(params.fingerprint)) throw new Error('Invalid SSH fingerprint')
        service.trustSshHost(params.host, params.port, params.user, params.fingerprint)
        return { success: true }
      } else if (meta.method === 'terminal.takeover' || meta.method === 'terminal.handBack') {
        if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
        if (typeof params.serviceId !== 'string') throw new Error('Invalid service')
        if (meta.method === 'terminal.takeover') service.takeover(params.serviceId)
        else service.handBack(params.serviceId)
        return { serviceId: params.serviceId, control: service.controlOf(params.serviceId) }
      } else if (meta.method === 'services.clone') {
        if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
        if (typeof params.serviceId !== 'string') throw new Error('Invalid service')
        const abort = new AbortController()
        const cancel = () => abort.abort()
        const start = Date.now()
        ws.once('close', cancel)
        try {
          const created = await service.cloneService(params.serviceId, abort.signal, progress => {
            diagnostic = { ...progress, elapsedMs: Date.now() - start }
            context.progress(opts.overlay?.progressType || 'progress', { diagnostic })
          }, requestId)
          return { service: created }
        } finally { ws.off('close', cancel) }
      } else if (meta.method === 'services.close') {
        const ids = closeServiceIds(params)
        await service.closeServices(ids)
        return { serviceId: ids[0], ...(ids.length > 1 ? { serviceIds: ids } : {}) }
      } else if (meta.method === 'services.reconnect') {
        if (typeof params.serviceId !== 'string') throw new Error('Invalid service')
        const newSession = service.statusOf(params.serviceId) !== 'online'
        if (params.password !== undefined && typeof params.password !== 'string') throw new Error('密码格式不正确')
        if (params.jumpCredential !== undefined && typeof params.jumpCredential !== 'string') throw new Error('跳板口令格式不正确')
        if (params.rememberPassword !== undefined && typeof params.rememberPassword !== 'boolean') throw new Error('记住密码选项不正确')
        if (params.containerId !== undefined && typeof params.containerId !== 'string') throw new Error('容器标识无效')
        if (params.containerName !== undefined && typeof params.containerName !== 'string') throw new Error('容器名称无效')
        sshSecrets = [params.password, params.jumpCredential].filter((value): value is string => typeof value === 'string')
        if (params.password !== undefined || params.jumpCredential !== undefined || params.target !== undefined || params.containerId !== undefined) service.supplyConnection(params.serviceId,params)
        await service.connect(params.serviceId)
        const saved = params.rememberPassword === true ? await service.rememberSshPassword(params.serviceId) : undefined
        return { serviceId: params.serviceId, newSession, ...saved }
      } else if (meta.method === 'tunnels.open' || meta.method === 'tunnels.close') {
        if (typeof params.serviceId !== 'string' || typeof params.localPort !== 'number') throw new Error('Invalid SSH forward')
        const forwards = meta.method === 'tunnels.close'
          ? await service.stopSshForward(params.serviceId, params.localPort)
          : await service.startSshForward(params.serviceId, { localPort: params.localPort, targetHost: typeof params.targetHost === 'string' ? params.targetHost : '', targetPort: typeof params.targetPort === 'number' ? params.targetPort : 0 }, requestId)
        return { serviceId: params.serviceId, forwards }
      }
    } catch (error) {
      const rawText = error instanceof Error ? error.message : String(error)
      const text = sshSecrets.reduce((next, secret) => secret ? next.split(secret).join('[已隐藏]') : next, rawText)
      throw Object.assign(new Error(text), error instanceof Error ? Object.fromEntries(Object.entries(error).filter(([key]) => !['message', 'name', 'stack'].includes(key))) : {}, { ...opts.overlay?.formatError?.(error, diagnostic) })
    }
    throw new Error('METHOD_UNAVAILABLE: no handler')
  }

  const control = async (ws: WebSocket, request: ControlInvocation): Promise<void> => {
    const socket = [...attached].find(row => row.ws === ws)
    if (!socket) return
    const { meta } = request
    if (socket.requests!.has(meta.requestId)) {
      rawSend(ws, writeControlReply({ meta, kind: 'response', data: {}, error: { code: 'REQUEST_CONFLICT', message: 'Request is already active' } }, registry)); return
    }
    if (socket.requests!.size >= 128) {
      rawSend(ws, writeControlReply({ meta, kind: 'response', data: {}, error: { code: 'RESOURCE_LIMIT', message: 'Too many active requests' } }, registry)); return
    }
    socket.requests!.add(meta.requestId)
    const context: OverlayControlContext = {
      meta, service: socket.service, ws, allowTerminalInput, scans,
      progress: (type, data) => rawSend(ws, writeControlReply({ meta, kind: 'progress', data }, registry, type)),
    }
    try {
      if (meta.method === 'conversation.snapshot') {
        if (meta.wireVersion === 2) await synchronize(socket, meta.requestId)
        else {
          // v1 快照请求与 v2 首帧共用同一套逐项隔离，任一字段坏掉都不会退化成错误响应。
          const parts = await collectSnapshot(socket.service)
          rawSend(ws, { type: 'hello', requestId: meta.requestId, services: parts.services, ...(parts.connectionTree === undefined ? {} : { connectionTree: parts.connectionTree }), ...(parts.viewState === undefined ? {} : { viewState: parts.viewState }), operations: parts.records, terminalInput: allowTerminalInput, ...parts.helloFields, ...(parts.degraded.length ? { degraded: parts.degraded } : {}) })
        }
        return
      }
      const data = await handleControl(context, request.params)
      if (data) rawSend(ws, writeControlReply({ meta, kind: 'response', data,
        ...(typeof data.error === 'string' ? { error: { code: 'REQUEST_FAILED', message: data.error } } : {}) }, registry))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const data = error instanceof Error ? Object.fromEntries(Object.entries(error).filter(([key]) => !['message', 'name', 'stack'].includes(key))) : {}
      const serviceId = typeof data.serviceId === 'string' ? data.serviceId : undefined
      if (serviceId && socket.service.sshTrustChallenge?.(serviceId)) publish(socket.conversationId, { type: 'roster-update', services: roster(socket.service), warning: socket.service.persistenceWarning, migration: socket.service.migrationDetails?.() ?? [], connectionTree: socket.service.treeSnapshot?.() })
      rawSend(ws, writeControlReply({ meta, kind: 'response', data, error: { code: /^[A-Z_]+:/.test(message) ? message.split(':')[0] : 'REQUEST_FAILED', message } }, registry))
    } finally { socket.requests!.delete(meta.requestId) }
  }

  const disposeStatus = ctx.on('remote-exec/status', payload => {
    publish(conversationOf(payload), { type: 'status', ...payload })
  })

  const disposeTerminal = ctx.on('remote-exec/terminal', payload => {
    for (const socket of attached) {
      if (!matches(socket, payload)) continue
      if (socket.serviceId === payload.serviceId) {
        if (socket.streamV2) {
          // 输出事件通常自带 generation/cursor：只有旧协议/测试缺字段时才查快照，
          // 否则每个日志块都复制 16k 转录文本。快照拿不到时退化为不带 generation 的 output 帧。
          if (typeof payload.generation === 'number' && typeof payload.cursor === 'number') {
            queueOutputStream(socket, payload.text, payload.generation, payload.cursor)
          } else {
            try {
              const snapshot = socket.service.terminalSnapshotOf(payload.serviceId)
              queueOutputStream(socket, payload.text, payload.generation ?? snapshot.generation, payload.cursor ?? snapshot.cursor)
            } catch (error) {
              console.warn(`[remote-exec] 终端输出附加快照失败（output）: ${error instanceof Error ? error.message : String(error)}`)
              try { send(socket.ws, { type: 'output', data: payload.text }) }
              catch (sendError) { console.warn(`[remote-exec] 终端输出降级发送失败（output）: ${sendError instanceof Error ? sendError.message : String(sendError)}`) }
            }
          }
        } else {
          try { send(socket.ws, { type: 'output', data: payload.text }) }
          catch (error) { console.warn(`[remote-exec] 终端输出发送失败（output）: ${error instanceof Error ? error.message : String(error)}`) }
        }
      }
    }
  })

  // AI 执行不再驱动界面：不发布 open-request，不打开右侧栏或切换当前终端。
  const disposeCommandRisk = ctx.on('remote-exec/command-risk', payload => {
    publish(conversationOf(payload), { type: 'command-risk', ...payload })
  })

  // 窗口页在系统浏览器里连这条路（只有自签 token，宿主认不出），所以匿名放行
  // 进 handler，由 admit（DSH 会话）或窗口 token 双轨把关——AGENTS.md 约定 3。
  const disposeRoute = ctx.webServer.registerUpgrade({
    path: ROUTE,
    auth: 'anonymous',
    handler(req, socket: Duplex, head, peer?: PeerScope) {
      if (new URL(req.url || '/', 'http://localhost').pathname !== ROUTE) return
      const connection = opts.connection === undefined ? ctx.get('connection', false) as HostConnectionHandle | undefined : opts.connection()
      const verdict = windowAdmission(connection, req, peer)
      if (!verdict.granted) {
        noteWindowRefusal(ROUTE, verdict)
        rejectUpgrade(socket, verdict.status, verdict.detail)
        return
      }
      wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, verdict))
    },
  })

  /**
   * 终端帧失败只回一帧 error：handleFrame 运行在 ws 的 message 监听器里，
   * 未捕获异常会变成 EventEmitter 内的进程级错误。这里保留连接，让客户端能继续。
   */
  const handleFrameSafely = (socket: AttachedSocket, service: RemoteExecService, raw: string, type: string): void => {
    try { handleFrame(socket, service, allowTerminalInput, raw, opts.overlay, flushPendingOutput) }
    catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      console.warn(`[remote-exec] 终端帧处理失败（${type}）: ${detail}`)
      send(socket.ws, { type: 'error', message: detail })
    }
  }

  wss.on('connection', (ws, req, verdict?: WindowAdmissionVerdict) => {
    if (!verdict?.granted) { ws.terminate(); return }
    const unregister = verdict.windowId === undefined ? undefined : registerWindowSocket(verdict.windowId, () => ws.terminate())
    if (verdict.windowId !== undefined && unregister === undefined) return
    ws.once('close', () => unregister?.())
    if (new URL(req.url || '/', 'http://localhost').searchParams.has('conversationId')) { send(ws, {type:'error', message:'Terminal upgraded to shared workspace; refresh this page'}); ws.close(1008); return }
    const conversationId = undefined
    let selected: RemoteExecService
    try { selected = opts.serviceFor(conversationId || ''); if (!selected) throw new Error('缺少对话') } catch { send(ws, {type:'error', message:'请先选择有效的 DSH 对话'}); ws.close(1008); return }
    const service = selected
    const v2 = new URL(req.url || '/', 'http://localhost').searchParams.get('controlVersion') === '2'
    const socket: AttachedSocket = { ws, conversationId, service, v2, requests: new Set() }
    attached.add(socket)
    if (v2) void synchronize(socket).catch(error => {
      // 首帧失败不能变成 unhandledRejection：只记日志，连接保留给后续控制请求。
      console.warn(`[remote-exec] 首帧快照发送失败: ${error instanceof Error ? error.message : String(error)}`)
    })
    else {
      // 旧协议首帧同样逐项兜底：任何一项坏数据都不能让连接在首帧就断掉。
      void (async () => {
        const parts = await collectSnapshot(service)
        send(ws, {
          type: 'hello',
          services: parts.services,
          warning: service.persistenceWarning,
          migration: parts.migration,
          ...(parts.viewState === undefined ? {} : { viewState: parts.viewState }),
          ...(parts.connectionTree === undefined ? {} : { connectionTree: parts.connectionTree }),
          terminalInput: allowTerminalInput,
          ...parts.helloFields,
          traces: parts.traces,
          ...(parts.degraded.length ? { degraded: parts.degraded } : {}),
        })
        if (parts.batch) send(ws, { type: 'batch-update', snapshot: parts.batch, history: parts.batchHistory })
      })().catch(error => {
        console.warn(`[remote-exec] 旧协议首帧失败: ${error instanceof Error ? error.message : String(error)}`)
        send(ws, { type: 'error', message: '无法读取会话快照' })
      })
    }
    ws.on('message', raw => {
      try { if (opts.serviceFor(conversationId || '') !== service) throw new Error('Conversation replaced') }
      catch { ws.close(1008, 'Conversation unavailable'); return }
      let message
      try { message = JSON.parse(String(raw)) } catch { return }
      if (!controlObject(message)) return
      if (Buffer.byteLength(String(raw)) > 128 * 1024 && message.type !== 'files-request' && !(message.version === 2 && message.method === 'files.request')) { ws.close(1009, 'Control payload too large'); return }
      const legacy = typeof message.type === 'string' ? registry.byLegacy(message.type) : undefined
      const envelope = !legacy && ('version' in message || 'kind' in message || 'method' in message || 'params' in message)
      if (legacy || envelope) {
        const requestId = typeof message.requestId === 'string' && message.requestId.length <= 100 ? message.requestId : ''
        try {
          if (legacy && socket.v2) throw new Error('PROTOCOL_INVALID: v2 control requires an envelope')
          if (envelope && !socket.v2) throw new Error('PROTOCOL_VERSION: controlVersion=2 is required')
          const request = legacy ? readLegacyControlRequest(message, registry) : readControlRequest(message, registry)
          void control(ws, request).catch(error => {
            // control 内部的错误回复本身也可能失败（连接已断），这里兜住以免变成未捕获拒绝。
            console.warn(`[remote-exec] 控制请求处理失败（${request.meta.method}）: ${error instanceof Error ? error.message : String(error)}`)
          })
        } catch (error) {
          const text = error instanceof Error ? error.message : 'Invalid control request'
          if (socket.v2) rawSend(ws, { version: 2, kind: 'response', requestId, ok: false, error: { code: text.split(':')[0], message: text } })
          else rawSend(ws, { type: 'request-error', requestId, message: text })
        }
        return
      }
      if (message?.type === 'activate-conversation') { service.activate(ws,true); return }
      if (message?.type === 'active-terminal') {
        service.setActiveViewer(ws, typeof message.serviceId === 'string' ? message.serviceId : undefined)
        const ids = Array.isArray(message.visibleIds) ? message.visibleIds.filter((id: unknown) => typeof id === 'string').slice(0, 2) : typeof message.serviceId === 'string' ? [message.serviceId] : []
        // 首次连接必须由用户显式发起；已连接过的终端保持视口激活即恢复的原有行为。
        for (const id of ids) { if (!service.requiresManualConnect?.(id)) void service.connect(id).catch(() => {}) }
        return
      }
      handleFrameSafely(socket, service, String(raw), typeof message?.type === 'string' ? message.type : 'unknown')
    })
    ws.on('close', () => { clearPendingOutput(socket); attached.delete(socket); service.setActiveViewer?.(ws); service.activate(ws,false) })
    ws.on('error', () => { clearPendingOutput(socket); attached.delete(socket); service.setActiveViewer?.(ws) })
  })

  const disposeFileTransport = registerFileTransport(ctx, { serviceFor: opts.serviceFor, allowWrites: allowTerminalInput, connection: opts.connection })
  return () => {
    localFilesHost.dispose()
    disposeFileTransport()
    disposeFiles()
    disposeBatch()
    disposeRoster()
    disposeControl()
    disposeAgentTrace()
    disposeOperation()
    disposeTerminal()
    disposeStatus()
    disposeCommandRisk()
    disposeRoute()
    for (const socket of attached) {
      clearPendingOutput(socket)
      try {
        socket.ws.terminate()
      } catch {
        // already gone
      }
    }
    attached.clear()
    wss.close()
  }
}

/**
 * One frame up from the browser terminal: attach to a service, or pipe
 * keystrokes / resizes into the service bound to this socket at open.
 */
function handleFrame(
  socket: AttachedSocket,
  service: RemoteExecService,
  allowTerminalInput: boolean,
  raw: string,
  overlay?: HostOverlay,
  flushOutput?: (socket: AttachedSocket) => void,
): void {
  let message: TerminalClientFrame & { serviceId?: unknown }
  try {
    message = JSON.parse(raw)
  } catch {
    return
  }
  if (!message || typeof message.type !== 'string') return

  if (message.type === 'open') {
    if (socket.serviceId !== undefined) return
    const serviceId = typeof message.serviceId === 'string' ? message.serviceId : ''
    const snapshot = service.list().find(item => item.id === serviceId)
    if (!snapshot) {
      send(socket.ws, { type: 'error', message: `unknown service '${serviceId}'` })
      return
    }
    socket.serviceId = serviceId
    socket.streamV2 = message.streamVersion === 2
    flushOutput?.(socket)
    sendTerminalSnapshot(socket)
    send(socket.ws, { type: 'status', serviceId, status: snapshot.status, error: snapshot.error })
    if (snapshot.control) send(socket.ws, { type: 'control', serviceId, control: snapshot.control })
    return
  }

  const frameServiceId = socket.serviceId
  if (!frameServiceId) return
  if (message.type === 'stream-sync') { if (socket.streamV2) { flushOutput?.(socket); sendTerminalSnapshot(socket) } return }
  if (socket.streamV2 && (message.type === 'input' || message.type === 'resize') && message.generation !== service.terminalSnapshotOf(frameServiceId, 0).generation) {
    flushOutput?.(socket)
    sendTerminalSnapshot(socket)
    return
  }

  if (message.type === 'input') {
    if (!allowTerminalInput) return
    if (typeof message.data !== 'string' || message.data.length === 0) return
    try { service.input(frameServiceId, message.data) } catch (error) { send(socket.ws, { type: 'error', message: error instanceof Error ? error.message : String(error) }) }
    return
  }

  if (message.type === 'resize') {
    const cols = Number(message.cols)
    const rows = Number(message.rows)
    if (
      Number.isFinite(cols) && Number.isFinite(rows) &&
      cols > 0 && rows > 0 && cols <= MAX_DIMENSION && rows <= MAX_DIMENSION
    ) {
      service.resize(frameServiceId, Math.floor(cols), Math.floor(rows))
    }
  }
}

export function compactOperation(record: OperationRecord): OperationRecord {
  const details = record.fileDetails as { items?: unknown[]; totalItems?: number } | undefined
  if (!details || !Array.isArray(details.items)) return record
  // The stored receipt is truncated to a page, so prefer its recorded total over the page length.
  return { ...record, fileDetails: { ...details, items: details.items.slice(0, 100), totalItems: details.totalItems ?? details.items.length } }
}

function rejectUpgrade(socket: Duplex, status: 401 | 403 | 503, detail?: string): void {
  const reason = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Service Unavailable'
  // 浏览器只在 DevTools 里显示「握手失败」，把 detail 放进响应头才看得到真实原因。
  const extra = detail === undefined ? '' : `X-Remote-Exec-Rejection: ${detail.replace(/[^\x20-\x7e]/g, '')}\r\n`
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n${extra}\r\n`)
  socket.destroy()
}

function closeServiceIds(message: { serviceId?: unknown; serviceIds?: unknown }): string[] {
  if (message.serviceIds !== undefined) {
    if (!Array.isArray(message.serviceIds) || message.serviceIds.some(id => typeof id !== 'string' || !id.trim())) throw new Error('Invalid service')
    const ids = [...new Set(message.serviceIds.map(id => String(id).trim()))]
    if (!ids.length || ids.length > 64) throw new Error('请选择要关闭的终端')
    return ids
  }
  if (typeof message.serviceId !== 'string' || !message.serviceId.trim()) throw new Error('Invalid service')
  return [message.serviceId]
}

function secretTexts(target: SshProfileInput): string[] {
  return [target.password, target.passphrase, target.keyboardInteractive, target.jump?.password, target.jump?.passphrase, target.jump?.keyboardInteractive].filter((value): value is string => !!value)
}

function sendTerminalSnapshot(socket: AttachedSocket): void {
  const serviceId = socket.serviceId!
  if (!socket.streamV2) {
    send(socket.ws, { type: 'attached', serviceId, transcript: socket.service.terminalTailOf(serviceId, Number.MAX_SAFE_INTEGER) })
    return
  }
  const snapshot = socket.service.terminalSnapshotOf(serviceId)
  const startCursor = Math.max(0, snapshot.cursor - snapshot.transcript.length)
  send(socket.ws, { type: 'attached', serviceId, streamVersion: 2, ...snapshot, startCursor, truncated: startCursor > 0 })
}

/** Slow consumers lose only their browser transport, never the shared PTY. */
export function sendBounded(ws: Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send' | 'terminate'>, frame: unknown, maxBytes = MAX_SOCKET_BUFFER_BYTES): boolean {
  try {
    if (ws.readyState !== WebSocket.OPEN) return false
    const text = JSON.stringify(frame)
    if (ws.bufferedAmount + Buffer.byteLength(text, 'utf8') > maxBytes) { ws.terminate(); return false }
    ws.send(text)
    return true
  } catch {
    try { ws.terminate() } catch { /* already gone */ }
    return false
  }
}
function send(ws: WebSocket, frame: TerminalServerFrame): void {
  sendBounded(ws, frame)
}
