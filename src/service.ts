import { ConnectionTreeStore } from './workspace/connection-tree-store.ts'
import type { TreeNode } from './workspace/connection-tree.ts'
import type { ViewStateStore } from './workspace/view-state.ts'
import { ActiveTargets } from './workspace/active-target.ts'
import { ConnectionCoordinator } from './foundation/connection-coordinator.ts'
import { closeSessionWithForce } from './foundation/force-close.ts'
import { SessionRegistry, executionLaneFor, type InteractiveRun, type SessionSpec, type SessionState } from './foundation/session-registry.ts'
import { ReceiptJournal, type ReceiptEntry } from './foundation/receipt-journal.ts'
import { ExecEngine, type ExecResult } from './exec-engine.ts'
import { ProviderRegistry, type ConnectionProvider } from './foundation/provider-registry.ts'
import { createSourceDefinitions, createOverlaySource } from './foundation/source-definitions.ts'
import { TunnelService } from './foundation/tunnel-service.ts'
import { OperationStore, type OperationDraft, type OperationPreparation, type OperationRecord, type OperationOutcome } from './foundation/operation-store.ts'
import { OperationFlows, requireManagementSuccess as requireManagementSuccessOf } from './foundation/creation-flow.ts'
import { FileFacade } from './files/facade.ts'
import type { FileHandle, FileRequest, FileTarget, FileTask } from './files/contracts.ts'
import { ConnectionAdmin } from './connections/admin.ts'
import { dockerEndpoint as dockerEndpointOf, listDockerContainers as listDockerContainersOf, listDockerFor as listDockerForOf, pingDockerEngine as pingDockerEngineOf, type DockerTargetsPort } from './docker-targets.ts'
import { SshTrustFlow } from './ssh-trust-flow.ts'
import { prepareSsh as prepareSshOf, testSsh as testSshOf, type SshConnectPort } from './ssh-connect.ts'
import { createDocker as createDockerOf, createSsh as createSshOf, type CreationPort } from './connections/creation.ts'
import { redactSecrets, secretValues, targetFrom as targetFromRow } from './connections/row-target.ts'
import { rememberSshPassword as rememberSshPasswordOf, supplyConnection as supplyConnectionOf, supplyContainer as supplyContainerOf, supplySshCredentials as supplySshCredentialsOf, type CredentialsPort } from './connections/credentials.ts'
import { folderConnectionIds as folderConnectionIdsOf, treeEntries as treeEntriesOf, treeRequest as treeRequestOf, type TreeOpsPort } from './connections/tree-ops.ts'
import { ConnectionLifecycle } from './connections/lifecycle.ts'
import { assertSshAccount, errorMessage, normalizeSshHost, sshEndpoint, trustKey } from './connections/validation.ts'

/**
 * RemoteExecService — the "shared instance" core. One service id owns ONE
 * adapter session; the agent's tools and the human's console both operate the
 * SAME session through this service, and both are visible to each other via the
 * emitted events. DSH's built-in `dsh-terminal` deliberately does not share
 * sessions across owners, so this registry is ours.
 */
import { TerminalBatch, type BatchSnapshot } from './terminal-batch.ts'
import { ConnectionStore, isSavedDocker, isSavedDockerEngine, isSavedDockerSsh, isSavedSsh, type SavedConnection, type SavedDocker, type SavedDockerSsh, type SavedOverlay, type SavedSsh, type SavedSshJump } from './connection-store.ts'
import { AgentTraceStore, type AgentTraceEntry } from './agent-trace-store.ts'
import type { SshProfiles } from './ssh-profiles.ts'
import type { CompiledCommandPolicyConfig } from './command-policy.ts'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { abortError, DEFAULT_MAX_OUTPUT_CHARS, type RemoteExecAdapter, type RemoteExecConnectOptions, type RemoteExecSession, type RemoteExecRuntime } from './adapter.ts'
import { TakenOverError, waitWithSignal, type Lease, type ControlSnapshot } from './terminal-control.ts'
import type { Config } from './index.ts'
import { SshHostTrust } from './ssh-host-trust.ts'
import { DockerAdapter, resolveContainer } from './docker-adapter.ts'
import { applySshConfig, type SshJumpInput } from './ssh-config.ts'
import { readPrivateKey } from './ssh-transport.ts'
import { shellCommandProblem } from './pty-marker.ts'
import type { HostOverlay, OverlayProgress } from './overlay-api.ts'
import type {
  CommandRiskNotice, ConnectionCreation, EditableConnection, ExecOptions, ExecutionLane, RecoveryKind, RemoteExecStatusEvent,
  RemoteExecTerminalEvent, ServiceSnapshot, ServiceStatus, SshForward, SshTarget, SshTrustChallenge, TreeResult,
} from './contracts.ts'

/**
 * 数据契约的真实归属是 `./contracts.ts`；这里只做面向既有调用方的再导出，
 * 避免一次性改动全部 importer。新增共享形状请直接加进 contracts。
 */
export type {
  CommandRiskNotice, ConnectionCreation, EditableConnection, ExecOptions, RecoveryKind, RemoteExecStatusEvent,
  RemoteExecTerminalEvent, ServiceSnapshot, ServiceStatus, SshForward, SshTarget, SshTrustChallenge,
  TerminalLogPhase, TerminalLogState, TreeResult,
} from './contracts.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'remote-exec/batch'(payload: { snapshot?: BatchSnapshot; history: BatchSnapshot[] }): void
    'remote-exec/command-risk'(payload: { serviceId: string; notice: CommandRiskNotice }): void
    'remote-exec/run-started'(payload: { serviceId: string; source: 'agent' | 'user' }): void
    'remote-exec/terminal'(payload: RemoteExecTerminalEvent): void
    'remote-exec/roster'(): void
    'remote-exec/control'(payload: { serviceId: string; control: ControlSnapshot }): void
    'remote-exec/status'(payload: RemoteExecStatusEvent): void
    'remote-exec/agent-trace'(payload: { serviceId: string; entries: AgentTraceEntry[] }): void
    'remote-exec/operation'(payload: { record: OperationRecord }): void
    'remote-exec/files'(payload: { task: FileTask }): void
  }
}

/** 单次命令输出上限：直接进模型上下文，所以默认按「一次 1k token 以内」取值。权威数字在 adapter.ts。 */
const OUTPUT_CAP = DEFAULT_MAX_OUTPUT_CHARS
/** 交互式终端单次 read 的窗口：给人看的多轮输出，不跟命令输出抢占同一份预算。 */
const TERMINAL_READ_CHARS = 40_000
/** Default chars replayed to a freshly attached terminal. */
const TERMINAL_SNAPSHOT_CHARS = 16_000

export class RemoteExecService {
  private readonly treeStore?: ConnectionTreeStore
  /** 树操作需要的记录、分组与通知能力。 */
  private treePort(): TreeOpsPort {
    return {
      treeStore: this.treeStore,
      admin: { rename: params => this.admin.rename(params), update: params => this.admin.update(params), clone: params => this.admin.clone(params) },
      records: this.sessions.records,
      creating: this.sessions.creating,
      editable: () => this.sessions.editable(),
      removeConnections: (ids, options) => this.removeConnections(ids, options),
      saveConnections: strict => this.saveConnections(strict),
      warn: message => { this.persistenceWarning = message },
      emitRoster: () => this.ctx.emit('remote-exec/roster'),
    }
  }

  treeSnapshot() { return this.treeStore?.snapshot() }
  treeRequest(action: string, params: Record<string, unknown>): TreeResult | Promise<TreeResult> {
    return treeRequestOf(this.treePort(), action, params)
  }
  private folderConnectionIds(folderId: string): string[] | undefined {
    return folderConnectionIdsOf(this.treePort(), folderId)
  }
  /**
   * 连接显示名以连接记录为准：树行与终端标签同源。baseName 决定重连/克隆名称，必须一起改。
   * 采用「后写覆盖」：不校验 expectedRevision，也不推进树 revision。
   * 改名只影响连接记录与 roster 名称，不改变树的节点或顺序；若按 revision 拒绝，
   * 两个窗口先后改名会互相打回，用户刚输入的名称反而丢失。
   */
  private renameConnection(params: Record<string, unknown>): void { this.admin.rename(params) }
  /**
   * 克隆一条已保存的连接：复制记录、生成新 id、名称追加「· 副本」，
   * 再插回原连接所在分组的相邻位置。克隆只创建离线记录，不建立会话。
   */
  private cloneConnection(params: Record<string, unknown>): void { this.admin.clone(params) }
  /**
   * 更新已保存连接的配置（名称、目标、认证方式）。
   * 目标变化且连接处于 online/connecting 时，保存后异步按新目标重连；
   * offline/error 仍保持“下次连接生效”的语义，改名不触发重连。
   */
  private updateConnection(params: Record<string, unknown>): void { this.admin.update(params) }


  /**
   * 在线目标变更后的自动重连：只重建会话，不重建 service，也不丢弃保存记录。
   * 同一 id 单飞；每次目标保存推进 epoch。连接前捕获 epoch，连接完成或失败后
   * 再比较它丢弃被后续保存覆盖的本轮流程；关闭前后的失效则用 state 身份判断。
   */
  private restartConnection(id: string): void {
    const running = this.restarts.get(id)
    if (running) { running.epoch++; return }
    const run = { epoch: 1 }
    this.restarts.set(id, run)
    void this.runRestart(id, run).catch(error => {
      // 预期内的关闭/连接失败已在 runRestart 内收口；这里只兜底意外的编排异常。
      this.persistenceWarning = `连接配置已保存，但自动重连流程异常终止：${errorMessage(error)}`
    }).finally(() => {
      if (this.restarts.get(id) === run) this.restarts.delete(id)
    })
  }

  private async runRestart(id: string, run: { epoch: number }): Promise<void> {
    let retry = false
    let expected: SessionState | undefined
    while (true) {
      const st = this.sessions.states.get(id)
      if (!st || this.closing || this.disposed) return
      // 关闭/删除会替换或移除运行态；此后绝不再建会话，避免复活已关闭的连接。
      if (expected && st !== expected) return
      if (!this.sessions.records.has(id)) return await this.releaseRemovedRestart(id, st)
      if (!retry) {
        if (st.status !== 'online' && st.status !== 'connecting') return
        try { await this.close(id) }
        catch (error) {
          this.persistenceWarning = `连接配置已保存，但旧会话关闭失败：${errorMessage(error)}`
          return
        }
        if (this.closing || this.disposed || this.sessions.states.get(id) !== st) return
        if (!this.sessions.records.has(id)) return await this.releaseRemovedRestart(id, st)
        expected = st
      } else if (st.status !== 'error') {
        // 只重试 connect 失败留下的 error；其他状态说明用户已介入。
        return
      }
      retry = false
      // close 前的新保存已经写进 pendingSpec；connect 就是最新目标，不能视为过期。
      const connectEpoch = run.epoch
      try { await this.connect(id) }
      catch {
        if (this.sessions.states.get(id) !== st) return
        if (!this.sessions.records.has(id)) return await this.releaseRemovedRestart(id, st)
        // 失败已写进协调器状态；若期间又保存了新目标，再按最后目标重试一次。
        if (run.epoch === connectEpoch) return
        retry = true
        continue
      }
      if (this.sessions.states.get(id) !== st) return
      // 连接完成后再查一次：删除竞态不能把已删除的连接复活成在线终端。
      if (!this.sessions.records.has(id)) return await this.releaseRemovedRestart(id, st)
      // connect 期间才到达的保存没有进入本轮连接，必须再重建一次。
      if (run.epoch === connectEpoch) return
    }
  }

  /** 删除竞态下清理已经连上的运行态，避免留下记录已删除却仍在线的终端。 */
  private async releaseRemovedRestart(id: string, st: SessionState): Promise<void> {
    try { await this.releaseService(id, st) }
    catch (error) { this.persistenceWarning = `连接已删除，但运行态清理失败：${errorMessage(error)}` }
    this.ctx.emit('remote-exec/roster')
  }

  private readonly creating = new Set<string>()
  beginCreation(id: string): void { this.sessions.creating.add(id) }
  commitCreation(id: string): void { this.sessions.creating.delete(id); this.saveConnections(); this.ctx.emit('remote-exec/roster') }
  async discardCreation(id: string): Promise<void> { try { await this.closeService(id, { discard: true }) } finally { this.sessions.creating.delete(id) } }
  private readonly managementRuns = new Map<string, Promise<OperationRecord>>()
  private readonly creationRuns = new Map<string, Promise<ServiceSnapshot>>()
  private readonly views?: ViewStateStore
  viewSnapshot() { return this.views?.snapshot([...this.sessions.records.keys()]) ?? { views: {} } }
  saveListPreferences(key: string, value: unknown) {
    try { this.views?.updateList(key, value) }
    catch (error) { this.persistenceWarning = `本次视图状态未保存：${errorMessage(error)}`; throw error }
  }
  saveView(key: string, layout: unknown): void {
    try { this.views?.update(key, layout, [...this.sessions.records.keys()]) }
    catch (error) { this.persistenceWarning = `本次视图状态未保存：${errorMessage(error)}`; throw error }
  }
  private readonly store?: ConnectionStore
  private readonly traces?: AgentTraceStore
  private readonly sshProfiles?: SshProfiles
  persistenceWarning?: string
  private readonly ctx: Context
  private readonly providers = new ProviderRegistry()
  private readonly coordinator: ConnectionCoordinator
  private readonly sessions: SessionRegistry
  /** 连接记录的管理面；records 的增删改只经它自己的 port 发生。 */
  private admin!: ConnectionAdmin
  /** 终止流程（关闭 / 删除 / 运行态释放）。 */
  private lifecycle!: ConnectionLifecycle
  /**
   * 只读观测入口（运维脚本与私有覆盖层测试按 id 查运行态）。
   * 权威归属在 SessionRegistry；这里不复制、不写入，改动只能走 registry 的方法。
   */
  get states(): ReadonlyMap<string, SessionState> { return this.sessions.states }
  /** 回执投影（command history + AI 轨迹）；权威仍是 OperationStore。 */
  private readonly receipts: ReceiptJournal
  /** 共享 PTY 上的执行语义：串行链、回执去重、接管/超时。 */
  private readonly engine: ExecEngine
  private readonly sshCredentials = new Map<string, RemoteExecConnectOptions>()
  /** SSH 指纹的 pending / challenge 流程；两表已下沉，编排层不再持有。 */
  private trust!: SshTrustFlow
  private batch?: TerminalBatch
  private readonly sshTrust?: SshHostTrust
  private readonly commandRisks = new Map<string, CommandRiskNotice>()
  /** 每个连接最多一条自动重连流程；epoch 用于丢弃被后续保存覆盖的流程。 */
  private readonly restarts = new Map<string, { epoch: number }>()
  private readonly overlay?: HostOverlay
  private readonly execConfig: Pick<Required<Config>, 'execTimeoutMs' | 'maxOutputChars'>
  private readonly operations: OperationStore
  private fileFacadeInstance?: FileFacade
  private readonly fileHandles = new WeakMap<RemoteExecSession, Promise<FileHandle>>()
  private operationLoading?: Promise<void>
  private operationReady = false
  private disposed = false
  private closing = false
  private readonly actorOrigins = new Map<string, string>()
  private readonly actorKeys = new WeakMap<object, string>()

  constructor(
    ctx: Context,
    opts?: { viewState?: ViewStateStore; store?: ConnectionStore; traces?: AgentTraceStore; operations?: OperationStore; sshProfiles?: SshProfiles; adapters?: RemoteExecAdapter[]; providers?: ConnectionProvider[]; execTimeoutMs?: number; maxOutputChars?: number; sshTrust?: SshHostTrust; overlay?: HostOverlay },
  ) {
    const self = this
    this.ctx = ctx
    // 运行态与记录的唯一归属在 SessionRegistry；这里只注入「怎么广播」和「怎么计数」，不持有 map。
    this.sessions = new SessionRegistry({
      usage: () => ++this.usageSequence,
      emitControl: (serviceId, control) => this.ctx.emit('remote-exec/control', { serviceId, control }),
      emitRoster: () => this.ctx.emit('remote-exec/roster'),
    })
    this.operations = opts?.operations ?? new OperationStore(`ephemeral-${randomUUID()}`, { persistent: false })
    this.receipts = new ReceiptJournal({
      stateOf: id => this.sessions.states.get(id),
      traces: () => this.traces,
      emitOperation: record => this.ctx.emit('remote-exec/operation', { record }),
      emitAgentTrace: (serviceId, entries) => this.ctx.emit('remote-exec/agent-trace', { serviceId, entries }),
    })
    this.receipts.subscribe(this.operations)
    // 引擎只拿「怎么查、怎么连、怎么记账」这些能力；会话、回执与持久化仍由本类持有。
    this.engine = new ExecEngine({
      peek: id => this.sessions.states.get(id),
      state: id => this.sessions.state(id),
      config: () => this.execConfig,
      prepareExecution: (id, command, options) => this.prepareExecution(id, command, options),
      operations: () => this.operations,
      connect: (id, signal) => this.connect(id, signal),
      ensureTerminal: id => this.ensureTerminal(id),
      focus: id => this.focus(id),
      touch: state => { state.lastUsed = ++this.usageSequence },
      syncTrace: (id, entry) => this.receipts.record(id, entry),
      targetRevision: state => this.executionTargetRevision(state),
      invalidate: (id, state, session, reason) => this.invalidateSession(id, state, session, reason),
      rejectOperation: (runId, reason, outcome) => this.rejectOperation(runId, reason, outcome),
      releaseQuietly: (id, lease) => this.releaseQuietly(id, lease),
      operationOf: runId => this.peekOperation(runId),
      closing: () => this.closing,
    })
    this.coordinator = new ConnectionCoordinator((state, status, error) => {
      const message = error ? redactSecrets(error, secretValues(this.sshCredentials.get(state.spec.id))) : undefined
      state.error = message
      this.ctx.emit('remote-exec/status', { serviceId: state.spec.id, status, error: message })
    })
    this.execConfig = {
      execTimeoutMs: opts?.execTimeoutMs ?? 120_000,
      maxOutputChars: opts?.maxOutputChars ?? OUTPUT_CAP,
    }
    this.sshTrust = opts?.sshTrust
    this.trust = new SshTrustFlow({ states: this.sessions.states, state: id => this.sessions.state(id), trust: this.sshTrust })
    this.lifecycle = new ConnectionLifecycle({
      states: this.sessions.states,
      records: this.sessions.records,
      state: id => this.sessions.state(id),
      ensureState: spec => this.sessions.ensureState(spec),
      hydrate: row => this.providers.source(row.type)?.hydrate(row),
      closeSession: id => this.close(id),
      forgetCredentials: id => { this.sshCredentials.delete(id) },
      dropAdapter: id => { const adapter = this.sessions.states.get(id)?.spec.adapter; if (adapter) this.providers.source(adapter)?.drop(id) },
      forgetTrust: id => this.trust.forget(id),
      forgetRisk: id => { this.commandRisks.delete(id) },
      removeHistory: id => this.receipts.remove(id),
      emitEmptyTrace: id => this.ctx.emit('remote-exec/agent-trace', { serviceId: id, entries: [] }),
      markManualConnect: id => this.sessions.manualConnect.add(id),
      forgetRestore: id => { this.sessions.manualConnect.delete(id); this.sessions.restorePending.delete(id); this.sessions.recovery.delete(id) },
      pruneViews: () => this.views?.prune([...this.sessions.records.keys()]),
      save: strict => this.saveConnections(strict),
      warn: message => { this.persistenceWarning = message },
      emitRoster: () => this.ctx.emit('remote-exec/roster'),
    })
    this.overlay = opts?.overlay
    this.views = opts?.viewState
    // 测试里的假 store 可能没有 path；缺路径时禁用树持久化，避免把 undefined.tree.json 写进工作目录。
    const storePath: string | undefined = opts?.store ? opts.store.path : undefined
    this.treeStore = typeof storePath === 'string' ? new ConnectionTreeStore((/connections\.json$/.test(storePath) ? storePath.replace(/connections\.json$/, 'connection-tree.json') : `${storePath}.tree.json`)) : undefined
    // 批量执行历史与工作区状态同目录；测试里的假 store 没有 connections.json 路径时不落盘。
    this.batchHistoryFile = typeof storePath === 'string' && /connections\.json$/.test(storePath) ? storePath.replace(/connections\.json$/, 'batch-history.json') : undefined
    this.store = opts?.store
    this.traces = opts?.traces
    this.sshProfiles = opts?.sshProfiles
    this.admin = new ConnectionAdmin({
      records: this.sessions.records,
      states: this.sessions.states,
      creating: this.sessions.creating,
      names: this.nameSequence,
      hydrate: row => this.providers.source(row.type)?.hydrate(row),
      encode: row => { const codec = this.providers.source(row.type)?.persistence; return codec ? codec.encode(row) : row },
      ensureState: spec => this.sessions.ensureState(spec),
      save: strict => this.saveConnections(strict),
      warn: message => { this.persistenceWarning = message },
      restart: id => this.restartConnection(id),
      forgetSecrets: id => { this.sshCredentials.delete(id) },
      supplySecrets: (row, values) => this.supplySshCredentials(row, values),
      // 树只在缺路径的测试夹具里不存在；admin 的 placeAfter 会按 undefined 跳过。
      get tree() { return self.treeStore ? { snapshot: () => self.treeStore!.snapshot(), mutate: (action: string, params: Record<string, unknown>) => self.treeStore!.mutate(action, params) } : undefined },
    })
    for (const source of createSourceDefinitions({
      prepareSshIdentity: row => {
        const host = normalizeSshHost(row.host)
        assertSshAccount(row.port, row.user)
        return { endpoint: sshEndpoint(host, row.port, row.user), key: trustKey(host, row.port, row.user) }
      },
      ensureSshCredentials: async (row, signal) => { if (!this.sshCredentials.has(row.id)) await this.loadSshCredentials(row.id, row, signal) },
      targetFrom: row => this.targetFrom(row, this.sshCredentials.get(row.id)),
      dockerEndpoint: row => this.dockerEndpoint(row),
      revalidateDocker: (row, signal) => this.revalidateDocker(row.id, row, signal),
      createSsh: (...args) => this.createSsh(...args),
      createDocker: (...args) => this.createDocker(...args),
      supplySshCredentials: (row, values) => this.supplySshCredentials(row, values),
      supplyContainer: (row, values) => this.supplyContainer(row, values),
    })) this.providers.registerSource(source)
    if (this.overlay) this.providers.registerSource(createOverlaySource(this.overlay, this))
    for (const adapter of opts?.adapters ?? []) this.registerAdapter(adapter)
    for (const provider of opts?.providers ?? []) this.registerProvider(provider)
    for (const source of this.providers.sourceList()) if (source.persistence) this.store?.registerCodec(source.kind, source.persistence)
    let rows: SavedConnection[] = []
    try { rows = this.store?.load() ?? [] } catch (error) { this.persistenceWarning = errorMessage(error) }
    // 单条记录坏掉不能把后面的连接一起挡掉；保留第一条原因并累计条数。
    let skipped = 0
    let firstError = ''
    for (const row of rows) {
      try {
        const hydrated = this.providers.source(row.type)?.hydrate(row)
        if (!hydrated) throw new Error('连接类型暂不可用')
        this.sessions.records.set(row.id, row)
        this.sessions.ensureState(hydrated.spec)
        const sequence = Number(row.name.match(/ · (\d+)$/)?.[1] || 1)
        this.nameSequence.set(hydrated.nameKey, Math.max(sequence, this.nameSequence.get(hydrated.nameKey) || 0))
        this.sessions.restorePending.add(row.id); this.sessions.recovery.set(row.id,'pending')
        this.sessions.manualConnect.add(row.id)
      } catch (error) {
        this.sessions.records.delete(row.id)
        skipped++
        if (!firstError) firstError = errorMessage(error)
      }
    }
    if (skipped) this.persistenceWarning = `有 ${skipped} 条连接记录未能加载：${firstError}`
    if (!this.persistenceWarning) try {
      const skipped = this.treeStore?.reconcile(this.treeEntries([...this.sessions.records.values()])) ?? 0
      if (skipped) this.persistenceWarning = `有 ${skipped} 条连接未能自动归类（分组层级已满），已放在根目录`
    } catch (error) { this.persistenceWarning = errorMessage(error) }
    try { this.traces?.load() }
    catch (error) { this.persistenceWarning = this.persistenceWarning || errorMessage(error) }
  }

  private treeEntries(rows: SavedConnection[]): Array<{ id: string; placement?: SavedOverlay['placement'] }> {
    return treeEntriesOf(rows)
  }

  private saveConnections(strict = false): void {
    let saved = false
    try {
      const rows = [...this.sessions.records.values()].filter(row => !this.sessions.creating.has(row.id))
      this.store?.save(rows)
      saved = true
      this.persistenceWarning = undefined
      const skipped = this.treeStore?.reconcile(this.treeEntries(rows)) ?? 0
      if (skipped) this.persistenceWarning = `有 ${skipped} 条连接未能自动归类（分组层级已满），已放在根目录`
    }
    catch (error) {
      this.persistenceWarning = saved ? `连接已保存，但分组同步失败：${errorMessage(error)}` : `本次连接信息未保存：${errorMessage(error)}`
      if (strict) throw error
    }
  }

  /**
   * 连接/断开生命周期钩子：ws 在 `activate-conversation` 与 close 时调用
   * （visualization.ts 与多个测试依赖该签名）。恢复语义已改由显式 resume/clone
   * 与视口激活驱动，因此这里保持 no-op —— 这是保留的接口，不是死代码。
   */
  activate(_viewer: object, _active: boolean): void {}

  /** Called only by explicit resume/clone or the current conversation's activation. */
  private async prepareRecovery(id: string, signal: AbortSignal): Promise<void> {
    const row = this.sessions.records.get(id)
    if (!row) return
    if (!await this.providers.source(row.type)?.recover(row, signal)) return
    this.sessions.markRecovery(id)
  }

  async rememberSshPassword(id: string): Promise<{passwordSaved: boolean; warning?: string}> {
    return rememberSshPasswordOf(this.credentialsPort(), id)
  }

  supplyConnection(id: string, values: {password?: string; jumpCredential?: string; target?: unknown; containerId?: string; containerName?: string}): void {
    supplyConnectionOf(this.credentialsPort(), id, values)
  }

  private supplySshCredentials(row: SavedSsh | SavedDockerSsh, values: Record<string, unknown>): boolean {
    return supplySshCredentialsOf(this.credentialsPort(), row, values)
  }

  private supplyContainer(row: SavedDocker, values: Record<string, unknown>): boolean {
    return supplyContainerOf(this.credentialsPort(), row, values)
  }

  getBatch(policy: CompiledCommandPolicyConfig): TerminalBatch {
    return this.batch ??= new TerminalBatch(this, policy, (snapshot, history) => this.ctx.emit('remote-exec/batch', { snapshot, history }), { historyFile: this.batchHistoryFile })
  }
  async ensureBatch(policy: CompiledCommandPolicyConfig): Promise<TerminalBatch> { const batch = this.getBatch(policy); await batch.load(); return batch }
  get batchSnapshot(): BatchSnapshot | undefined { return this.batch?.snapshot }
  get batchHistory(): BatchSnapshot[] { return this.batch?.history ?? [] }
  private batchHistoryFile?: string
  executionGeneration(id: string): number { return this.sessions.state(id).queueGeneration }

  registerAdapter(adapter: RemoteExecAdapter): void {
    this.providers.adapter(adapter, async target => {
      const st = this.sessions.state(target.serviceId)
      const row = this.sessions.records.get(target.serviceId)
      if (st.spec.adapter === 'ssh' || this.sessions.recovery.has(target.serviceId) || st.shellGeneration > 0 || (row && (isSavedSsh(row) || isSavedDockerSsh(row)))) await this.prepareRecovery(target.serviceId, target.signal)
      return await this.overlay?.beforeConnect(this, target.serviceId, target.signal) ?? this.sshCredentials.get(target.serviceId)
    })
  }

  registerProvider(provider: ConnectionProvider): void {
    if (provider.source?.persistence) this.store?.registerCodec(provider.kind, provider.source.persistence)
    this.providers.register({ ...provider, prepare: async target => {
      await this.prepareRecovery(target.serviceId, target.signal)
      return await provider.prepare?.(target)
    } })
  }
  providerCapabilities() { return this.providers.list() }

  /**
   * 连接名册（浏览器与工具共用的唯一来源）。
   * 创建尚未提交的连接不在这里：名册与连接树在同一帧里下发，而 `saveConnections`
   * 会跳过 `creating` 里的记录，此时树里还没有这条连接；一旦让它进名册，客户端会按
   * 「不在树里的连接」兜在根目录渲染，等提交后再跳进目标文件夹——先闪根目录再挪走的
   * 中间态就是这样来的。提交（commitCreation）之后它才同时出现在名册与树里。
   */
  list(): ServiceSnapshot[] {
    const creating = this.sessions.creating
    const out: ServiceSnapshot[] = []
    for (const [id, st] of this.sessions.states) {
      if (creating.has(id)) continue
      const row = this.sessions.records.get(id)
      const forwards = st.tunnels?.snapshot()
      const sourceFields = st.spec.adapter ? this.providers.source(st.spec.adapter)?.snapshot(row, st.spec) : undefined
      out.push({ ...sourceFields, id, recovery: this.sessions.recovery.get(id), commandRisk: this.commandRisks.get(id), name: st.spec.name, lastUsed: st.lastUsed, active: id === this.activeService(), status: st.status, error: st.error, control: st.control.snapshot(), shellGeneration: st.shellGeneration, trustChallenge: this.sshTrustChallenge(id), ...(st.log ? { log: st.log } : {}), ...(forwards ? { forwards } : {}) })
    }
    return out
  }

  private viewers = new ActiveTargets()
  private usageSequence = 0
  setActiveViewer(viewer: object, id?: string): void {
    this.viewers.set(viewer, id && this.sessions.states.has(id) ? { source: 'terminal', id } : undefined)
    if (id && this.sessions.states.has(id)) this.sessions.state(id).lastUsed = ++this.usageSequence
  }
  activeService(): string | undefined {
    const target = this.viewers.current(id => this.sessions.states.has(id))
    return target?.source === 'terminal' ? target.id : undefined
  }

  statusOf(id: string): ServiceStatus { return this.sessions.statusOf(id) }

  /** 首次连接必须由用户显式发起：恢复或手动关闭后尚未成功连接的保存连接在此。 */
  requiresManualConnect(id: string): boolean { return this.sessions.requiresManualConnect(id) }

  ensureState(spec: SessionSpec): SessionState { return this.sessions.ensureState(spec) }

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
    try { st.history.output(chunk.text, st.cursor + chunk.text.length) } catch (error) { console.warn(`[remote-exec] 终端回显记录失败: ${error instanceof Error ? error.message : String(error)}`) }
    this.appendTerminal(id, st, chunk.text)
  }

  /** 唯一的 transcript 追加点：cursor、回放缓冲与广播必须一起推进，不能再长出第二个写入位置。 */
  private appendTerminal(id: string, st: SessionState, text: string): void {
    st.cursor += text.length
    st.terminal.append(text)
    try { this.ctx.emit('remote-exec/terminal', { serviceId: id, text, generation: st.shellGeneration, cursor: st.cursor }) }
    catch (error) { console.warn(`[remote-exec] 终端输出广播失败: ${error instanceof Error ? error.message : String(error)}`) }
  }

  /** Tail of the terminal transcript, for a freshly attached viewer. */
  terminalTailOf(id: string, maxChars = TERMINAL_SNAPSHOT_CHARS): string {
    return this.sessions.states.get(id)?.terminal.tail(maxChars) ?? ''
  }
  terminalSnapshotOf(id: string, maxChars = TERMINAL_SNAPSHOT_CHARS): { generation: number; cursor: number; transcript: string } {
    const st = this.sessions.state(id)
    return { generation: st.shellGeneration, cursor: st.cursor, transcript: this.terminalTailOf(id, maxChars) }
  }

  private installPendingSpec(st: SessionState): void {
    if (!st.pendingSpec) return
    st.spec = st.pendingSpec
    st.pendingSpec = undefined
  }

  /** Open a session unless already online. */
  async connect(id: string, signal?: AbortSignal, terminal = true): Promise<void> {
    const st = this.sessions.states.get(id)
    if (!st) throw new Error(`unknown service: ${id}`)
    if (st.lifetime.signal.aborted) throw abortError()
    const provider = this.providers.get(st.spec.adapter ?? '')
    if (!provider) throw new Error(`no adapter for service ${id} (adapter=${st.spec.adapter ?? ''})`)
    try {
      await this.coordinator.connect(st, {
        open: async connectionSignal => {
          this.installPendingSpec(st)
          const openingSpec = { ...st.spec }
          st.activeConnection = this.sessions.records.has(id) ? { ...this.sessions.records.get(id)! } : undefined
          this.trust.forget(id)
          let combined = connectionSignal
          if (this.overlay?.connectTimeoutMs && openingSpec.adapter === this.overlay.kind) combined = AbortSignal.any([combined, AbortSignal.timeout(this.overlay.connectTimeoutMs)])
          const credentials = await provider.prepare?.({ serviceId: id, endpoint: openingSpec.endpoint, signal: combined })
          combined.throwIfAborted()
          return provider.openRuntime ? provider.openRuntime(openingSpec.endpoint, combined, credentials) : provider.connect(openingSpec.endpoint, combined, credentials)
        },
        output: (session, chunk) => this.onSessionOutput(id, st, session, chunk),
        ready: async (_session, replaced) => {
          if (!(_session as Partial<RemoteExecRuntime>).ensureTerminal || (_session as RemoteExecRuntime).terminalReady) st.terminalAttached = _session
          if (st.terminalAttached === _session && (replaced || this.sessions.restorePending.has(id))) {
            const text = '[remote-exec] 已恢复连接并建立新 Shell，原工作目录和运行状态不再保留\r\n'
            this.emitTerminal(id, text)
          }
          await this.rebindForwards(id)
          if (st.terminalAttached === _session) this.sessions.restorePending.delete(id)
        },
        lost: () => { this.installPendingSpec(st); st.activeConnection = undefined; return this.releaseForwardSockets(st) },
      }, signal)
      // 首次会话已成功建立：后续视口激活恢复原有自动重连行为。
      this.sessions.manualConnect.delete(id)
      if (terminal) await waitWithSignal(this.ensureTerminal(id), signal ?? st.lifetime.signal)
    } catch (error) {
      if (!st.session) { this.installPendingSpec(st); st.activeConnection = undefined }
      this.ctx.emit('remote-exec/roster')
      throw holdForUser(error, this.overlay?.holdPattern)
    }
  }

  private async ensureTerminal(id: string): Promise<void> {
    const st = this.sessions.state(id)
    const session = st.session
    if (!session) throw new Error('CONNECTION_LOST: 连接已断开')
    const runtime = session as Partial<RemoteExecRuntime>
    await runtime.ensureTerminal?.()
    if (st.session !== session) throw new Error('TARGET_CHANGED: 连接已变化')
    if (st.terminalAttached !== session) {
      st.terminalAttached = session
      st.shellGeneration++
      // 换 shell 后旧 job 的 startCursor 已不属于当前会话，收口的任务不能继续冒充当前状态。
      this.engine.clearFinishedJob(st)
      if (st.shellGeneration > 1 || this.sessions.restorePending.has(id)) this.emitTerminal(id, '[remote-exec] 已建立新 Shell，原工作目录和运行状态不再保留\r\n')
      this.sessions.restorePending.delete(id)
      this.emitRoster()
    }
  }

  /** 文件通道需要的九项宿主能力；通道对象自身缓存 FileService。 */
  private fileFacade(): FileFacade {
    return this.fileFacadeInstance ??= new FileFacade({
      state: id => this.sessions.state(id),
      capabilities: adapter => this.providers.get(adapter ?? '')?.capabilities,
      connect: (id, signal, terminal) => this.connect(id, signal, terminal),
      executionTargetRevision: st => this.executionTargetRevision(st),
      closing: () => this.closing,
      ensureOperations: () => this.ensureOperations(),
      operations: this.operations,
      emitFiles: task => this.ctx.emit('remote-exec/files', { task }),
      handles: this.fileHandles,
    })
  }

  /** AI 文件工具入口：不复用浏览器 host:user 通道，授权与审批由工具层完成。 */
  async fileTarget(serviceId: string): Promise<FileTarget> { return this.fileFacade().target(serviceId) }

  async fileRequest(serviceId: string, request: FileRequest, requestKey: string): Promise<unknown> { return this.fileFacade().request(serviceId, request, requestKey) }

  async fileTransferInfo(ticket: string) { return this.fileFacade().ticketMetadata(ticket) }
  async uploadFile(ticket: string, chunks: AsyncIterable<Uint8Array>, serviceId: string): Promise<void> { await this.fileFacade().upload(ticket, chunks, serviceId) }
  async *downloadFile(ticket: string, serviceId: string): AsyncIterable<Uint8Array> { yield* this.fileFacade().download(ticket, serviceId) }
  async finishFileDownload(ticket: string, serviceId: string, success: boolean, error?: string, skipped = false): Promise<void> { await this.fileFacade().finishDownload(ticket, serviceId, success, error, skipped) }
  async skipFileDownload(ticket: string, serviceId: string): Promise<void> { await this.fileFacade().skipDownload(ticket, serviceId) }
  async fileTaskSignal(taskId: string): Promise<AbortSignal | undefined> { return this.fileFacade().taskSignal(taskId) }
  private ensureOperations(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('Remote service is disposed'))
    this.operationLoading ??= this.operations.load().then(() => { this.operationReady = true }).catch(error => { this.operationLoading = undefined; throw error })
    return this.operationLoading
  }
  async operationRecords(serviceId?: string, taskId?: string): Promise<OperationRecord[]> { await this.ensureOperations(); return this.operations.list(serviceId, taskId) }
  async operationRecord(runId: string): Promise<OperationRecord | undefined> { await this.ensureOperations(); return this.peekOperation(runId) }
  /** 操作记录降级原因（损坏/被占用）；undefined 表示正常。 */
  operationDegradation(): string | undefined { return this.operations.degradation()?.message }
  private peekOperation(runId: string): OperationRecord | undefined {
    if (!this.operationReady) return undefined
    try { return this.operations.get(runId) } catch { return undefined }
  }
  async retryOperationPersistence(): Promise<void> {
    await this.ensureOperations()
    await this.operations.retryPersistence()
  }
  migrationDetails(): string[] { return this.store?.migrationWarnings ?? [] }
  async retryConnectionMigration(): Promise<void> {
    if (this.store) {
      this.store.retryMigration()
      for (const row of this.store.load()) {
        if (this.sessions.records.has(row.id)) continue
        const hydrated = this.providers.source(row.type)?.hydrate(row)
        if (!hydrated) continue
        this.sessions.records.set(row.id, row)
        this.sessions.ensureState(hydrated.spec)
        this.sessions.restorePending.add(row.id)
        this.sessions.manualConnect.add(row.id)
        this.sessions.recovery.set(row.id, 'pending')
      }
      this.ctx.emit('remote-exec/roster')
    }
  }
  async prepareExecution(id: string, command: string, opts: ExecOptions): Promise<{ record: OperationRecord; duplicate: boolean }> {
    if (this.closing) throw new Error('Remote service is closing')
    await this.ensureOperations()
    if (this.closing) throw new Error('Remote service is closing')
    const draft = this.executionDraft(id, command, opts)
    const result = await this.operations.create(draft)
    if (!result.duplicate) await this.operations.transition(result.record.id, 'checking')
    // A duplicate may resolve from the eviction ledger, so its receipt is no longer readable by id.
    return { record: result.duplicate ? result.record : this.operations.get(result.record.id), duplicate: result.duplicate }
  }
  /**
   * 批量准备：逐条解析身份与校验，随后由一次账本写入完成整批 create + transition。
   * 单条失败以 error 返回，失败可见性与逐条 prepareExecution 保持一致。
   */
  async prepareExecutions(items: Array<{ id: string; command: string; opts: ExecOptions }>): Promise<OperationPreparation[]> {
    if (this.closing) throw new Error('Remote service is closing')
    await this.ensureOperations()
    if (this.closing) throw new Error('Remote service is closing')
    const results: OperationPreparation[] = new Array(items.length)
    const drafts: Array<{ index: number; draft: OperationDraft }> = []
    for (const [index, item] of items.entries()) {
      try { drafts.push({ index, draft: this.executionDraft(item.id, item.command, item.opts) }) }
      catch (error) { results[index] = { error: error instanceof Error ? error : new Error(String(error)) } }
    }
    if (!drafts.length) return results
    let prepared: OperationPreparation[]
    try { prepared = await this.operations.prepareMany(drafts.map(row => row.draft)) }
    catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      for (const row of drafts) results[row.index] = { error: failure }
      return results
    }
    for (const [offset, row] of drafts.entries()) results[row.index] = prepared[offset]
    return results
  }
  /** 只解析回执草稿，不落盘；一次性与批量入口共用同一套校验与身份规则。 */
  private executionDraft(id: string, command: string, opts: ExecOptions): OperationDraft {
    // 一次性执行没有 stdin/续行：必挂的命令在创建回执之前就拒绝（不落库、不审批、不占 lease）。
    // 人在批量面板里手动下发的命令（source=user）不拦，避免误伤。
    if (opts.interactive !== true && opts.source !== 'user') {
      const problem = shellCommandProblem(command)
      if (problem) {
        // 带结构化字段：调用方不用解析文本前缀就能知道「没发出去」和「该怎么改写」。
        throw Object.assign(new Error(problem.message), {
          code: problem.code,
          reason: problem.reason,
          alternative: problem.alternative,
          sent: false,
          layer: 'validate',
        })
      }
    }
    const st = this.sessions.state(id)
    const actorKey = opts.actorKey ?? (opts.source === 'user' ? this.actorKeyFor(undefined, 'user') : opts.source)
    const previous = opts.operationId ? this.operations.get(opts.operationId) : opts.requestKey ? this.operations.list().find(record => record.actorKey === actorKey && record.entrypoint === 'terminal.exec' && record.requestKey === opts.requestKey) : undefined
    if (previous && (previous.serviceId !== id || previous.actorKey !== actorKey)) throw new Error('OPERATION_SCOPE_MISMATCH')
    const targetRevision = previous?.targetRevision ?? this.executionTargetRevision(st)
    return {
      originConversationId: this.actorOrigins.get(actorKey), actorKey, entrypoint: 'terminal.exec', requestKey: previous?.requestKey ?? opts.requestKey ?? randomUUID(),
      serviceId: id, generation: opts.generation ?? previous?.generation ?? st.queueGeneration, targetRevision, kind: 'exec',
      purpose: opts.purpose,
      commandPreview: command.length > 2000 ? `${command.slice(0, 1999)}…` : command,
      taskId: opts.taskId, ...(previous?.via || opts.temporary ? { via: previous?.via ?? 'temporary' as const } : {}),
      payload: { command, interactive: opts.interactive === true, timeoutMs: opts.interactive ? 0 : opts.timeoutMs ?? this.execConfig.execTimeoutMs },
    }
  }
  private executionTargetRevision(st: SessionState): string {
    const row = this.sessions.records.get(st.spec.id)
    const identity = st.activeConnection ?? row
    const connection = identity ? Object.fromEntries(Object.entries(identity).filter(([key]) => !['name', 'baseName', 'containerName'].includes(key))) : undefined
    const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)])) : value
    return createHash('sha256').update(JSON.stringify(stable({ adapter: st.spec.adapter, endpoint: st.spec.endpoint, connection }))).digest('hex')
  }
  actorKeyFor(owner: unknown, source: 'agent' | 'user' = 'agent'): string {
    if (source === 'user') return 'host:user'
    if (!owner || (typeof owner !== 'object' && typeof owner !== 'function')) throw new Error('Host agent identity is unavailable')
    const host = owner as { id?: unknown; session?: { id?: unknown } }
    const id = host.id ?? host.session?.id
    if (typeof id === 'string' && id.trim()) {
      const key = `host:agent:${String(host.session?.id ?? '')}:${id}`
      if (typeof host.session?.id === 'string') this.actorOrigins.set(key, host.session.id)
      return key
    }
    let key = this.actorKeys.get(owner as object)
    if (!key) { key = `host:agent:runtime:${randomUUID()}`; this.actorKeys.set(owner as object, key) }
    return key
  }
  async operationApproval(runId: string, awaiting: boolean): Promise<OperationRecord> {
    await this.ensureOperations()
    return this.operations.transition(runId, awaiting ? 'awaitingApproval' : 'checking')
  }
  async rejectOperation(runId: string, reason: string, outcome: 'not-run' | 'cancelled' = 'not-run'): Promise<OperationRecord> {
    await this.ensureOperations()
    const previous = this.operations.get(runId)
    if (previous.phase === 'settled') return previous
    try { return await this.operations.settle(runId, { outcome, reason }) }
    catch (error) {
      if (error instanceof Error && error.message === 'OPERATION_ALREADY_SETTLED') return this.operations.get(runId)
      throw error
    }
  }

  /** Execute on the shared session, serialized per service with live terminal output. */
  /** 执行语义在 ExecEngine（串行链、回执去重、接管与超时都在那边）；这里只做转发。 */
  async exec(id: string, command: string, opts: ExecOptions): Promise<ExecResult> {
    return this.engine.exec(id, command, opts)
  }

  /** 已收口的交互任务不再代表「当前」；下一次动作前清掉，read 才能回到 idle。 */
  executionLane(id: string, owner: unknown): ExecutionLane { return executionLaneFor(id, this.sessions.states.get(id), owner, value => { try { return this.actorKeyFor(value, 'agent') } catch { return undefined } }) }
  acquire(id: string, owner: unknown): Lease {
    try { return this.sessions.state(id).control.acquire(owner) }
    catch (error) {
      if (error instanceof TakenOverError) { error.serviceId = id; throw error }
      // 控制权冲突补上 serviceId 与下一步：AI 才能定位是哪台终端、该读还是该等。
      if (error instanceof Error && /another agent/.test(error.message)) {
        throw Object.assign(new Error(`${id}: ${error.message}。该终端由另一个对话持有；先 remote_terminal action=read 确认，或让对方释放后再执行`), { serviceId: id })
      }
      throw error
    }
  }
  historyOf(id: string, owner: unknown, since?: { cursor?: number; revision?: number }) {
    const st = this.sessions.state(id)
    const result = st.history.read(since)
    st.control.readHistory(owner)
    return { serviceId: id, ...result }
  }
  agentTraces(): Record<string, AgentTraceEntry[]> {
    return this.receipts.snapshot()
  }
  summarizeAgentTrace(id: string, runId: string, summary: unknown): AgentTraceEntry[] {
    this.sessions.state(id)
    return this.receipts.summarize(id, runId, summary)
  }
  private syncAgentTrace(id: string, entry: ReceiptEntry): void {
    this.receipts.record(id, entry)
  }
  checkLease(id: string, lease: Lease, write = true): void {
    try { this.sessions.state(id).control.check(lease, write) }
    catch (error) { if (error instanceof TakenOverError) error.serviceId = id; throw error }
  }
  controlOf(id: string): ControlSnapshot { return this.sessions.state(id).control.snapshot() }
  takeover(id: string): void { this.engine.clearPendingAgentLine(id); this.sessions.state(id).control.takeover() }
  handBack(id: string): void { this.engine.clearPendingAgentLine(id); this.sessions.state(id).control.handBack() }
  release(id: string, lease: Lease): void {
    const st = this.sessions.state(id)
    // 已经交还过（例如交互任务收口时自动释放）再释放一次是无害的 no-op。
    if (st.control.snapshot().mode === 'idle') return
    st.control.check(lease, false)
    // 同 owner 还有别的引用（并发命令/运行中的交互任务）时只减计数，绝不接管。
    if (st.control.sharedBy(lease)) { st.control.release(lease); return }
    if (st.executing || (st.job && ['queued', 'running'].includes(st.job.status))) st.control.takeover()
    else st.control.release(lease)
  }
  /** 内部收尾用：终端已关闭或被接管时忽略，不掩盖原始错误。 */
  private releaseQuietly(id: string, lease: Lease): void {
    try { this.release(id, lease) } catch { /* 已被接管或终端已关闭 */ }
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

  async startInteractive(id: string, command: string, lease: Lease, purpose: string, signal?: AbortSignal, execution?: { operationId?: string; requestKey?: string; actorKey?: string; taskId?: string }): Promise<unknown> {
    return this.engine.startInteractive(id, command, lease, purpose, signal, execution)
  }

  async readTerminal(id: string, owner: unknown, cursor?: number, waitMs = 0, signal?: AbortSignal): Promise<{
    serviceId: string; runId?: string; status: string; output: string; cursor: number; gap: boolean; exitCode?: number | null; error?: string; control: ControlSnapshot; operation?: OperationRecord; outcome?: OperationOutcome
  }> {
    return this.engine.readTerminal(id, owner, cursor, waitMs, signal)
  }

  async agentInput(id: string, lease: Lease, data: string, enter = false): Promise<void> { return this.engine.agentInput(id, lease, data, enter) }
  pendingAgentLine(id: string): string { return this.engine.pendingAgentLine(id) }
  setPendingAgentLine(id: string, text: string): void { this.engine.setPendingAgentLine(id, text) }

  interrupt(id: string, lease: Lease): void {
    this.engine.interrupt(id, lease)
  }

  allocateName(key: string, baseName: string): string { return this.admin.allocateName(key, baseName) }

  putConnection(row: SavedConnection): void { this.admin.putConnection(row) }

  connectionOf(id: string): SavedConnection | undefined { return this.sessions.records.get(id) }
  adapterOf(id: string): string | undefined { return this.sessions.states.get(id)?.spec.adapter }
  lifetimeOf(id: string): AbortSignal { return this.sessions.state(id).lifetime.signal }
  setRecovery(id: string, value?: ServiceSnapshot['recovery']): void {
    this.sessions.markRecovery(id, value)
  }
  setEndpoint(id: string, endpoint: string): void { this.sessions.state(id).spec.endpoint = endpoint }
  emitRoster(): void { this.ctx.emit('remote-exec/roster') }
  logOf(id: string): import('./protocol.ts').TerminalLogState | undefined { return this.sessions.states.get(id)?.log }
  /** 只读日志状态；不参与 control 租约，也不写 command history。 */
  setLog(id: string, value: import('./protocol.ts').TerminalLogState | undefined): void {
    const st = this.sessions.states.get(id)
    if (!st) return
    if (value) st.log = value
    else delete st.log
    this.emitRoster()
  }
  clearLog(id: string): void { this.setLog(id, undefined) }
  emitTerminal(id: string, text: string): void {
    // 异步日志 flush 可能晚于终端关闭到达：静默丢弃，避免未捕获异常打断上游流。
    const st = this.sessions.states.get(id)
    if (!st || !text) return
    this.appendTerminal(id, st, text)
  }

  private flowsInstance?: OperationFlows
  /** 新建连接与管理操作共用的宿主装配；流程语义在 foundation/creation-flow.ts。 */
  private flows(): OperationFlows {
    return this.flowsInstance ??= new OperationFlows({
      ensureOperations: () => this.ensureOperations(),
      operations: this.operations,
      actorOrigins: this.actorOrigins,
      sessions: { states: this.sessions.states, state: id => this.sessions.state(id), ensureState: spec => this.sessions.ensureState(spec), records: this.sessions.records },
      codec: type => this.providers.source(type)?.persistence,
      list: () => this.list(),
      focus: id => this.focus(id),
      nameSequence: this.nameSequence,
      creationRuns: this.creationRuns,
      managementRuns: this.managementRuns,
      beginCreation: id => this.beginCreation(id),
      commitCreation: id => this.commitCreation(id),
      placeNewConnection: (id, parentId) => this.treeStore?.placeOnInsert(id, parentId),
      discardCreation: id => this.discardCreation(id),
      saveConnections: () => this.saveConnections(),
      emitRoster: () => this.ctx.emit('remote-exec/roster'),
      connect: (id, signal) => this.connect(id, signal),
      closeService: id => this.closeService(id),
      closing: () => this.closing,
      executionTargetRevision: st => this.executionTargetRevision(st),
    })
  }

  private async runManagement(kind: string, serviceId: string, requestKey: string, actorKey: string, payload: unknown, signal: AbortSignal | undefined, action: () => Promise<string>): Promise<OperationRecord> {
    return this.flows().management(kind, serviceId, requestKey, actorKey, payload, signal, action)
  }
  private requireManagementSuccess(record: OperationRecord): string { return requireManagementSuccessOf(record) }
  async cloneService(id: string, signal?: AbortSignal, progress?: (diagnostic: OverlayProgress) => void, requestId?: string, actorKey = 'host:user'): Promise<ServiceSnapshot> {
    const operation = await this.runManagement('services.clone', id, requestId ?? randomUUID(), actorKey, { sourceServiceId: id }, signal, async () => (await this.cloneResource(id, signal, progress)).id)
    const resourceId = this.requireManagementSuccess(operation)
    const snapshot = this.list().find(row => row.id === resourceId)
    if (!snapshot) throw Object.assign(new Error('RESOURCE_GONE: 原克隆终端已删除，重复请求不会重新创建'), { runId: operation.id, operation, outcome: operation.outcome })
    return { ...snapshot, operation }
  }
  private async cloneResource(id: string, signal?: AbortSignal, progress?: (diagnostic: OverlayProgress) => void): Promise<ServiceSnapshot> {
    const st = this.sessions.states.get(id)
    if (!st) throw new Error(`unknown service: ${id}`)
    const record = this.sessions.records.get(id)
    const cloned = record ? await this.providers.source(record.type)?.clone(record, signal, progress) : undefined
    if (!cloned) throw new Error('该终端不支持克隆')
    return cloned
  }

  /** SSH 目标解析与测试连接需要的两个能力。 */
  private sshPort(): SshConnectPort { return { trust: this.sshTrust, adapter: name => this.providers.get(name) } }

  private prepareSsh(target: SshTarget, denied?: { key?: string; onDenied?: (key: string) => void }) {
    return prepareSshOf(this.sshPort(), target, denied)
  }

  async createConnection(input: ConnectionCreation): Promise<ServiceSnapshot> { return this.flows().create(input) }
  /** 凭据登记需要的九项能力：记录、口令表、保存与恢复标记都在本服务。 */
  private credentialsPort(): CredentialsPort {
    return {
      records: this.sessions.records,
      statusOf: id => this.sessions.statusOf(id),
      credentials: this.sshCredentials,
      profiles: this.sshProfiles,
      prepareOptions: target => this.prepareSsh(target).options,
      dockerEndpoint: target => this.dockerEndpoint(target),
      state: id => this.sessions.state(id),
      saveConnections: () => this.saveConnections(),
      markRecovery: id => this.sessions.markRecovery(id),
      supply: (row, values) => !!this.providers.source(row.type)?.supply(row, values),
    }
  }

  /** 新建连接需要的六项能力：凭据、指纹与记录登记都留在本服务。 */
  private creationPort(): CreationPort {
    return {
      connect: this.sshPort(),
      listDockerContainers: (target, signal) => this.listDockerContainers(target, signal),
      createConnection: input => this.createConnection(input),
      setCredentials: (id, options) => this.sshCredentials.set(id, options),
      holdTrust: (id, key) => this.trust.hold(id, key),
      changedError: keys => this.changedHostError(keys),
      dockerEndpoint: target => this.dockerEndpoint(target),
    }
  }

  async createSsh(target: SshTarget, signal?: AbortSignal, focus = false, passwordAuth = target.password !== undefined, requestKey?: string, actorKey?: string, parentId?: string): Promise<ServiceSnapshot> {
    return createSshOf(this.creationPort(), target, signal, focus, passwordAuth, requestKey, actorKey, parentId)
  }

  private dockerEndpoint(target: { engine?: boolean; host?: string; port?: number; user?: string; containerId: string }): string {
    return dockerEndpointOf(target)
  }

  private dockerAdapter(): DockerAdapter {
    const adapter = this.providers.native('docker')
    if (!(adapter instanceof DockerAdapter)) throw new Error('Docker adapter is unavailable')
    return adapter
  }

  /** Docker 目标层需要的四个能力；记录与凭据都是只读引用。 */
  private dockerTargets(): DockerTargetsPort {
    return {
      adapter: () => this.dockerAdapter(),
      records: this.sessions.records,
      credentials: this.sshCredentials,
      prepareSsh: target => this.prepareSsh(target),
      loadCredentials: (id, row, signal) => this.loadSshCredentials(id, row, signal),
    }
  }

  pingDockerEngine(signal?: AbortSignal): Promise<void> {
    return pingDockerEngineOf(this.dockerTargets(), signal)
  }

  async listDockerContainers(target: (SshTarget & { engine?: false }) | { engine: true }, signal?: AbortSignal) {
    return listDockerContainersOf(this.dockerTargets(), target, signal)
  }

  async listDockerFor(id: string, signal?: AbortSignal) {
    return listDockerForOf(this.dockerTargets(), id, signal)
  }

  private async loadSshCredentials(id: string, row: SavedSsh | SavedDockerSsh, signal: AbortSignal): Promise<void> {
    const base = this.targetFrom(row)
    let saved: Partial<SshTarget> = {}
    if (row.passwordAuth) {
      const profile = this.sshProfiles?.find(base)
      if (!profile) { this.sessions.markRecovery(id, 'password'); throw new Error('需要输入密码：此连接未保存可用密码') }
      try { saved = await this.sshProfiles!.resolve({ ...base, profileId: profile.id, useSavedPassword: true }) }
      catch (error) { this.sessions.markRecovery(id, 'password'); throw error }
    }
    signal.throwIfAborted()
    const denied = { key: undefined as string | undefined, onDenied: (key: string) => this.trust.hold(id, key) }
    this.sshCredentials.set(id, this.prepareSsh({ ...base, ...saved }, denied).options)
  }

  private async revalidateDocker(id: string, row: SavedDocker, signal: AbortSignal): Promise<void> {
    const listed = isSavedDockerEngine(row)
      ? await this.listDockerContainers({ engine: true }, signal)
      : await this.dockerAdapter().listContainers(sshEndpoint(row.host, row.port, row.user), signal, this.sshCredentials.get(id))
    if (listed.some(item => item.id === row.containerId)) return
    this.sessions.markRecovery(id, 'container')
    throw new Error('需要选择容器：原容器未运行或目标身份已变化')
  }

  async createDocker(target: (SshTarget & { engine?: false; containerId: string; containerName?: string }) | { engine: true; name?: string; containerId: string; containerName?: string }, signal?: AbortSignal, focus = false, passwordAuth?: boolean, requestKey?: string, actorKey?: string, parentId?: string): Promise<ServiceSnapshot> {
    return createDockerOf(this.creationPort(), target, signal, focus, passwordAuth, requestKey, actorKey, parentId)
  }

  async testSsh(target: SshTarget, signal?: AbortSignal, fingerprint?: string): Promise<void> {
    return testSshOf(this.sshPort(), target, signal, fingerprint, keys => this.changedHostError(keys))
  }

  private nameSequence = new Map<string, number>()

  pendingSshFingerprint(id: string): string | undefined { return this.trust.pendingFingerprint(id) }

  sshTrustChallenge(id: string): SshTrustChallenge | undefined { return this.trust.challenge(id) }

  confirmSshHost(id: string, fingerprint: string, binding?: Pick<SshTrustChallenge, 'challengeId' | 'attempt' | 'generation'>): void {
    this.trust.confirm(id, fingerprint, binding)
  }

  /**
   * 表单侧显式确认指纹变化后更新已知主机。
   * 只接受当前 pending 的指纹：pending 由真实握手写入，伪造或过期值一律拒绝，
   * 避免前端把信任库写成任意值。
   */
  trustSshHost(host: string, port: number, user: string, fingerprint: string): void {
    this.trust.trustHost(host, port, user, fingerprint)
  }

  async startSshForward(id: string, spec: { localPort: number; targetHost: string; targetPort: number }, requestId?: string, actorKey = 'host:user'): Promise<SshForward[]> {
    const frozen = { localPort: spec.localPort, targetHost: spec.targetHost.trim(), targetPort: spec.targetPort }
    const operation = await this.runManagement('tunnels.open', id, requestId ?? randomUUID(), actorKey, frozen, undefined, async () => {
      const rows = await this.startSshForwardResource(id, frozen)
      const bound = rows.find(row => row.targetHost === frozen.targetHost && row.targetPort === frozen.targetPort && (frozen.localPort === 0 || row.localPort === frozen.localPort) && !row.error)
      if (!bound) throw new Error('TUNNEL_UNAVAILABLE: 无法确认隧道监听端口')
      return `${id}:${bound.localPort}`
    })
    const resourceId = this.requireManagementSuccess(operation)
    const localPort = Number(resourceId.slice(resourceId.lastIndexOf(':') + 1))
    const snapshot = this.sessions.states.get(id)?.tunnels?.snapshot()
    if (!snapshot?.some(row => row.localPort === localPort && row.targetHost === frozen.targetHost && row.targetPort === frozen.targetPort && !row.error)) throw Object.assign(new Error('RESOURCE_GONE: 原隧道已关闭或目标已变化，重复请求不会重新打开'), { runId: operation.id, operation, outcome: operation.outcome })
    return snapshot
  }
  private async startSshForwardResource(id: string, spec: { localPort: number; targetHost: string; targetPort: number }): Promise<SshForward[]> {
    const st = this.sessions.state(id)
    if (st.spec.adapter !== 'ssh') throw new Error('端口转发只挂在 SSH 终端上')
    if (st.status !== 'online' || !st.session?.openForward) throw new Error('SSH 尚未连接')
    st.tunnels ??= new TunnelService({ session: () => st.session, generation: () => st.generation, changed: () => this.ctx.emit('remote-exec/roster') })
    return st.tunnels.start(spec)
  }

  async stopSshForward(id: string, localPort: number): Promise<SshForward[]> {
    const st = this.sessions.state(id)
    if (st.spec.adapter !== 'ssh') throw new Error('端口转发只挂在 SSH 终端上')
    return await st.tunnels?.stop(localPort) ?? []
  }

  async closeServices(ids: string[]): Promise<void> { await this.lifecycle.closeServices(ids) }

  private async releaseService(id: string, st: SessionState): Promise<void> { await this.lifecycle.releaseService(id, st) }

  /** 关闭/删除的语义与参数细节见 connections/lifecycle.ts。 */
  async closeService(id: string, options: { discard?: boolean } = {}): Promise<void> {
    await this.lifecycle.close(id, options)
  }

  async removeConnections(ids: string[], options: { strict?: boolean } = {}): Promise<void> {
    await this.lifecycle.remove(ids, options)
  }

  input(id: string, data: string): void {
    const st = this.sessions.states.get(id)
    if (!st?.session) return
    this.engine.clearPendingAgentLine(id); st.control.humanInput()
    st.history.input(data, st.cursor, 'human', st.job?.id)
    st.lastUsed = ++this.usageSequence
    st.session.input(data)
  }

  resize(id: string, cols: number, rows: number): void { this.sessions.states.get(id)?.session?.resize(cols, rows) }

  async close(id: string): Promise<void> {
    const st = this.sessions.states.get(id)
    if (!st) return
    this.trust.forget(id)
    try {
      await closeSessionWithForce(
        () => this.fileFacadeInstance?.cancelService(id),
        () => this.coordinator.close(st, () => this.releaseForwardSockets(st)),
        st.session,
      )
    } finally { st.activeConnection = undefined }
  }

  /** 卸载路径上单项失败不能拖垮其余释放步骤，也不能把异常抛回宿主。 */
  private async disposeStep(label: string, run: () => unknown): Promise<void> {
    try { await run() }
    catch (error) { console.error(`[remote-exec] 服务释放失败（${label}）: ${error instanceof Error ? error.message : String(error)}`) }
  }

  async dispose(): Promise<void> {
    this.closing = true
    await this.disposeStep('files', () => this.fileFacadeInstance?.close())
    const batch = this.batch
    this.batch = undefined
    await this.disposeStep('batch', () => { if (batch?.snapshot) batch.cancel(batch.snapshot.id) })
    this.commandRisks.clear()
    for (const st of this.sessions.states.values()) {
      try { st.lifetime.abort(abortError()); st.control.close() }
      catch (error) { console.error(`[remote-exec] 服务释放失败（terminal）: ${error instanceof Error ? error.message : String(error)}`) }
    }
    await this.disposeStep('connections', () => Promise.all([...this.sessions.states.keys()].map(id => this.close(id).catch(() => undefined))))
    await this.disposeStep('tails', () => Promise.allSettled([...this.sessions.states.values()].map(st => st.tail)))
    await this.disposeStep('batch-finished', () => batch?.finished)
    await this.disposeStep('batch-history', () => batch?.flush())
    await this.disposeStep('management', () => Promise.allSettled([...this.managementRuns.values()]))
    await this.disposeStep('operation-loading', () => this.operationLoading)
    await this.disposeStep('traces', () => this.traces?.flush())
    this.disposed = true
    await this.disposeStep('operations', () => this.operations.close())
    this.sessions.states.clear()
    this.viewers.clear()
    this.sshCredentials.clear()
    this.restarts.clear()
  }

  private async invalidateSession(
    id: string,
    st: SessionState,
    session: RemoteExecSession,
    reason: string,
  ): Promise<void> {
    await this.coordinator.invalidate(st, session, reason, () => {
      this.installPendingSpec(st)
      st.activeConnection = undefined
      return this.releaseForwardSockets(st)
    })
  }

  private async releaseForwardSockets(st: SessionState): Promise<void> { await st.tunnels?.release() }

  private async rebindForwards(id: string): Promise<void> { await this.sessions.states.get(id)?.tunnels?.rebind() }

  private changedHostError(trustKeys: Array<{ hop: 'jump' | 'target'; key: string; host: string; port: number; user: string }>): Error | undefined {
    return this.trust.changedError(trustKeys)
  }

  private targetFrom(row: SavedSsh | SavedDockerSsh, options?: RemoteExecConnectOptions): SshTarget {
    return targetFromRow(row, options)
  }
}

function holdForUser(error: unknown, extra?: RegExp): unknown {
  if (!(error instanceof Error) || error.message.includes('不要另开终端')) return error
  const pattern = extra ? new RegExp(`需要输入密码|需要选择容器|HOST_KEY_CHANGED|HOST_KEY_UNTRUSTED|HOST_KEY_STORE_FAILED|${extra.source}`) : /需要输入密码|需要选择容器|HOST_KEY_CHANGED|HOST_KEY_UNTRUSTED|HOST_KEY_STORE_FAILED/
  if (!pattern.test(error.message)) return error
  const annotated = new Error(`${error.message}。不要另开终端`)
  if ('serviceId' in error && typeof error.serviceId === 'string') (annotated as { serviceId?: string }).serviceId = error.serviceId
  return annotated
}
