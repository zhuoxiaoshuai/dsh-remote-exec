import { createHash, randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { OperationStore, OperationRecord } from '../foundation/operation-store.ts'
import type { FileEntry, FileIdentity, FileRequest, FileTarget, FileTask, FileTaskItem, FileTransferTicket } from './contracts.ts'
import { assertChild, assertNotRoot, childFilePath, filePath, relativeFilePath } from './path.ts'
import { hostFileScheduler, type FileScheduler } from './scheduler.ts'

export interface FileServiceOptions {
  store: OperationStore
  resolveTarget(serviceId: string): Promise<FileTarget>
  authorize?(identity: FileIdentity, action: string, payload: unknown): Promise<void>
  onChange?(task: FileTask): void
  scheduler?: FileScheduler
  maxEntries?: number
  maxDepth?: number
  /** Delete plans retain remote metadata globally until consumed or expired. */
  maxPlans?: number
  maxPlanBytes?: number
  /** Settled task state is bounded by this capacity; receipts remain in the store. */
  maxTasks?: number
  /** Transfer tickets are bounded globally; the oldest unclaimed ticket is dropped first. */
  maxTickets?: number
}
interface TaskState { identity: FileIdentity; target: FileTarget; controller: AbortController; items: FileTaskItem[]; request: FileRequest; unlink: () => void; bytes: number; total: number; ready: Promise<void>; prepared: () => void }
interface CreatedTask { id: string; state: TaskState; duplicate: boolean }
interface TicketState { ticket: FileTransferTicket; identity: FileIdentity; target: FileTarget; item: FileTaskItem; claimed: boolean; expected: string | null }
interface DeletePlan { identity: FileIdentity; target: FileTarget; entries: FileEntry[]; expires: number; path: string }
const EDIT_LIMIT = 2 * 1024 * 1024
const DETAIL_LIMIT = 200
const PERSIST_INTERVAL = 1000
const EMIT_INTERVAL = 250
const EMIT_BYTES = 256 * 1024
const DEFAULT_MAX_TASKS = 500
const DEFAULT_MAX_PLANS = 32
const DEFAULT_MAX_PLAN_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_TICKETS = 4096
/** 上传预检 stat 的并发上限：目录上传要逐个确认现状，串行等待网络往返会让首张票迟迟发不出。 */
const STAT_CONCURRENCY = 8
/** 该条目是否需要一张上传票据；预检计票与派发共用，避免两处口径漂移。 */
const transferable = (old: FileEntry | null | undefined, request: FileRequest): boolean =>
  !old || (request.overwrite === 'replace' && old.type === 'file')
const fatal = (error: unknown) => /FILE_(TARGET_CHANGED|CANCELLED|UNKNOWN)|CONNECTION|SESSION_CLOSED|CONTAINER_NOT_RUNNING/.test(String(error))
const uncertain = (error: unknown) => fatal(error) || /AbortError|aborted|cancelled|socket|disconnected|closed/i.test(String(error))
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const isDownloadAction = (action: string | undefined): boolean => action === 'prepareDownload' || action === 'prepareDownloadSet'
/** A stored receipt keeps one page; pre-0.2.58 receipts lack the flag, so the counts decide truncation too. */
const truncated = (task: Pick<FileTask, 'items' | 'totalItems' | 'itemsTruncated'>): boolean => task.itemsTruncated === true || task.items.length < (task.totalItems ?? task.items.length)

/** Source-independent traversal, transfer and mutation policy; OperationStore owns outcomes. */
export class FileService {
  private tasks = new Map<string, TaskState>()
  private tickets = new Map<string, TicketState>()
  private plans = new Map<string, DeletePlan>()
  private planReservations = new Set<symbol>()
  private flushed = new Map<string, number>()
  private emitted = new Map<string, { at: number; bytes: number }>()
  private finishing = new Map<string, Promise<void>>()
  private creating = new Map<string, Promise<CreatedTask>>()
  private expiryTimer: ReturnType<typeof setInterval>
  private readonly scheduler: FileScheduler
  private readonly options: FileServiceOptions
  private readonly maxTasks: number
  private readonly maxPlans: number
  private readonly maxPlanBytes: number
  private readonly maxTickets: number
  constructor(options: FileServiceOptions) {
    this.options = options; this.scheduler = options.scheduler ?? hostFileScheduler; this.maxTasks = options.maxTasks ?? DEFAULT_MAX_TASKS
    this.maxPlans = options.maxPlans ?? DEFAULT_MAX_PLANS; this.maxPlanBytes = options.maxPlanBytes ?? DEFAULT_MAX_PLAN_BYTES
    this.maxTickets = options.maxTickets ?? DEFAULT_MAX_TICKETS
    this.expiryTimer = setInterval(() => { void this.expire().catch(() => {}) }, 30000)
    this.expiryTimer.unref()
  }
  private sweepPlans(): void {
    const now = Date.now()
    for (const [id, plan] of this.plans) if (plan.expires < now) this.plans.delete(id)
  }
  private async expire(): Promise<void> {
    const changed = new Set<string>()
    try {
      for (const row of this.tickets.values()) {
        if (!row.claimed && row.ticket.expiresAt < Date.now()) {
          if (row.item.status === 'pending') { row.item.status = 'failed'; row.item.error = 'FILE_TICKET_EXPIRED'; changed.add(row.ticket.taskId) }
          this.releaseTicket(row)
        }
      }
      this.sweepPlans()
      for (const [id, state] of this.tasks) {
        const record = this.taskReceipt(id)
        // A swept receipt takes its task state with it instead of aborting the whole round.
        if (!record) { this.dropTask(id); continue }
        if (record.phase === 'settled' || Date.now() - Date.parse(record.createdAt) < 600000) continue
        for (const item of state.items) if (item.type === 'directory' && item.status === 'pending' && isDownloadAction(state.request.action)) {
          item.status = 'failed'; item.error = 'FILE_CONFIRMATION_EXPIRED'; changed.add(id)
        }
      }
    } finally {
      // One dead receipt must never stop the other expired tickets from settling.
      for (const id of changed) await this.finish(id).catch(() => {})
    }
  }
  private guard(target: FileTarget, signal?: AbortSignal): void {
    if (target.signal?.aborted || target.isCurrent?.() === false) throw new Error('FILE_TARGET_CHANGED')
    if (signal?.aborted) throw new Error('FILE_CANCELLED')
  }
  private receipt(id: string): OperationRecord {
    try { return this.options.store.get(id) } catch (error) {
      // Only a genuinely missing record maps to the user-facing code; storage faults stay diagnosable.
      if (/^OPERATION_NOT_FOUND(?::|$)/.test(message(error))) throw new Error('FILE_TASK_NOT_FOUND')
      throw error
    }
  }
  /** A receipt evicted while its task state was retained is a dead reference, not a failure to report. */
  private taskReceipt(id: string): OperationRecord | undefined {
    try { return this.receipt(id) } catch (error) {
      if (/^FILE_TASK_NOT_FOUND$/.test(message(error))) return undefined
      throw error
    }
  }
  /** Forget every piece of state referencing a receipt that no longer exists. */
  private dropTask(id: string): void {
    this.tasks.get(id)?.unlink()
    this.tasks.delete(id)
    this.flushed.delete(id)
    this.emitted.delete(id)
    this.releaseTickets(id)
  }
  private owner(identity: FileIdentity, other: FileIdentity): void {
    if (identity.actorKey !== other.actorKey || identity.serviceId !== other.serviceId) throw new Error('FILE_ACCESS_DENIED')
  }
  /** Only an explicit abort or FILE_CANCELLED is a cancellation; queue-full and I/O errors are failures. */
  private cancelled(state: TaskState, error: unknown): boolean {
    return state.controller.signal.aborted || /FILE_CANCELLED/.test(message(error))
  }
  private releaseTicket(row: TicketState): void {
    this.tickets.delete(row.ticket.id)
    if (row.item.ticket === row.ticket.id) row.item.ticket = undefined
  }
  private releaseTickets(taskId: string): void {
    for (const row of [...this.tickets.values()]) if (row.ticket.taskId === taskId) this.releaseTicket(row)
  }
  private snapshot(record: OperationRecord, state: TaskState, limit?: number, offset = 0): FileTask {
    const items = (limit === undefined ? state.items.slice(offset) : state.items.slice(offset, offset + limit)).map(item => ({ ...item }))
    // Only the request fields needed to rebuild a retry are persisted; manifests stay out of receipts.
    const request = { action: state.request.action, path: state.request.path, overwrite: state.request.overwrite, acknowledgeDirectories: state.request.acknowledgeDirectories }
    const task = JSON.parse(JSON.stringify({ id: record.id, serviceId: record.serviceId, generation: record.generation, targetRevision: record.targetRevision, phase: record.phase, outcome: record.outcome, items, bytes: state.bytes, total: state.total, request })) as FileTask
    // Truncated snapshots keep the original item count so the browser can page it.
    return { ...task, totalItems: state.items.length, itemsTruncated: false }
  }
  task(id: string, identity: FileIdentity, offset = 0, limit?: number): FileTask {
    const state = this.tasks.get(id)
    const record = this.receipt(id)
    if (!state) {
      if (record.actorKey !== identity.actorKey || record.serviceId !== identity.serviceId) throw new Error('FILE_ACCESS_DENIED')
      if (!record.fileDetails) throw new Error('FILE_TASK_NOT_FOUND')
      const details = record.fileDetails as FileTask
      const totalItems = details.totalItems ?? details.items.length
      const items = limit === undefined ? details.items : details.items.slice(offset, offset + limit)
      // An evicted task only has its stored page; there is no state left to page.
      return { ...details, items, totalItems, itemsTruncated: truncated(details), phase: record.phase, outcome: record.outcome }
    }
    this.owner(identity, state.identity)
    this.touch(id, state)
    return this.snapshot(record, state, limit, offset)
  }
  private touch(id: string, state: TaskState): void { this.tasks.delete(id); this.tasks.set(id, state) }
  private shouldEmit(id: string, state: TaskState): boolean {
    const last = this.emitted.get(id)
    const now = Date.now()
    if (last && now - last.at < EMIT_INTERVAL && state.bytes - last.bytes < EMIT_BYTES) return false
    this.emitted.set(id, { at: now, bytes: state.bytes })
    return true
  }
  /** Settled task state is evicted least-recently-used first; the store receipt keeps the result readable. */
  private pruneTasks(): void {
    if (this.tasks.size < this.maxTasks) return
    for (const [id] of this.tasks) {
      if (this.tasks.size < this.maxTasks) return
      const record = this.taskReceipt(id)
      // An evicted receipt leaves a dead task state behind; forget it and keep pruning.
      if (!record) { this.dropTask(id); continue }
      if (record.phase !== 'settled') continue
      this.dropTask(id)
    }
  }
  /** A full table of unsettled tasks cannot be evicted, so new work is refused instead of growing without bound. */
  private admit(): void {
    this.pruneTasks()
    if (this.tasks.size + this.creating.size >= this.maxTasks) throw new Error('FILE_QUEUE_FULL')
  }
  /** Persisted receipts keep one page; the flag tells consumers (retry) that failed items may be missing. */
  private receiptDetails(record: OperationRecord, state: TaskState): FileTask {
    const details = this.snapshot(record, state, DETAIL_LIMIT)
    return { ...details, itemsTruncated: details.items.length < state.items.length }
  }
  private async publish(id: string, persist = false): Promise<void> {
    const state = this.tasks.get(id)
    if (!state) return
    const record = this.taskReceipt(id)
    if (!record) { this.dropTask(id); return }
    if (persist && (record.phase === 'settled' || Date.now() - (this.flushed.get(id) ?? 0) >= PERSIST_INTERVAL)) {
      try { await this.options.store.updateDetails(id, this.receiptDetails(record, state)) } catch (error) {
        // The receipt may be evicted between the read and the write; that task is gone, not broken.
        if (/^OPERATION_NOT_FOUND(?::|$)/.test(message(error))) { this.dropTask(id); return }
        throw error
      }
      this.flushed.set(id, Date.now())
    }
    // A concurrent create may have pruned this state while the receipt was being written.
    if (!this.tasks.has(id)) return
    // Progress is throttled; a settled transition always reaches the browser.
    if (record.phase !== 'settled' && !this.shouldEmit(id, state)) return
    this.touch(id, state)
    this.options.onChange?.(this.snapshot(record, state, DETAIL_LIMIT))
  }
  private async create(identity: FileIdentity, target: FileTarget, request: FileRequest, items: FileTaskItem[]): Promise<CreatedTask> {
    this.guard(target)
    const draft = { ...identity, entrypoint: 'remote-files', generation: target.generation, targetRevision: target.targetRevision, kind: `files:${request.action}`, payload: JSON.parse(JSON.stringify(request)) }
    const key = JSON.stringify([identity.actorKey, identity.serviceId, identity.requestKey])
    const pending = this.creating.get(key)
    if (pending) {
      const created = await pending
      // Sharing creation must not hide a changed payload that reuses the same request key.
      this.options.store.find(draft)
      return { ...created, duplicate: true }
    }
    const creation = this.createNow(draft, identity, target, request, items)
    this.creating.set(key, creation)
    try { return await creation }
    finally { if (this.creating.get(key) === creation) this.creating.delete(key) }
  }
  private async createNow(draft: Parameters<OperationStore['create']>[0], identity: FileIdentity, target: FileTarget, request: FileRequest, items: FileTaskItem[]): Promise<CreatedTask> {
    // A replay of the same request must reach its receipt even when the table is full.
    const replay = this.options.store.find(draft)
    if (replay) {
      const existing = this.tasks.get(replay.id)
      if (!existing) throw new Error('FILE_TASK_RESTORED: inspect receipt; do not replay')
      return { id: replay.id, state: existing, duplicate: true }
    }
    this.admit()
    const { record, duplicate } = await this.options.store.create(draft)
    if (duplicate) {
      const existing = this.tasks.get(record.id)
      if (!existing) throw new Error('FILE_TASK_RESTORED: inspect receipt; do not replay')
      return { id: record.id, state: existing, duplicate }
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    target.signal?.addEventListener('abort', abort, { once: true })
    let prepared = () => {}
    const ready = new Promise<void>(resolve => { prepared = resolve })
    const state: TaskState = { identity, target, controller, items, request, bytes: 0, total: items.reduce((sum, item) => sum + item.total, 0), unlink: () => target.signal?.removeEventListener('abort', abort), ready, prepared }
    this.tasks.set(record.id, state)
    try {
      await this.options.store.transition(record.id, 'checking')
      await this.publish(record.id, true)
    } catch (error) {
      // Preparation failures converge to a receipt and release the queue slot/listener.
      await this.failPreparation(record.id, state, error)
      throw error
    }
    return { id: record.id, state, duplicate }
  }
  private async failPreparation(id: string, state: TaskState, error: unknown): Promise<void> {
    if (/FILE_TARGET_CHANGED/.test(message(error))) state.controller.abort()
    const cancelled = this.cancelled(state, error)
    for (const item of state.items) {
      if (item.status !== 'pending' && item.status !== 'running') continue
      item.status = cancelled ? 'cancelled' : 'failed'
      item.error = message(error)
    }
    try { await this.finish(id) }
    catch (finishError) {
      console.error(`[remote-exec] 文件任务准备失败收尾失败（${id}）: ${message(finishError)}`)
      this.dropTask(id)
    } finally { state.prepared() }
  }
  private async beginDispatch(id: string, state: TaskState): Promise<void> {
    try {
      this.guard(state.target, state.controller.signal)
      await this.options.store.beginDispatch(id)
      // Target replacement or cancellation may happen while the dispatch receipt is being written.
      this.guard(state.target, state.controller.signal)
    } catch (error) {
      await this.failPreparation(id, state, error)
      throw error
    }
  }
  private finish(id: string): Promise<void> {
    const next = (this.finishing.get(id) ?? Promise.resolve()).catch(() => {}).then(() => this.finishNow(id))
    this.finishing.set(id, next)
    void next.finally(() => { if (this.finishing.get(id) === next) this.finishing.delete(id) }).catch(() => {})
    return next
  }
  private async finishNow(id: string): Promise<void> {
    const state = this.tasks.get(id)
    if (!state) return
    const record = this.taskReceipt(id)
    // A terminal receipt that was already evicted leaves nothing to settle; release the state instead.
    if (!record) { this.dropTask(id); return }
    if (state.items.some(item => item.status === 'pending' || item.status === 'running')) { await this.publish(id, true); return }
    let outcome: 'unknown' | 'failed' | 'cancelled' | 'succeeded' | 'not-run' = state.items.some(item => item.status === 'unknown') ? 'unknown' : state.items.some(item => item.status === 'failed') ? 'failed' : state.items.some(item => item.status === 'cancelled') ? 'cancelled' : 'succeeded'
    // A task that never dispatched cannot claim a remote failure; its item status still records the reason.
    if (record.dispatch === 'not-started' && outcome !== 'cancelled') outcome = 'not-run'
    try {
      if (record.phase !== 'settled') await this.options.store.settle(id, { outcome, fileDetails: this.receiptDetails(record, state) })
    } catch (error) {
      // A receipt swept between the read and the settle is gone; the task still releases its resources.
      if (!/^OPERATION_(?:NOT_FOUND|ALREADY_SETTLED)(?::|$)/.test(message(error))) throw error
    } finally {
      state.unlink()
      // A terminal task can never use its tickets again, so release them instead of scanning them every 30 seconds.
      this.releaseTickets(id)
    }
    // Receipt persistence is best-effort: the in-memory evidence already settled and must not be downgraded.
    await this.publish(id, true).catch(() => {})
  }
  private async walk(target: FileTarget, root: string): Promise<FileEntry[]> {
    const first = await target.handle.stat(root, target.signal)
    this.guard(target)
    if (!first) throw new Error('FILE_NOT_FOUND')
    const entries: FileEntry[] = []
    const queue = [{ entry: first, depth: 0 }]
    for (let i = 0; i < queue.length; i++) {
      this.guard(target)
      const { entry, depth } = queue[i]
      if (entries.length >= (this.options.maxEntries ?? 100000)) throw new Error('FILE_ENTRY_LIMIT')
      if (depth > (this.options.maxDepth ?? 128)) throw new Error('FILE_DEPTH_LIMIT')
      entries.push(entry)
      if (entry.type === 'directory') {
        const children = await target.handle.list(entry.path, target.signal)
        this.guard(target)
        const seen = new Set<string>()
        for (const child of children) {
          assertChild(entry.path, child.path)
          if (seen.has(child.path)) throw new Error('FILE_INVALID_ENTRY')
          seen.add(child.path)
          queue.push({ entry: child, depth: depth + 1 })
          if (queue.length > (this.options.maxEntries ?? 100000)) throw new Error('FILE_ENTRY_LIMIT')
        }
      }
    }
    return entries
  }
  /** 限并发 stat 清单条目；结果保持清单顺序，任一失败即停止派发并抛出首个错误。 */
  private async statAll(target: FileTarget, entries: readonly { path: string }[]): Promise<Map<string, FileEntry | null>> {
    const results: Array<FileEntry | null> = new Array(entries.length)
    let cursor = 0
    let stopped = false
    let failure: unknown
    const worker = async (): Promise<void> => {
      while (!stopped) {
        const index = cursor++
        if (index >= entries.length) return
        try {
          results[index] = await target.handle.stat(entries[index].path, target.signal)
          this.guard(target)
        } catch (error) {
          if (!stopped) { stopped = true; failure = error }
          return
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, entries.length) }, () => worker()))
    if (stopped) throw failure
    return new Map(entries.map((entry, index) => [entry.path, results[index]]))
  }
  private item(entry: Pick<FileEntry, 'path' | 'type' | 'size'>): FileTaskItem { return { path: entry.path, type: entry.type, status: entry.type === 'symlink' || entry.type === 'other' ? 'skipped' : 'pending', bytes: 0, total: entry.type === 'file' ? entry.size : 0 } }
  async request(identity: FileIdentity, request: FileRequest): Promise<unknown> {
    await this.options.authorize?.(identity, request.action, request)
    // 文本内容必须在深拷贝、canonical 序列化和哈希之前限长：大请求不能先被复制多次再拒绝。
    if (request.action === 'saveText') {
      const text = request.text
      if (text !== undefined && typeof text !== 'string') throw new Error('FILE_INVALID_REQUEST: text must be a string')
      if (text !== undefined && (text.length > EDIT_LIMIT || Buffer.byteLength(text, 'utf8') > EDIT_LIMIT)) throw new Error('FILE_TEXT_LIMIT')
    }
    if (request.action === 'completeEntry') {
      const state = this.tasks.get(request.taskId!)
      if (!state) throw new Error('FILE_TASK_NOT_FOUND')
      this.owner(identity, state.identity)
      const item = state.items.find(entry => entry.path === filePath(request.path!))
      if (!isDownloadAction(state.request.action) || !state.request.acknowledgeDirectories || item?.type !== 'directory' || !['succeeded', 'failed'].includes(request.status!)) throw new Error('FILE_INVALID_ENTRY_COMPLETION')
      if (item.status === 'pending') {
        item.status = state.controller.signal.aborted ? 'cancelled' : request.status!
        if (request.status === 'failed') item.error = String(request.error ?? 'FILE_LOCAL_DIRECTORY_FAILED').slice(0, 2048)
        await this.finish(request.taskId!)
      }
      return { task: this.task(request.taskId!, identity, 0, DETAIL_LIMIT) }
    }
    if (request.action === 'rejectTransfer') {
      const row = this.tickets.get(request.ticketId!)
      if (!row) throw new Error('FILE_TICKET_EXPIRED')
      this.owner(identity, row.identity)
      if (row.claimed || row.item.status !== 'pending') throw new Error('FILE_TRANSFER_ALREADY_CLAIMED')
      row.item.status = 'failed'; row.item.error = String(request.error ?? 'FILE_LOCAL_IO_FAILED').slice(0, 2048)
      this.releaseTicket(row); await this.finish(row.ticket.taskId)
      return { task: this.task(row.ticket.taskId, identity, 0, DETAIL_LIMIT) }
    }
    if (request.action === 'task') {
      const offset = request.offset ?? 0, limit = request.limit ?? 200
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100000) throw new Error('FILE_INVALID_PAGE')
      // Clone only the requested page; a task may hold 100k items and the browser polls this every 1.2s.
      return { task: this.task(request.taskId!, identity, offset, limit) }
    }
    if (request.action === 'cancel') { await this.cancel(request.taskId!, identity); return { task: this.task(request.taskId!, identity, 0, DETAIL_LIMIT) } }
    if (request.action === 'retry') return this.retry(request.taskId!, identity)
    const target = await this.options.resolveTarget(identity.serviceId)
    this.guard(target)
    if (request.action === 'capabilities') return target.handle.capabilities
    const path = filePath(request.path ?? '/')
    if (request.action === 'list') {
      const directory = await target.handle.stat(path, target.signal)
      this.guard(target)
      if (directory?.type !== 'directory') throw new Error('FILE_NOT_DIRECTORY')
      const entries = await target.handle.list(path, target.signal)
      this.guard(target)
      if (entries.length > (this.options.maxEntries ?? 100000)) throw new Error('FILE_ENTRY_LIMIT')
      for (const entry of entries) assertChild(path, entry.path)
      return { entries, capabilities: target.handle.capabilities }
    }
    if (request.action === 'stat') { const entry = await target.handle.stat(path, target.signal); this.guard(target); return { entry } }
    if (request.action === 'readText') {
      if (!target.handle.capabilities.read) throw new Error('FILE_UNSUPPORTED')
      const entry = await target.handle.stat(path, target.signal)
      if (!entry || entry.type !== 'file' || entry.size > EDIT_LIMIT) throw new Error('FILE_TEXT_LIMIT')
      const chunks: Uint8Array[] = []; let size = 0
      for await (const chunk of target.handle.read(path, target.signal)) { this.guard(target); size += chunk.length; if (size > EDIT_LIMIT) throw new Error('FILE_TEXT_LIMIT'); chunks.push(chunk.slice()) }
      const current = await target.handle.stat(path, target.signal)
      this.guard(target)
      if (current?.version !== entry.version) throw new Error('FILE_CONFLICT')
      const bytes = Buffer.concat(chunks)
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      if (text.includes('\0')) throw new Error('FILE_NOT_TEXT')
      return { text, version: `${entry.version}:sha256:${createHash('sha256').update(bytes).digest('hex')}`, entry, generation: target.generation, targetRevision: target.targetRevision }
    }
    if (request.action === 'planDelete') {
      assertNotRoot(path)
      this.sweepPlans()
      if (this.plans.size + this.planReservations.size >= this.maxPlans) throw new Error('FILE_PLAN_LIMIT: 删除计划过多')
      // Reserve before traversal so concurrent planners cannot all pass the capacity check.
      const reservation = Symbol('delete-plan')
      this.planReservations.add(reservation)
      try {
        const entries = await this.walk(target, path)
        if (!this.planReservations.has(reservation)) throw new Error('FILE_SERVICE_CLOSED')
        const bytes = entries.reduce((sum, entry) => sum + Buffer.byteLength(entry.path) + Buffer.byteLength(entry.name) + Buffer.byteLength(entry.version) + 128, 0)
        if (bytes > this.maxPlanBytes) throw new Error('FILE_PLAN_LIMIT: 删除计划元数据过大')
        const planId = randomUUID()
        this.plans.set(planId, { identity, target, entries, path, expires: Date.now() + 300000 })
        return { planId, path, entries: entries.length }
      } finally { this.planReservations.delete(reservation) }
    }
    if (request.action === 'prepareUpload') return this.prepareUpload(identity, target, request, path)
    if (request.action === 'prepareDownload') return this.prepareDownload(identity, target, request, path)
    if (request.action === 'prepareDownloadSet') return this.prepareDownloadSet(identity, target, request)
    if (!['saveText', 'mkdir', 'rename', 'delete'].includes(request.action)) throw new Error('FILE_INVALID_ACTION')
    const { id, state, duplicate } = await this.create(identity, target, request, [{ path, type: request.action === 'mkdir' ? 'directory' : 'file', status: 'pending', bytes: 0, total: 0 }])
    if (!duplicate) {
      await this.scheduler.schedule(identity.serviceId, true, state.controller.signal, async () => {
        let commitAttempted = false
        try {
          await this.beginDispatch(id, state)
          state.items[0].status = 'running'
          if (request.action === 'saveText') {
            if (request.generation !== target.generation || request.targetRevision !== target.targetRevision) throw new Error('FILE_TARGET_CHANGED')
            if (!target.handle.capabilities.write) throw new Error('FILE_UNSUPPORTED')
            const bytes = Buffer.from(request.text ?? '', 'utf8')
            if (bytes.length > EDIT_LIMIT || !request.version) throw new Error('FILE_TEXT_LIMIT')
            const separator = request.version.lastIndexOf(':sha256:')
            if (separator < 1 || !target.handle.capabilities.read) throw new Error('FILE_CONFLICT')
            const expectedVersion = request.version.slice(0, separator)
            const old = await target.handle.stat(path, state.controller.signal)
            if (old?.type !== 'file' || old.version !== expectedVersion || old.size > EDIT_LIMIT) throw new Error('FILE_CONFLICT')
            const hash = createHash('sha256'); let oldSize = 0
            for await (const chunk of target.handle.read(path, state.controller.signal)) { this.guard(target, state.controller.signal); oldSize += chunk.length; if (oldSize > EDIT_LIMIT) throw new Error('FILE_CONFLICT'); hash.update(chunk) }
            if (hash.digest('hex') !== request.version.slice(separator + 8)) throw new Error('FILE_CONFLICT')
            const stage = await target.handle.beginWrite(path, state.controller.signal)
            try { await stage.write(bytes); this.guard(target, state.controller.signal); commitAttempted = true; await stage.commit(expectedVersion); state.items[0].bytes = bytes.length; state.bytes = bytes.length; state.items[0].total = bytes.length; state.total = bytes.length } finally { await stage.abort().catch(error => { state.items[0].error = `FILE_CLEANUP_FAILED: ${message(error)}` }) }
          } else if (request.action === 'mkdir') { if (!target.handle.capabilities.mkdir) throw new Error('FILE_UNSUPPORTED'); commitAttempted = true; await target.handle.mkdir(path, state.controller.signal) }
          else if (request.action === 'rename') {
            assertNotRoot(path)
            const original = await target.handle.stat(path, state.controller.signal)
            if (!original || (request.version !== undefined && original.version !== request.version)) throw new Error('FILE_CONFLICT')
            if (!target.handle.capabilities.rename || await target.handle.stat(filePath(request.to!), state.controller.signal)) throw new Error('FILE_CONFLICT')
            this.guard(target, state.controller.signal); commitAttempted = true
            await target.handle.rename(path, filePath(request.to!), state.controller.signal)
          } else { await this.executeDelete(id, request.planId!, identity); return }
          this.guard(target, state.controller.signal)
          state.items[0].status = 'succeeded'
        } catch (error) { state.items[0].status = commitAttempted && uncertain(error) ? 'unknown' : this.cancelled(state, error) ? 'cancelled' : 'failed'; state.items[0].error = [message(error), state.items[0].error].filter(Boolean).join('; ') }
        await this.finish(id)
      }).catch(async error => {
        state.items[0].status = this.cancelled(state, error) ? 'cancelled' : 'failed'
        state.items[0].error = message(error)
        try { await this.finish(id) }
        catch (finishError) {
          // finish() 自身失败（收据写盘被占用等）不能让任务永远停在运行态：留痕并标为未知终态。
          console.error(`[remote-exec] 文件任务收尾失败（${id}）: ${message(finishError)}`)
          state.items[0].status = 'unknown'
          state.items[0].error = [`FILE_FINISH_FAILED: ${message(finishError)}`, state.items[0].error].filter(Boolean).join('; ')
        }
      })
    }
    // Delete expands this task to the whole plan; the browser only renders a page of items.
    return { task: this.task(id, identity, 0, DETAIL_LIMIT) }
  }
  private async executeDelete(id: string, planId: string, identity: FileIdentity): Promise<void> {
    const state = this.tasks.get(id)!
    const plan = this.plans.get(planId)
    if (!plan || plan.expires < Date.now()) throw new Error('FILE_PLAN_EXPIRED')
    this.owner(identity, plan.identity)
    if (plan.target.generation !== state.target.generation || plan.target.targetRevision !== state.target.targetRevision || plan.path !== filePath(state.request.path!)) throw new Error('FILE_TARGET_CHANGED')
    if (!state.target.handle.capabilities.remove) throw new Error('FILE_UNSUPPORTED')
    const current = await this.walk(state.target, plan.path)
    const versions = new Map(plan.entries.map(entry => [entry.path, entry.version]))
    if (current.length !== plan.entries.length || current.some(entry => versions.get(entry.path) !== entry.version)) throw new Error('FILE_CONFLICT')
    this.plans.delete(planId)
    state.items = plan.entries.map(entry => ({ ...this.item(entry), status: 'pending', total: 0 }))
    const blocked = new Set<string>()
    for (let i = state.items.length - 1; i >= 0; i--) {
      const item = state.items[i]; let attempted = false
      try {
        this.guard(state.target, state.controller.signal)
        if (blocked.has(item.path)) throw new Error('FILE_CONFLICT')
        const entry = await state.target.handle.stat(item.path, state.controller.signal)
        // Parent directory metadata changes as our children are removed; check its membership instead.
        if (!entry || entry.type !== plan.entries[i].type || (entry.type !== 'directory' && entry.version !== plan.entries[i].version)) throw new Error('FILE_CONFLICT')
        if (entry.type === 'directory' && (await state.target.handle.list(item.path, state.controller.signal)).length) throw new Error('FILE_CONFLICT')
        this.guard(state.target, state.controller.signal); attempted = true
        await state.target.handle.remove(item.path, item.type, state.controller.signal)
        item.status = 'succeeded'
      } catch (error) {
        item.status = attempted && uncertain(error) ? 'unknown' : state.controller.signal.aborted ? 'cancelled' : 'failed'; item.error = message(error)
        // Reverse traversal sees descendants first; indexing every ancestor keeps later checks O(1).
        let ancestor = item.path
        while (true) { blocked.add(ancestor); if (ancestor === '/') break; ancestor = posix.dirname(ancestor) }
        if (fatal(error)) { for (let j = 0; j < i; j++) state.items[j].status = 'cancelled'; break }
      }
    }
    // One progress update for the whole delete keeps emission independent of the entry count.
    // A receipt write failure must not flip deletions that already succeeded on the remote.
    await this.publish(id, true).catch(() => {})
    await this.finish(id)
  }
  /** 票据超限时整任务失败，绝不淘汰其他任务未领取的票据。 */
  private ticket(id: string, state: TaskState, item: FileTaskItem, direction: 'upload' | 'download', expected: string | null): FileTransferTicket | undefined {
    if (this.tickets.size >= this.maxTickets) {
      for (const pending of state.items) if (pending.status === 'pending') { pending.status = 'failed'; pending.error = 'FILE_TICKET_LIMIT: 文件传输票据过多' }
      return undefined
    }
    const ticket = { id: randomUUID(), taskId: id, path: item.path, direction, size: item.total, expiresAt: Date.now() + 600000 }
    item.ticket = ticket.id
    this.tickets.set(ticket.id, { ticket, target: state.target, identity: state.identity, item, claimed: false, expected })
    return ticket
  }
  private async failTicketLimit(id: string, state: TaskState): Promise<never> {
    const error = new Error('FILE_TICKET_LIMIT: 文件传输票据过多')
    await this.failPreparation(id, state, error)
    throw error
  }
  private async prepareUpload(identity: FileIdentity, target: FileTarget, request: FileRequest, root: string): Promise<unknown> {
    if (!target.handle.capabilities.write) throw new Error('FILE_UNSUPPORTED')
    if ((await target.handle.stat(root, target.signal))?.type !== 'directory') throw new Error('FILE_INVALID_DIRECTORY')
    this.guard(target)
    const manifest = request.manifest ?? []
    if (!manifest.length || manifest.length > (this.options.maxEntries ?? 100000)) throw new Error('FILE_ENTRY_LIMIT')
    const paths = new Set<string>()
    const entries = manifest.map(entry => {
      relativeFilePath(entry.path)
      if (entry.path.split('/').length > (this.options.maxDepth ?? 128) || !['file', 'directory'].includes(entry.type) || !Number.isSafeInteger(entry.size) || entry.size < 0 || (target.handle.capabilities.maxFileBytes !== undefined && entry.size > target.handle.capabilities.maxFileBytes)) throw new Error('FILE_INVALID_MANIFEST')
      const path = childFilePath(root, entry.path)
      if (paths.has(path)) throw new Error('FILE_DUPLICATE_PATH')
      paths.add(path)
      return { ...entry, path }
    })
    // File-only selection can contain nested relative paths; include all implicit parents
    // in preflight so no directory is created before the complete manifest is validated.
    for (const entry of [...entries]) {
      let parent = posix.dirname(entry.path)
      while (parent !== root && parent !== '/') {
        if (!paths.has(parent)) { paths.add(parent); entries.push({ path: parent, type: 'directory', size: 0 }) }
        parent = posix.dirname(parent)
      }
    }
    if (entries.length > (this.options.maxEntries ?? 100000)) throw new Error('FILE_ENTRY_LIMIT')
    const files = new Set(entries.filter(entry => entry.type === 'file').map(entry => entry.path))
    for (const entry of entries) {
      let parent = posix.dirname(entry.path)
      while (parent !== root && parent !== '/') { if (files.has(parent)) throw new Error('FILE_INVALID_MANIFEST'); parent = posix.dirname(parent) }
    }
    const existing = await this.statAll(target, entries)
    for (const entry of entries) if (entry.type === 'directory' && existing.get(entry.path)?.type === 'symlink') throw new Error('FILE_SYMLINK_PARENT')
    if (request.overwrite === 'cancel' && [...existing.values()].some(Boolean)) throw new Error('FILE_CONFLICT')
    const { id, state, duplicate } = await this.create(identity, target, request, entries.map(entry => this.item(entry)))
    if (duplicate) {
      await state.ready
      return { task: this.task(id, identity, 0, DETAIL_LIMIT), tickets: [...this.tickets.values()].filter(row => row.ticket.taskId === id && !row.claimed).map(row => row.ticket) }
    }
    const needed = state.items.filter(item => item.type === 'file' && transferable(existing.get(item.path), request)).length
    if (this.tickets.size + needed > this.maxTickets) await this.failTicketLimit(id, state)
    const tickets: FileTransferTicket[] = []
    try {
      await this.beginDispatch(id, state)
      await this.scheduler.schedule(identity.serviceId, true, state.controller.signal, async () => {
        for (const item of [...state.items].sort((a, b) => a.path.length - b.path.length)) {
          const old = existing.get(item.path)!
          if (item.type === 'directory') {
            let attempted = false
            try { if (old?.type === 'directory') item.status = 'succeeded'; else if (old) throw new Error('FILE_CONFLICT'); else { this.guard(target, state.controller.signal); attempted = true; await target.handle.mkdir(item.path, state.controller.signal); this.guard(target, state.controller.signal); item.status = 'succeeded' } } catch (error) {
              item.status = attempted && uncertain(error) ? 'unknown' : state.controller.signal.aborted ? 'cancelled' : 'failed'; item.error = message(error)
              if (fatal(error) || state.controller.signal.aborted) { for (const pending of state.items) if (pending.status === 'pending') pending.status = 'cancelled'; break }
            }
          } else if (transferable(old, request)) { const ticket = this.ticket(id, state, item, 'upload', old?.version ?? null); if (ticket === undefined) break; tickets.push(ticket) }
          else if (old && request.overwrite !== 'replace') item.status = 'skipped'
          else { item.status = 'failed'; item.error = 'FILE_CONFLICT' }
        }
      }).catch(error => { for (const item of state.items) if (item.status === 'pending') { item.status = this.cancelled(state, error) ? 'cancelled' : 'failed'; item.error = message(error) } })
    } finally { state.prepared() }
    await this.finish(id)
    // 淘汰可能已发生在准备过程中，只返回仍有效的票据。
    return { task: this.task(id, identity, 0, DETAIL_LIMIT), tickets: tickets.filter(ticket => this.tickets.has(ticket.id)) }
  }
  private async prepareDownload(identity: FileIdentity, target: FileTarget, request: FileRequest, path: string): Promise<unknown> {
    if (!target.handle.capabilities.read) throw new Error('FILE_UNSUPPORTED')
    const entries = await this.walk(target, path)
    return this.prepareDownloadEntries(identity, target, request, entries)
  }
  /** 多选下载合并成一个任务：根路径去重、重叠子树只保留一次，避免同一文件两张票据。 */
  private async prepareDownloadSet(identity: FileIdentity, target: FileTarget, request: FileRequest): Promise<unknown> {
    if (!target.handle.capabilities.read) throw new Error('FILE_UNSUPPORTED')
    const raw = request.paths
    if (!Array.isArray(raw) || !raw.length || raw.length > 1000) throw new Error('FILE_INVALID_REQUEST: invalid paths')
    const roots = [...new Set(raw.map(filePath))].sort((a, b) => a.length - b.length)
    const entries: FileEntry[] = []
    const seen = new Set<string>()
    for (const root of roots) {
      if (entries.some(entry => entry.type === 'file' && root.startsWith(`${entry.path}/`))) throw new Error('FILE_INVALID_REQUEST: conflicting paths')
      if (seen.has(root)) continue
      const walked = await this.walk(target, root)
      for (const entry of walked) {
        if (seen.has(entry.path)) continue
        seen.add(entry.path)
        entries.push(entry)
        if (entries.length > (this.options.maxEntries ?? 100000)) throw new Error('FILE_ENTRY_LIMIT')
      }
    }
    return this.prepareDownloadEntries(identity, target, request, entries)
  }
  private async prepareDownloadEntries(identity: FileIdentity, target: FileTarget, request: FileRequest, entries: FileEntry[]): Promise<unknown> {
    const { id, state, duplicate } = await this.create(identity, target, request, entries.map(entry => this.item(entry)))
    if (duplicate) await state.ready
    else {
      const needed = entries.filter(entry => entry.type === 'file').length
      if (this.tickets.size + needed > this.maxTickets) await this.failTicketLimit(id, state)
      try {
        await this.beginDispatch(id, state)
        for (let i = 0; i < entries.length; i++) {
          if (entries[i].type === 'file') { if (this.ticket(id, state, state.items[i], 'download', entries[i].version) === undefined) break }
          else if (entries[i].type === 'directory' && !request.acknowledgeDirectories) state.items[i].status = 'succeeded'
        }
      } finally { state.prepared() }
      await this.finish(id)
    }
    return { task: this.task(id, identity, 0, DETAIL_LIMIT), entries, tickets: [...this.tickets.values()].filter(row => row.ticket.taskId === id && !row.claimed).map(row => row.ticket) }
  }
  ticketMetadata(id: string): { serviceId: string; actorKey: string; direction: 'upload' | 'download'; taskId: string; signal: AbortSignal } {
    const row = this.tickets.get(id)
    if (!row || row.claimed || row.ticket.expiresAt < Date.now()) throw new Error('FILE_TICKET_EXPIRED')
    return { serviceId: row.identity.serviceId, actorKey: row.identity.actorKey, direction: row.ticket.direction, taskId: row.ticket.taskId, signal: this.tasks.get(row.ticket.taskId)!.controller.signal }
  }
  private claim(id: string, identity: FileIdentity, direction: 'upload' | 'download'): TicketState {
    const row = this.tickets.get(id)
    this.ticketMetadata(id)
    this.owner(identity, row!.identity)
    if (row!.ticket.direction !== direction) throw new Error('FILE_ACCESS_DENIED')
    if (row!.item.status !== 'pending') throw new Error('FILE_TRANSFER_ALREADY_SETTLED')
    this.guard(row!.target, this.tasks.get(row!.ticket.taskId)!.controller.signal)
    row!.claimed = true
    return row!
  }
  async upload(id: string, chunks: AsyncIterable<Uint8Array>, identity: FileIdentity): Promise<void> {
    const row = this.claim(id, identity, 'upload')
    const state = this.tasks.get(row.ticket.taskId)!
    await this.scheduler.schedule(identity.serviceId, true, state.controller.signal, async () => {
      let attempted = false
      let stage
      try {
        row.item.status = 'running'
        stage = await row.target.handle.beginWrite(row.ticket.path, state.controller.signal)
        for await (const chunk of chunks) {
          this.guard(row.target, state.controller.signal)
          if (chunk.length > 256 * 1024 || row.item.bytes + chunk.length > row.ticket.size) throw new Error('FILE_TRANSFER_SIZE')
          await stage.write(chunk); row.item.bytes += chunk.length; state.bytes += chunk.length
          await this.publish(row.ticket.taskId)
        }
        if (row.item.bytes !== row.ticket.size) throw new Error('FILE_TRANSFER_SIZE')
        this.guard(row.target, state.controller.signal); attempted = true
        await stage.commit(row.expected)
        // A resolved commit is authoritative even if the target is replaced before the next guard.
        row.item.status = 'succeeded'
        try { this.guard(row.target, state.controller.signal) }
        catch (warning) { row.item.error = `FILE_COMMITTED_WARNING: ${message(warning)}` }
      } catch (error) { row.item.status = attempted && uncertain(error) ? 'unknown' : this.cancelled(state, error) ? 'cancelled' : 'failed'; row.item.error = message(error); throw error }
      finally { await stage?.abort().catch(error => { row.item.error = [row.item.error, `FILE_CLEANUP_FAILED: ${message(error)}`].filter(Boolean).join('; ') }); this.releaseTicket(row); await this.finish(row.ticket.taskId) }
    }).catch(async error => { if (row.item.status === 'pending') { row.item.status = this.cancelled(state, error) ? 'cancelled' : 'failed'; row.item.error = message(error); await this.finish(row.ticket.taskId) }; throw error })
  }
  async *download(id: string, identity: FileIdentity, deferCompletion = false): AsyncIterable<Uint8Array> {
    const row = this.claim(id, identity, 'download')
    const state = this.tasks.get(row.ticket.taskId)!
    // Permit stays held until the consumer acknowledges every yielded chunk.
    let release!: () => void
    let acquired!: () => void
    let rejected!: (error: unknown) => void
    const ready = new Promise<void>((resolve, reject) => { acquired = resolve; rejected = reject })
    const done = new Promise<void>(resolve => { release = resolve })
    const permit = this.scheduler.schedule(identity.serviceId, false, state.controller.signal, async () => { acquired(); await done })
    // A queue-full or cancelled permit must fail the transfer instead of reading without a permit.
    permit.catch(rejected)
    try {
      await ready; this.guard(row.target, state.controller.signal)
      row.item.status = 'running'
      const before = await row.target.handle.stat(row.ticket.path, state.controller.signal)
      if (before?.type !== 'file' || before.version !== row.expected) throw new Error('FILE_CONFLICT')
      for await (const chunk of row.target.handle.read(row.ticket.path, state.controller.signal)) {
        this.guard(row.target, state.controller.signal)
        for (let offset = 0; offset < chunk.length; offset += 65536) { const part = chunk.subarray(offset, offset + 65536); row.item.bytes += part.length; state.bytes += part.length; if (row.item.bytes > row.ticket.size) throw new Error('FILE_CONFLICT'); yield part; await this.publish(row.ticket.taskId) }
      }
      const after = await row.target.handle.stat(row.ticket.path, state.controller.signal)
      this.guard(row.target, state.controller.signal)
      if (after?.version !== row.expected || row.item.bytes !== row.ticket.size) throw new Error('FILE_CONFLICT')
      if (!deferCompletion) row.item.status = 'succeeded'
    } catch (error) { row.item.status = state.controller.signal.aborted ? 'cancelled' : 'failed'; row.item.error = message(error); throw error }
    finally {
      // Transport owns the final local-sink receipt in deferred mode, including
      // consumer return caused by a local write failure before the last chunk.
      if (row.item.status === 'running' && !deferCompletion) row.item.status = 'cancelled'
      if (row.item.status !== 'running') this.releaseTicket(row)
      release(); await permit.catch(() => {}); await this.finish(row.ticket.taskId)
    }
  }
  async finishDownload(id: string, identity: FileIdentity, success = true, error?: string, skipped = false): Promise<void> {
    const row = this.tickets.get(id)
    // The ticket is gone once the transfer settled; duplicate transport callbacks are idempotent.
    if (!row) return
    if (!row.claimed || row.ticket.direction !== 'download') throw new Error('FILE_ACCESS_DENIED')
    this.owner(identity, row.identity)
    if (row.item.status !== 'running') return
    const state = this.tasks.get(row.ticket.taskId)!
    if (success) { try { this.guard(row.target, state.controller.signal) } catch (reason) { success = false; error = message(reason) } }
    const unknown = !success && /^FILE_UNKNOWN/.test(String(error ?? ''))
    row.item.status = success ? skipped ? 'skipped' : 'succeeded' : state.controller.signal.aborted ? 'cancelled' : unknown ? 'unknown' : 'failed'
    if (!success) row.item.error = String(error ?? 'FILE_LOCAL_IO_FAILED').slice(0, 2048)
    this.releaseTicket(row)
    await this.finish(row.ticket.taskId)
  }
  /** 本地已有同名项且用户选择跳过时，不领取票据、不下载字节，直接记为 skipped。 */
  async skipDownload(id: string, identity: FileIdentity): Promise<void> {
    const row = this.tickets.get(id)
    if (!row) return
    if (row.ticket.direction !== 'download') throw new Error('FILE_ACCESS_DENIED')
    this.owner(identity, row.identity)
    if (row.item.status !== 'pending') return
    const state = this.tasks.get(row.ticket.taskId)!
    this.guard(row.target, state.controller.signal)
    row.item.status = 'skipped'
    this.releaseTicket(row)
    await this.finish(row.ticket.taskId)
  }
  /** 宿主侧复制循环用它感知取消；票据未过期时也可从 ticketMetadata 取得同一信号。 */
  taskSignal(id: string): AbortSignal | undefined { return this.tasks.get(id)?.controller.signal }
  async cancel(id: string, identity: FileIdentity): Promise<void> {
    const state = this.tasks.get(id)
    if (!state) {
      const record = this.receipt(id)
      if (record.actorKey !== identity.actorKey || record.serviceId !== identity.serviceId) throw new Error('FILE_ACCESS_DENIED')
      // An evicted settled task is already terminal; cancelling is a no-op rather than an error.
      if (record.phase === 'settled') return
      throw new Error('FILE_TASK_NOT_FOUND')
    }
    this.owner(identity, state.identity); state.controller.abort()
    for (const item of state.items) if (item.status === 'pending') item.status = 'cancelled'
    await this.finish(id)
  }
  private async retry(id: string, identity: FileIdentity): Promise<unknown> {
    const state = this.tasks.get(id)
    const record = this.receipt(id)
    if (state) this.owner(identity, state.identity)
    else if (record.actorKey !== identity.actorKey || record.serviceId !== identity.serviceId) throw new Error('FILE_ACCESS_DENIED')
    // An evicted task is rebuilt from its receipt: the stored request and failed items are all a retry needs.
    const task = state ? this.snapshot(record, state) : record.fileDetails as FileTask | undefined
    if (!task) throw new Error('FILE_TASK_NOT_FOUND')
    if (record.phase !== 'settled' || task.items.some(item => item.status === 'unknown')) throw new Error('FILE_RETRY_UNSAFE')
    // An evicted receipt only kept one page: retrying it could silently skip failed items.
    if (truncated(task)) throw new Error('FILE_RETRY_REQUIRES_NEW_CONFIRMATION')
    const failed = task.items.filter(item => item.status === 'failed')
    if (!failed.length) throw new Error('FILE_NO_FAILED_ITEMS')
    const request = state?.request ?? task.request
    const action = request?.action ?? (record.kind.startsWith('files:') ? record.kind.slice('files:'.length) : undefined)
    if (action === 'prepareUpload') {
      const root = filePath(request?.path ?? posix.dirname(failed[0].path))
      return this.request(identity, { action: 'prepareUpload', path: root, overwrite: request?.overwrite === 'replace' ? 'replace' : 'skip', manifest: failed.map(item => ({ path: posix.relative(root, item.path), type: item.type === 'directory' ? 'directory' : 'file', size: item.total })) })
    }
    if (isDownloadAction(action)) {
      const target = await this.options.resolveTarget(identity.serviceId)
      this.guard(target)
      const generation = state?.target.generation ?? record.generation
      if (target.targetRevision !== (state?.target.targetRevision ?? record.targetRevision) || target.generation !== generation) throw new Error('FILE_TARGET_CHANGED')
      const entries: FileEntry[] = []
      for (const item of failed) { const entry = await target.handle.stat(item.path, target.signal); this.guard(target); if (!entry || (entry.type !== 'file' && entry.type !== 'directory') || entry.type !== item.type) throw new Error('FILE_CONFLICT'); entries.push(entry) }
      // A failed directory can only exist when directories were acknowledged, so the fallback is unambiguous.
      return this.prepareDownloadEntries(identity, target, { action: 'prepareDownload', path: request?.path ?? failed[0].path, acknowledgeDirectories: request?.acknowledgeDirectories ?? failed.some(item => item.type === 'directory'), manifest: entries.map(entry => ({ path: entry.path, type: entry.type === 'directory' ? 'directory' : 'file', size: entry.size })) }, entries)
    }
    throw new Error('FILE_RETRY_REQUIRES_NEW_CONFIRMATION')
  }
  /** Missing receipts are terminal, so they are dropped instead of being treated as cancellable work. */
  private pending(id: string): boolean {
    const record = this.taskReceipt(id)
    if (!record) { this.dropTask(id); return false }
    return record.phase !== 'settled'
  }
  async cancelAll(): Promise<void> { await Promise.all([...this.tasks].filter(([id]) => this.pending(id)).map(([id, state]) => this.cancel(id, state.identity))) }
  async cancelService(serviceId: string): Promise<void> { await Promise.all([...this.tasks].filter(([id, state]) => state.identity.serviceId === serviceId && this.pending(id)).map(([id, state]) => this.cancel(id, state.identity))) }
  async close(): Promise<void> {
    clearInterval(this.expiryTimer)
    try { await this.cancelAll() } finally {
      // Release plans, tickets and retained task state even when a receipt cannot be settled.
      this.plans.clear(); this.planReservations.clear(); this.tickets.clear(); this.tasks.clear(); this.flushed.clear(); this.emitted.clear(); this.finishing.clear(); this.creating.clear()
    }
  }
}
