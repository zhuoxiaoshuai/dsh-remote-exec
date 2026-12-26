import { CommandHistory } from '../command-history.ts'
import { TerminalControl, type ControlSnapshot } from '../terminal-control.ts'
import { TerminalTranscript } from '../terminal-transcript.ts'
import type { RemoteExecSession } from '../adapter.ts'
import type { ConnectionRuntime } from './connection-coordinator.ts'
import type { TunnelService } from './tunnel-service.ts'
import { isSavedDocker, isSavedDockerEngine, isSavedDockerSsh, isSavedSsh, type SavedConnection } from '../connection-store.ts'
import type { EditableConnection, ServiceSnapshot, ServiceStatus, TerminalLogState } from '../contracts.ts'
export { executionLaneFor, type OccupancyState } from './execution-lane.ts'

/** 在线会话的目标描述；连接、文件和观测都只读这一份。 */
export interface SessionSpec {
  id: string
  name?: string
  baseName?: string
  endpoint: string
  adapter?: string
  host?: string
  port?: number
  user?: string
  engine?: boolean
  containerId?: string
  containerName?: string
}

/** 交互任务在会话对象上只保留「当前那一个」，收口后不再代表现状。 */
export interface InteractiveRun {
  id: string
  owner: unknown
  status: 'queued' | 'running' | 'completed' | 'failed' | 'taken-over' | 'interrupted'
  startCursor: number
  exitCode?: number | null
  error?: string
}

/** 一个 service id 的运行态：串行链、终端转录、控制权与生命周期都在这里。 */
export interface SessionState extends ConnectionRuntime {
  terminalAttached?: RemoteExecSession
  history: CommandHistory
  lastUsed: number
  spec: SessionSpec
  /** 在线会话实际使用的保存配置；编辑只改变 desired record，不篡改已派发目标。 */
  activeConnection?: SavedConnection
   /** 在线编辑后的新目标；自动重连与旧会话丢失后的下一次连接都从这里安装。 */
  pendingSpec?: SessionSpec
  /** Serialization chain: one exec at a time per session. */
  tail: Promise<unknown>
  /** Rolling terminal transcript: every byte the PTY emitted, in order. */
  terminal: TerminalTranscript
  cursor: number
  control: TerminalControl
  job?: InteractiveRun
  executing?: boolean
  tunnels?: TunnelService
  /** 只读日志旁路的 UI 状态；与 PTY、租约、command history 完全无关。 */
  log?: TerminalLogState
}

/**
 * 会话注册表的对外依赖：注册表只判断「谁存在、谁可编辑」，
 * 统计与广播留在编排层，避免基础设施反向依赖 service.ts。
 */
export interface SessionRegistryPort {
  /** 下一次访问序号（单调递增，供 active/lastUsed 排序）。 */
  usage(): number
  emitControl(serviceId: string, control: ControlSnapshot): void
  emitRoster(): void
}

/**
 * SessionRegistry — 运行态与保存记录的权威归属。
 *
 * 这里只有两类事实：内存中的 `states`（每个 service id 一份 SessionState）
 * 和 `records`（持久化的连接配置）。两者的创建、查找与摘除都经过本类，
 * 编排层只做流程与快照投影，不再自行持有 map。
 */
export class SessionRegistry {
  readonly states = new Map<string, SessionState>()
  readonly records = new Map<string, SavedConnection>()
  /** 创建流程未提交前的 id：尚未落盘、不得出现在名册与树里。 */
  readonly creating = new Set<string>()
  readonly recovery = new Map<string, ServiceSnapshot['recovery']>()
  readonly restorePending = new Set<string>()
  /** 本进程内尚未成功建立过会话的保存连接：视口激活不得隐式连接，首次连接必须由用户发起。 */
  readonly manualConnect = new Set<string>()

  constructor(private readonly port: SessionRegistryPort) {}

  ensureState(spec: SessionSpec): SessionState {
    let state = this.states.get(spec.id)
    if (!state) {
      state = {
        history: new CommandHistory(),
        lastUsed: this.port.usage(),
        spec,
        status: 'offline',
        generation: 0,
        shellGeneration: 0,
        queueGeneration: 0,
        lifetime: new AbortController(),
        tail: Promise.resolve(),
        terminal: new TerminalTranscript(),
        cursor: 0,
        control: new TerminalControl(control => this.port.emitControl(spec.id, control)),
      }
      this.states.set(spec.id, state)
    }
    return state
  }

  /** 运行态查询：不存在或已关闭都视为「不再可用」。 */
  state(id: string): SessionState {
    const found = this.states.get(id)
    if (!found || found.lifetime.signal.aborted) throw new Error(`Unknown or closed service: ${id}`)
    return found
  }

  statusOf(id: string): ServiceStatus {
    return this.states.get(id)?.status ?? 'offline'
  }

  requiresManualConnect(id: string): boolean {
    return this.manualConnect.has(id)
  }

  beginCreation(id: string): void {
    this.creating.add(id)
  }

  connectionOf(id: string): SavedConnection | undefined {
    return this.records.get(id)
  }

  adapterOf(id: string): string | undefined {
    return this.states.get(id)?.spec.adapter
  }

  setEndpoint(id: string, endpoint: string): void {
    this.state(id).spec.endpoint = endpoint
  }

  /** 回执里的 rec/state 是名册的一部分：变化必须触发一次广播。 */
  markRecovery(id: string, value?: ServiceSnapshot['recovery']): void {
    const previous = this.recovery.get(id)
    if (value) this.recovery.set(id, value)
    else this.recovery.delete(id)
    if (previous !== value) this.port.emitRoster()
  }

  /** 可编辑的连接配置；凭据等敏感字段永不进入快照。 */
  editable(): EditableConnection[] {
    const result: EditableConnection[] = []
    for (const row of this.records.values()) {
      const status = this.states.get(row.id)?.status
      if (!isSavedSsh(row) && !isSavedDocker(row)) {
        const target = (row as { target?: unknown }).target
        result.push({
          id: row.id, name: row.name, type: row.type, status,
          ...(target && typeof target === 'object' && !Array.isArray(target) ? { target: target as Record<string, string> } : {}),
        })
        continue
      }
      if (isSavedDockerEngine(row)) {
        result.push({ id: row.id, name: row.name, type: row.type, status, engine: true, containerId: row.containerId, containerName: row.containerName })
        continue
      }
      result.push({
        id: row.id, name: row.name, type: row.type, status,
        engine: isSavedDockerSsh(row) ? false : undefined,
        host: row.host, port: row.port, user: row.user, authKind: row.authKind,
        identityFile: row.identityFile, passwordAuth: row.passwordAuth,
        ...(row.jump ? { jump: row.jump } : {}),
        ...(isSavedDockerSsh(row) ? { containerId: row.containerId, containerName: row.containerName } : {}),
      })
    }
    return result
  }
}
