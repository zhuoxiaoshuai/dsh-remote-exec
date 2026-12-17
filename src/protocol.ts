/**
 * Shared TypeScript frame types for the /plugins/remote-exec terminal protocol.
 *
 * These interfaces never ship to the browser: the client half is built by
 * tsdown.client.ts, and `import type` erases at build time.
 */
import type { SshForward as SshForwardView, SshTrustChallengeWire as SshTrustChallenge, TerminalLogState } from './contracts.ts'

/** Browser -> host: attach to one shared service session. Viewport geometry
 *  is NOT part of the attach — the session is shared and long-lived, so the
 *  terminal sends an explicit resize frame right after attaching instead. */
export interface TerminalOpenFrame {
  type: 'open'
  serviceId: string
  streamVersion?: 2
}

/** Browser -> host: a keystroke chunk for the shared PTY. */
export interface TerminalInputFrame {
  type: 'input'
  data: string
  generation?: number
}

/** Browser -> host: terminal viewport resize. */
export interface TerminalResizeFrame {
  type: 'resize'
  cols: number
  rows: number
  generation?: number
}

export type TerminalClientFrame = ControlRequest | TerminalOpenFrame | TerminalInputFrame | TerminalResizeFrame | { type: 'stream-sync' }

/** Host -> browser: connection greeting with the attachable services. */
export interface TerminalHelloFrame {
  connectionTree?: import('./workspace/connection-tree.ts').TreeSnapshot
  migration?: string[]
  viewState?: import('./workspace/view-state.ts').ViewState
  warning?: string
  /** 快照构造中降级的项（带文件名与原因），客户端以状态条展示而不是断链。 */
  degraded?: string[]
  type: 'hello'
  services: RosterService[]
  terminalInput: boolean
  traces?: Record<string, import('./agent-trace-store.ts').AgentTraceEntry[]>
}

/** Host -> browser: the attach was accepted; transcript replays history. */
export interface TerminalAttachedFrame {
  type: 'attached'
  serviceId: string
  transcript: string
  streamVersion?: 2
  generation?: number
  cursor?: number
  startCursor?: number
  truncated?: boolean
}

/** Host -> browser: live PTY output for the attached service. */
export interface TerminalOutputFrame {
  type: 'output'
  data: string
  generation?: number
  cursor?: number
}

/** Host -> browser: attach failed or a malformed frame arrived. */
export interface TerminalErrorFrame {
  type: 'error'
  message: string
}

/** Host -> browser: actual remote session state, independent of attachment. */
export interface TerminalStatusFrame {
  type: 'status'
  serviceId: string
  status: 'offline' | 'connecting' | 'online' | 'error'
  error?: string
}

/** Host -> browser: request the panel to open and focus a specific service. */
export interface TerminalOpenRequestFrame {
  type: 'open-request'
  serviceId: string
}

export interface TerminalControlFrame { type: 'control'; serviceId: string; control: { mode: 'idle' | 'human' | 'agent'; version: number; needsRead: boolean }; requestId?: string }

export type TerminalServerFrame = {type: 'batch-update'; snapshot?: import('./terminal-batch.ts').BatchSnapshot; history?: import('./terminal-batch.ts').BatchSnapshot[]} | {type: 'batch-result'; requestId: string; snapshot?: import('./terminal-batch.ts').BatchSnapshot; history?: import('./terminal-batch.ts').BatchSnapshot[]; deleted?: boolean; cleared?: number} | TerminalControlFrame | ControlResponse
  | { type: 'agent-trace'; serviceId: string; entries: import('./agent-trace-store.ts').AgentTraceEntry[] }
  | TerminalHelloFrame
  | TerminalAttachedFrame
  | TerminalOutputFrame
  | TerminalErrorFrame
  | TerminalStatusFrame
  | TerminalOpenRequestFrame

/** 这两个名字的形状由 contracts.ts 唯一持有；此处只做协议命名下的再导出。 */
export type { SshForwardView, SshTrustChallenge }
export type { ControlRequestV2 } from './control-contract.ts'
export interface ControlResponseV2 {
  version: 2
  kind: 'response' | 'progress'
  requestId: string
  ok: boolean
  result?: Record<string, unknown>
  error?: { code: string; message: string }
}
export interface ConversationEventV2 {
  version: 2
  kind: 'event'
  epoch: string
  sequence: number
  change: Record<string, unknown>
}
export interface ConversationSnapshotV2 {
  version: 2
  kind: 'snapshot'
  requestId?: string
  epoch: string
  sequence: number
  snapshot: TerminalHelloFrame & { operations: import('./foundation/operation-store.ts').OperationRecord[]; batch?: import('./terminal-batch.ts').BatchSnapshot; batchHistory?: import('./terminal-batch.ts').BatchSnapshot[]; openRequests?: string[] }
}
/** 只读日志旁路的状态形状归属 `contracts.ts`；这里再导出以保持既有 importer 不变。 */
export type { TerminalLogPhase, TerminalLogState } from './contracts.ts'

export interface RosterService { log?: TerminalLogState; trustChallenge?: SshTrustChallenge; recovery?: import('./contracts.ts').ServiceSnapshot['recovery']; commandRisk?: import('./contracts.ts').CommandRiskNotice; status?: 'offline' | 'connecting' | 'online' | 'error'; error?: string; control?: { mode: 'idle' | 'human' | 'agent'; version: number; needsRead: boolean }; id: string; name?: string; type?: string; host?: string; port?: number; user?: string; shellGeneration?: number; engine?: boolean; containerId?: string; containerName?: string; namespace?: string; authKind?: 'password' | 'publickey' | 'keyboard-interactive'; jump?: { host: string; port?: number; user?: string; authKind?: 'password' | 'publickey' | 'keyboard-interactive' }; forwards?: SshForwardView[] }
/** 已知主机指纹变化时随错误返回的对比信息：hop 决定是目标机还是跳板机。 */
export interface SshHostKeyChange { hop: 'jump' | 'target'; host: string; port: number; user: string; known?: string; received?: string }

/**
 * 注册表里存在、但载荷形状由运行时校验决定的旧帧。
 *
 * 这些帧以前没进 `ControlRequest`，于是浏览器发来的 workspace.* / conversation.snapshot
 * 在类型上「不存在」，只能靠运行时兜。现在统一由 type 收口；具体字段仍由
 * `control-contract.ts` 的 validate 负责，不在这里静态化。
 */
type LegacyFrame<T extends string> = T extends T ? { type: T; requestId: string } & Record<string, unknown> : never
type RegisteredLegacyFrame = LegacyFrame<
  | 'workspace-tree-get' | 'workspace-tree-createFolder' | 'workspace-tree-renameFolder'
  | 'workspace-tree-renameConnection' | 'workspace-tree-deleteFolder' | 'workspace-tree-move'
  | 'workspace-tree-cloneConnection' | 'workspace-tree-remove-connection' | 'workspace-tree-updateConnection'
  | 'workspace-list-preferences' | 'workspace-view' | 'workspace-migration-retry' | 'conversation-snapshot'
>

export type ControlRequest =
  | ({ type: 'files-request'; requestId: string; serviceId: string } & import('./files/contracts.ts').FileRequest)
  | { type: 'operation-list'; requestId: string; serviceId?: string }
  | { type: 'operation-get'; requestId: string; operationId: string }
  | { type: 'operation-retry-persistence'; requestId: string }
  | { type: 'activate-conversation' }
  | {type: 'ssh-history' | 'ssh-history-delete' | 'ssh-password-forget'; requestId: string; profileId?: string}
  | {type: 'batch-start'; requestId: string; serviceIds: string[]; command: string; confirmed?: boolean}
  | {type: 'batch-cancel'; requestId: string; batchId: string}
  | {type: 'batch-delete'; requestId: string; batchId: string}
  | {type: 'batch-clear'; requestId: string}
  | { type: 'active-terminal'; serviceId?: string }
  | { type: 'takeover' | 'hand-back'; requestId: string; serviceId: string }
  | { type: 'test-ssh-connection'; requestId: string; host: string; port?: number; user?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; fingerprint?: string }
  | { type: 'create-ssh-session'; requestId: string; host: string; port?: number; user?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; name?: string }
  | { type: 'test-docker-engine'; requestId: string }
  | { type: 'docker-containers'; requestId: string; serviceId?: string; engine?: boolean; host?: string; port?: number; user?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; name?: string }
  | { type: 'create-docker-session'; requestId: string; engine?: boolean; host?: string; port?: number; user?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; name?: string; containerId?: string; containerName?: string }
  | { type: 'confirm-ssh-host'; requestId: string; serviceId: string; fingerprint: string; challengeId?: string; attempt?: number; generation?: number }
  | { type: 'trust-ssh-host'; requestId: string; host: string; port: number; user: string; fingerprint: string }
  | { type: 'close-service'; requestId: string; serviceId?: string; serviceIds?: string[] }
  | { type: 'reconnect'; requestId: string; serviceId: string; password?: string; jumpCredential?: string; rememberPassword?: boolean; target?: unknown; containerId?: string; containerName?: string }
  | { type: 'clone-service'; requestId: string; serviceId: string }
  | { type: 'start-ssh-forward'; requestId: string; serviceId: string; localPort: number; targetHost: string; targetPort: number }
  | { type: 'stop-ssh-forward'; requestId: string; serviceId: string; localPort: number }
  | RegisteredLegacyFrame
export type ControlResponse =
  | { type: 'files-result'; requestId: string; result: unknown }
  | { type: 'files-update'; task: import('./files/contracts.ts').FileTask }
  | { type: 'operation-list-result'; requestId: string; records: import('./foundation/operation-store.ts').OperationRecord[] }
  | { type: 'operation-get-result'; requestId: string; record?: import('./foundation/operation-store.ts').OperationRecord }
  | { type: 'operation-retry-result'; requestId: string; success: boolean }
  | { type: 'operation-update'; record: import('./foundation/operation-store.ts').OperationRecord }
  | {type:'ssh-history-result'; requestId:string; sshProfiles:import('./ssh-profiles.ts').SshProfile[]; passwordStorage:boolean; warning?:string}
  | { type: 'command-risk'; serviceId: string; notice: import('./contracts.ts').CommandRiskNotice }
  | { type: 'ssh-test-result'; requestId: string; success: true }
  | { type: 'ssh-host-trust-result'; requestId: string; success: true }
  | { type: 'docker-engine-test-result'; requestId: string; success: true }
  | { type: 'reconnected'; requestId: string; serviceId: string; newSession: boolean; passwordSaved?: boolean; warning?: string }
  | { type: 'created'; requestId: string; warning?: string; service: RosterService }
  | { type: 'closed'; requestId: string; serviceId: string; serviceIds?: string[] }
  | { type: 'request-error'; confirmationRequired?: boolean; requestId: string; message: string; hostKey?: SshHostKeyChange; serviceId?: string; diagnostic?: Record<string, unknown>; authRequired?: boolean }
  | { type: 'roster-update'; warning?: string; services: RosterService[] }
  | { type: 'docker-containers-response'; requestId: string; containers: { id: string; name: string; image: string; status: string }[] }
  | { type: 'ssh-forward-result'; requestId: string; serviceId: string; forwards: SshForwardView[] }
