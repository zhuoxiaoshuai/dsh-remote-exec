/**
 * AI 文件上传/下载：模型只传宿主路径与远端路径，由宿主按 256 KiB 分块流式搬运。
 * 审批在启动前完成；进度保存在有界内存表中，供 remote_file_transfer_status 查询。
 */
import { constants, createReadStream, promises as fsp } from 'node:fs'
import type { FileHandle as HostFileHandle } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { FileTarget } from './contracts.ts'
import { OperationStore, type OperationRecord } from '../foundation/operation-store.ts'
import { filePath } from './path.ts'
import { hostFileScheduler, type FileScheduler } from './scheduler.ts'

const CHUNK_BYTES = 256 * 1024
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024
const MAX_STATES = 200
const RETAIN_MS = 5 * 60 * 1000
/** 启动后最多等 60 秒，小文件通常直接返回结果。 */
const INLINE_WAIT_MS = 60_000
/** 仍未结束时建议的查询间隔（有主动通知时仅作兜底）。 */
const RETRY_AFTER_MS = 60_000

export type TransferDirection = 'upload' | 'download'
export interface TransferPreview { direction: TransferDirection; localPath: string; remotePath: string; size: number }
export interface TransferStatus {
  transferId: string
  requestKey: string
  status: 'running' | 'succeeded' | 'failed' | 'unknown'
  direction: TransferDirection
  path: string
  localPath: string
  bytes: number
  total: number
  /** running 时的建议查询间隔；结束后不再返回。 */
  retryAfterMs?: number
  error?: string
}
interface TransferRequest { direction: TransferDirection; localPath: string; remotePath: string; overwrite: boolean }
interface PersistedTransfer extends TransferStatus { request: TransferRequest }
interface TransferState extends TransferStatus {
  actorKey: string
  serviceId: string
  startedAt: number
  settledAt?: number
  operationOutcome?: 'succeeded' | 'failed' | 'cancelled' | 'not-run' | 'unknown'
  controller: AbortController
  request: TransferRequest
  unlink: () => void
  done: Promise<void>
  finish: () => void
  /** 首次调用超时后注册；传输结束时主动唤醒发起它的 agent。 */
  notify?: (status: TransferStatus) => void
}

export interface TransferStart {
  actorKey: string
  serviceId: string
  direction: TransferDirection
  localPath: string
  remotePath: string
  overwrite?: boolean
  requestKey?: string
  signal?: AbortSignal
  approve?(preview: TransferPreview): Promise<void>
  notify?(status: TransferStatus): void
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
const uncertain = (error: unknown): boolean => /FILE_UNKNOWN|FILE_TARGET_CHANGED|CONNECTION|SESSION_CLOSED|CONTAINER_NOT_RUNNING|AbortError|aborted|cancelled|socket|disconnected|closed/i.test(message(error))
const cancellationReason = (signal: AbortSignal): unknown => signal.reason ?? new Error('FILE_CANCELLED: 传输已取消')
const checkCancellation = (signal: AbortSignal): void => { if (signal.aborted) throw cancellationReason(signal) }
/** Approval and host preflight do not all accept a signal; stop waiting without letting their late result start a transfer. */
async function waitForCancellation<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  checkCancellation(signal)
  let abort = () => {}
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(cancellationReason(signal))
    signal.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([operation, cancelled]) }
  finally { signal.removeEventListener('abort', abort) }
}
const denyHost = (reason: string) => new Error(`FILE_HOST_PATH_DENIED: ${reason}`)
/** 把宿主文件系统的常见错误码收敛成稳定错误，避免把 Node 原文抛给模型。 */
export function hostFailure(error: unknown): Error {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC') return new Error('FILE_TRANSFER_LIMIT: 宿主磁盘空间不足')
  if (code === 'EACCES' || code === 'EPERM') return new Error('FILE_HOST_PATH_DENIED: 宿主路径不可写')
  if (code === 'ENOENT') return new Error('FILE_HOST_NOT_FOUND: 宿主路径不存在')
  if (code === 'EEXIST') return new Error('FILE_CONFLICT: 宿主文件已存在')
  return error instanceof Error ? error : new Error(String(error))
}

interface HostSource { path: string; size: number; sha256: string }
interface PreserveTemporaryError extends Error { preserveTemporary?: boolean }

/** Windows may refuse rename-over-existing. Move the old file aside first, and restore it if install fails. */
export async function replaceHostFile(temporary: string, destination: string): Promise<void> {
  try {
    await fsp.rename(temporary, destination)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code !== 'EEXIST' && code !== 'EPERM') throw hostFailure(error)
  }
  const backup = join(dirname(destination), `.dsh-ai-backup-${randomUUID()}`)
  try {
    await fsp.rename(destination, backup)
  } catch (error) {
    // The original never moved, so a failed backup is safe to report as-is.
    throw hostFailure(error)
  }
  try {
    await fsp.rename(temporary, destination)
  } catch (replacementError) {
    let displaced: string | undefined
    try {
      try {
        await fsp.lstat(destination)
        displaced = join(dirname(destination), `.dsh-ai-failed-${randomUUID()}`)
        await fsp.rename(destination, displaced)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      // link/copy with EXCL restores without overwriting a file created by a racing writer.
      try {
        await fsp.link(backup, destination)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (!['EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV'].includes(code ?? '')) throw error
        await fsp.copyFile(backup, destination, constants.COPYFILE_EXCL)
      }
      // Restoration succeeded. Failure to remove the backup must not misreport it.
      await fsp.rm(backup, { force: true }).catch(() => {})
    } catch {
      const retained = [backup, temporary, ...(displaced ? [displaced] : [])].join(', ')
      const failure: PreserveTemporaryError = new Error(`FILE_REPLACE_FAILED: 无法恢复原文件；保留路径: ${retained}`)
      failure.preserveTemporary = true
      throw failure
    }
    throw hostFailure(replacementError)
  }
  // The new file is in place. A stale backup is safer than turning success into failure.
  await fsp.rm(backup, { force: true }).catch(() => {})
}

export class AgentTransferManager {
  private readonly states = new Map<string, TransferState>()
  private readonly starts = new Map<string, { request: TransferRequest; promise: Promise<TransferStatus> }>()
  private readonly store: OperationStore
  private loading?: Promise<void>
  private readonly maxBytes: number
  private readonly inlineWaitMs: number
  private readonly scheduler: FileScheduler
  private readonly fileTarget: (serviceId: string) => Promise<FileTarget>

  constructor(options: { fileTarget: (serviceId: string) => Promise<FileTarget>; maxBytes?: number; inlineWaitMs?: number; scheduler?: FileScheduler; store?: OperationStore; persistent?: boolean }) {
    this.fileTarget = options.fileTarget
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.inlineWaitMs = options.inlineWaitMs ?? INLINE_WAIT_MS
    this.scheduler = options.scheduler ?? hostFileScheduler
    this.store = options.store ?? new OperationStore('agent-file-transfers', { persistent: options.persistent ?? true })
  }

  private ensureLoaded(): Promise<void> {
    this.loading ??= this.store.load().then(() => {}).catch(error => { this.loading = undefined; throw error })
    return this.loading
  }
  private requestFor(input: TransferStart): TransferRequest {
    if (!isAbsolute(input.localPath) || input.localPath.includes('\0')) throw denyHost('宿主路径必须是绝对路径')
    return { direction: input.direction, localPath: resolve(input.localPath), remotePath: filePath(input.remotePath), overwrite: input.overwrite === true }
  }
  private requestKeyFor(input: TransferStart, request: TransferRequest): string {
    if (input.requestKey) return input.requestKey
    return `agent-transfer:${createHash('sha256').update(JSON.stringify([input.serviceId, request])).digest('hex')}`
  }
  private sameRequest(record: OperationRecord, request: TransferRequest): PersistedTransfer | undefined {
    const details = record.fileDetails as PersistedTransfer | undefined
    if (!details || !details.request) return undefined
    if (JSON.stringify(details.request) !== JSON.stringify(request)) throw new Error('REQUEST_CONFLICT')
    return details
  }
  private receiptStatus(record: OperationRecord, details: PersistedTransfer): TransferStatus {
    const status: TransferStatus['status'] = record.phase !== 'settled' ? 'unknown' : details.status === 'running' ? record.outcome === 'succeeded' ? 'succeeded' : record.outcome === 'unknown' ? 'unknown' : 'failed' : details.status
    return this.brief({ ...details, status, error: record.reason ?? details.error })
  }
  private restored(record: OperationRecord, request: TransferRequest): TransferStatus {
    const details = this.sameRequest(record, request)
    if (record.phase !== 'settled') return { transferId: record.id, requestKey: record.requestKey, status: 'unknown', direction: request.direction, path: request.remotePath, localPath: request.localPath, bytes: details?.bytes ?? 0, total: details?.total ?? 0, error: 'FILE_TASK_RESTORED: inspect receipt; do not replay' }
    if (details) return this.receiptStatus(record, details)
    const status = record.outcome === 'succeeded' ? 'succeeded' : record.outcome === 'unknown' ? 'unknown' : 'failed'
    return { transferId: record.id, requestKey: record.requestKey, status, direction: request.direction, path: request.remotePath, localPath: request.localPath, bytes: 0, total: 0, ...(record.reason ? { error: record.reason } : {}) }
  }

  private async hostSource(localPath: string, signal: AbortSignal): Promise<HostSource> {
    checkCancellation(signal)
    if (!isAbsolute(localPath) || localPath.includes('\0')) throw denyHost('宿主路径必须是绝对路径')
    let real: string
    try { real = await fsp.realpath(localPath) } catch (error) { throw hostFailure(error) }
    checkCancellation(signal)
    const info = await fsp.stat(real).catch(error => { throw hostFailure(error) })
    checkCancellation(signal)
    if (!info.isFile()) throw new Error('FILE_HOST_NOT_FILE: 宿主路径不是文件')
    if (info.size > this.maxBytes) throw new Error(`FILE_TRANSFER_LIMIT: 文件超过 ${this.maxBytes} 字节`)
    const hash = createHash('sha256')
    const stream = createReadStream(real, { highWaterMark: CHUNK_BYTES, signal })
    let size = 0
    try {
      for await (const chunk of stream) {
        checkCancellation(signal)
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += bytes.length
        if (size > this.maxBytes) throw new Error(`FILE_TRANSFER_LIMIT: 文件超过 ${this.maxBytes} 字节`)
        hash.update(bytes)
      }
    } finally { stream.destroy() }
    checkCancellation(signal)
    const after = await fsp.stat(real).catch(error => { throw hostFailure(error) })
    checkCancellation(signal)
    if (size !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error('FILE_CONFLICT: 宿主源文件在读取过程中发生变化')
    return { path: real, size, sha256: hash.digest('hex') }
  }

  private async hostDestination(localPath: string, overwrite: boolean): Promise<string> {
    if (!isAbsolute(localPath) || localPath.includes('\0')) throw denyHost('宿主路径必须是绝对路径')
    const absolute = resolve(localPath)
    let parent: string
    try { parent = await fsp.realpath(dirname(absolute)) } catch (error) { throw hostFailure(error) }
    const destination = join(parent, basename(absolute))
    let info
    try { info = await fsp.lstat(destination) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw hostFailure(error)
    }
    if (info) {
      if (info.isSymbolicLink()) throw denyHost('目标不能是符号链接')
      if (!info.isFile()) throw new Error('FILE_HOST_NOT_FILE: 宿主路径不是文件')
      if (!overwrite) throw new Error('FILE_CONFLICT: 宿主文件已存在')
    }
    return destination
  }

  private sweep(): void {
    const now = Date.now()
    for (const [id, row] of this.states) if (row.settledAt !== undefined && now - row.settledAt > RETAIN_MS) this.states.delete(id)
  }

  private admit(input: TransferStart, id: string, requestKey: string, request: TransferRequest, total: number, controller: AbortController, unlink: () => void): TransferState {
    this.sweep()
    if (this.states.size >= MAX_STATES) {
      for (const [id, row] of this.states) if (row.status !== 'running') { this.states.delete(id); break }
      if (this.states.size >= MAX_STATES) throw new Error('FILE_TRANSFER_LIMIT: 传输任务过多')
    }
    let finish = () => {}
    const done = new Promise<void>(resolve => { finish = resolve })
    const state: TransferState = {
      transferId: id, requestKey, status: 'running', direction: request.direction,
      path: request.remotePath, localPath: request.localPath, bytes: 0, total,
      actorKey: input.actorKey, serviceId: input.serviceId, startedAt: Date.now(), controller, request, unlink,
      done, finish,
    }
    this.states.set(state.transferId, state)
    return state
  }

  private signalOf(state: TransferState, target: FileTarget): AbortSignal {
    return target.signal ? AbortSignal.any([state.controller.signal, target.signal]) : state.controller.signal
  }
  private guardTarget(target: FileTarget, signal: AbortSignal): void {
    if (signal.aborted) throw cancellationReason(signal)
    if (target.isCurrent?.() === false) throw new Error('FILE_TARGET_CHANGED: 连接已变化')
  }

  /** 小文件通常 60 秒内结束；超时则返回 running，结束时主动唤醒 agent。 */
  private async waitBrief(state: TransferState): Promise<TransferStatus> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, this.inlineWaitMs) })
    await Promise.race([state.done, timeout])
    if (timer) clearTimeout(timer)
    return this.brief(state)
  }

  private brief(row: TransferStatus): TransferStatus {
    return {
      transferId: row.transferId, requestKey: row.requestKey, status: row.status, direction: row.direction,
      path: row.path, localPath: row.localPath, bytes: row.bytes, total: row.total,
      ...(row.status === 'running' ? { retryAfterMs: RETRY_AFTER_MS } : {}),
      ...(row.error ? { error: row.error } : {}),
    }
  }

  /** 结算一次：远端结果与本地回执写入分离，回执失败不能改写已知结果。 */
  private async settle(state: TransferState): Promise<void> {
    if (state.settledAt !== undefined) return
    state.settledAt = Date.now()
    state.unlink()
    const outcome = state.operationOutcome ?? (state.status === 'succeeded' ? 'succeeded' : state.status === 'unknown' ? 'unknown' : 'failed')
    try {
      await this.store.settle(state.transferId, { outcome, reason: state.error, fileDetails: { ...this.brief(state), request: state.request } satisfies PersistedTransfer })
    } catch (error) {
      console.warn(`[remote-exec] AI 文件传输回执写入失败（${state.transferId}）：${message(error)}`)
    }
    state.finish()
    const notify = state.notify
    state.notify = undefined
    if (!notify) return
    try { notify(this.brief(state)) } catch { /* agent 已结束，忽略 */ }
  }

  async start(input: TransferStart): Promise<TransferStatus> {
    if (input.signal?.aborted) throw input.signal.reason
    const request = this.requestFor(input)
    const requestKey = this.requestKeyFor(input, request)
    const key = JSON.stringify([input.actorKey, input.serviceId, requestKey])
    const pending = this.starts.get(key)
    if (pending) {
      if (JSON.stringify(pending.request) !== JSON.stringify(request)) throw new Error('REQUEST_CONFLICT')
      return pending.promise
    }
    const promise = this.startOnce(input, request, requestKey)
    this.starts.set(key, { request, promise })
    try { return await promise }
    finally { if (this.starts.get(key)?.promise === promise) this.starts.delete(key) }
  }
  private async startOnce(input: TransferStart, request: TransferRequest, requestKey: string): Promise<TransferStatus> {
    await this.ensureLoaded()
    const previous = this.store.findByRequestKey(input.actorKey, 'agent-file-transfer', requestKey)
    if (previous) {
      const live = this.states.get(previous.id)
      this.sameRequest(previous, request)
      return live ? this.brief(live) : this.restored(previous, request)
    }
    const controller = new AbortController()
    const abort = () => controller.abort(input.signal?.reason)
    const unlink = () => input.signal?.removeEventListener('abort', abort)
    input.signal?.addEventListener('abort', abort, { once: true })
    const signal = controller.signal
    let admitted = false
    let state: TransferState | undefined
    try {
      if (request.direction === 'upload') {
        const source = await waitForCancellation(this.hostSource(request.localPath, signal), signal)
        const target = await waitForCancellation(this.fileTarget(input.serviceId), signal)
        const targetSignal = target.signal ? AbortSignal.any([signal, target.signal]) : signal
        const existing = await waitForCancellation(target.handle.stat(request.remotePath, targetSignal), targetSignal)
        if (existing && existing.type !== 'file') throw new Error('FILE_UNSUPPORTED: 目标不是普通文件')
        if (existing && !request.overwrite) throw new Error('FILE_CONFLICT: 远端文件已存在')
        await waitForCancellation(Promise.resolve(input.approve?.({ direction: 'upload', localPath: source.path, remotePath: request.remotePath, size: source.size })), targetSignal)
        this.guardTarget(target, targetSignal)
        state = await this.createTransfer(input, target, request, requestKey, source.size, controller, unlink)
        admitted = true
        if (state.settledAt !== undefined) return this.brief(state)
        this.dispatch(state, target, true, () => this.runUpload(state!, target, request.remotePath, source.path, source.sha256, existing?.version ?? null))
        return await this.finishStart(state, input.notify)
      }
      const destination = await waitForCancellation(this.hostDestination(request.localPath, request.overwrite), signal)
      const target = await waitForCancellation(this.fileTarget(input.serviceId), signal)
      const targetSignal = target.signal ? AbortSignal.any([signal, target.signal]) : signal
      const existing = await waitForCancellation(target.handle.stat(request.remotePath, targetSignal), targetSignal)
      if (!existing) throw new Error('FILE_NOT_FOUND: 远端文件不存在')
      if (existing.type !== 'file') throw new Error('FILE_UNSUPPORTED: 目标不是普通文件')
      if (existing.size > this.maxBytes) throw new Error(`FILE_TRANSFER_LIMIT: 文件超过 ${this.maxBytes} 字节`)
      await waitForCancellation(Promise.resolve(input.approve?.({ direction: 'download', localPath: destination, remotePath: request.remotePath, size: existing.size })), targetSignal)
      this.guardTarget(target, targetSignal)
      state = await this.createTransfer(input, target, request, requestKey, existing.size, controller, unlink)
      admitted = true
      if (state.settledAt !== undefined) return this.brief(state)
      this.dispatch(state, target, false, () => this.runDownload(state!, target, request.remotePath, destination, existing.version, request.overwrite))
      return await this.finishStart(state, input.notify)
    } catch (error) {
      if (!admitted) { unlink(); throw error }
      state!.status = 'failed'
      state!.error = message(error)
      const record = this.store.get(state!.transferId)
      state!.operationOutcome = signal.aborted ? 'cancelled' : record.dispatch === 'not-started' ? 'not-run' : 'failed'
      await this.settle(state!)
      throw error
    } finally {
      if (!admitted) unlink()
    }
  }
  private async createTransfer(input: TransferStart, target: FileTarget, request: TransferRequest, requestKey: string, total: number, controller: AbortController, unlink: () => void): Promise<TransferState> {
    const draft = { actorKey: input.actorKey, entrypoint: 'agent-file-transfer', requestKey, serviceId: input.serviceId, generation: target.generation, targetRevision: target.targetRevision, kind: `agent-transfer:${request.direction}`, payload: request }
    const created = await this.store.create(draft)
    if (created.duplicate) return this.admitRestored(created.record, input, request, controller, unlink)
    const state = this.admit(input, created.record.id, requestKey, request, total, controller, unlink)
    this.states.set(state.transferId, state)
    try {
      await this.store.updateDetails(state.transferId, { ...this.brief(state), request } satisfies PersistedTransfer)
      await this.store.transition(state.transferId, 'checking')
      this.guardTarget(target, this.signalOf(state, target))
      await this.store.beginDispatch(state.transferId)
      this.guardTarget(target, this.signalOf(state, target))
      return state
    } catch (error) {
      state.status = 'failed'
      state.error = message(error)
      const record = this.store.get(state.transferId)
      state.operationOutcome = this.signalOf(state, target).aborted ? 'cancelled' : record.dispatch === 'not-started' ? 'not-run' : 'failed'
      await this.settle(state)
      throw error
    }
  }
  private admitRestored(record: OperationRecord, input: TransferStart, request: TransferRequest, controller: AbortController, unlink: () => void): TransferState {
    const status = this.restored(record, request)
    const state = this.admit(input, record.id, record.requestKey, request, status.total, controller, unlink)
    Object.assign(state, status, { settledAt: Date.now(), operationOutcome: record.outcome })
    this.states.set(state.transferId, state)
    state.unlink()
    state.finish()
    return state
  }

  private dispatch(state: TransferState, target: FileTarget, write: boolean, run: () => Promise<void>): void {
    void this.scheduler.schedule(state.serviceId, write, this.signalOf(state, target), run).catch(async error => {
      if (state.status === 'running') {
        state.status = 'failed'
        state.error = message(error)
        state.operationOutcome = this.signalOf(state, target).aborted ? 'cancelled' : 'failed'
      }
      await this.settle(state)
    })
  }

  /** 首次调用等待窗口结束后，只有仍在运行才登记主动通知。 */
  private async finishStart(state: TransferState, notify?: (status: TransferStatus) => void): Promise<TransferStatus> {
    const status = await this.waitBrief(state)
    if (status.status !== 'running' || !notify) return status
    state.notify = notify
    // 等待窗口结束到登记之间已经结算：这里补一次通知，避免丢唤醒。
    if (state.status === 'running') return status
    state.notify = undefined
    try { notify(this.brief(state)) } catch { /* agent 已结束，忽略 */ }
    return this.brief(state)
  }

  private async runUpload(state: TransferState, target: FileTarget, remotePath: string, localPath: string, expectedSha256: string, expected: string | null): Promise<void> {
    const signal = this.signalOf(state, target)
    let stream: ReturnType<typeof createReadStream> | undefined
    let cancel: (() => void) | undefined
    let stage: Awaited<ReturnType<FileTarget['handle']['beginWrite']>> | undefined
    let commitAttempted = false
    const hash = createHash('sha256')
    try {
      if (signal.aborted) throw new Error('FILE_CANCELLED: 传输已取消')
      if (target.isCurrent && !target.isCurrent()) throw new Error('FILE_TARGET_CHANGED: 连接已变化')
      stream = createReadStream(localPath, { highWaterMark: CHUNK_BYTES })
      // 只结束读取，不在这里抛错：销毁带错误的流在迭代结束后会变成未处理的 error 事件。
      cancel = () => stream?.destroy()
      signal.addEventListener('abort', cancel, { once: true })
      stage = await target.handle.beginWrite(remotePath, signal)
      for await (const chunk of stream) {
        if (signal.aborted) throw new Error('FILE_CANCELLED: 传输已取消')
        // 传输期间重连后旧句柄仍然可用，必须逐块确认目标没有被替换。
        if (target.isCurrent && !target.isCurrent()) throw new Error('FILE_TARGET_CHANGED: 连接已变化')
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (state.bytes + bytes.length > state.total) throw new Error('FILE_TRANSFER_LIMIT: 文件大小发生变化')
        hash.update(bytes)
        await stage.write(bytes)
        state.bytes += bytes.length
      }
      if (signal.aborted) throw new Error('FILE_CANCELLED: 传输已取消')
      if (state.bytes !== state.total) throw new Error('FILE_TRANSFER_INCOMPLETE: 读取字节数与文件大小不一致')
      if (hash.digest('hex') !== expectedSha256) throw new Error('FILE_CONFLICT: 宿主源文件内容在传输过程中发生变化')
      // Last awaited preparation is complete: recheck both cancellation and target identity at the commit boundary.
      this.guardTarget(target, signal)
      commitAttempted = true
      await stage.commit(expected)
      state.status = 'succeeded'
      state.operationOutcome = 'succeeded'
    } catch (error) {
      let failure = message(error)
      await stage?.abort().catch(cleanup => { failure = `${failure}; FILE_CLEANUP_FAILED: ${message(cleanup)}` })
      const unknown = commitAttempted && (uncertain(error) || signal.aborted)
      state.status = unknown ? 'unknown' : 'failed'
      state.operationOutcome = unknown ? 'unknown' : signal.aborted ? 'cancelled' : 'failed'
      state.error = failure
    } finally {
      if (cancel) signal.removeEventListener('abort', cancel)
      stream?.destroy()
      await this.settle(state)
    }
  }

  private async runDownload(state: TransferState, target: FileTarget, remotePath: string, localPath: string, version: string, overwrite: boolean): Promise<void> {
    const signal = this.signalOf(state, target)
    const temporary = join(dirname(localPath), `.dsh-ai-download-${state.transferId}`)
    let file: HostFileHandle | undefined
    let preserveTemporary = false
    try {
      if (signal.aborted) throw new Error('FILE_CANCELLED: 传输已取消')
      if (target.isCurrent && !target.isCurrent()) throw new Error('FILE_TARGET_CHANGED: 连接已变化')
      file = await fsp.open(temporary, 'wx', 0o600).catch(error => { throw hostFailure(error) })
      for await (const chunk of target.handle.read(remotePath, signal)) {
        if (signal.aborted) throw new Error('FILE_CANCELLED: 传输已取消')
        if (target.isCurrent && !target.isCurrent()) throw new Error('FILE_TARGET_CHANGED: 连接已变化')
        if (state.bytes + chunk.length > state.total) throw new Error('FILE_TRANSFER_LIMIT: 文件大小发生变化')
        // 文件句柄允许部分写入，必须写满整块再计进度。
        let offset = 0
        while (offset < chunk.length) {
          const written = await file.write(chunk, offset, chunk.length - offset).catch(error => { throw hostFailure(error) })
          if (!written.bytesWritten) throw new Error('FILE_IO: 宿主写入未完成')
          offset += written.bytesWritten
        }
        state.bytes += chunk.length
      }
      if (state.bytes !== state.total) throw new Error('FILE_TRANSFER_INCOMPLETE: 读取字节数与文件大小不一致')
      const after = await target.handle.stat(remotePath, signal)
      if (after?.version !== version) throw new Error('FILE_CONFLICT: 远端文件已变化')
      this.guardTarget(target, signal)
      await file.close()
      file = undefined
      this.guardTarget(target, signal)
      if (overwrite) {
        await replaceHostFile(temporary, localPath)
      } else {
        // 目标已存在时 link 会失败，避免覆盖他人新建的文件。
        await fsp.link(temporary, localPath).catch(error => { throw hostFailure(error) })
        // 文件已经落位，临时文件删除失败不应把成功改判为失败。
        await fsp.rm(temporary, { force: true }).catch(() => {})
      }
      state.status = 'succeeded'
      state.operationOutcome = 'succeeded'
    } catch (error) {
      preserveTemporary = (error as PreserveTemporaryError | undefined)?.preserveTemporary === true
      state.status = preserveTemporary ? 'unknown' : 'failed'
      state.operationOutcome = preserveTemporary ? 'unknown' : signal.aborted ? 'cancelled' : 'failed'
      state.error = message(error)
    } finally {
      let cleanup: unknown
      await file?.close().catch(error => { cleanup = error })
      if (state.status !== 'succeeded' && !preserveTemporary) await fsp.rm(temporary, { force: true }).catch(error => { cleanup ??= error })
      if (cleanup) state.error = [state.error, `FILE_CLEANUP_FAILED: ${message(cleanup)}`].filter(Boolean).join('; ')
      await this.settle(state)
    }
  }

  async status(transferId: string, actorKey: string): Promise<TransferStatus> {
    if (typeof transferId !== 'string' || !transferId) throw new Error('FILE_TRANSFER_NOT_FOUND: 传输任务不存在')
    await this.ensureLoaded()
    this.sweep()
    const row = this.states.get(transferId)
    if (row) {
      if (row.actorKey !== actorKey) throw new Error('FILE_ACCESS_DENIED: 无权查看该传输')
      return this.brief(row)
    }
    const record = this.store.findById(transferId)
    if (!record) throw new Error('FILE_TRANSFER_NOT_FOUND: 传输任务不存在')
    if (record.actorKey !== actorKey) throw new Error('FILE_ACCESS_DENIED: 无权查看该传输')
    const details = record.fileDetails as PersistedTransfer | undefined
    if (details) return this.receiptStatus(record, details)
    const direction: TransferDirection = record.kind.endsWith('upload') ? 'upload' : 'download'
    const status = record.phase !== 'settled' || record.outcome === 'unknown' ? 'unknown' : record.outcome === 'succeeded' ? 'succeeded' : 'failed'
    return { transferId: record.id, requestKey: record.requestKey, status, direction, path: '', localPath: '', bytes: 0, total: 0, ...(record.reason ? { error: record.reason } : {}) }
  }

  /** 宿主卸载时终止所有运行中的传输，避免后台任务继续写远端。 */
  dispose(): void {
    for (const row of this.states.values()) if (row.status === 'running') row.controller.abort()
  }
}
