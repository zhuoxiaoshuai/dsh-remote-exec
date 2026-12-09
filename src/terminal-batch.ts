import { prepareBatchTarget, executeBatchTarget, runBatch, type BatchExecPort, type BatchTarget } from './batch-execution.ts'
import type { ExecOptions, ServiceStatus } from './contracts.ts'
import type { OperationRecord } from './foundation/operation-store.ts'
import type { ControlSnapshot, Lease } from './terminal-control.ts'
import { decideCommand, type CompiledCommandPolicyConfig } from './command-policy.ts'

/**
 * 批量面板用到的宿主能力。
 *
 * `RemoteExecService` 结构化实现它，但本模块不再认识编排层类型；
 * port 偏宽（10 个方法）是 ADR-005 同类的可见成本，新增依赖必须显式加进来。
 */
export interface TerminalBatchHost extends BatchExecPort {
  statusOf(id: string): ServiceStatus
  controlOf(id: string): ControlSnapshot
  release(id: string, lease: Lease): void
  checkLease(id: string, lease: Lease, write?: boolean): void
  readTerminal(id: string, owner: unknown, cursor?: number, waitMs?: number): Promise<unknown>
  historyOf(id: string, owner: unknown, since?: { cursor?: number; revision?: number }): unknown
  operationRecord(runId: string): Promise<OperationRecord | undefined>
  rejectOperation(runId: string, reason: string, outcome?: 'not-run' | 'cancelled'): Promise<OperationRecord>
  prepareExecution(id: string, command: string, opts: ExecOptions): Promise<{ record: OperationRecord; duplicate: boolean }>
}

export interface BatchSnapshot {
  id: string
  command: string
  running: boolean
  rows: { serviceId: string; state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown' | 'not-run'; runId?: string; exitCode?: number; error?: string }[]
}

/** One retained batch per conversation; browser disconnects do not own its lifetime. */
export class TerminalBatch {
  snapshot?: BatchSnapshot
  finished?: Promise<void>
  private readonly owner = {}
  private targets = new Map<string, BatchTarget>()
  private service: TerminalBatchHost
  private policy: CompiledCommandPolicyConfig
  private changed: (snapshot: BatchSnapshot) => void
  constructor(service: TerminalBatchHost, policy: CompiledCommandPolicyConfig, changed: (snapshot: BatchSnapshot) => void) { this.service = service; this.policy = policy; this.changed = changed }
  start(ids: unknown, command: unknown, requestId: string): BatchSnapshot {
    if (this.snapshot?.id === requestId) return this.snapshot
    if (this.snapshot?.running) throw new Error('已有批次正在执行')
    if (!Array.isArray(ids) || !ids.length || ids.length > 32 || ids.some(id => typeof id !== 'string' || !id)) throw new Error('请选择 1–32 个已有终端')
    if (typeof command !== 'string' || !command.trim() || command.length > 16000) throw new Error('请输入完整命令（最多 16000 字符）')
    if (decideCommand(command, this.policy) === 'deny') throw new Error('危险命令已被策略拒绝')
    const snapshot: BatchSnapshot = { id: requestId, command, running: true, rows: [...new Set(ids as string[])].map(serviceId => ({ serviceId, state: 'queued' })) }
    this.snapshot = snapshot
    const targets = new Map<string, BatchTarget>()
    this.targets = targets
    for (const row of snapshot.rows) {
      try {
        if (this.service.statusOf(row.serviceId) !== 'online') throw new Error('终端未连接，请先显式重连')
        if (this.service.controlOf(row.serviceId).mode !== 'idle') throw new Error('终端正由人工或 AI 控制，请先交还')
        targets.set(row.serviceId, prepareBatchTarget(this.service, row.serviceId, this.owner))
      } catch (error) { row.state = 'failed'; row.error = error instanceof Error ? error.message : String(error) }
    }
    this.changed(snapshot)
    this.finished = this.run(snapshot, targets)
    void this.finished.catch(() => {})
    return snapshot
  }
  cancel(id: string): void {
    if (this.snapshot?.id !== id) return
    for (const row of this.snapshot.rows) if (row.state === 'queued') {
      row.state = 'cancelled'
      const target = this.targets.get(row.serviceId)
      this.targets.delete(row.serviceId)
      if (target) try { this.service.release(row.serviceId, target.lease) } catch { /* already revoked */ }
    }
    for (const row of this.snapshot.rows) if (row.state === 'running' && row.runId) {
      const target = this.targets.get(row.serviceId)
      void this.service.operationRecord(row.runId).then(async receipt => {
        if (!receipt || receipt.dispatch !== 'not-started' || receipt.phase === 'settled') return
        await this.service.rejectOperation(receipt.id, 'BATCH_CANCELLED_BEFORE_DISPATCH', 'cancelled')
        row.state = 'cancelled'
        this.targets.delete(row.serviceId)
        if (target) try { this.service.release(row.serviceId, target.lease) } catch {}
        this.changed(this.snapshot!)
      }).catch(() => {})
    }
    this.changed(this.snapshot)
  }
  private async run(batch: BatchSnapshot, targets: Map<string, BatchTarget>): Promise<void> {
    const operations = new Map<string, string>()
    for (const row of batch.rows) {
      const target = targets.get(row.serviceId)
      if (!target) continue
      try {
        const prepared = await this.service.prepareExecution(row.serviceId, batch.command, { source: 'user', actorKey: 'user', generation: target.generation, requestKey: `batch:${batch.id}:${row.serviceId}` })
        operations.set(row.serviceId, prepared.record.id)
        row.runId = prepared.record.id
        if (row.state === 'cancelled') await this.service.rejectOperation(prepared.record.id, 'BATCH_CANCELLED_BEFORE_DISPATCH', 'cancelled')
      } catch (error) {
        row.state = 'not-run'; row.error = error instanceof Error ? error.message : String(error)
        targets.delete(row.serviceId)
        try { this.service.release(row.serviceId, target.lease) } catch {}
      }
    }
    this.changed(batch)
    try { await runBatch(batch.rows, async row => {
      const operationId = operations.get(row.serviceId)
      const target = targets.get(row.serviceId)
      if (!target) {
        if (operationId && row.state === 'cancelled') {
          const receipt = await this.service.operationRecord(operationId)
          if (receipt?.phase !== 'settled') await this.service.rejectOperation(operationId, 'BATCH_CANCELLED_BEFORE_DISPATCH', 'cancelled')
        }
        return
      }
      try {
        if (row.state !== 'queued') return
        this.service.checkLease(row.serviceId, target.lease, false)
        row.state = 'running'; this.changed(batch)
        await this.service.readTerminal(row.serviceId, this.owner)
        this.service.historyOf(row.serviceId, this.owner)
        const result = await executeBatchTarget(this.service, target, batch.command, {source:'user', actorKey:'user', focus:false, requestKey:`batch:${batch.id}:${row.serviceId}`, operationId})
        row.runId = result.runId
        row.exitCode = result.exitCode ?? undefined
        row.state = result.outcome === 'unknown' ? 'unknown' : result.outcome === 'not-run' ? 'not-run' : result.outcome === 'cancelled' ? 'cancelled' : result.exitCode === 0 ? 'completed' : 'failed'
      } catch (error) {
        let receipt = error && typeof error === 'object' ? error as {outcome?: string; runId?: string} : {}
        if (operationId) {
          const operation = await this.service.operationRecord(operationId)
          if (operation && operation.phase !== 'settled' && operation.dispatch === 'not-started') {
            const settled = await this.service.rejectOperation(operationId, 'BATCH_AUTHORIZATION_REVOKED')
            receipt = {runId:operationId,outcome:settled.outcome}
          }
        }
        row.runId = receipt.runId
        row.state = receipt.outcome === 'unknown' ? 'unknown' : receipt.outcome === 'cancelled' ? 'cancelled' : 'not-run'
        row.error = error instanceof Error ? error.message : String(error)
      }
      finally {
        targets.delete(row.serviceId)
        try { this.service.release(row.serviceId, target.lease) } catch { /* takeover/close already revoked it */ }
        this.changed(batch)
      }
    }) } finally { batch.running = false; this.changed(batch) }
  }
}
