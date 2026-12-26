export type ControlMode = 'idle' | 'agent' | 'human'
export interface ControlSnapshot { mode: ControlMode; version: number; needsRead: boolean }
export interface Lease { owner: unknown; version: number; signal: AbortSignal }
export class TakenOverError extends Error {
  serviceId?: string
  runId?: string
  constructor(message = 'Terminal taken over by human') { super(message); this.name = 'TakenOverError' }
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
  /** 每次 acquire 都产生独立句柄，重复释放不能消耗其他并发命令的租约。 */
  private leases = new Map<Lease, unknown>()
  private readers = new Set<unknown>()
  private historyReaders = new Set<unknown>()
  private closed = false
  private readonly changed: (snapshot: ControlSnapshot) => void
  constructor(changed: (snapshot: ControlSnapshot) => void) { this.changed = changed }
  snapshot(): ControlSnapshot { return { mode: this.mode, version: this.version, needsRead: this.needsRead } }
  /** Current agent holder identity while mode==='agent' (used to detect another AI session). */
  holder(): unknown { return this.mode === 'agent' ? this.owner : undefined }
  acquire(owner: unknown): Lease {
    if (this.closed) throw new Error('Terminal closed')
    if (owner == null) throw new Error('Host agent identity is unavailable')
    if (this.mode === 'human') throw new TakenOverError()
    if (this.mode === 'agent' && this.owner !== owner) throw new Error('Terminal is controlled by another agent')
    if (this.mode === 'idle') { this.mode = 'agent'; this.owner = owner; this.changed(this.snapshot()) }
    const lease = { owner, version: this.version, signal: this.revoked.signal }
    this.leases.set(lease, owner)
    return lease
  }
  /** 本租约之外是否还有同 owner 的引用；有则本次释放只能减计数。 */
  sharedBy(lease: Lease): boolean {
    return this.mode === 'agent' && this.owner === lease.owner && [...this.leases.values()].filter(owner => owner === lease.owner).length > 1
  }
  check(lease: Lease, write = true): void {
    if (this.closed) throw new Error('Terminal closed')
    if (!this.leases.has(lease) || lease.signal.aborted || lease.version !== this.version || this.mode !== 'agent' || lease.owner !== this.owner || this.leases.get(lease) !== lease.owner) throw new TakenOverError()
    if (write && this.needsRead && !this.readers.has(lease.owner)) throw new Error('Read terminal output after human input before writing')
    if (write && this.needsRead && !this.historyReaders.has(lease.owner)) throw new Error('Read remote_history after human input before writing')
  }
  read(owner: unknown): void { if (owner != null) this.readers.add(owner) }
  readHistory(owner: unknown): void { if (owner != null) this.historyReaders.add(owner) }
  close(): void {
    this.closed = true
    this.owner = undefined
    this.leases.clear()
    this.readers.clear()
    this.revoked.abort(new Error('Terminal closed'))
  }
  takeover(): void {
    this.mode = 'human'; this.owner = undefined; this.version++
    this.leases.clear()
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
    this.mode = 'idle'; this.leases.clear(); this.changed(this.snapshot())
  }
  /** 减一份引用；返回 true 表示本次真的交还了终端。重复或失效句柄无副作用。 */
  release(lease: Lease): boolean {
    if (!this.leases.has(lease)) return false
    this.check(lease, false)
    this.leases.delete(lease)
    if (this.leases.size > 0) return false
    this.owner = undefined; this.mode = 'idle'; this.version++
    // 用 TakenOverError 收口：并发等待者拿到的是带 serviceId 的已知错误，不是裸字符串。
    this.revoked.abort(new TakenOverError('Terminal released; re-read the terminal before retrying'))
    this.revoked = new AbortController(); this.changed(this.snapshot())
    return true
  }
}
