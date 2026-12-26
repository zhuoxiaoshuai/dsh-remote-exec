/**
 * 跨模块共享的数据契约：只放形状，不放行为。
 *
 * 分层规则：`foundation/`、`files/`、`client/` 只允许依赖本文件，不允许依赖
 * `service.ts`（编排层）。本文件没有任何运行时导入，全是 `import type`，
 * 因此不会在运行图上新增边，也不会与 `service.ts` 形成值循环。
 *
 * 已知残留：`overlay-api.ts` 仍以 `RemoteExecService` 为参数类型，私有覆盖层
 * 通过它间接依赖编排层。收口它需要先把覆盖层的调用面收窄成 port，属于分阶段改造。
 */
import type { ControlSnapshot, Lease } from './terminal-control.ts'
import type { OperationRecord } from './foundation/operation-store.ts'
import type { SavedConnection, SavedSsh, SavedSshJump } from './connection-store.ts'
import type { SshAuthKind, SshJumpInput } from './ssh-config.ts'
import type { TreeSnapshot } from './workspace/connection-tree.ts'

export type ServiceStatus = 'offline' | 'connecting' | 'online' | 'error'

/** 恢复提示的取值集合是封闭的：以前 `| string` 让调用方无法据此分支。 */
export type RecoveryKind = 'password' | 'pod' | 'login' | 'pending' | 'container'

export interface CommandRiskNotice { command: string; state: 'pending' | 'approved' | 'blocked' | 'denied' | 'full-access' }
export interface SshTrustChallenge { challengeId: string; serviceId: string; attempt: number; generation: number; fingerprint: string; hop: 'jump' | 'target'; expiresAt: number }
/** 线上形态：浏览器可以省略 hop/expiresAt，其余字段与上面同一份契约派生，杜绝第三份手写形状。 */
export type SshTrustChallengeWire = Omit<SshTrustChallenge, 'hop' | 'expiresAt'> & Partial<Pick<SshTrustChallenge, 'hop' | 'expiresAt'>>
export interface SshForward { localPort: number; targetHost: string; targetPort: number; error?: string }
/** 协议侧的旧名字：与 SshForward 同形，保留别名只为不改线上帧定义。 */
export type SshForwardView = SshForward

export interface ServiceSnapshot {
  operation?: OperationRecord
  recovery?: RecoveryKind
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
  authKind?: SshAuthKind
  jump?: SavedSsh['jump']
  forwards?: SshForward[]
  trustChallenge?: SshTrustChallenge
  log?: TerminalLogState
}

export interface SshTarget {
  host: string
  port?: number
  user?: string
  password?: string
  name?: string
  authKind?: SshAuthKind
  identityFile?: string
  passphrase?: string
  keyboardInteractive?: string
  jump?: SshJumpInput
  /** Saved records are already resolved. Do not read ~/.ssh/config again. */
  skipConfig?: boolean
  verifyHostKey?: (fingerprint: string, rawKey: Buffer) => boolean
}

export interface EditableConnection {
  id: string
  name: string
  type: string
  status?: ServiceStatus
  engine?: boolean
  host?: string
  port?: number
  user?: string
  authKind?: 'password' | 'publickey' | 'keyboard-interactive'
  identityFile?: string
  passwordAuth?: boolean
  jump?: SavedSshJump
  containerId?: string
  containerName?: string
  /** 宿主覆盖层连接（如 FinOS）的可编辑目标；不含任何凭据。 */
  target?: Record<string, string>
}

/** 树快照之外附带可编辑连接配置，供编辑弹窗预填；凭据本身永不外发。 */
export type TreeResult = TreeSnapshot & { connections?: EditableConnection[] }

/** Live PTY stream mirrored from the shared session (what a human terminal shows). */
export interface RemoteExecTerminalEvent {
  serviceId: string
  text: string
  generation?: number
  cursor?: number
}

export interface RemoteExecStatusEvent {
  serviceId: string
  status: ServiceStatus
  error?: string
}

/** 只读日志旁路的对外状态；active=false 时宿主可以整个省略该字段。 */
export type TerminalLogPhase = 'connecting' | 'streaming' | 'reconnecting' | 'stopping' | 'error'
export interface TerminalLogState { active: boolean; state: TerminalLogPhase; error?: string }

/**
 * 一次执行的入参形状。
 *
 * 归属契约层而不是编排层：`exec-engine`、`batch-execution`、`terminal-batch` 都需要它，
 * 留在 `service.ts` 会让执行语义层反向依赖编排层（分层测试只挡值依赖，挡不住 import type）。
 */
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
  operationId?: string
  requestKey?: string
  /** 同一次业务任务下的执行记录共用。 */
  taskId?: string
  /** Host-derived identity only; never copied from browser or model parameters. */
  actorKey?: string
  /** Run one-shot on a temporary PTY channel of the existing transport (source shell occupied). */
  temporary?: boolean
}

/** Lane chosen for one AI command: shared shell or a per-command temporary channel. */
export interface ExecutionLane {
  temporary: boolean
  /** Why the source shell counts as occupied (user-facing, only when temporary=true). */
  reason?: string
}

/** 新建连接时覆盖层交给宿主的创建描述；结构由协议层定义，实现留在 service。 */
export interface ConnectionCreationInput {
  entrypoint: string
  prefix: string
  actorKey?: string
  requestKey?: string
  payload: unknown
  signal?: AbortSignal
  focus?: boolean
  sequenceKey: string
  baseName: string
  endpoint: string
  adapter: string
  spec?: { host?: string; port?: number; user?: string; engine?: boolean; containerId?: string; containerName?: string }
  /**
   * 目标分组：新建时指定，连接首次进树就落在该文件夹里，不再「先出现在根目录、再 move 过去」。
   * 文件夹不存在或树只读时按原有规则落根目录。
   */
  parentId?: string
  record(id: string, name: string): SavedConnection
  prepare?(id: string): void | Promise<void>
  cleanup?(id: string): void | Promise<void>
  mapError?(error: unknown, id: string): Error
}

/** 历史名：`service.ts` 与私有覆盖层沿用的 `ConnectionCreation`，与上面同一份形状。 */
export type ConnectionCreation = ConnectionCreationInput

/**
 * 私有覆盖层可以调用的宿主能力（P2 收口）。
 *
 * 覆盖层只描述「它要宿主做什么」，不接触 SessionRegistry / 回执 / 调度等内部结构；
 * 编排层仍需实现这些方法，但覆盖层不再以 RemoteExecService 为参数类型。
 */
export interface OverlayServicePort {
  actorKeyFor(owner: unknown, source?: 'agent' | 'user'): string
  adapterOf(id: string): string | undefined
  connectionOf(id: string): SavedConnection | undefined
  lifetimeOf(id: string): AbortSignal
  list(): ServiceSnapshot[]
  connect(id: string, signal?: AbortSignal, terminal?: boolean): Promise<void>
  createConnection(input: ConnectionCreationInput): Promise<ServiceSnapshot>
  putConnection(row: SavedConnection): void
  setEndpoint(id: string, endpoint: string): void
  setRecovery(id: string, value?: ServiceSnapshot['recovery']): void
  setLog(id: string, value?: TerminalLogState): void
  clearLog(id: string): void
  logOf(id: string): TerminalLogState | undefined
  emitTerminal(id: string, text: string): void
  focus(id: string): void
}
