export type ControlMode = 'idle' | 'agent' | 'human'
export interface ControlSnapshot { mode: ControlMode; version: number; needsRead: boolean }
export interface Lease { owner: unknown; version: number; signal: AbortSignal }
export class TakenOverError extends Error {
  serviceId?: string
  runId?: string
  constructor() { super('Terminal taken over by human'); this.name = 'TakenOverError' }
}

/** Stop a caller's wait without cancelling the shared shell or connection. */
export async function waitWithSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: () => void = () => undefined
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason ?? new Error('Operation cancelled'))
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })])
  } finally { signal.removeEventListener('abort', abort) }
}

/** Host-only identities and epochs prevent approval/queue races from writing late. */
export class TerminalControl {
  private mode: ControlMode = 'idle'
  private owner: unknown
  private version = 0
  private revoked = new AbortController()
  private needsRead = false
  private readers = new Set<unknown>()
  private historyReaders = new Set<unknown>()
  private closed = false
  private readonly changed: (snapshot: ControlSnapshot) => void
  constructor(changed: (snapshot: ControlSnapshot) => void) { this.changed = changed }
  snapshot(): ControlSnapshot { return { mode: this.mode, version: this.version, needsRead: this.needsRead } }
  acquire(owner: unknown): Lease {
    if (this.closed) throw new Error('Terminal closed')
    if (owner == null) throw new Error('Host agent identity is unavailable')
    if (this.mode === 'human') throw new TakenOverError()
    if (this.mode === 'agent' && this.owner !== owner) throw new Error('Terminal is controlled by another agent')
    if (this.mode === 'idle') { this.mode = 'agent'; this.owner = owner; this.changed(this.snapshot()) }
    return { owner, version: this.version, signal: this.revoked.signal }
  }
  check(lease: Lease, write = true): void {
    if (this.closed) throw new Error('Terminal closed')
    if (lease.signal.aborted || lease.version !== this.version || this.mode !== 'agent' || lease.owner !== this.owner) throw new TakenOverError()
    if (write && this.needsRead && !this.readers.has(lease.owner)) throw new Error('Read terminal output after human input before writing')
    if (write && this.needsRead && !this.historyReaders.has(lease.owner)) throw new Error('Read remote_history after human input before writing')
  }
  read(owner: unknown): void { if (owner != null) this.readers.add(owner) }
  readHistory(owner: unknown): void { if (owner != null) this.historyReaders.add(owner) }
  close(): void {
    this.closed = true
    this.owner = undefined
    this.readers.clear()
    this.revoked.abort(new Error('Terminal closed'))
  }
  takeover(): void {
    this.mode = 'human'; this.owner = undefined; this.version++
    this.needsRead = true; this.readers.clear(); this.historyReaders.clear()
    const previous = this.revoked; this.revoked = new AbortController()
    previous.abort(new TakenOverError())
    this.changed(this.snapshot())
  }
  humanInput(): void {
    if (this.mode !== 'human') this.takeover()
    else { this.needsRead = true; this.readers.clear(); this.historyReaders.clear() }
  }
  handBack(): void {
    if (this.mode !== 'human') return
    this.mode = 'idle'; this.changed(this.snapshot())
  }
  release(lease: Lease): void {
    this.check(lease, false)
    this.owner = undefined; this.mode = 'idle'; this.version++
    this.revoked.abort(new Error('Agent released terminal'))
    this.revoked = new AbortController(); this.changed(this.snapshot())
  }
}
