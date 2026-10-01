import { ActiveTargets } from './workspace/active-target.ts'

/**
 * RemoteExecService — the "shared instance" core. One service id owns ONE
 * adapter session; the agent's tools and the human's console both operate the
 * SAME session through this service, and both are visible to each other via the
 * emitted events. DSH's built-in `dsh-terminal` deliberately does not share
 * sessions across owners, so this registry is ours.
 */
import { TerminalBatch, type BatchSnapshot } from './terminal-batch.ts'
import { runBatch } from './batch-execution.ts'
import { ConnectionStore, isSavedDocker, isSavedDockerEngine, isSavedDockerSsh, isSavedSsh, type SavedConnection, type SavedDocker } from './connection-store.ts'
import { AgentTraceStore, type AgentTraceEntry } from './agent-trace-store.ts'
import type { SshProfiles } from './ssh-profiles.ts'
import type { CompiledCommandPolicyConfig } from './command-policy.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { abortError, TRUNCATED_MARKER, type ExecOutcome, type RemoteExecAdapter, type RemoteExecConnectOptions, type RemoteExecSession } from './adapter.ts'
import { TerminalControl, TakenOverError, waitWithSignal, type Lease, type ControlSnapshot } from './terminal-control.ts'
import type { Config } from './index.ts'
import { CommandHistory } from './command-history.ts'
import { SshHostTrust } from './ssh-host-trust.ts'
import { DockerAdapter, resolveContainer } from './docker-adapter.ts'
import type { HostOverlay, OverlayProgress } from './overlay-api.ts'

/** Live PTY stream mirrored from the shared session (what a human terminal shows). */
export interface RemoteExecTerminalEvent {
  serviceId: string
  text: string
}

export interface RemoteExecStatusEvent {
  serviceId: string
  status: ServiceStatus
  error?: string
}

export type ServiceStatus = 'offline' | 'connecting' | 'online' | 'error'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'remote-exec/batch'(payload: { snapshot: BatchSnapshot }): void
    'remote-exec/command-risk'(payload: { serviceId: string; notice: CommandRiskNotice }): void
    'remote-exec/run-started'(payload: { serviceId: string; source: 'agent' | 'user' }): void
    'remote-exec/terminal'(payload: RemoteExecTerminalEvent): void
    'remote-exec/roster'(): void
    'remote-exec/control'(payload: { serviceId: string; control: ControlSnapshot }): void
    'remote-exec/status'(payload: RemoteExecStatusEvent): void
    'remote-exec/agent-trace'(payload: { serviceId: string; entries: AgentTraceEntry[] }): void
  }
}

interface SessionState {
  history: CommandHistory
  lastUsed: number
  spec: { id: string; name?: string; baseName?: string; endpoint: string; adapter?: string; host?: string; port?: number; user?: string; engine?: boolean; containerId?: string; containerName?: string }
  status: ServiceStatus
  error?: string
  session?: RemoteExecSession
  connectPromise?: Promise<void>
  connectAbort?: AbortController
  generation: number
  shellGeneration: number
  queueGeneration: number
  lifetime: AbortController
  /** Serialization chain: one exec at a time per session. */
  tail: Promise<unknown>
  /** Rolling terminal transcript: every byte the PTY emitted, in order. */
  terminal: string
  cursor: number
  control: TerminalControl
  job?: InteractiveRun
  executing?: boolean
}

export interface ExecOptions {
  source: 'agent' | 'user'
  generation?: number
  signal?: AbortSignal
  timeoutMs?: number
  lease?: Lease
  focus?: boolean
  interactive?: boolean
  jobId?: string
  purpose?: string
}

export interface CommandRiskNotice { command: string; state: 'pending' | 'approved' | 'blocked' | 'denied' | 'full-access' }

export interface ServiceSnapshot {
  recovery?: 'password' | 'pod' | 'login' | 'pending' | 'container' | string
  commandRisk?: CommandRiskNotice
  lastUsed?: number
  active?: boolean
  id: string
  name?: string
  status: ServiceStatus
  error?: string
  control?: ControlSnapshot
  type?: string
  containerId?: string
  containerName?: string
  engine?: boolean
  host?: string
  port?: number
  user?: string
  namespace?: string
  shellGeneration?: number
}

export interface SshTarget {
  host: string
  port?: number
  user?: string
  password?: string
  name?: string
  verifyHostKey?: (fingerprint: string) => boolean
}

interface InteractiveRun {
  id: string
  owner: unknown
  status: 'queued' | 'running' | 'completed' | 'failed' | 'taken-over' | 'interrupted'
  startCursor: number
  exitCode?: number | null
  error?: string
}
const INTERNAL_AGENT = Symbol('internal service caller')
const OUTPUT_CAP = 40_000
/** Terminal transcript kept per service (bytes; the tail is what a new viewer sees). */
const TERMINAL_CAP = 200_000
/** Default chars replayed to a freshly attached terminal. */
const TERMINAL_SNAPSHOT_CHARS = 16_000

export class RemoteExecService {
  private readonly records = new Map<string, SavedConnection>()
  private readonly clones = new Map<string,{source:string;task:Promise<ServiceSnapshot>}>()
  private readonly recovery = new Map<string, ServiceSnapshot['recovery']>()
  private readonly restorePending = new Set<string>()
  private readonly activations = new Set<object>()
  private restoring?: { controller: AbortController; task: Promise<void> }
  private readonly store?: ConnectionStore
  private readonly traces?: AgentTraceStore
  private readonly sshProfiles?: SshProfiles
  persistenceWarning?: string
  private readonly ctx: Context
  private readonly adapters = new Map<string, RemoteExecAdapter>()
  private readonly states = new Map<string, SessionState>()
  private readonly sshCredentials = new Map<string, RemoteExecConnectOptions>()
  private batch?: TerminalBatch
  private readonly sshTrust?: SshHostTrust
  private readonly commandRisks = new Map<string, CommandRiskNotice>()
  private readonly overlay?: HostOverlay
  private readonly execConfig: Pick<Required<Config>, 'execTimeoutMs' | 'maxOutputChars'>

  constructor(
    ctx: Context,
    opts?: { store?: ConnectionStore; traces?: AgentTraceStore; sshProfiles?: SshProfiles; adapters?: RemoteExecAdapter[]; execTimeoutMs?: number; maxOutputChars?: number; sshTrust?: SshHostTrust; overlay?: HostOverlay },
  ) {
    this.ctx = ctx
    this.execConfig = {
      execTimeoutMs: opts?.execTimeoutMs ?? 120_000,
      maxOutputChars: opts?.maxOutputChars ?? OUTPUT_CAP,
    }
    this.sshTrust = opts?.sshTrust
    this.overlay = opts?.overlay
    this.store = opts?.store
    this.traces = opts?.traces
    this.sshProfiles = opts?.sshProfiles
    for (const adapter of opts?.adapters ?? []) this.registerAdapter(adapter)
    try {
      for (const row of this.store?.load() ?? []) {
        if (isSavedSsh(row) || isSavedDocker(row)) {
          const endpoint = isSavedDocker(row) ? this.dockerEndpoint(row) : this.prepareSsh(row).endpoint
          this.ensureState({id:row.id,name:row.name,baseName:row.baseName,endpoint,adapter:row.type,...(isSavedSsh(row) || isSavedDockerSsh(row) ? {host:row.host,port:row.port,user:row.user} : {}),...(isSavedDocker(row) ? {containerId:row.containerId,containerName:row.containerName,...(isSavedDockerEngine(row) ? {engine:true} : {})} : {})})
          this.records.set(row.id,row)
          const key = isSavedSsh(row) ? this.prepareSsh(row).key : isSavedDockerEngine(row) ? `engine\u0000${row.containerId}` : `${this.prepareSsh(row).key}\u0000${row.containerId}`
          const sequence = Number(row.name.match(/ · (\d+)$/)?.[1] || 1)
          this.nameSequence.set(key,Math.max(sequence,this.nameSequence.get(key) || 0))
          this.restorePending.add(row.id); this.recovery.set(row.id,'pending')
          continue
        }
        this.records.set(row.id, row)
        const hydrated = this.overlay?.hydrate(this, row)
        if (!hydrated) continue
        this.ensureState({ id: row.id, name: row.name, baseName: row.baseName, endpoint: hydrated.endpoint, adapter: this.overlay!.kind })
        const sequence = Number(row.name.match(/ · (\d+)$/)?.[1] || 1)
        this.nameSequence.set(hydrated.nameKey, Math.max(sequence, this.nameSequence.get(hydrated.nameKey) || 0))
        this.restorePending.add(row.id); this.recovery.set(row.id,'pending')
      }
    } catch (error) { this.persistenceWarning = errorMessage(error) }
    try { this.traces?.load() }
    catch (error) { this.persistenceWarning = this.persistenceWarning || errorMessage(error) }
  }

  private saveConnections(): void {
    try { this.store?.save([...this.records.values()]); this.persistenceWarning = undefined }
    catch (error) { this.persistenceWarning = `本次连接信息未保存：${errorMessage(error)}` }
  }

  activate(viewer: object, active: boolean): void {
    if (active) this.activations.add(viewer); else this.activations.delete(viewer)
    if (!this.activations.size) { this.restoring?.controller.abort(abortError()); return }
    if (this.restoring || !this.restorePending.size) return
    const controller = new AbortController()
    const task = runBatch([...this.restorePending], async id => {
      if (controller.signal.aborted || !this.states.has(id)) return
      try { await this.connect(id, controller.signal) }
      catch { /* connect publishes each target's failure */ }
      finally { if (!controller.signal.aborted) this.restorePending.delete(id) }
    })
    this.restoring = {controller,task}
    void task.finally(() => {
      this.restoring = undefined
      if (this.activations.size && this.restorePending.size) this.activate([...this.activations][0],true)
    }).catch(() => {})
  }

  /** Called only by explicit resume/clone or the current conversation's activation. */
  private async prepareRecovery(id: string, signal: AbortSignal): Promise<void> {
    const row = this.records.get(id)
    if (!row) return
    if (isSavedDockerEngine(row)) await this.revalidateDocker(id, row, signal)
    else if (isSavedSsh(row) || isSavedDockerSsh(row)) {
      if (!this.sshCredentials.has(id)) await this.loadSshCredentials(id, row, signal)
      if (isSavedDockerSsh(row)) await this.revalidateDocker(id, row, signal)
    } else if (!await this.overlay?.prepareRecovery(this, id, signal)) return
    this.recovery.delete(id)
  }

  async rememberSshPassword(id: string): Promise<{passwordSaved: boolean; warning?: string}> {
    const row = this.records.get(id)
    if (row && isSavedDockerEngine(row)) throw new Error('本机容器终端没有密码可记')
    if (!row || (!isSavedSsh(row) && !isSavedDockerSsh(row))) throw new Error('仅 SSH 连接支持记住密码')
    if (this.statusOf(id) !== 'online') throw new Error('请先成功连接，再记住密码')
    const password = this.sshCredentials.get(id)?.password
    if (password === undefined) throw new Error('当前连接未使用可保存的密码，请在连接表单输入密码并勾选记住密码')
    if (!this.sshProfiles) return {passwordSaved:false,warning:'连接已成功，但密码存储不可用'}
    try {
      const warning = await this.sshProfiles.save({...row,password,rememberPassword:true})
      return {passwordSaved:!warning,...(warning ? {warning} : {})}
    } catch { return {passwordSaved:false,warning:'连接已成功，但密码保存失败，请检查本地存储'} }
  }

  supplyConnection(id: string, values: {password?: string; target?: unknown; containerId?: string; containerName?: string}): void {
    const row = this.records.get(id)
    if (!row || this.statusOf(id) === 'online' || this.statusOf(id) === 'connecting') throw new Error('当前连接不允许修改认证或目标')
    if (isSavedDockerEngine(row) && typeof values.password === 'string') throw new Error('本机容器终端没有密码可记')
    if ((isSavedSsh(row) || isSavedDockerSsh(row)) && typeof values.password === 'string') {
      this.sshCredentials.set(id,this.prepareSsh({...row,password:values.password}).options); row.passwordAuth = true
    } else if (isSavedDocker(row) && typeof values.containerId === 'string') {
      const containerId = values.containerId.trim().toLowerCase()
      if (!/^[a-f0-9]{12,64}$/.test(containerId)) throw new Error('CONTAINER_NOT_RUNNING: 容器标识无效，请重新选择')
      row.containerId = containerId
      if (typeof values.containerName === 'string' && values.containerName.trim()) row.containerName = values.containerName.trim()
      const st = this.state(id)
      st.spec.containerId = containerId
      st.spec.containerName = row.containerName
      st.spec.endpoint = this.dockerEndpoint(row)
    } else if (this.overlay?.supply(this, id, values)) {
      return
    } else throw new Error('缺少连接认证或目标')
    this.saveConnections(); this.recovery.delete(id)
  }

  getBatch(policy: CompiledCommandPolicyConfig): TerminalBatch {
    return this.batch ??= new TerminalBatch(this, policy, snapshot => this.ctx.emit('remote-exec/batch', { snapshot }))
  }

  get batchSnapshot(): BatchSnapshot | undefined { return this.batch?.snapshot }
  executionGeneration(id: string): number { return this.state(id).queueGeneration }

  registerAdapter(adapter: RemoteExecAdapter): void {
    this.adapters.set(adapter.kind, adapter)
  }

  private adapterFor(kind?: string): RemoteExecAdapter | undefined {
    return kind ? this.adapters.get(kind) : undefined
  }

  list(): ServiceSnapshot[] {
    const out: ServiceSnapshot[] = []
    for (const [id, st] of this.states) out.push({ id, recovery: this.recovery.get(id), commandRisk: this.commandRisks.get(id), name: st.spec.name, lastUsed: st.lastUsed, active: id === this.activeService(), status: st.status, error: st.error, control: st.control.snapshot(), ...(st.spec.adapter === 'ssh' ? { type: 'ssh', host: st.spec.host, port: st.spec.port, user: st.spec.user, shellGeneration: st.shellGeneration } : st.spec.adapter === 'docker' ? { type: 'docker' as const, shellGeneration: st.shellGeneration, containerId: st.spec.containerId, containerName: st.spec.containerName, ...(st.spec.engine ? { engine: true as const } : { host: st.spec.host, port: st.spec.port, user: st.spec.user }) } : { shellGeneration: st.shellGeneration, ...this.overlay?.snapshot(this, id) }) })
    return out
  }

  private viewers = new ActiveTargets()
  private usageSequence = 0
  setActiveViewer(viewer: object, id?: string): void {
    this.viewers.set(viewer, id && this.states.has(id) ? { source: 'terminal', id } : undefined)
    if (id && this.states.has(id)) this.state(id).lastUsed = ++this.usageSequence
  }
  activeService(): string | undefined {
    const target = this.viewers.current(id => this.states.has(id))
    return target?.source === 'terminal' ? target.id : undefined
  }

  statusOf(id: string): ServiceStatus {
    return this.states.get(id)?.status ?? 'offline'
  }

  ensureState(spec: SessionState['spec']): SessionState {
    let st = this.states.get(spec.id)
    if (!st) {
      st = {
        history: new CommandHistory(),
        lastUsed: ++this.usageSequence,
        spec,
        status: 'offline',
        generation: 0,
        shellGeneration: 0,
        queueGeneration: 0,
        lifetime: new AbortController(),
        tail: Promise.resolve(),
        terminal: '',
        cursor: 0,
        control: new TerminalControl(control => this.ctx.emit('remote-exec/control', { serviceId: spec.id, control })),
      }
      this.states.set(spec.id, st)
    }
    return st
  }

  private setStatus(id: string, status: ServiceStatus, error?: string): void {
    const st = this.states.get(id)
    if (!st) return
    const secret = this.sshCredentials.get(id)?.password
    if (secret && error) error = error.split(secret).join('[已隐藏]')
    st.status = status
    st.error = error
    this.ctx.emit('remote-exec/status', { serviceId: id, status, error })
  }

  /**
   * Every byte the PTY emits lands here: appended to the transcript,
   * broadcast to attached terminals.
   */
  private onSessionOutput(
    id: string,
    st: SessionState,
    session: RemoteExecSession,
    chunk: { stream: 'stdout' | 'stderr'; text: string },
  ): void {
    if (st.session !== session || !chunk.text) return
    st.cursor += chunk.text.length
    st.history.output(chunk.text, st.cursor)
    st.terminal = (st.terminal + chunk.text).slice(-TERMINAL_CAP)
    this.ctx.emit('remote-exec/terminal', { serviceId: id, text: chunk.text })
  }

  /** Tail of the terminal transcript, for a freshly attached viewer. */
  terminalTailOf(id: string, maxChars = TERMINAL_SNAPSHOT_CHARS): string {
    const text = this.states.get(id)?.terminal ?? ''
    return text.length <= maxChars ? text : text.slice(-maxChars)
  }

  /** Open a session unless already online. */
  async connect(id: string, signal?: AbortSignal): Promise<void> {
    const st = this.states.get(id)
    if (!st) throw new Error(`unknown service: ${id}`)
    if (st.lifetime.signal.aborted) throw abortError()
    if (st.status === 'online' && st.session) return
    if (st.connectPromise) return st.connectPromise
    const adapter = this.adapterFor(st.spec.adapter ?? '')
    if (!adapter) throw new Error(`no adapter for service ${id} (adapter=${st.spec.adapter ?? ''})`)
    const generation = ++st.generation
    const controller = new AbortController()
    st.connectAbort = controller
    let combinedSignal = AbortSignal.any([controller.signal, st.lifetime.signal, ...(signal ? [signal] : [])])
    this.setStatus(id, 'connecting')
    let task!: Promise<void>
    task = (async () => {
      try {
        if (st.spec.adapter === 'ssh' || this.recovery.has(id) || st.shellGeneration > 0) await this.prepareRecovery(id,combinedSignal)
        combinedSignal.throwIfAborted()
        if (this.overlay?.connectTimeoutMs && st.spec.adapter === this.overlay.kind) combinedSignal = AbortSignal.any([combinedSignal, AbortSignal.timeout(this.overlay.connectTimeoutMs)])
        const credentials = await this.overlay?.beforeConnect(this, id, combinedSignal) ?? this.sshCredentials.get(id)
        const session = await adapter.connect(st.spec.endpoint, combinedSignal, credentials)
        if (st.generation !== generation || combinedSignal.aborted) {
          await session.close().catch(() => undefined)
          throw abortError()
        }
        // Claim the session before handlers synchronously replay buffered output.
        const replacedShell = durableShell(st.spec.adapter) && st.shellGeneration > 0
        st.session = session
        if (durableShell(st.spec.adapter)) st.shellGeneration++
        if (replacedShell || this.restorePending.has(id)) {
          const text = '[remote-exec] 已恢复连接并建立新 Shell，原工作目录和运行状态不再保留\r\n'
          st.terminal = (st.terminal + text).slice(-TERMINAL_CAP)
          this.ctx.emit('remote-exec/terminal', { serviceId: id, text })
        }
        // Mirror the live PTY stream from the moment the session opens, not
        // only while an exec is in flight: an attached terminal has to show
        // the prompt, the AI's echoed commands and everything the shell
        // prints in between.
        session.setOutputHandler?.(chunk => this.onSessionOutput(id, st, session, chunk))
        session.setLifecycleHandler?.(event => {
          if (st.session !== session) return
          st.session = undefined
          if (durableShell(st.spec.adapter)) st.queueGeneration++
          this.setStatus(id, event.type === 'error' ? 'error' : 'offline', event.error?.message)
        })
        if (st.session !== session) throw new Error('CONNECTION_LOST: Shell 在完成连接前已断开')
        this.setStatus(id, 'online')
        this.restorePending.delete(id)
      } catch (error) {
        if (st.generation === generation) {
          st.session = undefined
          this.setStatus(id, combinedSignal.aborted ? 'offline' : 'error', errorMessage(error))
          this.ctx.emit('remote-exec/roster')
        }
        throw holdForUser(error, this.overlay?.holdPattern)
      } finally {
        if (st.connectPromise === task) st.connectPromise = undefined
        if (st.connectAbort === controller) st.connectAbort = undefined
      }
    })()
    st.connectPromise = task
    return task
  }

  /** Execute on the shared session, serialized per service with live terminal output. */
  async exec(id: string, command: string, opts: ExecOptions): Promise<ExecOutcome & { runId: string }> {
    const st = this.states.get(id)
    if (!st) throw new Error(`unknown service: ${id}`)
    opts = { ...opts, signal: opts.signal ? AbortSignal.any([opts.signal, st.lifetime.signal]) : st.lifetime.signal }
    const lease = opts.lease ?? st.control.acquire(INTERNAL_AGENT)
    st.control.check(lease)
    const timeoutMs = opts.interactive ? 0 : opts.timeoutMs ?? this.execConfig.execTimeoutMs
    if (!opts.interactive && (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > this.execConfig.execTimeoutMs)) {
      throw new Error(`timeout_ms must be between 1000 and ${this.execConfig.execTimeoutMs}`)
    }

    // enqueue on this service's serial chain so concurrent execs never interleave
    if (st.job && ['queued', 'running'].includes(st.job.status) && st.job.id !== opts.jobId) throw new Error('Interactive task is running; use input/read/interrupt')
    const queuedFor = opts.generation ?? st.queueGeneration
    const run = st.tail.then(async () => {
      st.control.check(lease)
      if (opts.signal?.aborted) throw opts.signal.reason ?? abortError()
      // A reconnect means a NEW shell (ssh and cloud terminals alike); queued
      // commands from the old shell must fail, not silently land on the new one.
      if (queuedFor !== st.queueGeneration && durableShell(st.spec.adapter)) {
        throw new Error(st.spec.adapter === 'ssh'
          ? 'SESSION_RESET: SSH shell was replaced; submit the command again'
          : st.spec.adapter === 'docker'
            ? 'SESSION_RESET: container shell was replaced; submit the command again'
            : 'SESSION_RESET: remote shell was replaced; submit the command again')
      }
      if (!st.session || st.status !== 'online') await waitWithSignal(this.connect(id, opts.signal), lease.signal)
      const session = st.session
      if (!session) throw new Error(`service ${id} has no session`)
      if (opts.signal?.aborted) throw opts.signal.reason ?? abortError()
      st.control.check(lease)
      if (st.job && st.job.id === opts.jobId) st.job.status = 'running'
      st.executing = true
      st.lastUsed = ++this.usageSequence
      const history = st.history.add({ source: opts.source === 'user' ? 'human' : 'agent', kind: 'command', text: command, purpose: opts.purpose, textSource: 'command', runId: opts.jobId ?? randomUUID(), status: 'running', outputStart: st.cursor, outputEnd: st.cursor })
      this.syncAgentTrace(id, history)
      if (opts.focus !== false) this.focus(id)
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
        outcome = await Promise.race([
          takeover,
          session.exec(command, {
            timeoutMs,
            maxOutputChars: this.execConfig.maxOutputChars,
            signal: controller.signal,
          }),
          new Promise<never>((_resolve, reject) => {
            if (controller.signal.aborted) return reject(controller.signal.reason ?? abortError())
            controller.signal.addEventListener('abort', () => reject(controller.signal.reason ?? abortError()), { once: true })
          }),
        ])
        if (outcome.timedOut) throw new Error(`timed out after ${timeoutMs}ms`)
      } catch (error) {
        st.history.finish(history, lease.signal.aborted ? 'taken-over' : error instanceof Error && error.name === 'InterruptedError' ? 'interrupted' : 'failed', st.cursor)
        this.syncAgentTrace(id, history)
        const failed = timedOutError(error, opts, lease, controller, timeoutMs)
        attachRunId(failed, history.runId)
        if (failed instanceof TakenOverError || (failed instanceof Error && failed.name === 'InterruptedError')) throw failed
        await this.invalidateSession(id, st, session, failed instanceof Error && /timed out/i.test(failed.message) ? 'command timed out' : errorMessage(failed))
        throw failed
      } finally {
        st.executing = false
        clearTimeout(timer)
        if (revoked) lease.signal.removeEventListener('abort', revoked)
        opts.signal?.removeEventListener('abort', abortFromCaller)
      }
      outcome.output = truncate(outcome.output, this.execConfig.maxOutputChars)
      st.history.finish(history, 'completed', st.cursor, outcome.exitCode)
      this.syncAgentTrace(id, history)
      outcome.truncated = outcome.truncated === true || outcome.output.includes(TRUNCATED_MARKER)
      return { ...outcome, runId: history.runId! }
    })
    st.tail = run.catch(() => undefined)
    return waitWithSignal(run, AbortSignal.any([lease.signal, st.lifetime.signal]))
  }

  private state(id: string): SessionState {
    const st = this.states.get(id)
    if (!st || st.lifetime.signal.aborted) throw new Error(`Unknown or closed service: ${id}`)
    return st
  }

  acquire(id: string, owner: unknown): Lease {
    try { return this.state(id).control.acquire(owner) }
    catch (error) { if (error instanceof TakenOverError) error.serviceId = id; throw error }
  }
  historyOf(id: string, owner: unknown, cursor?: number) {
    const st = this.state(id)
    const result = st.history.read(cursor)
    st.control.readHistory(owner)
    return { serviceId: id, ...result }
  }
  agentTraces(): Record<string, AgentTraceEntry[]> {
    return this.traces?.snapshot() ?? {}
  }
  summarizeAgentTrace(id: string, runId: string, summary: unknown): AgentTraceEntry[] {
    this.state(id)
    if (!this.traces) throw new Error('AI execution record storage is unavailable')
    const entries = this.traces.summarize(id, runId, summary)
    this.ctx.emit('remote-exec/agent-trace', { serviceId: id, entries })
    return entries
  }
  private syncAgentTrace(id: string, entry: { source: string; kind: string; runId?: string; purpose?: string; text?: string; status: string; time: string; exitCode?: number | null }): void {
    if (!this.traces || entry.source !== 'agent' || entry.kind !== 'command' || !entry.runId || !entry.purpose) return
    try {
      const entries = this.traces.record(id, {
        runId: entry.runId,
        purpose: entry.purpose,
        command: entry.text ?? '',
        status: entry.status,
        time: entry.time,
        exitCode: entry.exitCode,
      })
      this.ctx.emit('remote-exec/agent-trace', { serviceId: id, entries })
    } catch { /* keep the command path even if the trace file is broken */ }
  }
  checkLease(id: string, lease: Lease, write = true): void {
    try { this.state(id).control.check(lease, write) }
    catch (error) { if (error instanceof TakenOverError) error.serviceId = id; throw error }
  }
  controlOf(id: string): ControlSnapshot { return this.state(id).control.snapshot() }
  takeover(id: string): void { this.state(id).control.takeover() }
  handBack(id: string): void { this.state(id).control.handBack() }
  release(id: string, lease: Lease): void {
    const st = this.state(id)
    st.control.check(lease, false)
    if (st.executing || (st.job && ['queued', 'running'].includes(st.job.status))) st.control.takeover()
    else st.control.release(lease)
  }
  showCommandRisk(id: string, command: string, focus = true) {
    const notice: CommandRiskNotice = { command: command.slice(0, 4000), state: 'pending' }
    const update = (state: CommandRiskNotice['state']) => {
      if (this.commandRisks.get(id) !== notice) return
      notice.state = state
      this.ctx.emit('remote-exec/command-risk', { serviceId: id, notice: { ...notice } })
    }
    this.commandRisks.set(id, notice)
    update('pending')
    if (focus) this.focus(id)
    return update
  }

  focus(id: string): void { this.ctx.emit('remote-exec/run-started', { serviceId: id, source: 'agent' }) }

  async startInteractive(id: string, command: string, lease: Lease, purpose: string, signal?: AbortSignal): Promise<unknown> {
    const st = this.state(id)
    st.control.check(lease)
    if (st.job && ['queued', 'running'].includes(st.job.status)) throw new Error('Interactive task is running')
    const job: InteractiveRun = { id: randomUUID(), owner: lease.owner, status: 'queued', startCursor: st.cursor }
    st.job = job
    void this.exec(id, command, { source: 'agent', lease, interactive: true, jobId: job.id, purpose, signal }).then(outcome => {
      job.status = 'completed'; job.exitCode = outcome.exitCode
    }, error => {
      job.status = error instanceof TakenOverError ? 'taken-over' : error?.name === 'InterruptedError' ? 'interrupted' : 'failed'
      job.error = error instanceof Error ? error.message : String(error)
    })
    return this.readTerminal(id, lease.owner, job.startCursor, 1000)
  }

  async readTerminal(id: string, owner: unknown, cursor?: number, waitMs = 0, signal?: AbortSignal): Promise<{
    serviceId: string; runId?: string; status: string; output: string; cursor: number; gap: boolean; exitCode?: number | null; error?: string; control: ControlSnapshot
  }> {
    const st = this.state(id)
    const start = cursor ?? st.job?.startCursor ?? Math.max(0, st.cursor - TERMINAL_SNAPSHOT_CHARS)
    if (!Number.isSafeInteger(start) || start < 0 || start > st.cursor) throw new Error('Invalid output cursor')
    if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 10000) throw new Error('wait_ms must be between 0 and 10000')
    const version = st.control.snapshot().version
    const end = Date.now() + waitMs
    while (st.cursor <= start && Date.now() < end && st.control.snapshot().version === version && (!st.job || ['queued', 'running'].includes(st.job.status))) {
      if (signal?.aborted) throw signal.reason ?? abortError()
      if (st.lifetime.signal.aborted) throw abortError()
      await new Promise(resolve => setTimeout(resolve, Math.min(25, end - Date.now())))
    }
    if (signal?.aborted) throw signal.reason ?? abortError()
    if (st.lifetime.signal.aborted) throw abortError()
    st.control.read(owner)
    const oldest = st.cursor - st.terminal.length
    const from = Math.max(start, oldest)
    const output = st.terminal.slice(from - oldest, from - oldest + this.execConfig.maxOutputChars)
    return { serviceId: id, runId: st.job?.id, status: st.job?.status ?? 'idle', output, cursor: from + output.length, gap: start < oldest,
      exitCode: st.job?.exitCode, error: st.job?.error, control: st.control.snapshot() }
  }

  async agentInput(id: string, lease: Lease, data: string, enter = false): Promise<void> {
    const st = this.state(id)
    st.control.check(lease)
    if (!st.session || st.status !== 'online') {
      await waitWithSignal(this.connect(id), lease.signal)
      st.control.check(lease)
    }
    const session = st.session
    if (!session || st.status !== 'online') throw new Error('Terminal is not online')
    st.history.input(data + (enter ? '\r' : ''), st.cursor, 'agent', st.job?.id)
    session.input(data + (enter ? '\r' : ''))
    this.focus(id)
  }

  interrupt(id: string, lease: Lease): void {
    const st = this.state(id)
    st.control.check(lease)
    if (!st.job || st.job.owner !== lease.owner || st.job.status !== 'running') throw new Error('No running task owned by this agent')
    st.history.add({ source: 'agent', kind: 'input', text: 'Ctrl+C', runId: st.job.id, status: 'unknown', outputStart: st.cursor, outputEnd: st.cursor })
    st.session?.input('\u0003')
    st.session?.detachExec?.(Object.assign(new Error('Interrupted by agent; exit code unknown'), { name: 'InterruptedError' }))
  }

  allocateName(key: string, baseName: string): string {
    const number = (this.nameSequence.get(key) ?? 0) + 1
    this.nameSequence.set(key, number)
    return number === 1 ? baseName : `${baseName} · ${number}`
  }

  putConnection(row: SavedConnection): void {
    this.records.set(row.id, row)
    this.saveConnections()
  }

  connectionOf(id: string): SavedConnection | undefined { return this.records.get(id) }
  adapterOf(id: string): string | undefined { return this.states.get(id)?.spec.adapter }
  lifetimeOf(id: string): AbortSignal { return this.state(id).lifetime.signal }
  setRecovery(id: string, value?: ServiceSnapshot['recovery']): void {
    if (value) this.recovery.set(id, value)
    else this.recovery.delete(id)
  }
  setEndpoint(id: string, endpoint: string): void { this.state(id).spec.endpoint = endpoint }
  emitRoster(): void { this.ctx.emit('remote-exec/roster') }
  emitTerminal(id: string, text: string): void { this.ctx.emit('remote-exec/terminal', { serviceId: id, text }) }

  /**
   * Open a second, independent terminal for an existing target. Cloning lives
   * host-side because SSH credentials are held here and must never reach the
   * browser.
   */
  async cloneService(id: string, signal?: AbortSignal, progress?: (diagnostic: OverlayProgress) => void, requestId?: string): Promise<ServiceSnapshot> {
    if (requestId) {
      const previous = this.clones.get(requestId)
      if (previous) { if (previous.source !== id) throw new Error('请求编号已用于其他连接'); return previous.task }
      const task = this.cloneService(id,signal,progress)
      this.clones.set(requestId,{source:id,task})
      void task.finally(()=>{if(this.clones.size>128)this.clones.delete(this.clones.keys().next().value!)}).catch(()=>{})
      return task
    }
    const st = this.states.get(id)
    if (!st) throw new Error(`unknown service: ${id}`)
    const overlaid = await this.overlay?.clone(this, id, signal, progress)
    if (overlaid) return overlaid
    if (st.spec.adapter === 'docker') {
      const record = this.records.get(id)
      if (!record || !isSavedDocker(record)) throw new Error('容器目标已丢失，请重新选择')
      if (isSavedDockerEngine(record)) return this.createDocker({ engine: true, name: st.spec.baseName, containerId: record.containerId, containerName: record.containerName }, signal, false)
      if (!st.spec.host) throw new Error('容器目标已丢失，请重新选择')
      const credentials = this.sshCredentials.get(id)
      return this.createDocker({ host: st.spec.host, port: st.spec.port, user: st.spec.user, password: credentials?.password, name: st.spec.baseName, containerId: record.containerId, containerName: record.containerName }, signal, false, record.passwordAuth)
    }
    if (st.spec.adapter !== 'ssh' || !st.spec.host) throw new Error('该终端不支持克隆')
    const credentials = this.sshCredentials.get(id)
    // Reuse the recorded base name so the sequence suffix never compounds into
    // "staging · 2 · 2". A key-based session keeps password undefined, which
    // makes prepareSsh fall back to the default keys exactly as on first add.
    const record = this.records.get(id)
    return this.createSsh({ host: st.spec.host, port: st.spec.port, user: st.spec.user, password: credentials?.password, name: st.spec.baseName }, signal, false, !!record && isSavedSsh(record) && record.passwordAuth)
  }

  private prepareSsh(target: SshTarget) {
    const host = normalizeSshHost(target.host)
    const port = target.port ?? 22
    const user = target.user?.trim() || 'root'
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SSH port')
    if (!user || /[\x00-\x1f\x7f/:@]/.test(user)) throw new Error('Invalid SSH user')
    const key = `${host}\u0000${port}\u0000${user}`
    const endpoint = new URL(`ssh://${host.includes(':') ? `[${host}]` : host}:${port}/`)
    endpoint.pathname = encodeURIComponent(user)
    const options: RemoteExecConnectOptions = {
      password: target.password,
      privateKeys: target.password === undefined ? defaultSshKeys() : undefined,
      verifyHostKey: target.verifyHostKey ?? (this.sshTrust ? fingerprint => this.sshTrust!.verify(key, fingerprint) : undefined),
    }
    return { host, port, user, key, endpoint: endpoint.toString(), options }
  }

  async createSsh(target: SshTarget, signal?: AbortSignal, focus = false, passwordAuth = target.password !== undefined): Promise<ServiceSnapshot> {
    if (signal?.aborted) throw abortError()
    const { host, port, user, key, endpoint, options } = this.prepareSsh(target)
    const id = 'ssh-' + randomUUID()
    const baseName = target.name?.trim() || `${user}@${host}:${port}`
    const number = (this.nameSequence.get(key) ?? 0) + 1
    this.nameSequence.set(key, number)
    this.ensureState({ id, name: number === 1 ? baseName : `${baseName} · ${number}`, baseName, endpoint, adapter: 'ssh', host, port, user })
    if (!passwordAuth || target.password !== undefined) this.sshCredentials.set(id, options)
    this.records.set(id,{id,name:this.state(id).spec.name!,baseName,type:'ssh',host,port,user,passwordAuth})
    this.saveConnections()
    this.ctx.emit('remote-exec/roster')
    if (focus) this.focus(id)
    try { await this.connect(id, signal) }
    catch (error) {
      const failure = this.sshTrust?.isChanged(key)
        ? new Error('HOST_KEY_CHANGED: SSH server fingerprint changed。不要另开终端')
        : error instanceof Error ? error : new Error(String(error))
      throw Object.assign(failure, { serviceId: id })
    }
    return this.list().find(row => row.id === id)!
  }

  private dockerEndpoint(target: { engine?: boolean; host?: string; port?: number; user?: string; containerId: string }): string {
    if (target.engine) return `docker-engine:local?container=${target.containerId}`
    const endpoint = new URL(this.prepareSsh({ host: target.host || '', port: target.port, user: target.user }).endpoint)
    endpoint.protocol = 'docker:'
    endpoint.searchParams.set('container', target.containerId)
    return endpoint.toString()
  }

  private dockerAdapter(): DockerAdapter {
    const adapter = this.adapters.get('docker')
    if (!(adapter instanceof DockerAdapter)) throw new Error('Docker adapter is unavailable')
    return adapter
  }

  pingDockerEngine(signal?: AbortSignal): Promise<void> {
    return this.dockerAdapter().ping(signal)
  }

  async listDockerContainers(target: (SshTarget & { engine?: false }) | { engine: true }, signal?: AbortSignal) {
    const adapter = this.dockerAdapter()
    if (target.engine) return adapter.listContainers('docker-engine:local', signal)
    const prepared = this.prepareSsh(target)
    return adapter.listContainers(prepared.endpoint, signal, prepared.options)
  }

  async listDockerFor(id: string, signal?: AbortSignal) {
    const row = this.records.get(id)
    if (!row || !isSavedDocker(row)) throw new Error('不是容器终端')
    if (isSavedDockerEngine(row)) return this.listDockerContainers({ engine: true }, signal)
    if (!this.sshCredentials.has(id)) await this.loadSshCredentials(id, row, signal ?? new AbortController().signal)
    return this.listDockerContainers({ host: row.host, port: row.port, user: row.user, password: this.sshCredentials.get(id)?.password }, signal)
  }

  private async loadSshCredentials(id: string, row: { host: string; port: number; user: string; passwordAuth: boolean }, signal: AbortSignal): Promise<void> {
    let password: string | undefined
    if (row.passwordAuth) {
      const profile = this.sshProfiles?.list().sshProfiles.find(p => p.host === row.host && p.port === row.port && p.user === row.user && p.hasPassword)
      if (!profile) { this.recovery.set(id, 'password'); throw new Error('需要输入密码：此连接未保存可用密码') }
      try { password = (await this.sshProfiles!.resolve({ ...row, profileId: profile.id, useSavedPassword: true })).password }
      catch (error) { this.recovery.set(id, 'password'); throw error }
    }
    signal.throwIfAborted()
    this.sshCredentials.set(id, this.prepareSsh({ ...row, password }).options)
  }

  private async revalidateDocker(id: string, row: SavedDocker, signal: AbortSignal): Promise<void> {
    const listed = isSavedDockerEngine(row)
      ? await this.listDockerContainers({ engine: true }, signal)
      : await this.listDockerContainers({ host: row.host, port: row.port, user: row.user, password: this.sshCredentials.get(id)?.password }, signal)
    if (listed.some(item => item.id === row.containerId)) return
    const named = listed.filter(item => item.name === row.containerName)
    if (named.length === 1) {
      row.containerId = named[0].id
      const st = this.state(id)
      st.spec.containerId = named[0].id
      st.spec.containerName = named[0].name
      st.spec.endpoint = this.dockerEndpoint(row)
      this.saveConnections()
      this.ctx.emit('remote-exec/terminal', { serviceId: id, text: '\r\n[remote-exec] 原容器已更换，已选择同名的唯一运行容器\r\n' })
      return
    }
    this.recovery.set(id, 'container')
    throw new Error(named.length ? '需要选择容器：原目标已变化，有多个同名容器' : '需要选择容器：原容器未运行')
  }

  async createDocker(target: (SshTarget & { engine?: false; containerId: string; containerName?: string }) | { engine: true; name?: string; containerId: string; containerName?: string }, signal?: AbortSignal, focus = false, passwordAuth?: boolean): Promise<ServiceSnapshot> {
    if (signal?.aborted) throw abortError()
    if (target.engine) {
      const container = resolveContainer(await this.listDockerContainers({ engine: true }, signal), target.containerId)
      const id = 'docker-' + randomUUID()
      const baseName = target.name?.trim() || container.name
      const sequenceKey = `engine\u0000${container.id}`
      const number = (this.nameSequence.get(sequenceKey) ?? 0) + 1
      this.nameSequence.set(sequenceKey, number)
      const name = number === 1 ? baseName : `${baseName} · ${number}`
      const endpoint = this.dockerEndpoint({ engine: true, containerId: container.id })
      this.ensureState({ id, name, baseName, endpoint, adapter: 'docker', engine: true, containerId: container.id, containerName: container.name })
      this.records.set(id, { id, name, baseName, type: 'docker', engine: true, containerId: container.id, containerName: container.name })
      this.saveConnections()
      this.ctx.emit('remote-exec/roster')
      if (focus) this.focus(id)
      try { await this.connect(id, signal) }
      catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error))
        throw Object.assign(failure, { serviceId: id })
      }
      return this.list().find(row => row.id === id)!
    }
    const auth = passwordAuth ?? target.password !== undefined
    const container = resolveContainer(await this.listDockerContainers(target, signal), target.containerId)
    const { host, port, user, key, options } = this.prepareSsh(target)
    const id = 'docker-' + randomUUID()
    const baseName = target.name?.trim() || container.name
    const sequenceKey = `${key}\u0000${container.id}`
    const number = (this.nameSequence.get(sequenceKey) ?? 0) + 1
    this.nameSequence.set(sequenceKey, number)
    const name = number === 1 ? baseName : `${baseName} · ${number}`
    const endpoint = this.dockerEndpoint({ host, port, user, containerId: container.id })
    this.ensureState({ id, name, baseName, endpoint, adapter: 'docker', host, port, user, containerId: container.id, containerName: container.name })
    if (!auth || target.password !== undefined) this.sshCredentials.set(id, options)
    this.records.set(id, { id, name, baseName, type: 'docker', host, port, user, passwordAuth: auth, containerId: container.id, containerName: container.name })
    this.saveConnections()
    this.ctx.emit('remote-exec/roster')
    if (focus) this.focus(id)
    try { await this.connect(id, signal) }
    catch (error) {
      const failure = this.sshTrust?.isChanged(key)
        ? new Error('HOST_KEY_CHANGED: SSH server fingerprint changed。不要另开终端')
        : error instanceof Error ? error : new Error(String(error))
      throw Object.assign(failure, { serviceId: id })
    }
    return this.list().find(row => row.id === id)!
  }

  async testSsh(target: SshTarget, signal?: AbortSignal, fingerprint?: string): Promise<void> {
    const { key, endpoint, options } = this.prepareSsh(target)
    if (fingerprint !== undefined) {
      if (!this.sshTrust) throw new Error('SSH host trust is unavailable')
      this.sshTrust.confirm(key, fingerprint)
    }
    const adapter = this.adapters.get('ssh')
    if (!adapter) throw new Error('SSH adapter is unavailable')
    let session: RemoteExecSession | undefined
    try { session = await adapter.connect(endpoint, signal, options) }
    catch (error) {
      if (this.sshTrust?.isChanged(key)) throw new Error('HOST_KEY_CHANGED: SSH server fingerprint changed。不要另开终端')
      throw error
    } finally { await session?.close() }
  }

  private nameSequence = new Map<string, number>()

  pendingSshFingerprint(id: string): string | undefined {
    const st = this.state(id)
    if (st.spec.adapter !== 'ssh' || !this.sshTrust) return undefined
    return this.sshTrust.pendingFingerprint(`${st.spec.host}\u0000${st.spec.port}\u0000${st.spec.user}`)
  }

  confirmSshHost(id: string, fingerprint: string): void {
    const st = this.state(id)
    if (st.spec.adapter !== 'ssh' || !this.sshTrust) throw new Error('SSH host trust is unavailable')
    this.sshTrust.confirm(`${st.spec.host}\u0000${st.spec.port}\u0000${st.spec.user}`, fingerprint)
  }

  async closeServices(ids: string[]): Promise<void> {
    const unique = [...new Set(ids.map(id => id.trim()).filter(Boolean))]
    if (!unique.length) throw new Error('请选择要关闭的终端')
    if (unique.length > 64) throw new Error('一次最多关闭 64 个终端')
    for (const id of unique) this.state(id)
    for (const id of unique) await this.closeService(id)
  }

  async closeService(id: string): Promise<void> {
    const st = this.state(id)
    st.lifetime.abort(abortError())
    st.control.close()
    try { await this.close(id) }
    finally {
      if (st.spec.adapter === 'ssh' || st.spec.adapter === 'docker') {
        this.sshCredentials.delete(id)
      }
    this.states.delete(id)
    this.records.delete(id); this.restorePending.delete(id); this.recovery.delete(id); this.saveConnections()
    this.commandRisks.delete(id)
    this.overlay?.drop(this, id)
    try { this.traces?.remove(id) } catch { /* keep closing even if the trace file is broken */ }
    this.ctx.emit('remote-exec/agent-trace', { serviceId: id, entries: [] })
      this.ctx.emit('remote-exec/roster')
    }
  }

  input(id: string, data: string): void {
    const st = this.states.get(id)
    if (!st?.session) return
    st.control.humanInput()
    st.history.input(data, st.cursor, 'human', st.job?.id)
    st.lastUsed = ++this.usageSequence
    st.session.input(data)
  }

  resize(id: string, cols: number, rows: number): void {
    this.states.get(id)?.session?.resize(cols, rows)
  }

  async close(id: string): Promise<void> {
    const st = this.states.get(id)
    if (!st) return
    st.generation++
    if (durableShell(st.spec.adapter)) st.queueGeneration++
    st.connectAbort?.abort(abortError())
    st.connectAbort = undefined
    const session = st.session
    st.session = undefined
    this.setStatus(id, 'offline')
    await session?.close()
  }

  async dispose(): Promise<void> {
    this.activations.clear(); this.restoring?.controller.abort(abortError())
    if (this.batch?.snapshot) this.batch.cancel(this.batch.snapshot.id)
    this.batch = undefined
    this.commandRisks.clear()
    for (const st of this.states.values()) { st.lifetime.abort(abortError()); st.control.close() }
    await Promise.all([...this.states.keys()].map(id => this.close(id).catch(() => undefined)))
    this.states.clear()
    this.viewers.clear()
    this.sshCredentials.clear()
  }

  private async invalidateSession(
    id: string,
    st: SessionState,
    session: RemoteExecSession,
    reason: string,
  ): Promise<void> {
    if (st.session !== session) return
    st.session = undefined
    if (durableShell(st.spec.adapter)) st.queueGeneration++
    this.setStatus(id, 'error', reason)
    await session.close().catch(() => undefined)
  }
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  if (max <= TRUNCATED_MARKER.length) return TRUNCATED_MARKER.slice(0, max)
  return `${text.slice(0, max - TRUNCATED_MARKER.length)}${TRUNCATED_MARKER}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function timedOutError(error: unknown, opts: { signal?: AbortSignal }, lease: Lease, controller: AbortController, timeoutMs: number): unknown {
  if (lease.signal.aborted) return new TakenOverError()
  if (error instanceof Error && error.name === 'InterruptedError') return error
  const timedOut = !opts.signal?.aborted && controller.signal.aborted
    || (error instanceof Error && /timed? ?out/i.test(error.message))
  return timedOut ? new Error(`timed out after ${timeoutMs}ms`) : error
}

function holdForUser(error: unknown, extra?: RegExp): unknown {
  if (!(error instanceof Error) || error.message.includes('不要另开终端')) return error
  const pattern = extra ? new RegExp(`需要输入密码|需要选择容器|HOST_KEY_CHANGED|HOST_KEY_UNTRUSTED|HOST_KEY_STORE_FAILED|${extra.source}`) : /需要输入密码|需要选择容器|HOST_KEY_CHANGED|HOST_KEY_UNTRUSTED|HOST_KEY_STORE_FAILED/
  if (!pattern.test(error.message)) return error
  const annotated = new Error(`${error.message}。不要另开终端`)
  if ('serviceId' in error && typeof error.serviceId === 'string') (annotated as { serviceId?: string }).serviceId = error.serviceId
  return annotated
}

function attachRunId(error: unknown, runId?: string): unknown {
  if (runId && error && typeof error === 'object') (error as { runId?: string }).runId = runId
  return error
}

function durableShell(adapter?: string): boolean {
  return adapter === 'ssh' || adapter === 'docker' || !!adapter
}

function normalizeSshHost(value: string): string {
  const host = value.trim().replace(/^\[|\]$/g, '').toLowerCase()
  if (!host || /[\x00-\x20\x7f/@?#]/.test(host) || host.includes('/')) throw new Error('Invalid SSH host')
  return host
}

function defaultSshKeys(): Array<{ path: string; value: Buffer }> {
  return ['id_ed25519', 'id_ecdsa', 'id_rsa']
    .map(name => join(homedir(), '.ssh', name))
    .filter(existsSync)
    .flatMap(path => {
      try { return [{ path, value: readFileSync(path) }] }
      catch { return [] }
    })
}
