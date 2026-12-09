import type { ExecOptions } from './contracts.ts'
import type { ExecResult } from './exec-engine.ts'
import type { Lease } from './terminal-control.ts'
import { hostOperationScheduler } from './foundation/operation-scheduler.ts'

export interface BatchTarget { id: string; lease: Lease; generation: number }

/**
 * 批量执行只需要这三个能力。
 *
 * 以 port 而不是 `RemoteExecService` 为参数：批量是执行辅助模块，
 * 反向依赖编排层会让分层失效（分层测试只挡值依赖，挡不住 import type）。
 */
export interface BatchExecPort {
  acquire(id: string, owner: unknown): Lease
  executionGeneration(id: string): number
  exec(id: string, command: string, opts: ExecOptions): Promise<ExecResult>
}

/** Freeze ownership and Shell identity before approval or waiting for a worker. */
export function prepareBatchTarget(service: BatchExecPort, id: string, owner: unknown): BatchTarget {
  return { id, lease: service.acquire(id, owner), generation: service.executionGeneration(id) }
}

export function executeBatchTarget(service: BatchExecPort, target: BatchTarget, command: string, opts: Omit<ExecOptions, 'lease' | 'generation'>) {
  return service.exec(target.id, command, {...opts, lease:target.lease, generation:target.generation})
}

/** Callbacks retain their own result/confirmation UI; scheduling has one implementation. */
export interface BatchSchedulingOptions<T> {
  signal?: AbortSignal
  isCancelled?: (row: T, index: number) => boolean
  keyOf?: (row: T, index: number) => string
}
export async function runBatch<T>(rows: readonly T[], execute: (row: T, index: number) => Promise<void>, options: BatchSchedulingOptions<T> = {}): Promise<void> {
  const results = await Promise.allSettled(rows.map((row, index) => hostOperationScheduler.schedule(() => execute(row, index), {
    signal: options.signal,
    key: options.keyOf?.(row, index),
    isCancelled: options.isCancelled ? () => options.isCancelled!(row, index) : undefined,
  })))
  const failed = results.find(result => result.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
}
