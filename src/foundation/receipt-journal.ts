import type { OperationRecord, OperationOutcome, OperationStore } from './operation-store.ts'
import type { AgentTraceEntry, AgentTraceStore } from '../agent-trace-store.ts'
import type { SessionState } from './session-registry.ts'

/** 一次命令在 command history 里的投影字段；只取投影需要的部分。 */
export interface ReceiptEntry {
  source: string
  kind: string
  runId?: string
  purpose?: string
  text?: string
  status: string
  time: string
  exitCode?: number | null
  outcome?: OperationOutcome
}

/**
 * ReceiptJournal — 回执的「可见面」。
 *
 * 回执（OperationStore 记录）才是权威；这里只负责把它投影到两处面向用户的
 * 视图：每个会话的 command history，以及 AI 执行轨迹。回执写失败不能反过来
 * 影响执行结果，所以投影异常一律吞掉，只保留回执本身。
 */
export interface ReceiptJournalPort {
  /** 运行态只读查询：会话已关闭时投影静默跳过。 */
  stateOf(id: string): SessionState | undefined
  traces(): AgentTraceStore | undefined
  emitOperation(record: OperationRecord): void
  emitAgentTrace(serviceId: string, entries: AgentTraceEntry[]): void
}

export class ReceiptJournal {
  constructor(private readonly port: ReceiptJournalPort) {}

  subscribe(operations: OperationStore): void {
    operations.subscribe(record => {
      if (record.phase === 'settled') {
        this.port.stateOf(record.serviceId)?.history.project(record)
        try {
          const entries = this.port.traces()?.project(record)
          if (entries) this.port.emitAgentTrace(record.serviceId, entries)
        } catch { /* The operation receipt remains authoritative if a projection fails. */ }
      }
      this.port.emitOperation(record)
    })
  }

  /** agent 命令执行为 AI 轨迹留痕；人类命令与文件类历史不参与。 */
  record(serviceId: string, entry: ReceiptEntry): void {
    const traces = this.port.traces()
    if (!traces || entry.source !== 'agent' || entry.kind !== 'command' || !entry.runId || !entry.purpose) return
    try {
      const entries = traces.record(serviceId, {
        runId: entry.runId,
        purpose: entry.purpose,
        command: entry.text ?? '',
        status: entry.status,
        time: entry.time,
        exitCode: entry.exitCode,
        outcome: entry.outcome,
      })
      this.port.emitAgentTrace(serviceId, entries)
    } catch { /* keep the command path even if the trace file is broken */ }
  }

  snapshot(): Record<string, AgentTraceEntry[]> {
    return this.port.traces()?.snapshot() ?? {}
  }

  summarize(serviceId: string, runId: string, summary: unknown): AgentTraceEntry[] {
    const traces = this.port.traces()
    if (!traces) throw new Error('AI execution record storage is unavailable')
    const entries = traces.summarize(serviceId, runId, summary)
    this.port.emitAgentTrace(serviceId, entries)
    return entries
  }

  remove(serviceId: string): void {
    try { this.port.traces()?.remove(serviceId) } catch { /* keep closing even if the trace file is broken */ }
  }
}
