import type { RemoteExecService, ExecOptions } from './service.ts'
import type { Lease } from './terminal-control.ts'

export interface BatchTarget { id: string; lease: Lease; generation: number }

/** Freeze ownership and Shell identity before approval or waiting for a worker. */
export function prepareBatchTarget(service: RemoteExecService, id: string, owner: unknown): BatchTarget {
  return { id, lease: service.acquire(id, owner), generation: service.executionGeneration(id) }
}

export function executeBatchTarget(service: RemoteExecService, target: BatchTarget, command: string, opts: Omit<ExecOptions, 'lease' | 'generation'>) {
  return service.exec(target.id, command, {...opts, lease:target.lease, generation:target.generation})
}

/** Callbacks retain their own result/confirmation UI; scheduling has one implementation. */
export async function runBatch<T>(rows: readonly T[], execute: (row: T, index: number) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({length: Math.min(4, rows.length)}, async () => {
    while (next < rows.length) { const index = next++; await execute(rows[index], index) }
  }))
}
