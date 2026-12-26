/**
 * Transport adapter seam. SSH and Docker register here; a new kind is another
 * RemoteExecAdapter in the service adapter table.
 */
import type { Duplex } from 'node:stream'
import type { ParsedKey } from 'ssh2'
import type { FileHandle } from './files/contracts.ts'

/** 低于这个行数只给原文，不给摘要：短输出本身就在上下文预算内，摘要只是噪声。 */
export const STATS_SUMMARY_MIN_LINES = 20

/** 一次执行全程的统计，基于收到的所有输出，不受截断窗口影响。 */
export interface ExecStats {
  /** 逻辑行数（不是视觉折行）。 */
  lines: number
  /** 疑似错误行数；启发式，可能误报。 */
  errorHits: number
  /** 前几条错误行原文，单行已截到 200 字符。 */
  errorSamples: string[]
}

/** Final bounded result of one command execution. */
export interface ExecOutcome {
  output: string
  exitCode: number | null
  timedOut?: boolean
  truncated?: boolean
  /** 截断时被省略的字符数（下界，精确值拿不到时不填）。让调用方知道「漏了多少」再决定是否收窄查询。 */
  omittedChars?: number
  /** 全程统计：截断后仍能告诉模型「一共跑了多少、里面有多少错误行」。 */
  stats?: ExecStats
}

export interface SessionLifecycleEvent {
  type: 'closed' | 'error'
  error?: Error
}

export type SshHopName = 'jump' | 'target'
export type SshConnectAuth = 'password' | 'publickey' | 'keyboard-interactive' | 'default-keys'

/** Private connection material passed by the service to a host-only adapter. */
export interface RemoteExecConnectOptions {
  password?: string
  /** Key passphrase. Never treated as the SSH password. */
  passphrase?: string
  /** Answer for a single keyboard-interactive prompt. Not a password auth. */
  keyboardInteractive?: string
  authKind?: SshConnectAuth
  hop?: SshHopName
  privateKeys?: Array<{ path: string; value: Buffer | ParsedKey }>
  /** Already-open channel. The second SSH hop rides this instead of a new TCP socket. */
  sock?: Duplex
  /** One jump. The target client is what PTY, exec and Docker use. */
  jump?: { endpoint: string; options: RemoteExecConnectOptions }
  /** Return false to reject a server key. The adapter passes a SHA-256 fingerprint plus the raw key blob. */
  verifyHostKey?: (fingerprint: string, rawKey: Buffer) => boolean
  /** Session token for overlay adapters. Kept out of the endpoint so it never leaks through error text. */
  token?: string
  origin?: string
  onPhase?: (phase: 'handshake' | 'probe' | 'online' | 'disconnected') => void
}

/** One shared command-execution channel over a remote transport. */
export interface RemoteExecSession {
  /**
   * Optional live streaming: the adapter pushes output chunks as the command
   * runs (before `exec` resolves). Used to mirror output onto attached
   * console terminals in near-real-time.
   */
  setOutputHandler?(handler: (chunk: { stream: 'stdout' | 'stderr'; text: string }) => void): void
  /** Notify the owner when a transport becomes unusable while idle or active. */
  setLifecycleHandler?(handler: (event: SessionLifecycleEvent) => void): void
  /** Run one command to completion; resolve with the bounded result. */
  exec(command: string, opts?: { timeoutMs?: number; maxOutputChars?: number; signal?: AbortSignal }): Promise<ExecOutcome>
  /** Interactive keystrokes from the human terminal (same session the agent uses). */
  /** Stop tracking a command without interrupting the foreground program. */
  detachExec?(reason?: Error): void
  input(data: string): void
  resize(cols: number, rows: number): void
  close(): Promise<void>
  /** Open a direct-tcpip channel on the SSH client this session already holds. */
  openForward?(host: string, port: number): Promise<Duplex>
}

/** A transport adapter. SSH, Docker and optional overlays share the same terminal lifecycle. */
export interface RemoteExecAdapter {
  kind: string
  readonly capabilities?: readonly ('terminal' | 'command' | 'discovery' | 'tunnel' | 'files')[]
  /** Own a transport without creating its interactive terminal. */
  openRuntime?(endpoint: string, signal?: AbortSignal, options?: RemoteExecConnectOptions): Promise<RemoteExecRuntime>
  /** Open a command session for the given endpoint. */
  connect(endpoint: string, signal?: AbortSignal, options?: RemoteExecConnectOptions): Promise<RemoteExecSession>
}

/** Shared connection owner. Closing a capability does not close its siblings. */
export interface RemoteExecRuntime extends RemoteExecSession {
  readonly terminalReady: boolean
  ensureTerminal(): Promise<void>
  openFiles(): Promise<FileHandle>
  /**
   * Open a one-shot PTY channel on the transport this runtime already owns.
   * Used only when the shared shell is occupied; callers close it when the command ends.
   * Adapters that cannot provide one omit this method (the caller keeps the occupied error).
   */
  openChannel?(signal?: AbortSignal): Promise<RemoteExecSession>
}

/** Suffix appended when output or a transcript was cut to fit its cap. */
export const TRUNCATED_MARKER = '\n…(truncated)'

/**
 * 单次命令保留输出的默认上限。Config、执行引擎与 PTY 传输共用这一份，
 * 避免配置、README 与适配器兜底各写一个数（曾经分别是 4k、4k 与 40k）。
 */
export const DEFAULT_MAX_OUTPUT_CHARS = 4_000

/** Canonical cancellation error shared by the service and the adapters. */
export function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' })
}

/**
 * 打开运行时并确保终端就绪；SSH 与 Docker 的 connect 共用这一条路径。
 * 任何失败或中止都会关闭已创建的运行时，避免半开连接泄漏。
 */
export async function openReadyRuntime(
  open: () => Promise<RemoteExecRuntime>,
  signal?: AbortSignal,
): Promise<RemoteExecRuntime> {
  const runtime = await open()
  let abort: (() => void) | undefined
  try {
    await Promise.race([runtime.ensureTerminal(), new Promise<never>((_resolve, reject) => {
      abort = () => {
        void runtime.close().catch(error => {
          console.warn(`[remote-exec] 中止连接时释放运行时失败: ${error instanceof Error ? error.message : String(error)}`)
        })
        reject(abortError())
      }
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })])
    return runtime
  } catch (error) {
    await runtime.close()
    throw error
  } finally {
    if (abort) signal?.removeEventListener('abort', abort)
  }
}
