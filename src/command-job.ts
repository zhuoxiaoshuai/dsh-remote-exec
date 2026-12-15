import type { Context } from '@deepseek-ai/cordis'

interface CommandExecution {
  readonly agent?: unknown
  readonly callId?: string
  readonly rootCallId?: string
}

interface OwnedCall {
  readonly owner: string
  readonly callId: string
  readonly rootCallId: string
}

interface Status {
  readonly status: 'completed' | 'failed' | 'killed'
  readonly detail?: string
  readonly result?: string
}

interface Jobs {
  start(spec: {
    kind: string
    label: string
    owner: string
    toolCall: { callId: string; rootCallId: string }
    outputLimitBytes: number
    run(job: { id: string; updateProgress(line: string): void }): { cancel(): void; done: Promise<Status> }
  }): string
}

export function commandJobs(ctx: Context, exec: CommandExecution): { jobs: Jobs; call: OwnedCall } | undefined {
  const owner = (exec.agent as { id?: unknown } | undefined)?.id
  if (typeof owner !== 'string' || !exec.callId || !exec.rootCallId) return undefined
  const jobs = ctx.get?.('jobs', false) as Jobs | undefined
  if (typeof jobs?.start !== 'function') return undefined
  return { jobs, call: { owner, callId: exec.callId, rootCallId: exec.rootCallId } }
}

export function startCommandJob(
  { jobs, call }: NonNullable<ReturnType<typeof commandJobs>>,
  target: { serviceId: string; taskId: string },
  work: (signal: AbortSignal) => Promise<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  try {
    const id = jobs.start({
      kind: 'remote-command',
      label: '远程命令',
      owner: call.owner,
      toolCall: { callId: call.callId, rootCallId: call.rootCallId },
      outputLimitBytes: 2048,
      run(job) {
        const controller = new AbortController()
        const done = Promise.resolve().then(async (): Promise<Status> => {
          try {
            controller.signal.throwIfAborted()
            job.updateProgress('执行中')
            const receipt = await work(controller.signal)
            const result = JSON.stringify({
              ...target, jobId: job.id, runId: receipt.runId, exitCode: receipt.exitCode,
              outcome: receipt.outcome, sent: receipt.sent,
            })
            if (controller.signal.aborted) return { status: 'killed', result }
            if (receipt.ok === true) return { status: 'completed', result }
            // 后台作业只有 completed/failed/killed 三态；结果未知时必须说清楚，别让人当成「确定失败」去重试。
            return {
              status: 'failed',
              detail: receipt.outcome === 'unknown'
                ? '执行结果未知：以原操作回执为准，不要重放同一命令'
                : '按原有操作记录核对退出码、输出和执行结果',
              result,
            }
          } catch (error) {
            const failure = error as { runId?: unknown; outcome?: unknown } | null
            const result = JSON.stringify({ ...target, jobId: job.id, runId: failure?.runId, outcome: failure?.outcome })
            if (controller.signal.aborted) return { status: 'killed', result }
            return {
              status: 'failed',
              detail: failure?.outcome === 'unknown'
                ? '执行结果未知：以原操作回执为准，不要重放同一命令'
                : '远程执行未成功，请查看原有操作记录',
              result,
            }
          }
        })
        return { cancel: () => controller.abort(), done }
      },
    })
    return { ...target, ok: true, mode: 'background', jobId: id, state: 'running' }
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'JOB_CONTROLLER_UNAVAILABLE') return undefined
    throw error
  }
}
