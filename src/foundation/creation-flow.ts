import { createHash, randomUUID } from 'node:crypto'
import { abortError } from '../adapter.ts'
import type { SavedConnection } from '../connection-store.ts'
import type { ConnectionCreation, ServiceSnapshot } from '../contracts.ts'
import type { OperationRecord } from './operation-store.ts'
import type { SessionSpec, SessionState } from './session-registry.ts'
import { hostOperationScheduler } from './operation-scheduler.ts'
import type { OperationStore } from './operation-store.ts'
import { errorMessage } from '../connections/validation.ts'

/**
 * 由操作记录驱动的两条长流程：新建连接与管理操作（克隆/隧道）。
 * 幂等与收口语义集中在这里——按 requestKey 共享进行中的任务，失败统一 settle。
 */
export interface OperationFlowsPort {
  ensureOperations(): Promise<void>
  operations: OperationStore
  actorOrigins: Map<string, string>
  sessions: {
    states: Map<string, SessionState>
    state(id: string): SessionState
    ensureState(spec: SessionSpec): SessionState
    records: Map<string, SavedConnection>
  }
  /** 只用到持久化编解码：记录形状由各 provider 自己决定。 */
  codec(type: string): { encode(row: SavedConnection): SavedConnection } | undefined
  list(): ServiceSnapshot[]
  focus(id: string): void
  nameSequence: Map<string, number>
  creationRuns: Map<string, Promise<ServiceSnapshot>>
  managementRuns: Map<string, Promise<OperationRecord>>
  beginCreation(id: string): void
  commitCreation(id: string): void
  /** 登记「这条新连接应落在哪个分组」；commitCreation 的首次入树会直接用它。 */
  placeNewConnection(id: string, parentId: string): void
  discardCreation(id: string): Promise<void>
  saveConnections(): void
  emitRoster(): void
  connect(id: string, signal?: AbortSignal): Promise<void>
  closeService(id: string): Promise<void>
  closing(): boolean
  executionTargetRevision(st: SessionState): string
}

export class OperationFlows {
  constructor(private readonly port: OperationFlowsPort) {}

  /** 管理操作（克隆、开隧道）：同一 requestKey 只派发一次，结果落在操作记录上。 */
  async management(kind: string, serviceId: string, requestKey: string, actorKey: string, payload: unknown, signal: AbortSignal | undefined, action: () => Promise<string>): Promise<OperationRecord> {
    const port = this.port
    await port.ensureOperations()
    const previous = port.operations.list().find(row => row.actorKey === actorKey && row.entrypoint === kind && row.requestKey === requestKey)
    if (previous && previous.serviceId !== serviceId) throw new Error('REQUEST_CONFLICT: 请求编号已用于其他连接')
    const st = previous ? port.sessions.states.get(serviceId) : port.sessions.state(serviceId)
    const created = await port.operations.create({
      originConversationId: port.actorOrigins.get(actorKey), actorKey, entrypoint: kind, requestKey, serviceId, kind,
      generation: previous?.generation ?? st!.queueGeneration,
      targetRevision: previous?.targetRevision ?? port.executionTargetRevision(st!), payload,
    })
    const existing = port.managementRuns.get(created.record.id)
    if (existing) return existing
    if (created.duplicate) return created.record
    const id = created.record.id
    const task = (async () => {
      try {
        await port.operations.transition(id, 'checking')
        const result = await hostOperationScheduler.schedule(async () => {
          if (port.closing() || signal?.aborted) throw signal?.reason ?? abortError()
          const current = port.sessions.state(serviceId)
          if (current.queueGeneration !== created.record.generation || port.executionTargetRevision(current) !== created.record.targetRevision) throw new Error('TARGET_CHANGED: management target changed before dispatch')
          await port.operations.beginDispatch(id)
          if (port.closing() || signal?.aborted || current.queueGeneration !== created.record.generation || port.executionTargetRevision(current) !== created.record.targetRevision) throw new Error('TARGET_CHANGED: management target changed while saving dispatch')
          const resourceId = await action()
          if (port.closing()) {
            if (port.sessions.states.has(resourceId)) await port.closeService(resourceId).catch(() => {})
            throw abortError()
          }
          return port.operations.settle(id, { outcome: 'succeeded', resourceId })
        }, { signal })
        if (!result) throw signal?.reason ?? abortError()
        return result
      } catch (error) {
        let receipt = port.operations.get(id)
        if (receipt.phase !== 'settled') receipt = await port.operations.settle(id, { outcome: receipt.dispatch === 'not-started' ? signal?.aborted || port.closing() ? 'cancelled' : 'not-run' : 'unknown', reason: 'MANAGEMENT_NOT_COMPLETED' })
        const failure = error instanceof Error ? error : new Error(errorMessage(error))
        Object.assign(failure, { runId: id, operation: receipt, outcome: receipt.outcome })
        throw failure
      }
    })()
    port.managementRuns.set(id, task)
    void task.finally(() => { if (port.managementRuns.get(id) === task) port.managementRuns.delete(id) }).catch(() => {})
    return task
  }

  /** 新建连接：先落操作记录，再建会话、连接、提交；失败按已派发与否区分 outcome。 */
  async create(input: ConnectionCreation): Promise<ServiceSnapshot> {
    const port = this.port
    if (input.signal?.aborted) throw abortError()
    await port.ensureOperations()
    const actorKey = input.actorKey ?? 'host:user'
    const requestKey = input.requestKey ?? randomUUID()
    const id = input.requestKey
      ? `${input.prefix}-${createHash('sha256').update(JSON.stringify([actorKey, input.entrypoint, requestKey])).digest('hex').slice(0, 32)}`
      : `${input.prefix}-${randomUUID()}`
    const previous = port.operations.find({
      originConversationId: port.actorOrigins.get(actorKey), actorKey, entrypoint: input.entrypoint, requestKey,
      serviceId: id, generation: 0, targetRevision: 'new', kind: 'create', payload: input.payload,
    })
    if (previous && previous.serviceId !== id) throw new Error('REQUEST_CONFLICT: 请求编号已用于其他连接')
    if (previous?.phase === 'settled') {
      if (previous.outcome !== 'succeeded') throw Object.assign(new Error(previous.outcome === 'unknown' ? 'OPERATION_UNKNOWN: 先核实原创建操作，禁止重复派发' : `OPERATION_NOT_SUCCEEDED: ${previous.outcome}`), { runId: previous.id, operation: previous, outcome: previous.outcome })
      const snapshot = port.list().find(row => row.id === id)
      if (!snapshot) throw Object.assign(new Error('RESOURCE_GONE: 原终端已删除，重复请求不会重新创建'), { runId: previous.id, operation: previous, outcome: previous.outcome })
      if (input.focus) port.focus(id)
      return { ...snapshot, operation: previous }
    }
    const created = await port.operations.create({
      originConversationId: port.actorOrigins.get(actorKey), actorKey, entrypoint: input.entrypoint, requestKey,
      serviceId: id, generation: 0, targetRevision: 'new', kind: 'create', payload: input.payload,
    })
    const running = port.creationRuns.get(created.record.id)
    if (running) {
      const snapshot = await running
      if (input.focus) port.focus(id)
      return snapshot
    }
    if (created.duplicate) {
      if (created.record.outcome !== 'succeeded') throw Object.assign(new Error(`OPERATION_NOT_SUCCEEDED: ${created.record.outcome ?? created.record.phase}`), { runId: created.record.id, operation: created.record, outcome: created.record.outcome })
      const snapshot = port.list().find(row => row.id === id)
      if (!snapshot) throw Object.assign(new Error('RESOURCE_GONE: 原终端已删除，重复请求不会重新创建'), { runId: created.record.id, operation: created.record, outcome: created.record.outcome })
      if (input.focus) port.focus(id)
      return { ...snapshot, operation: created.record }
    }
    const operationId = created.record.id
    const task = (async () => {
      let committed = false
      try {
        await port.operations.transition(operationId, 'checking')
        port.beginCreation(id)
        await input.prepare?.(id)
        input.signal?.throwIfAborted()
        if (port.closing()) throw abortError()
        const number = (port.nameSequence.get(input.sequenceKey) ?? 0) + 1
        port.nameSequence.set(input.sequenceKey, number)
        const name = number === 1 ? input.baseName : `${input.baseName} · ${number}`
        port.sessions.ensureState({ id, name, baseName: input.baseName, endpoint: input.endpoint, adapter: input.adapter, ...input.spec })
        const record = input.record(id, name)
        const codec = port.codec(record.type)
        port.sessions.records.set(id, codec ? codec.encode(record) : record)
        port.saveConnections()
        port.emitRoster()
        await port.operations.beginDispatch(operationId)
        input.signal?.throwIfAborted()
        if (port.closing()) throw abortError()
        await port.connect(id, input.signal)
        input.signal?.throwIfAborted()
        if (port.closing()) throw abortError()
        // 先登记目标分组再提交：commitCreation 里的 reconcile 首次插入就直接落在文件夹，
        // 不会出现「根目录闪一下再移进去」的中间态。
        if (input.parentId) port.placeNewConnection(id, input.parentId)
        port.commitCreation(id)
        committed = true
        const operation = await port.operations.settle(operationId, { outcome: 'succeeded', resourceId: id })
        if (input.focus) port.focus(id)
        const snapshot = port.list().find(row => row.id === id)
        if (!snapshot) throw Object.assign(new Error('RESOURCE_GONE: 终端在创建完成后已被删除'), { operation, outcome: 'succeeded' })
        return { ...snapshot, operation }
      } catch (caught) {
        const failure = input.mapError?.(caught, id) ?? (caught instanceof Error ? caught : new Error(String(caught)))
        if (!committed) await port.discardCreation(id).catch(() => {})
        const receipt = port.operations.get(operationId)
        const operation = receipt.phase === 'settled' ? receipt : await port.operations.settle(operationId, {
          outcome: receipt.dispatch === 'not-started' ? input.signal?.aborted || port.closing() ? 'cancelled' : 'not-run' : input.signal?.aborted || port.closing() ? 'unknown' : 'failed',
          reason: 'CONNECTION_CREATION_FAILED',
        })
        Object.assign(failure, { runId: operationId, operation, outcome: operation.outcome })
        throw failure
      } finally {
        await Promise.resolve(input.cleanup?.(id)).catch(() => {})
      }
    })()
    port.creationRuns.set(operationId, task)
    void task.finally(() => { if (port.creationRuns.get(operationId) === task) port.creationRuns.delete(operationId) }).catch(() => {})
    return task
  }
}

export function requireManagementSuccess(record: OperationRecord): string {
  if (record.outcome === 'succeeded' && record.resourceId) return record.resourceId
  throw Object.assign(new Error(record.outcome === 'unknown' ? 'OPERATION_UNKNOWN: 先核实原管理操作，禁止重复派发' : `OPERATION_NOT_SUCCEEDED: ${record.outcome ?? record.phase}`), { runId: record.id, operation: record, outcome: record.outcome })
}
