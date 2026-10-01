import { prepareBatchTarget, executeBatchTarget, runBatch, type BatchTarget } from './batch-execution.ts'
import type { RemoteExecService } from './service.ts'
import { decideCommand, type CompiledCommandPolicyConfig } from './command-policy.ts'

export interface BatchSnapshot {
  id: string
  command: string
  running: boolean
  rows: { serviceId: string; state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'; exitCode?: number; error?: string }[]
}

/** One retained batch per conversation; browser disconnects do not own its lifetime. */
export class TerminalBatch {
  snapshot?: BatchSnapshot
  private readonly owner = {}
  private targets = new Map<string, BatchTarget>()
  private service: RemoteExecService
  private policy: CompiledCommandPolicyConfig
  private changed: (snapshot: BatchSnapshot) => void
  constructor(service: RemoteExecService, policy: CompiledCommandPolicyConfig, changed: (snapshot: BatchSnapshot) => void) { this.service = service; this.policy = policy; this.changed = changed }
  start(ids: unknown, command: unknown, confirmed: unknown, requestId: string): BatchSnapshot {
    if (this.snapshot?.id === requestId) return this.snapshot
    if (this.snapshot?.running) throw new Error('已有批次正在执行')
    if (!Array.isArray(ids) || !ids.length || ids.length > 32 || ids.some(id => typeof id !== 'string' || !id)) throw new Error('请选择 1–32 个已有终端')
    if (typeof command !== 'string' || !command.trim() || command.length > 16000) throw new Error('请输入完整命令（最多 16000 字符）')
    const decision = decideCommand(command, this.policy.policy === 'blacklist' ? this.policy : {...this.policy, policy: 'auto', readOnlyPatterns: []})
    if (decision === 'deny') throw new Error('危险命令已被策略拒绝')
    if (decision !== 'run' && confirmed !== true) throw Object.assign(new Error('请确认风险命令及目标后执行'), {confirmationRequired:true})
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
    void this.run(snapshot, targets, decision !== 'run')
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
    this.changed(this.snapshot)
  }
  private async run(batch: BatchSnapshot, targets: Map<string, BatchTarget>, risky: boolean): Promise<void> {
    await runBatch(batch.rows, async row => {
      const target = targets.get(row.serviceId)
      if (!target) return
      try {
        if (row.state !== 'queued') return
        this.service.checkLease(row.serviceId, target.lease, false)
        row.state = 'running'; this.changed(batch)
        await this.service.readTerminal(row.serviceId, this.owner)
        this.service.historyOf(row.serviceId, this.owner)
        if (risky) this.service.showCommandRisk(row.serviceId, batch.command, false)('approved')
        const result = await executeBatchTarget(this.service, target, batch.command, {source:'user', focus:false})
        row.exitCode = result.exitCode ?? undefined
        row.state = result.exitCode === 0 ? 'completed' : 'failed'
      } catch (error) { row.state = 'failed'; row.error = error instanceof Error ? error.message : String(error) }
      finally {
        targets.delete(row.serviceId)
        try { this.service.release(row.serviceId, target.lease) } catch { /* takeover/close already revoked it */ }
        this.changed(batch)
      }
    })
    batch.running = false; this.changed(batch)
  }
}
