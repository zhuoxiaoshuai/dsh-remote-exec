/**
 * Transport adapter seam. SSH and Docker register here; a new kind is another
 * RemoteExecAdapter in the service adapter table.
 */

/** Final bounded result of one command execution. */
export interface ExecOutcome {
  output: string
  exitCode: number | null
  timedOut?: boolean
  truncated?: boolean
}

export interface SessionLifecycleEvent {
  type: 'closed' | 'error'
  error?: Error
}

/** Private connection material passed by the service to a host-only adapter. */
export interface RemoteExecConnectOptions {
  password?: string
  privateKeys?: Array<{ path: string; value: Buffer }>
  /** Return false to reject a server key. The adapter passes a SHA-256 fingerprint. */
  verifyHostKey?: (fingerprint: string) => boolean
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
}

/** A transport adapter. SSH, Docker and optional overlays share the same terminal lifecycle. */
export interface RemoteExecAdapter {
  kind: string
  /** Open a command session for the given endpoint. */
  connect(endpoint: string, signal?: AbortSignal, options?: RemoteExecConnectOptions): Promise<RemoteExecSession>
}

/** Suffix appended when output or a transcript was cut to fit its cap. */
export const TRUNCATED_MARKER = '\n…(truncated)'

/** Canonical cancellation error shared by the service and the adapters. */
export function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' })
}
