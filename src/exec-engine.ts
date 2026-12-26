import type { ExecOutcome, RemoteExecRuntime, RemoteExecSession } from './adapter.ts'
import { abortError, TRUNCATED_MARKER } from './adapter.ts'
import { hostOperationScheduler } from './foundation/operation-scheduler.ts'
import type { OperationOutcome, OperationRecord, OperationStore } from './foundation/operation-store.ts'
import type { SessionState, InteractiveRun } from './foundation/session-registry.ts'
import type { ReceiptEntry } from './foundation/receipt-journal.ts'
import { TakenOverError, waitWithSignal, type Lease, type ControlSnapshot } from './terminal-control.ts'
import { truncateMiddle } from './pty-marker.ts'
import type { ExecOptions } from './contracts.ts'

const INTERNAL_AGENT = Symbol('internal service caller')

export interface ExecLimits { execTimeoutMs: number; maxOutputChars: number }

export type ExecResult = ExecOutcome & {
  runId: string
  operation: OperationRecord
  outcome?: OperationOutcome
  duplicate?: boolean
  sessionReset?: boolean
  via?: 'temporary'
}

/**
 * ExecEngine 的对外依赖：执行需要的会话、回执、连接与控制权操作全部由编排层注入。
 *
 * 引擎只拥有「执行队列」这一份状态（`operationRuns`、每个会话的 `tail` 串行链），
 * 不持有连接记录、持久化或名册；因此它可以在没有 DSH 宿主的情况下被单独测试。
 */
export interface ExecEnginePort {
  /** 运行态只读查询；不存在时返回 undefined，由引擎给出 exec 语义下的错误。 */
  peek(id: string): SessionState | undefined
  /** 运行态查询，已关闭视为不可用。 */
  state(id: string): SessionState
  config(): ExecLimits
  prepareExecution(id: string, command: string, opts: ExecOptions): Promise<{ record: OperationRecord; duplicate: boolean }>
  operations(): OperationStore
  connect(id: string, signal?: AbortSignal): Promise<void>
  ensureTerminal(id: string): Promise<void>
  focus(id: string): void
  /** 访问序号：读/写/执行都算一次使用，供 active 排序。 */
  touch(state: SessionState): void
  syncTrace(id: string, entry: ReceiptEntry): void
  targetRevision(state: SessionState): string
  invalidate(id: string, state: SessionState, session: RemoteExecSession, reason: string): Promise<void>
  rejectOperation(runId: string, reason: string, outcome: 'not-run' | 'cancelled'): Promise<OperationRecord>
  releaseQuietly(id: string, lease: Lease): void
  operationOf(runId: string): OperationRecord | undefined
  closing(): boolean
}

/**
 * ExecEngine — 共享 PTY 上的执行语义（ADR-001）。
 *
 * 一个 service 一条串行链：并发 exec 不会交错；同一回执 id 的重复调用共享同一个
 * Promise，顺序重放与并发重复都只真正执行一次。所有状态变更都发生在「挂上 tail 之前」
 * 之后由 tail 串行化，因此取消、接管、超时、重连只需守住 tail 内部的检查点。
 */
export class ExecEngine {
  private readonly operationRuns = new Map<string, Promise<ExecResult>>()
  /** AI 交互输入尚未回车的累计行；绑定 shell 代次，重连换 shell 后自动失效。 */
  private readonly pendingAgentLines = new Map<string, { shell: number; text: string }>()

  constructor(private readonly port: ExecEnginePort) {}

  clearFinishedJob(state: SessionState): void {
    if (state.job && !['queued', 'running'].includes(state.job.status)) state.job = undefined
  }

  pendingAgentLine(id: string): string {
    const state = this.port.peek(id)
    const entry = this.pendingAgentLines.get(id)
    if (!state || !entry) return ''
    if (entry.shell !== state.shellGeneration) { this.pendingAgentLines.delete(id); return '' }
    return entry.text
  }

  setPendingAgentLine(id: string, text: string): void {
    const state = this.port.peek(id)
    if (!state) return
    if (text) this.pendingAgentLines.set(id, { shell: state.shellGeneration, text })
    else this.pendingAgentLines.delete(id)
  }

  clearPendingAgentLine(id: string): void { this.pendingAgentLines.delete(id) }

  /** Execute on the shared session, serialized per service with live terminal output. */
  async exec(id: string, command: string, opts: ExecOptions): Promise<ExecResult> {
    const state = this.port.peek(id)
    if (!state) throw new Error(`unknown service: ${id}`)
    const config = this.port.config()
    const operations = this.port.operations()
    opts = { ...opts, signal: opts.signal ? AbortSignal.any([opts.signal, state.lifetime.signal]) : state.lifetime.signal }
    const timeoutMs = opts.interactive ? 0 : opts.timeoutMs ?? config.execTimeoutMs
    if (!opts.interactive && (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > config.execTimeoutMs)) {
      throw new Error(`timeout_ms must be between 1000 and ${config.execTimeoutMs}`)
    }

    const prepared = await this.port.prepareExecution(id, command, opts)
    const record = prepared.record
    const queuedFor = record.generation
    const existingRun = this.operationRuns.get(record.id)
    if (existingRun) return { ...await existingRun, duplicate: true }
    const temporary = record.via === 'temporary'
    if (prepared.duplicate && !opts.operationId) {
      if (temporary) {
        return {
          output: truncate(record.outputPreview ?? '', config.maxOutputChars),
          exitCode: record.exitCode ?? null,
          runId: record.id,
          operation: record,
          outcome: record.outcome,
          duplicate: true,
          via: 'temporary',
        }
      }
      const oldest = state.cursor - state.terminal.length
      const output = record.outputStart === undefined ? '' : state.terminal.slice(Math.max(record.outputStart, oldest) - oldest, (record.outputEnd ?? state.cursor) - oldest)
      return { output: truncate(output, config.maxOutputChars), exitCode: record.exitCode ?? null, runId: record.id, operation: record, outcome: record.outcome, duplicate: true }
    }
    if (record.phase !== 'checking' || record.dispatch !== 'not-started') {
      return { output: '', exitCode: record.exitCode ?? null, runId: record.id, operation: record, outcome: record.outcome, duplicate: true, ...(temporary ? { via: 'temporary' as const } : {}) }
    }
    if (temporary) {
      if (opts.interactive) throw new Error('Temporary channel supports one-shot commands only')
      const run = this.executeTemporary(id, state, command, opts, record, config, operations)
      this.operationRuns.set(record.id, run)
      void run.finally(() => { if (this.operationRuns.get(record.id) === run) this.operationRuns.delete(record.id) }).catch(() => {})
      try {
        return await waitWithSignal(run, opts.signal ?? state.lifetime.signal)
      } catch (error) {
        attachRunId(error, record.id)
        if (error && typeof error === 'object') {
          const receipt = operations.get(record.id)
          const failed = error as { operation?: OperationRecord; outcome?: OperationOutcome; via?: 'temporary' }
          failed.operation ??= receipt
          failed.outcome ??= receipt.outcome ?? (receipt.dispatch === 'not-started' ? (opts.signal?.aborted ? 'cancelled' : 'not-run') : 'unknown')
          if (receipt.via === 'temporary') failed.via = 'temporary'
        }
        throw error
      }
    }
    let lease: Lease
    try {
      lease = opts.lease ?? state.control.acquire(INTERNAL_AGENT)
      state.control.check(lease)
      if (state.job && ['queued', 'running'].includes(state.job.status) && state.job.id !== opts.jobId) throw new Error('Interactive task is running; use input/read/interrupt')
    } catch (error) {
      await operations.settle(record.id, { outcome: 'not-run', reason: 'EXECUTION_PRECONDITION_FAILED' })
      attachRunId(error, record.id)
      throw error
    }
    // Enqueue on this service's serial chain so concurrent execs never interleave.
    opts = { ...opts, generation: record.generation, operationId: record.id }
    // A batch callback may already hold a Host slot. Transfer it before waiting
    // on the service tail, whose earlier command may itself be queued for a slot.
    hostOperationScheduler.handoffCurrentSlot()
    const run = state.tail.then(async () => {
      const scheduled = await hostOperationScheduler.schedule(async () => {
        state.control.check(lease)
        if (opts.signal?.aborted) throw opts.signal.reason ?? abortError()
        // A reconnect means a NEW shell (ssh and cloud terminals alike); queued
        // commands from the old shell must fail, not silently land on the new one.
        if (queuedFor !== state.queueGeneration && state.spec.adapter) {
          throw new Error(state.spec.adapter === 'ssh'
            ? 'SESSION_RESET: SSH shell was replaced; submit the command again'
            : state.spec.adapter === 'docker'
              ? 'SESSION_RESET: container shell was replaced; submit the command again'
              : 'SESSION_RESET: remote shell was replaced; submit the command again')
        }
        // 记录执行前的 shell 代次：重连/恢复会换新 shell，cwd 与环境变量随之丢失。
        const shellBefore = state.shellGeneration
        if (!state.session || state.status !== 'online') await waitWithSignal(this.port.connect(id, opts.signal), lease.signal)
        else await waitWithSignal(this.port.ensureTerminal(id), lease.signal)
        const session = state.session
        if (!session) throw new Error(`service ${id} has no session`)
        if (opts.signal?.aborted) throw opts.signal.reason ?? abortError()
        state.control.check(lease)
        if (state.job && state.job.id === opts.jobId) state.job.status = 'running'
        // 上一轮交互任务若已收口，先清掉，避免 read 把旧 cursor/错误当成本轮结果。
        this.clearFinishedJob(state)
        // 一次性命令从新行开始写，残留的未提交输入不再代表 shell 当前行。
        this.pendingAgentLines.delete(id)
        state.executing = true
        this.port.touch(state)
        const history = state.history.add({ source: opts.source === 'user' ? 'human' : 'agent', kind: 'command', text: command, purpose: opts.purpose, textSource: 'command', runId: record.id, status: 'running', outputStart: state.cursor, outputEnd: state.cursor })
        this.port.syncTrace(id, history)
        let outcome: ExecOutcome
        const controller = new AbortController()
        const abortFromCaller = () => controller.abort(opts.signal?.reason)
        opts.signal?.addEventListener('abort', abortFromCaller, { once: true })
        if (opts.signal?.aborted) controller.abort(opts.signal.reason)
        // Deliberately NOT unref'd: an in-flight exec is real work, and the
        // timeout must be able to fire. Unref'ing let a hanging command keep the
        // process in a state where nothing held the event loop open, so node
        // exited before the timer ever ran (the exec hung forever instead of
        // timing out).
        const timer = opts.interactive ? undefined : setTimeout(() => controller.abort(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs)
        let revoked: (() => void) | undefined
        const takeover = new Promise<never>((_resolve, reject) => {
          revoked = () => { reject(new TakenOverError()); session.detachExec?.() }
          lease.signal.addEventListener('abort', revoked, { once: true })
          if (lease.signal.aborted) revoked()
        })
        try {
          await operations.beginDispatch(record.id)
          // Persistence is asynchronous; permission and generation can change while it saves.
          state.control.check(lease)
          if (opts.signal?.aborted) throw opts.signal.reason ?? abortError()
          if (state.session !== session || queuedFor !== state.queueGeneration) throw new Error('SESSION_RESET: shell changed before dispatch')
          if (record.targetRevision !== this.port.targetRevision(state)) throw new Error('TARGET_CHANGED: approved target was modified')
          if (opts.focus !== false) this.port.focus(id)
          outcome = await Promise.race([
            takeover,
            session.exec(command, {
              timeoutMs,
              maxOutputChars: config.maxOutputChars,
              signal: controller.signal,
            }),
            new Promise<never>((_resolve, reject) => {
              if (controller.signal.aborted) return reject(controller.signal.reason ?? abortError())
              controller.signal.addEventListener('abort', () => reject(controller.signal.reason ?? abortError()), { once: true })
            }),
          ])
          if (outcome.timedOut) throw new Error(`timed out after ${timeoutMs}ms`)
        } catch (error) {
          const receipt = operations.get(record.id)
          if (receipt.phase !== 'settled') await operations.settle(record.id, { outcome: receipt.dispatch === 'not-started' ? 'not-run' : 'unknown', reason: 'EXECUTION_INTERRUPTED', outputStart: history.outputStart, outputEnd: state.cursor })
          state.history.finish(history, lease.signal.aborted ? 'taken-over' : error instanceof Error && error.name === 'InterruptedError' ? 'interrupted' : 'failed', state.cursor)
          this.port.syncTrace(id, history)
          const failed = timedOutError(error, opts, lease, controller, timeoutMs)
          attachRunId(failed, history.runId)
          // 执行期失败也要带回「已产生的输出」：工具层据此返回 ok:false + 部分输出，而不是只给一句错误。
          if (failed && typeof failed === 'object') {
            const settledReceipt = operations.get(record.id)
            const oldest = state.cursor - state.terminal.length
            const partial = history.outputStart === undefined ? '' : state.terminal.slice(Math.max(history.outputStart, oldest) - oldest, state.cursor - oldest)
            const partialText = truncate(partial, config.maxOutputChars)
            Object.assign(failed, {
              partialOutput: partialText,
              ...(partialText.length < partial.length ? { omittedChars: partial.length - partialText.length } : {}),
              exitCode: settledReceipt.exitCode ?? null,
              outcome: settledReceipt.outcome,
              operation: settledReceipt,
            })
          }
          if (failed instanceof TakenOverError || (failed instanceof Error && failed.name === 'InterruptedError')) throw failed
          if (receipt.dispatch !== 'not-started') {
            // 这次失败会换掉 shell：把「cwd 已丢」写进错误串，AI 不必再猜。
            if (failed instanceof Error && !failed.message.includes('工作目录')) {
              failed.message += '；shell 已重置，工作目录回到默认，之前的 cd/export 不再有效'
            }
            await this.port.invalidate(id, state, session, failed instanceof Error && /timed out/i.test(failed.message) ? 'command timed out' : errorMessage(failed))
          }
          throw failed
        } finally {
          state.executing = false
          clearTimeout(timer)
          if (revoked) lease.signal.removeEventListener('abort', revoked)
          opts.signal?.removeEventListener('abort', abortFromCaller)
        }
        const rawOutput = outcome.output
        outcome.output = truncate(rawOutput, config.maxOutputChars)
        if (outcome.omittedChars === undefined && outcome.output.length < rawOutput.length) {
          outcome.omittedChars = rawOutput.length - outcome.output.length
        }
        // 历史与回执共用同一判定：exit 0 成功、无退出码未知、其余失败（三态，不再二值化）。
        const settled = outcome.exitCode === 0 ? 'succeeded' : outcome.exitCode === null ? 'unknown' : 'failed'
        const operation = await operations.settle(record.id, { outcome: settled, exitCode: outcome.exitCode, outputStart: history.outputStart, outputEnd: state.cursor, outputPreview: outcome.output.length > 2000 ? `${outcome.output.slice(0, 2000)}…` : outcome.output })
        state.history.finish(history, settled === 'succeeded' ? 'completed' : settled, state.cursor, outcome.exitCode)
        this.port.syncTrace(id, history)
        outcome.truncated = outcome.truncated === true || outcome.output.includes(TRUNCATED_MARKER)
        return { ...outcome, runId: record.id, operation, outcome: operation.outcome, ...(shellBefore > 0 && state.shellGeneration !== shellBefore ? { sessionReset: true } : {}) }
      }, { reuseCurrentSlot: true, key: `${operations.conversationId}:${id}`, signal: AbortSignal.any([lease.signal, opts.signal!, state.lifetime.signal]) })
      if (!scheduled) throw opts.signal?.reason ?? lease.signal.reason ?? abortError()
      return scheduled
    }).catch(async error => {
      const receipt = operations.get(record.id)
      if (receipt.phase !== 'settled') await operations.settle(record.id, { outcome: receipt.dispatch === 'not-started' ? opts.signal?.aborted ? 'cancelled' : 'not-run' : 'unknown', reason: 'EXECUTION_NOT_COMPLETED' })
      attachRunId(error, record.id)
      throw error
    })
    state.tail = run.catch(() => undefined)
    this.operationRuns.set(record.id, run)
    void run.finally(() => { if (this.operationRuns.get(record.id) === run) this.operationRuns.delete(record.id) }).catch(() => {})
    try { return await waitWithSignal(run, AbortSignal.any([lease.signal, state.lifetime.signal])) }
    catch (error) {
      attachRunId(error, record.id)
      if (error instanceof Error) {
        const receipt = operations.get(record.id)
        Object.assign(error, { operation: receipt, outcome: receipt.outcome ?? (receipt.dispatch === 'not-started' ? opts.signal?.aborted ? 'cancelled' : 'not-run' : 'unknown') })
      }
      throw error
    }
  }

  /**
   * 临时副通道执行：在源连接已有传输上按单条命令开一条独立 PTY，命令结束（成功/失败/取消/超时）
   * 立即关闭；不占源终端控制权、不写源终端缓冲与命令历史、不触发界面定位。
   * 回执仍挂源 serviceId 并带 `via: 'temporary'`，输出摘要用于重复请求回放。
   */
  private async executeTemporary(
    sourceId: string,
    source: SessionState,
    command: string,
    opts: ExecOptions,
    record: OperationRecord,
    config: ExecLimits,
    operations: OperationStore,
  ): Promise<ExecResult> {
    const signal = opts.signal ?? source.lifetime.signal
    const combined = AbortSignal.any([signal, source.lifetime.signal])
    const controller = new AbortController()
    const abortFromCaller = () => controller.abort(signal.reason ?? abortError())
    combined.addEventListener('abort', abortFromCaller, { once: true })
    if (combined.aborted) controller.abort(combined.reason ?? abortError())
    let captured = ''
    let traceEntry: ReceiptEntry | undefined
    let timedOut = false
    let timeoutMs = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const capture = (chunk: { stream: 'stdout' | 'stderr'; text: string }): void => {
      if (!chunk.text) return
      captured = (captured + chunk.text).slice(-(config.maxOutputChars + 1024))
    }
    try {
      const result = await hostOperationScheduler.schedule(async (): Promise<ExecResult> => {
        if (combined.aborted) throw signal.reason ?? source.lifetime.signal.reason ?? abortError()
        const live = this.port.peek(sourceId)
        if (!live || live !== source || live.lifetime.signal.aborted) throw new Error('CONNECTION_LOST: source connection was closed')
        const runtime = live.session as RemoteExecRuntime | undefined
        if (live.status !== 'online' || typeof runtime?.openChannel !== 'function') {
          throw Object.assign(new Error('TEMPORARY_CHANNEL_UNAVAILABLE: 源连接当前不可用，无法开启临时会话'), { code: 'TEMPORARY_CHANNEL_UNAVAILABLE', sent: false, layer: 'transport' })
        }
        if (record.generation !== live.queueGeneration) {
          throw new Error(live.spec.adapter === 'ssh'
            ? 'SESSION_RESET: SSH shell was replaced; submit the command again'
            : live.spec.adapter === 'docker'
              ? 'SESSION_RESET: container shell was replaced; submit the command again'
              : 'SESSION_RESET: remote shell was replaced; submit the command again')
        }
        if (record.targetRevision !== this.port.targetRevision(live)) {
          throw Object.assign(new Error('TARGET_CHANGED: approved target was modified'), { code: 'TARGET_CHANGED', sent: false, layer: 'prepare' })
        }
        let opened: RemoteExecSession
        try {
          opened = await runtime.openChannel(combined)
        } catch (error) {
          if (combined.aborted) throw combined.reason ?? abortError()
          const message = error instanceof Error ? error.message : String(error)
          throw Object.assign(new Error(`TEMPORARY_CHANNEL_FAILED: 临时会话打开失败：${message}`), { code: 'TEMPORARY_CHANNEL_FAILED', sent: false, layer: 'transport', cause: error })
        }
        try {
          if (combined.aborted) throw combined.reason ?? abortError()
          if (this.port.peek(sourceId) !== live || live.lifetime.signal.aborted) throw new Error('CONNECTION_LOST: source connection was closed')
          await operations.beginDispatch(record.id)
          if (opts.source !== 'user' && opts.purpose) {
            traceEntry = { source: 'agent', kind: 'command', text: command, purpose: opts.purpose, runId: record.id, status: 'running', time: new Date().toISOString() }
            this.port.syncTrace(sourceId, traceEntry)
          }
          opened.setOutputHandler?.(capture)
          timeoutMs = opts.timeoutMs ?? config.execTimeoutMs
          const execution = new AbortController()
          const abortExecution = () => execution.abort(controller.signal.reason ?? abortError())
          controller.signal.addEventListener('abort', abortExecution, { once: true })
          if (controller.signal.aborted) abortExecution()
          timer = setTimeout(() => {
            timedOut = true
            execution.abort(new Error(`timed out after ${timeoutMs}ms`))
          }, timeoutMs)
          let outcome: ExecOutcome
          try {
            outcome = await Promise.race([
              opened.exec(command, { timeoutMs, maxOutputChars: config.maxOutputChars, signal: execution.signal }),
              new Promise<never>((_resolve, reject) => {
                if (execution.signal.aborted) { reject(execution.signal.reason ?? abortError()); return }
                execution.signal.addEventListener('abort', () => reject(execution.signal.reason ?? abortError()), { once: true })
              }),
            ])
          } finally {
            controller.signal.removeEventListener('abort', abortExecution)
            if (timer) { clearTimeout(timer); timer = undefined }
          }
          if (timedOut || outcome.timedOut) throw new Error(`timed out after ${timeoutMs}ms`)
          const rawOutput = outcome.output
          outcome.output = truncate(rawOutput, config.maxOutputChars)
          if (outcome.omittedChars === undefined && outcome.output.length < rawOutput.length) {
            outcome.omittedChars = rawOutput.length - outcome.output.length
          }
          const settled = outcome.exitCode === 0 ? 'succeeded' : outcome.exitCode === null ? 'unknown' : 'failed'
          const preview = outcome.output.length > 2000 ? `${outcome.output.slice(0, 2000)}…` : outcome.output
          const operation = await operations.settle(record.id, { outcome: settled, exitCode: outcome.exitCode, outputPreview: preview })
          outcome.truncated = outcome.truncated === true || outcome.output.includes(TRUNCATED_MARKER)
          if (traceEntry) this.port.syncTrace(sourceId, { ...traceEntry, status: settled === 'succeeded' ? 'completed' : settled, exitCode: outcome.exitCode, outcome: settled })
          return { ...outcome, runId: record.id, operation, outcome: operation.outcome, via: 'temporary' }
        } finally {
          await opened.close().catch(() => undefined)
        }
      }, { reuseCurrentSlot: true, key: `${operations.conversationId}:${sourceId}:temporary`, signal: combined })
      if (!result) throw signal.reason ?? source.lifetime.signal.reason ?? abortError()
      return result
    } catch (error) {
      const receipt = operations.get(record.id)
      const notDispatched = receipt.dispatch === 'not-started'
      const partial = captured ? truncate(captured, config.maxOutputChars) : ''
      const failed = timedOut
        ? new Error(`timed out after ${timeoutMs}ms`)
        : combined.aborted && !(error instanceof Error && /timed? ?out/i.test(error.message))
          ? (signal.reason ?? (error instanceof Error ? error : abortError()))
          : error instanceof Error ? error : new Error(String(error))
      if (receipt.phase !== 'settled') {
        const code = (failed as { code?: unknown }).code
        await operations.settle(record.id, {
          outcome: notDispatched ? (combined.aborted ? 'cancelled' : 'not-run') : 'unknown',
          reason: notDispatched
            ? (combined.aborted ? 'EXECUTION_CANCELLED_BEFORE_DISPATCH' : typeof code === 'string' && code ? code : 'EXECUTION_PRECONDITION_FAILED')
            : 'EXECUTION_INTERRUPTED',
          ...(notDispatched ? {} : { outputPreview: partial.length > 2000 ? `${partial.slice(0, 2000)}…` : partial }),
        }).catch(() => undefined)
      }
      if (traceEntry) this.port.syncTrace(sourceId, { ...traceEntry, status: combined.aborted ? 'cancelled' : 'failed' })
      const settledReceipt = operations.get(record.id)
      if (failed && typeof failed === 'object') {
        if (!notDispatched) {
          Object.assign(failed, {
            partialOutput: partial,
            ...(partial.length < captured.length ? { omittedChars: captured.length - partial.length } : {}),
            exitCode: settledReceipt.exitCode ?? null,
          })
        }
        Object.assign(failed, { operation: settledReceipt, outcome: settledReceipt.outcome, via: 'temporary' })
      }
      throw failed
    } finally {
      clearTimeout(timer)
      combined.removeEventListener('abort', abortFromCaller)
    }
  }

  async startInteractive(id: string, command: string, lease: Lease, purpose: string, signal?: AbortSignal, execution?: { operationId?: string; requestKey?: string; actorKey?: string; taskId?: string }): Promise<unknown> {
    const state = this.port.state(id)
    state.control.check(lease)
    this.clearFinishedJob(state)
    if (state.job && ['queued', 'running'].includes(state.job.status)) throw new Error('Interactive task is running')
    const prepared = await this.port.prepareExecution(id, command, { source: 'agent', lease, interactive: true, purpose, signal, ...execution })
    if (prepared.duplicate && (!execution?.operationId || prepared.record.phase !== 'checking')) {
      this.port.releaseQuietly(id, lease)
      return { serviceId: id, runId: prepared.record.id, operation: prepared.record, outcome: prepared.record.outcome, duplicate: true }
    }
    if (state.job && ['queued', 'running'].includes(state.job.status)) {
      if (state.job.id === prepared.record.id) {
        this.port.releaseQuietly(id, lease)
        return { serviceId: id, runId: prepared.record.id, operation: prepared.record, outcome: prepared.record.outcome, duplicate: true }
      }
      await this.port.rejectOperation(prepared.record.id, 'INTERACTIVE_TASK_RUNNING', signal?.aborted || this.port.closing() ? 'cancelled' : 'not-run')
      throw new Error('Interactive task is running')
    }
    const job: InteractiveRun = { id: prepared.record.id, owner: lease.owner, status: 'queued', startCursor: state.cursor }
    state.job = job
    void this.exec(id, command, { source: 'agent', lease, interactive: true, jobId: job.id, purpose, signal, operationId: job.id, actorKey: execution?.actorKey, taskId: execution?.taskId }).then(outcome => {
      job.status = 'completed'; job.exitCode = outcome.exitCode
      this.port.releaseQuietly(id, lease)
    }, error => {
      job.status = error instanceof TakenOverError ? 'taken-over' : error?.name === 'InterruptedError' ? 'interrupted' : 'failed'
      job.error = error instanceof Error ? error.message : String(error)
      // 任务收口后归还它持有的那份引用；被人工接管时静默失败。
      this.port.releaseQuietly(id, lease)
    })
    return this.readTerminal(id, lease.owner, job.startCursor, 1000)
  }

  async readTerminal(id: string, owner: unknown, cursor?: number, waitMs = 0, signal?: AbortSignal): Promise<{
    serviceId: string; runId?: string; status: string; output: string; cursor: number; gap: boolean; exitCode?: number | null; error?: string; control: ControlSnapshot; operation?: OperationRecord; outcome?: OperationOutcome
  }> {
    const state = this.port.state(id)
    const start = cursor ?? state.job?.startCursor ?? Math.max(0, state.cursor - TERMINAL_SNAPSHOT_CHARS)
    if (!Number.isSafeInteger(start) || start < 0 || start > state.cursor) throw new Error('Invalid output cursor')
    if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 10000) throw new Error('wait_ms must be between 0 and 10000')
    const version = state.control.snapshot().version
    const end = Date.now() + waitMs
    while (state.cursor <= start && Date.now() < end && state.control.snapshot().version === version && (!state.job || ['queued', 'running'].includes(state.job.status))) {
      if (signal?.aborted) throw signal.reason ?? abortError()
      if (state.lifetime.signal.aborted) throw abortError()
      await new Promise(resolve => setTimeout(resolve, Math.min(25, end - Date.now())))
    }
    if (signal?.aborted) throw signal.reason ?? abortError()
    if (state.lifetime.signal.aborted) throw abortError()
    state.control.read(owner)
    const oldest = state.cursor - state.terminal.length
    const from = Math.max(start, oldest)
    const output = state.terminal.slice(from - oldest, from - oldest + TERMINAL_READ_CHARS)
    const operation = state.job ? this.port.operationOf(state.job.id) : undefined
    return { serviceId: id, runId: state.job?.id, status: state.job?.status ?? 'idle', operation, outcome: operation?.outcome, output, cursor: from + output.length, gap: start < oldest,
      exitCode: state.job?.exitCode, error: state.job?.error, control: state.control.snapshot() }
  }

  async agentInput(id: string, lease: Lease, data: string, enter = false): Promise<void> {
    const state = this.port.state(id)
    state.control.check(lease)
    if (!state.session || state.status !== 'online') {
      await waitWithSignal(this.port.connect(id), lease.signal)
      state.control.check(lease)
    }
    await waitWithSignal(this.port.ensureTerminal(id), lease.signal)
    state.control.check(lease)
    const session = state.session
    if (!session || state.status !== 'online') throw new Error('Terminal is not online')
    state.history.input(data + (enter ? '\r' : ''), state.cursor, 'agent', state.job?.id)
    session.input(data + (enter ? '\r' : ''))
    this.port.focus(id)
  }

  interrupt(id: string, lease: Lease): void {
    const state = this.port.state(id)
    state.control.check(lease)
    if (!state.job || state.job.owner !== lease.owner || state.job.status !== 'running') throw new Error('No running task owned by this agent')
    state.history.add({ source: 'agent', kind: 'input', text: 'Ctrl+C', runId: state.job.id, status: 'unknown', outputStart: state.cursor, outputEnd: state.cursor })
    this.pendingAgentLines.delete(id)
    state.session?.input('\u0003')
    state.session?.detachExec?.(Object.assign(new Error('Interrupted by agent; exit code unknown'), { name: 'InterruptedError' }))
  }
}

/** 交互式终端单次 read 的窗口：给人看的多轮输出，不跟命令输出抢占同一份预算。 */
export const TERMINAL_READ_CHARS = 16_000
/** 未指定 cursor 时回放的默认字符数（与 TERMINAL_SNAPSHOT_CHARS 同义）。 */
const TERMINAL_SNAPSHOT_CHARS = 16_000

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  if (max <= TRUNCATED_MARKER.length) return TRUNCATED_MARKER.slice(0, max)
  return truncateMiddle(text, max)
}

export function timedOutError(error: unknown, opts: { signal?: AbortSignal }, lease: Lease, controller: AbortController, timeoutMs: number): unknown {
  if (lease.signal.aborted) return new TakenOverError()
  if (error instanceof Error && error.name === 'InterruptedError') return error
  const timedOut = !opts.signal?.aborted && controller.signal.aborted
    || (error instanceof Error && /timed? ?out/i.test(error.message))
  return timedOut ? new Error(`timed out after ${timeoutMs}ms`) : error
}

export function attachRunId(error: unknown, runId?: string): unknown {
  if (runId && error && typeof error === 'object') (error as { runId?: string }).runId = runId
  return error
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
