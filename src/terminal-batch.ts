import { readFile } from 'node:fs/promises'
import { prepareBatchTarget, executeBatchTarget, runBatch, type BatchExecPort, type BatchTarget } from './batch-execution.ts'
import { atomicWriteAsync } from './foundation/atomic-json.ts'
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
  startedAt?: string
  running: boolean
  rows: { serviceId: string; state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown' | 'not-run'; runId?: string; exitCode?: number; error?: string; outputPreview?: string }[]
}

export const BATCH_HISTORY_LIMIT = 100
const BATCH_OUTPUT_LIMIT = 2000
const BATCH_ROW_STATES = new Set(['queued', 'running', 'completed', 'failed', 'cancelled', 'unknown', 'not-run'])
const clipOutput = (text: string): string => text.length > BATCH_OUTPUT_LIMIT ? `${text.slice(0, BATCH_OUTPUT_LIMIT - 1)}…` : text

function validBatchSnapshot(value: unknown): value is BatchSnapshot {
  const row = value as Partial<BatchSnapshot> | undefined
  return !!row && typeof row.id === 'string' && !!row.id && typeof row.command === 'string' && typeof row.running === 'boolean'
    && (row.startedAt === undefined || typeof row.startedAt === 'string') && Array.isArray(row.rows)
    && row.rows.every(item => !!item && typeof item.serviceId === 'string' && typeof item.state === 'string' && BATCH_ROW_STATES.has(item.state))
}

/** 插件重启时，上次未收尾的批次不能再显示为运行中；保守标为结果未知并保留记录。 */
function recoverSnapshot(snapshot: BatchSnapshot): BatchSnapshot {
  if (!snapshot.running) return snapshot
  return {
    ...snapshot,
    running: false,
    rows: snapshot.rows.map(row => row.state === 'queued' || row.state === 'running'
      ? { ...row, state: 'unknown' as const, error: row.error || '插件重启，执行状态未知' }
      : row),
  }
}

/** 批量执行历史：最新在前，最多 100 条；运行中的批次不允许删除。 */
export class TerminalBatch {
  snapshot?: BatchSnapshot
  history: BatchSnapshot[] = []
  finished?: Promise<void>
  private readonly owner = {}
  private readonly maxHistory: number
  private historyFile?: string
  private loaded?: Promise<void>
  private persistTimer?: ReturnType<typeof setTimeout>
  private writing: Promise<void> = Promise.resolve()
  private targets = new Map<string, BatchTarget>()
  private service: TerminalBatchHost
  private policy: CompiledCommandPolicyConfig
  private changed: (snapshot: BatchSnapshot | undefined, history: BatchSnapshot[]) => void
  constructor(service: TerminalBatchHost, policy: CompiledCommandPolicyConfig, changed: (snapshot: BatchSnapshot | undefined, history: BatchSnapshot[]) => void, options?: { historyFile?: string; maxHistory?: number }) {
    this.service = service
    this.policy = policy
    this.changed = changed
    this.historyFile = options?.historyFile
    this.maxHistory = Math.max(1, Math.min(BATCH_HISTORY_LIMIT, options?.maxHistory ?? BATCH_HISTORY_LIMIT))
  }
  /** 从磁盘载入历史；只在首次调用时读文件，坏文件按空历史处理，不阻塞执行队列。 */
  load(): Promise<void> {
    if (this.loaded) return this.loaded
    const file = this.historyFile
    if (!file) { this.loaded = Promise.resolve(); return this.loaded }
    this.loaded = (async () => {
      try {
        const raw = JSON.parse(await readFile(file, 'utf8')) as { version?: unknown; items?: unknown }
        if (!raw || raw.version !== 1 || !Array.isArray(raw.items)) return
        const seen = new Set<string>()
        const items: BatchSnapshot[] = []
        for (const entry of raw.items) {
          if (!validBatchSnapshot(entry) || seen.has(entry.id)) continue
          seen.add(entry.id)
          items.push(recoverSnapshot(entry))
          if (items.length >= this.maxHistory) break
        }
        this.history = items
        if (!this.snapshot && items.length) this.snapshot = items[0]
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') console.warn(`[remote-exec] 批量执行历史读取失败: ${error instanceof Error ? error.message : String(error)}`)
      }
    })()
    return this.loaded
  }
  private emit(): void {
    this.changed(this.snapshot, this.history.slice())
    this.schedulePersist()
  }
  private schedulePersist(): void {
    if (!this.historyFile || this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined
      this.queueWrite()
    }, 120)
  }
  private queueWrite(): void {
    if (!this.historyFile) return
    const payload = JSON.stringify({ version: 1, items: this.history })
    const file = this.historyFile
    this.writing = this.writing.then(() => atomicWriteAsync(file, payload))
      .catch(error => { console.warn(`[remote-exec] 批量执行历史保存失败: ${error instanceof Error ? error.message : String(error)}`) })
  }
  /** 收尾前把待写入历史落盘；写失败只记日志，不影响已完成的执行结果。 */
  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = undefined
      this.queueWrite()
    }
    await this.writing
  }
  deleteBatch(id: string): boolean {
    const target = this.history.find(item => item.id === id)
    if (!target || target.running) return false
    this.history = this.history.filter(item => item.id !== id)
    if (this.snapshot?.id === id) this.snapshot = this.history[0]
    this.emit()
    return true
  }
  clearHistory(): number {
    const removed = this.history.filter(item => !item.running).length
    if (!removed) return 0
    this.history = this.history.filter(item => item.running)
    this.snapshot = this.history[0]
    this.emit()
    return removed
  }
  start(ids: unknown, command: unknown, requestId: string): BatchSnapshot {
    if (this.snapshot?.id === requestId) return this.snapshot
    if (this.snapshot?.running) throw new Error('已有批次正在执行')
    if (!Array.isArray(ids) || !ids.length || ids.length > 32 || ids.some(id => typeof id !== 'string' || !id)) throw new Error('请选择 1–32 个已有终端')
    if (typeof command !== 'string' || !command.trim() || command.length > 16000) throw new Error('请输入完整命令（最多 16000 字符）')
    if (decideCommand(command, this.policy) === 'deny') throw new Error('危险命令已被策略拒绝')
    const snapshot: BatchSnapshot = { id: requestId, command, startedAt: new Date().toISOString(), running: true, rows: [...new Set(ids as string[])].map(serviceId => ({ serviceId, state: 'queued' })) }
    this.snapshot = snapshot
    this.history = [snapshot, ...this.history.filter(item => item.id !== requestId)].slice(0, this.maxHistory)
    const targets = new Map<string, BatchTarget>()
    this.targets = targets
    for (const row of snapshot.rows) {
      try {
        if (this.service.statusOf(row.serviceId) !== 'online') throw new Error('终端未连接，请先显式重连')
        if (this.service.controlOf(row.serviceId).mode !== 'idle') throw new Error('终端正由人工或 AI 控制，请先交还')
        targets.set(row.serviceId, prepareBatchTarget(this.service, row.serviceId, this.owner))
      } catch (error) { row.state = 'failed'; row.error = error instanceof Error ? error.message : String(error) }
    }
    this.emit()
    this.finished = this.run(snapshot, targets)
    void this.finished.catch(() => {})
    return snapshot
  }
  cancel(id: string): void {
    const batch = this.history.find(item => item.id === id)
    if (!batch) return
    for (const row of batch.rows) if (row.state === 'queued') {
      row.state = 'cancelled'
      const target = this.targets.get(row.serviceId)
      this.targets.delete(row.serviceId)
      if (target) try { this.service.release(row.serviceId, target.lease) } catch { /* already revoked */ }
    }
    for (const row of batch.rows) if (row.state === 'running' && row.runId) {
      const target = this.targets.get(row.serviceId)
      void this.service.operationRecord(row.runId).then(async receipt => {
        if (!receipt || receipt.dispatch !== 'not-started' || receipt.phase === 'settled') return
        await this.service.rejectOperation(receipt.id, 'BATCH_CANCELLED_BEFORE_DISPATCH', 'cancelled')
        row.state = 'cancelled'
        this.targets.delete(row.serviceId)
        if (target) try { this.service.release(row.serviceId, target.lease) } catch {}
        this.emit()
      }).catch(() => {})
    }
    this.emit()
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
    this.emit()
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
        row.state = 'running'; this.emit()
        await this.service.readTerminal(row.serviceId, this.owner)
        this.service.historyOf(row.serviceId, this.owner)
        const result = await executeBatchTarget(this.service, target, batch.command, {source:'user', actorKey:'user', focus:false, requestKey:`batch:${batch.id}:${row.serviceId}`, operationId})
        row.runId = result.runId
        row.exitCode = result.exitCode ?? undefined
        // 成功回执的 output 偶发缺失时，从操作回执补回输出，避免面板把有输出的执行显示成空态。
        let output = result.output || result.operation?.outputPreview || ''
        if (!output && operationId) {
          try {
            const receipt = await this.service.operationRecord(operationId)
            output = receipt?.outputPreview || ''
          } catch { /* 回执读取失败不改变已成功的执行结果 */ }
        }
        if (output) row.outputPreview = clipOutput(output)
        row.state = result.outcome === 'unknown' ? 'unknown' : result.outcome === 'not-run' ? 'not-run' : result.outcome === 'cancelled' ? 'cancelled' : result.exitCode === 0 ? 'completed' : 'failed'
      } catch (error) {
        let receipt = error && typeof error === 'object' ? error as {outcome?: string; runId?: string} : {}
        if (operationId) {
          let operation: OperationRecord | undefined
          try { operation = await this.service.operationRecord(operationId) } catch { operation = undefined }
          if (operation && operation.phase !== 'settled' && operation.dispatch === 'not-started') {
            try {
              const settled = await this.service.rejectOperation(operationId, 'BATCH_AUTHORIZATION_REVOKED')
              receipt = {runId:operationId,outcome:settled.outcome}
            } catch { /* 回执读取成功但拒绝失败时保留原始错误 */ }
          }
          if (operation?.outputPreview) row.outputPreview = clipOutput(operation.outputPreview)
        }
        row.runId = receipt.runId ?? operationId
        row.state = receipt.outcome === 'unknown' ? 'unknown' : receipt.outcome === 'cancelled' ? 'cancelled' : 'not-run'
        row.error = error instanceof Error ? error.message : String(error)
      }
      finally {
        targets.delete(row.serviceId)
        try { this.service.release(row.serviceId, target.lease) } catch { /* takeover/close already revoked it */ }
        this.emit()
      }
    }) } finally { batch.running = false; this.emit() }
  }
}
