import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { remoteExecSessionDir } from '../dsh-home.ts'
import { join } from 'node:path'
import { atomicWriteAsync } from './atomic-json.ts'
import { acquireLockFile, type LockFileHandle } from './file-lock.ts'

export type OperationPhase = 'queued' | 'checking' | 'awaitingApproval' | 'running' | 'settled'
export type OperationOutcome = 'succeeded' | 'failed' | 'cancelled' | 'not-run' | 'unknown'
export interface OperationDraft {
  originConversationId?: string
  actorKey: string
  entrypoint: string
  requestKey: string
  serviceId: string
  generation: number
  targetRevision: string
  kind: string
  payload: unknown
  purpose?: string
  /** 命令摘要（只读回执展示用）；结构性载荷仍只进 parameterDigest，不随回执下发。 */
  commandPreview?: string
  /** 同一次业务任务下的执行记录共用；工具入口缺省时会生成。 */
  taskId?: string
  /** 在源连接传输的临时副通道上执行（不写共享终端）；仅用于回执展示与重复回放。 */
  via?: 'temporary'
}
export interface OperationRecord extends Omit<OperationDraft, 'payload'> {
  id: string
  conversationId: string
  parameterDigest: string
  revision: number
  phase: OperationPhase
  dispatch: 'not-started' | 'attempted' | 'acknowledged'
  outcome?: OperationOutcome
  createdAt: string
  settledAt?: string
  exitCode?: number | null
  reason?: string
  outputStart?: number
  outputEnd?: number
  resourceId?: string
  persistence: 'saved' | 'pending'
  /** File task details are part of the receipt, not a second lifecycle store. */
  fileDetails?: unknown
  /** 终态输出摘要；终端关闭后仍可按任务编号回看，不保存完整终端缓冲。 */
  outputPreview?: string
  commandPreview?: string
}
export interface OperationResult {
  outcome: OperationOutcome
  exitCode?: number | null
  reason?: string
  outputStart?: number
  outputEnd?: number
  resourceId?: string
  fileDetails?: unknown
  outputPreview?: string
}
/**
 * 批量准备结果：单条校验/冲突/容量/写盘失败按条目返回 error。
 * 与逐条 create+transition 相比，新回执在一次写入里从 queued 推进到 checking；
 * 写盘失败时整批回滚，但已经存在的重复请求仍按逐条语义正常返回。
 */
export type OperationPreparation =
  | { record: OperationRecord; duplicate: boolean }
  | { error: Error }
/**
 * Replay window for evicted receipts. Duplicate submissions and retries happen
 * within minutes, so a week is far longer than any real replay window; keeping
 * keys forever turned the bounded ledger into a permanent hard failure once it
 * filled up. After this window the same request key is admitted as new work.
 */
export const TOMBSTONE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const LOCK_STALE_MS = 30_000
const DEFAULT_DETAIL_FLUSH_MS = 250
/** Compact deduplication ledger row: the receipt may be evicted, but its request key must never replay. */
export interface OperationTombstone {
  id: string
  actorKey: string
  entrypoint: string
  requestKey: string
  serviceId: string
  generation: number
  targetRevision: string
  kind: string
  parameterDigest: string
  outcome: OperationOutcome
  settledAt: string
  taskId?: string
  exitCode?: number | null
  reason?: string
  outputStart?: number
  outputEnd?: number
  resourceId?: string
  fileDetails?: unknown
  outputPreview?: string
  commandPreview?: string
  via?: 'temporary'
}
export interface OperationStoreOptions {
  directory?: string
  maxRecords?: number
  /** Deduplication ledger capacity; it is separate from the receipt capacity and outlives eviction. */
  maxTombstones?: number
  persistent?: boolean
  /** Dependency injection for controlled persistence failure acceptance. */
  writer?: (path: string, contents: string) => Promise<void>
  /** Test-only interleaving seam around stale recovery; production callers leave it unset. */
  recoveryHook?: (stage: 'beforeClaim' | 'claimed', path: string) => Promise<void>
  /** Test-only read seam so an occupied/unreadable receipt file can be reproduced deterministically. */
  reader?: (path: string) => Promise<string>
  /** Progress details are coalesced before the next full-ledger write. */
  detailFlushMs?: number
  /** 判定锁持有进程是否仍存活；测试用它复现 Windows 上 pid 被复用的场景。 */
  isProcessAlive?: (pid: number) => boolean
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  throw new Error('OPERATION_INVALID: payload must be JSON')
}
function required(value: string): void {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) throw new Error('OPERATION_INVALID: invalid identity')
}

/** 锁持有者存活判定：ESRCH 视为已退出；其余错误（如 EPERM）保守视为仍存活。 */
function defaultProcessAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
}

/** One application-owned writer per conversation. No method dispatches remote I/O. */
export class OperationStore {
  readonly path: string
  readonly conversationId: string
  private records = new Map<string, OperationRecord>()
  private tombstones = new Map<string, OperationTombstone>()
  private requestKeys = new Map<string, string>()
  private tombstoneIds = new Map<string, string>()
  private detailDirty = new Set<string>()
  private detailTimer?: ReturnType<typeof setTimeout>
  private readonly detailFlushMs: number
  private listeners = new Set<(record: OperationRecord) => void>()
  private tail: Promise<unknown> = Promise.resolve()
  private loaded = false
  private lock?: LockFileHandle
  private readonly limit: number
  private readonly tombstoneLimit: number
  private readonly writer: (path: string, contents: string) => Promise<void>
  private readonly persistent: boolean
  private readonly recoveryHook?: (stage: 'beforeClaim' | 'claimed', path: string) => Promise<void>
  private readonly reader: (path: string) => Promise<string>
  private readonly isProcessAlive: (pid: number) => boolean
  /** 读不出来时的可查询降级状态；有值时不再写盘，避免覆盖用户原文件。 */
  private degraded?: { code: string; message: string }

  constructor(conversationId = 'workspace', options: OperationStoreOptions = {}) {
    required(conversationId)
    this.conversationId = conversationId
    this.limit = options.maxRecords ?? 2000
    if (!Number.isSafeInteger(this.limit) || this.limit < 1) throw new Error('OPERATION_INVALID: invalid capacity')
    // The ledger only needs the request key and digest, so it can hold several receipt generations.
    this.tombstoneLimit = options.maxTombstones ?? this.limit * 4
    if (!Number.isSafeInteger(this.tombstoneLimit) || this.tombstoneLimit < 1) throw new Error('OPERATION_INVALID: invalid deduplication capacity')
    this.persistent = options.persistent ?? true
    this.writer = this.persistent ? options.writer ?? atomicWriteAsync : async () => {}
    this.recoveryHook = options.recoveryHook
    this.reader = options.reader ?? (path => readFile(path, 'utf8'))
    this.detailFlushMs = options.detailFlushMs ?? DEFAULT_DETAIL_FLUSH_MS
    if (!Number.isSafeInteger(this.detailFlushMs) || this.detailFlushMs < 1) throw new Error('OPERATION_INVALID: invalid detail persistence interval')
    this.isProcessAlive = options.isProcessAlive ?? defaultProcessAlive
    this.path = join(options.directory ?? remoteExecSessionDir(conversationId, 'operations'), conversationId === 'workspace' ? 'operations.json' : createHash('sha256').update(conversationId).digest('hex') + '.json')
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const result = this.tail.then(action)
    this.tail = result.catch(() => {})
    return result
  }
  private ready(): void { if (!this.loaded) throw new Error('OPERATION_STORE_NOT_LOADED') }
  private requireDurable(): void {
    if (this.degraded) throw new Error(`${this.degraded.code}: ${this.degraded.message}`)
  }
  private row(id: string): OperationRecord {
    this.ready()
    const record = this.records.get(id)
    if (!record) throw new Error('OPERATION_NOT_FOUND')
    return record
  }
  private emit(record: OperationRecord): void {
    for (const listener of this.listeners) { try { listener({ ...record }) } catch {} }
  }
  private async save(): Promise<void> {
    // 降级态禁止写盘：原文件可能仍有用户数据，覆盖比「暂不可用」代价大得多。
    if (this.degraded) return
    await this.writer(this.path, JSON.stringify({ version: 2, conversationId: this.conversationId, records: [...this.records.values()].map(row => ({ ...row, persistence: 'saved' })), tombstones: [...this.tombstones.values()] }))
    this.detailDirty.clear()
    for (const record of this.records.values()) {
      if (record.persistence === 'pending') { record.persistence = 'saved'; this.emit(record) }
    }
  }
  private async acquireLock(): Promise<void> {
    this.lock = await acquireLockFile(`${this.path}.lock`, {
      staleMs: LOCK_STALE_MS,
      isProcessAlive: this.isProcessAlive,
      recoveryHook: this.recoveryHook,
      locked: detail => new Error(`OPERATION_STORE_LOCKED: ${detail}`),
      changed: () => new Error('OPERATION_STORE_LOCK_CHANGED'),
    })
  }
  private async releaseLock(): Promise<void> {
    const handle = this.lock
    this.lock = undefined
    if (handle) await handle.release()
  }
  /** 读取失败的可查询状态；undefined 表示正常。 */
  degradation(): { code: string; message: string } | undefined { return this.degraded }
  /** 把读取失败收敛成降级状态而不是抛给调用方；原记录文件保留，已取得的锁会归还。 */
  private degrade(error: unknown): void {
    const raw = error instanceof Error ? error.message : String(error)
    const code = raw.split(':')[0]?.trim() || 'OPERATION_STORE_UNAVAILABLE'
    const message = code === 'OPERATION_STORE_LOCKED' ? '历史记录暂不可用：记录文件被其他进程占用'
      : code === 'OPERATION_STORE_UNREADABLE' ? '历史记录暂不可用：记录文件无法读取'
      : code === 'OPERATION_STORE_CORRUPT' ? '历史记录暂不可用：记录文件损坏，原文件已保留'
      : `历史记录暂不可用：${raw}`
    this.degraded = { code, message }
    console.warn(`[remote-exec] 操作记录降级 ${this.path}：${raw}`)
  }
  close(): Promise<void> {
    return this.serial(async () => {
      if (this.detailTimer) clearTimeout(this.detailTimer)
      this.detailTimer = undefined
      // Flush bounded progress/details before releasing ownership; a failed write still must not strand the lock.
      if (this.loaded && !this.degraded && (this.detailDirty.size || [...this.records.values()].some(row => row.persistence === 'pending'))) {
        try { await this.save() } catch { /* Known terminal evidence remains in memory; shutdown still releases resources. */ }
      }
      try { await this.releaseLock() } catch { /* 锁已易主或本就没拿到，关闭不应失败 */ }
      this.loaded = false
      this.records.clear()
      this.tombstones.clear()
      this.requestKeys.clear()
      this.tombstoneIds.clear()
      this.detailDirty.clear()
      this.listeners.clear()
    })
  }
  load(): Promise<void> {
    return this.serial(async () => {
      // 降级后再次调用 load 会重试读盘：锁持有者退出或文件恢复后不需要重启宿主。
      if (this.loaded && !this.degraded) return
      this.degraded = undefined
      await this.readFromDisk()
    })
  }
  private async readFromDisk(): Promise<void> {
    // 先置位：即便降级，ready()/list()/create() 也必须可用，不能因一条坏数据让插件整体不可用。
    this.loaded = true
    if (!this.persistent) return
    try { await this.acquireLock() } catch (error) { this.degrade(error); return }
    let contents: string
    try { contents = await this.reader(this.path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      this.degrade(new Error('OPERATION_STORE_UNREADABLE: receipt file cannot be read', { cause: error }))
      // 降级后不再写盘，必须归还锁；否则同实例 retryPersistence 会撞上自己留下的锁。
      await this.releaseLock().catch(() => {})
      return
    }
    const restored = new Map<string, OperationRecord>()
    let restoredTombstones = new Map<string, OperationTombstone>()
    try {
      const file = JSON.parse(contents)
      // Version 1 stored receipts only; version 2 adds the deduplication ledger.
      if ((file.version !== 1 && file.version !== 2) || file.conversationId !== this.conversationId || !Array.isArray(file.records)) throw new Error()
      const keys = new Set<string>()
      for (const value of file.records) {
        const record = value as OperationRecord
        for (const field of ['id', 'actorKey', 'entrypoint', 'requestKey', 'serviceId', 'targetRevision', 'kind', 'parameterDigest', 'createdAt'] as const) required(record[field])
        if (record.conversationId !== this.conversationId || !Number.isSafeInteger(record.generation) || record.generation < 0 || !Number.isSafeInteger(record.revision) || record.revision < 1 || !['queued', 'checking', 'awaitingApproval', 'running', 'settled'].includes(record.phase) || !['not-started', 'attempted', 'acknowledged'].includes(record.dispatch)) throw new Error()
        if (record.phase === 'settled' && !['succeeded', 'failed', 'cancelled', 'not-run', 'unknown'].includes(record.outcome!)) throw new Error()
        if (record.resourceId !== undefined) required(record.resourceId)
        if (record.taskId !== undefined && (typeof record.taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(record.taskId))) throw new Error()
        if (record.outputPreview !== undefined && (typeof record.outputPreview !== 'string' || record.outputPreview.length > 4096)) throw new Error()
        if (record.commandPreview !== undefined && (typeof record.commandPreview !== 'string' || record.commandPreview.length > 2000)) throw new Error()
        if (record.via !== undefined && record.via !== 'temporary') throw new Error()
        const key = this.key(record)
        if (keys.has(key) || restored.has(record.id)) throw new Error()
        keys.add(key)
        restored.set(record.id, { ...record, persistence: 'saved' })
      }
      restoredTombstones = this.readTombstones(file.version >= 2 ? file.tombstones : undefined)
    } catch (error) {
      this.degrade(new Error('OPERATION_STORE_CORRUPT: original file preserved', { cause: error }))
      // 原文件保留且不再写盘，锁同样要释放，重试才能重新读取。
      await this.releaseLock().catch(() => {})
      return
    }
    this.records = restored
    this.tombstones = restoredTombstones
    this.requestKeys = new Map([...restored.values()].map(row => [this.key(row), row.id]))
    this.tombstoneIds = new Map([...restoredTombstones.values()].map(row => [row.id, this.key(row)]))
    this.detailDirty.clear()
    let recovered = false
    for (const record of this.records.values()) {
      if (record.phase === 'settled') continue
      record.phase = 'settled'
      record.outcome = record.dispatch === 'not-started' ? 'not-run' : 'unknown'
      record.reason = 'HOST_RESTARTED'
      record.settledAt = new Date().toISOString()
      record.revision++
      recovered = true
    }
    if (recovered) try { await this.save() } catch { /* 重启收尾写不进去不影响本次读取 */ }
  }
  private key(row: Pick<OperationDraft, 'actorKey' | 'entrypoint' | 'requestKey'>): string { return JSON.stringify([row.actorKey, row.entrypoint, row.requestKey]) }
  private digest(draft: OperationDraft): string {
    return createHash('sha256').update(canonical({ serviceId: draft.serviceId, generation: draft.generation, targetRevision: draft.targetRevision, kind: draft.kind, payload: draft.payload, purpose: draft.purpose ?? null })).digest('hex')
  }
  /** Only settled receipts are evictable: pending work must stay readable while it runs. */
  private evictable(): OperationRecord | undefined {
    let oldest: OperationRecord | undefined
    for (const record of this.records.values()) {
      if (record.phase !== 'settled') continue
      if (!oldest || record.createdAt < oldest.createdAt) oldest = record
    }
    return oldest
  }
  private compact(record: OperationRecord): OperationTombstone {
    return {
      id: record.id, actorKey: record.actorKey, entrypoint: record.entrypoint, requestKey: record.requestKey,
      serviceId: record.serviceId, generation: record.generation, targetRevision: record.targetRevision,
      kind: record.kind, parameterDigest: record.parameterDigest, outcome: record.outcome ?? 'unknown',
      settledAt: record.settledAt ?? record.createdAt, exitCode: record.exitCode, reason: record.reason,
      outputStart: record.outputStart, outputEnd: record.outputEnd, resourceId: record.resourceId,
      fileDetails: record.fileDetails, outputPreview: record.outputPreview, taskId: record.taskId, commandPreview: record.commandPreview, ...(record.via ? { via: record.via } : {}),
    }
  }
  /** Rebuild the minimum receipt a duplicate caller needs without reviving the evicted row. */
  private revived(row: OperationTombstone): OperationRecord {
    return {
      id: row.id, conversationId: this.conversationId, actorKey: row.actorKey, entrypoint: row.entrypoint,
      requestKey: row.requestKey, serviceId: row.serviceId, generation: row.generation,
      targetRevision: row.targetRevision, kind: row.kind, parameterDigest: row.parameterDigest,
      revision: 1, phase: 'settled', dispatch: 'acknowledged', outcome: row.outcome,
      createdAt: row.settledAt, settledAt: row.settledAt, persistence: 'saved', exitCode: row.exitCode,
      reason: row.reason, outputStart: row.outputStart, outputEnd: row.outputEnd, resourceId: row.resourceId,
      fileDetails: row.fileDetails, outputPreview: row.outputPreview, taskId: row.taskId, commandPreview: row.commandPreview, ...(row.via ? { via: row.via } : {}),
    }
  }
  private ledger(draft: OperationDraft, parameterDigest: string): OperationTombstone | undefined {
    const key = this.key(draft)
    const row = this.tombstones.get(key)
    if (!row) return
    // A key past the replay window must not block new work even before the next sweep.
    if (this.expired(row)) { this.tombstones.delete(key); this.tombstoneIds.delete(row.id); return undefined }
    if (row.parameterDigest !== parameterDigest) throw new Error('REQUEST_CONFLICT')
    return row
  }
  /** True once a ledger row outlived the replay window (or carries an unreadable timestamp). */
  private expired(row: OperationTombstone, now = Date.now()): boolean {
    const settled = Date.parse(row.settledAt)
    return !Number.isFinite(settled) || now - settled > TOMBSTONE_TTL_MS
  }
  /** Runtime TTL sweep: dropped rows are returned so a failed save can restore the ledger. */
  private expireTombstones(now = Date.now()): Array<[string, OperationTombstone]> {
    const dropped: Array<[string, OperationTombstone]> = []
    for (const [key, row] of this.tombstones) {
      if (!this.expired(row, now)) continue
      dropped.push([key, row])
      this.tombstones.delete(key)
      this.tombstoneIds.delete(row.id)
    }
    return dropped
  }
  /**
   * Runtime capacity fallback. Rows are inserted when their receipts are evicted,
   * which follows createdAt order, so the first key is the oldest one; once the
   * ledger is full that key stops blocking replays (the TTL already bounds it by time).
   */
  private trimTombstones(): Array<[string, OperationTombstone]> {
    const dropped: Array<[string, OperationTombstone]> = []
    while (this.tombstones.size >= this.tombstoneLimit) {
      const key = this.tombstones.keys().next().value as string | undefined
      if (key === undefined) break
      const row = this.tombstones.get(key)!
      dropped.push([key, row])
      this.tombstones.delete(key)
      this.tombstoneIds.delete(row.id)
    }
    return dropped
  }
  /** A damaged or oversized deduplication ledger degrades to the readable rows; it must never block startup. */
  private readTombstones(raw: unknown): Map<string, OperationTombstone> {
    const rows = new Map<string, OperationTombstone>()
    if (!Array.isArray(raw)) return rows
    for (const value of raw) {
      try {
        const row = value as OperationTombstone
        for (const field of ['id', 'actorKey', 'entrypoint', 'requestKey', 'serviceId', 'targetRevision', 'kind', 'parameterDigest', 'settledAt'] as const) required(row[field])
        if (!Number.isSafeInteger(row.generation) || row.generation < 0) throw new Error()
        if (!['succeeded', 'failed', 'cancelled', 'not-run', 'unknown'].includes(row.outcome)) throw new Error()
        if (row.exitCode !== undefined && row.exitCode !== null && !Number.isSafeInteger(row.exitCode)) throw new Error()
        if (row.reason !== undefined && (typeof row.reason !== 'string' || row.reason.length > 2048)) throw new Error()
        if (row.resourceId !== undefined) required(row.resourceId)
        if (row.commandPreview !== undefined && (typeof row.commandPreview !== 'string' || row.commandPreview.length > 2000)) throw new Error()
        if (row.via !== undefined && row.via !== 'temporary') throw new Error()
        for (const cursor of [row.outputStart, row.outputEnd]) if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 0)) throw new Error()
        if (row.fileDetails !== undefined) canonical(row.fileDetails)
        rows.set(this.key(row), row)
      } catch { /* Drop only the unreadable dedupe row. */ }
    }
    // Time wins over capacity: an expired key is useless even when the ledger has room.
    for (const [key, row] of rows) if (this.expired(row)) rows.delete(key)
    while (rows.size > this.tombstoneLimit) rows.delete(rows.keys().next().value as string)
    return rows
  }
  /** Look up an existing receipt without writing anything; callers can deduplicate before admitting new work. */
  find(draft: OperationDraft): OperationRecord | undefined {
    this.ready()
    const id = this.requestKeys.get(this.key(draft))
    const old = id ? this.records.get(id) : undefined
    if (old) {
      if (old.parameterDigest !== this.digest(draft)) throw new Error('REQUEST_CONFLICT')
      return { ...old }
    }
    const row = this.ledger(draft, this.digest(draft))
    return row ? this.revived(row) : undefined
  }
  /** O(1) request-key lookup for callers that deduplicate before target preflight. */
  findByRequestKey(actorKey: string, entrypoint: string, requestKey: string): OperationRecord | undefined {
    this.ready()
    const key = this.key({ actorKey, entrypoint, requestKey })
    const id = this.requestKeys.get(key)
    if (id) {
      const record = this.records.get(id)
      if (record) return { ...record }
    }
    const row = this.tombstones.get(key)
    return row ? this.revived(row) : undefined
  }
  /** Tombstone-aware id lookup keeps terminal AI transfers queryable after receipt eviction. */
  findById(id: string): OperationRecord | undefined {
    this.ready()
    const record = this.records.get(id)
    if (record) return { ...record }
    const key = this.tombstoneIds.get(id)
    const row = key ? this.tombstones.get(key) : undefined
    return row ? this.revived(row) : undefined
  }
  /** 校验一条 draft 的公共字段；create 与 prepareMany 共用，避免两条入口规则漂移。 */
  private validateDraft(draft: OperationDraft): void {
    for (const field of ['actorKey', 'entrypoint', 'requestKey', 'serviceId', 'targetRevision', 'kind'] as const) required(draft[field])
    if (!Number.isSafeInteger(draft.generation) || draft.generation < 0 || (draft.purpose !== undefined && (typeof draft.purpose !== 'string' || draft.purpose.length > 200))) throw new Error('OPERATION_INVALID')
    if (draft.taskId !== undefined && (typeof draft.taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(draft.taskId))) throw new Error('OPERATION_INVALID')
    if (draft.commandPreview !== undefined && (typeof draft.commandPreview !== 'string' || draft.commandPreview.length > 2000)) throw new Error('OPERATION_INVALID')
  }
  /**
   * 单条准入：校验、重复回执、tombstone、容量淘汰与插入。
   * create 与 prepareMany 共用同一套规则；返回的 rollback 供写盘失败时还原。
   */
  private admit(draft: OperationDraft): {
    outcome: { kind: 'record'; record: OperationRecord; duplicate: boolean } | { kind: 'error'; error: Error }
    rollback: Array<() => void>
  } {
    const rollback: Array<() => void> = []
    try {
      this.validateDraft(draft)
      const parameterDigest = this.digest(draft)
      const key = this.key(draft)
      const old = this.records.get(this.requestKeys.get(key) ?? '')
      if (old) {
        if (old.parameterDigest !== parameterDigest) throw new Error('REQUEST_CONFLICT')
        return { outcome: { kind: 'record', record: old, duplicate: true }, rollback }
      }
      const tombstone = this.ledger(draft, parameterDigest)
      if (tombstone) return { outcome: { kind: 'record', record: this.revived(tombstone), duplicate: true }, rollback }
      // Capacity is bounded by evicting the oldest settled receipt; its request key survives in the ledger.
      if (this.records.size >= this.limit) {
        const evicted = this.evictable()
        if (!evicted) throw new Error('RESOURCE_LIMIT: operation receipts are all in flight')
        const evictedKey = this.key(evicted)
        const previousTombstone = this.tombstones.get(evictedKey)
        const droppedTombstones: Array<[string, OperationTombstone]> = []
        if (!previousTombstone) droppedTombstones.push(...this.expireTombstones(), ...this.trimTombstones())
        this.records.delete(evicted.id)
        this.requestKeys.delete(evictedKey)
        this.tombstones.set(evictedKey, this.compact(evicted))
        this.tombstoneIds.set(evicted.id, evictedKey)
        rollback.push(() => {
          this.records.set(evicted.id, evicted)
          this.requestKeys.set(evictedKey, evicted.id)
          if (previousTombstone) {
            this.tombstones.set(evictedKey, previousTombstone)
            this.tombstoneIds.set(evicted.id, evictedKey)
          } else {
            this.tombstones.delete(evictedKey)
            this.tombstoneIds.delete(evicted.id)
          }
          for (const [droppedKey, row] of droppedTombstones) {
            this.tombstones.set(droppedKey, row)
            this.tombstoneIds.set(row.id, droppedKey)
          }
        })
      }
      const { payload: _payload, ...metadata } = draft
      const record: OperationRecord = { ...metadata, id: randomUUID(), conversationId: this.conversationId, parameterDigest, revision: 1, phase: 'queued', dispatch: 'not-started', createdAt: new Date().toISOString(), persistence: 'saved' }
      this.records.set(record.id, record)
      this.requestKeys.set(key, record.id)
      rollback.push(() => {
        this.records.delete(record.id)
        if (this.requestKeys.get(key) === record.id) this.requestKeys.delete(key)
      })
      return { outcome: { kind: 'record', record, duplicate: false }, rollback }
    } catch (error) {
      for (const undo of rollback.reverse()) undo()
      return { outcome: { kind: 'error', error: error instanceof Error ? error : new Error(String(error)) }, rollback: [] }
    }
  }
  create(draft: OperationDraft): Promise<{ record: OperationRecord, duplicate: boolean }> {
    return this.serial(async () => {
      this.ready()
      this.requireDurable()
      const admission = this.admit(draft)
      if (admission.outcome.kind === 'error') throw admission.outcome.error
      const { record, duplicate } = admission.outcome
      if (!duplicate) {
        try { await this.save() } catch (error) {
          for (const undo of admission.rollback.reverse()) undo()
          throw error
        }
        this.emit(record)
      }
      return { record: { ...record }, duplicate }
    })
  }
  /**
   * 批量准入：一次写入完成整批 create + transition('checking')，不再逐条全量重写账本。
   * 单条的校验、requestKey 冲突、容量与写盘失败都按条目返回 error，不影响同批其他条目；
   * 写盘失败会回滚本批新增与淘汰，已有回执的重复请求不需要写盘，仍正常返回。
   */
  prepareMany(drafts: OperationDraft[]): Promise<OperationPreparation[]> {
    return this.serial(async () => {
      this.ready()
      this.requireDurable()
      type Outcome = { kind: 'record'; record: OperationRecord; duplicate: boolean } | { kind: 'error'; error: Error }
      const outcomes: Outcome[] = []
      const inserted: OperationRecord[] = []
      // 淘汰与新增必须在写盘失败时整体还原，保持与逐条 create 相同的回滚语义。
      const rollback: Array<() => void> = []
      for (const draft of drafts) {
        const admission = this.admit(draft)
        outcomes.push(admission.outcome)
        rollback.push(...admission.rollback)
        if (admission.outcome.kind === 'record' && !admission.outcome.duplicate) inserted.push(admission.outcome.record)
      }
      if (inserted.length) {
        for (const record of inserted) { record.phase = 'checking'; record.revision++ }
        try { await this.save() } catch (error) {
          const failure = error instanceof Error ? error : new Error(String(error))
          const unpersisted = new Set(inserted.map(record => record.id))
          for (const record of inserted) {
            this.records.delete(record.id)
            const key = this.key(record)
            if (this.requestKeys.get(key) === record.id) this.requestKeys.delete(key)
          }
          for (const undo of rollback.reverse()) undo()
          // 逐条 create 时只有新回执会写盘；写盘失败只让这些条目失败，重复请求照常返回。
          return outcomes.map(outcome => outcome.kind === 'error'
            ? { error: outcome.error }
            : unpersisted.has(outcome.record.id)
              ? { error: failure }
              : { record: { ...(this.records.get(outcome.record.id) ?? outcome.record) }, duplicate: outcome.duplicate })
        }
        for (const record of inserted) this.emit(record)
      }
      return outcomes.map(outcome => outcome.kind === 'error'
        ? { error: outcome.error }
        : { record: { ...(this.records.get(outcome.record.id) ?? outcome.record) }, duplicate: outcome.duplicate })
    })
  }
  transition(id: string, phase: 'checking' | 'awaitingApproval'): Promise<OperationRecord> {
    return this.serial(async () => {
      const record = this.row(id)
      const allowed = phase === 'checking' ? ['queued', 'awaitingApproval'] : ['checking']
      if (!allowed.includes(record.phase) || record.dispatch !== 'not-started') throw new Error('OPERATION_INVALID_TRANSITION')
      return this.commit(record, { phase })
    })
  }
  beginDispatch(id: string): Promise<OperationRecord> {
    return this.serial(async () => {
      const record = this.row(id)
      this.requireDurable()
      if (record.phase !== 'checking' || record.dispatch !== 'not-started') throw new Error('OPERATION_INVALID_TRANSITION')
      return this.commit(record, { phase: 'running', dispatch: 'attempted' })
    })
  }
  private async commit(record: OperationRecord, patch: Partial<OperationRecord>): Promise<OperationRecord> {
    this.requireDurable()
    const previous = { ...record }
    Object.assign(record, patch, { revision: record.revision + 1 })
    try { await this.save() } catch (error) { Object.assign(record, previous); throw error }
    this.emit(record)
    return { ...record }
  }
  settle(id: string, result: OperationResult): Promise<OperationRecord> {
    return this.serial(async () => {
      const record = this.row(id)
      if (record.phase === 'settled') throw new Error('OPERATION_ALREADY_SETTLED')
      if (!['succeeded', 'failed', 'cancelled', 'not-run', 'unknown'].includes(result.outcome)) throw new Error('OPERATION_INVALID_RESULT')
      if (result.exitCode !== undefined && result.exitCode !== null && !Number.isSafeInteger(result.exitCode)) throw new Error('OPERATION_INVALID_RESULT')
      if (result.reason !== undefined && (typeof result.reason !== 'string' || result.reason.length > 2048)) throw new Error('OPERATION_INVALID_RESULT')
      if (result.outputPreview !== undefined && (typeof result.outputPreview !== 'string' || result.outputPreview.length > 4096)) throw new Error('OPERATION_INVALID_RESULT')
      if (result.resourceId !== undefined) required(result.resourceId)
      for (const cursor of [result.outputStart, result.outputEnd]) if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 0)) throw new Error('OPERATION_INVALID_RESULT')
      if (record.dispatch === 'not-started' && !['not-run', 'cancelled'].includes(result.outcome)) throw new Error('OPERATION_NOT_DISPATCHED')
      if (record.dispatch !== 'not-started' && result.outcome === 'not-run') throw new Error('OPERATION_ALREADY_DISPATCHED')
      Object.assign(record, result, { phase: 'settled', settledAt: new Date().toISOString(), revision: record.revision + 1, persistence: 'pending' })
      if (result.outcome === 'succeeded' || result.outcome === 'failed') record.dispatch = 'acknowledged'
      try { await this.save() } catch { /* Known evidence stays in memory. Retry persistence only. */ }
      this.emit(record)
      return { ...record }
    })
  }
  retryPersistence(): Promise<void> {
    return this.serial(async () => {
      // 降级态下重试 = 重新读盘（锁可能已释放）+ 正常保存；仍失败就如实抛错，不能假装成功。
      if (this.degraded) { this.degraded = undefined; await this.readFromDisk() }
      this.requireDurable()
      this.ready()
      await this.save()
    })
  }
  updateDetails(id: string, details: unknown): Promise<OperationRecord> {
    return this.serial(async () => {
      canonical(details)
      const record = this.row(id)
      record.fileDetails = structuredClone(details)
      record.persistence = 'pending'
      record.revision++
      this.detailDirty.add(id)
      this.emit(record)
      this.scheduleDetailFlush()
      return { ...record }
    })
  }
  private scheduleDetailFlush(): void {
    if (this.detailTimer) return
    this.detailTimer = setTimeout(() => {
      this.detailTimer = undefined
      void this.flushDetails().catch(error => { console.warn(`[remote-exec] 文件详情持久化失败：${error instanceof Error ? error.message : String(error)}`) })
    }, this.detailFlushMs)
    this.detailTimer.unref()
  }
  /** Coalesce all detail updates queued in the current window into one full-ledger write. */
  flushDetails(): Promise<void> {
    return this.serial(async () => {
      if (this.detailTimer) clearTimeout(this.detailTimer)
      this.detailTimer = undefined
      if (this.detailDirty.size) await this.save()
    })
  }
  get(id: string): OperationRecord { return { ...this.row(id) } }
  list(serviceId?: string, taskId?: string): OperationRecord[] { this.ready(); return [...this.records.values()].filter(row => (!serviceId || row.serviceId === serviceId) && (!taskId || row.taskId === taskId)).map(row => ({ ...row })) }
  subscribe(listener: (record: OperationRecord) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
}
