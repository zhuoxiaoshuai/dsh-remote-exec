import { randomUUID } from 'node:crypto'
import { constants as fsConstants, type Stats } from 'node:fs'
import * as fsp from 'node:fs/promises'
import path from 'node:path'
import { posix } from 'node:path'
import { replaceHostFile } from './agent-transfer.ts'
import type { FileEntry, FileManifestEntry, FileRequest, FileTask, FileTaskItem, FileTransferTicket } from './contracts.ts'
import { filePath } from './path.ts'
import type { LocalTransferMeta } from './local-contracts.ts'
import { commandError, localFsError, normalizeLocalPath } from './local.ts'

const MAX_JOBS = 200
const DEFAULT_MAX_ENTRIES = 100_000
const DEFAULT_MAX_DEPTH = 128
const IO_CHUNK = 256 * 1024

export interface TransferTaskControl {
  fileRequest(serviceId: string, request: FileRequest, requestKey: string): Promise<unknown>
  uploadFile(ticket: string, chunks: AsyncIterable<Uint8Array>, serviceId: string): Promise<void>
  downloadFile(ticket: string, serviceId: string): AsyncIterable<Uint8Array>
  finishDownload(ticket: string, serviceId: string, success: boolean, error?: string, skipped?: boolean): Promise<void>
  skipDownload(ticket: string, serviceId: string): Promise<void>
  taskSignal(taskId: string): Promise<AbortSignal | undefined>
}

export interface LocalTransferResult {
  task: FileTask
  meta: LocalTransferMeta
}

interface RemoteRoot { remote: string; name: string }
interface LocalRoot { name: string; source: string }
interface UploadJob {
  direction: 'upload'
  serviceId: string
  targetDir: string
  roots: LocalRoot[]
}
interface DownloadJob {
  direction: 'download'
  serviceId: string
  targetDir: string
  roots: RemoteRoot[]
  overwrite: 'skip' | 'replace'
}
type Job = UploadJob | DownloadJob

export interface LocalTransferOptions {
  maxJobs?: number
  maxEntries?: number
  maxDepth?: number
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
const fatal = (error: unknown): boolean => /FILE_(TARGET_CHANGED|CANCELLED|UNKNOWN)|CONNECTION|SESSION_CLOSED|CONTAINER_NOT_RUNNING/.test(errorText(error))
const relativePath = (rel: string): string => {
  if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0') || rel.split('/').some(part => !part || part === '.' || part === '..')) throw commandError('FILE_INVALID_PATH', '路径包含不支持的片段')
  return rel
}

/** 宿主侧本地 ↔ 远程流式复制：复用 FileService 的任务、票据、取消、重试与逐项回执。 */
export class LocalTransferBroker {
  private readonly jobs = new Map<string, Job>()
  private readonly running = new Set<Promise<void>>()
  private readonly maxJobs: number
  private readonly maxEntries: number
  private readonly maxDepth: number

  constructor(private readonly port: TransferTaskControl, options: LocalTransferOptions = {}) {
    this.maxJobs = options.maxJobs ?? MAX_JOBS
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH
  }

  async upload(input: { serviceId: string; paths: string[]; targetDir: string; overwrite?: 'skip' | 'replace' }, requestKey: string): Promise<LocalTransferResult> {
    const paths = this.selectedPaths(input.paths)
    const roots: LocalRoot[] = []
    const names = new Set<string>()
    for (const raw of paths) {
      const source = normalizeLocalPath(raw)
      const name = path.basename(source)
      if (!name || source === path.parse(source).root) throw commandError('FILE_INVALID_PATH', '不能发送磁盘根目录')
      if (/[\\/\0]/.test(name)) throw commandError('FILE_INVALID_PATH', '名称包含不支持的字符')
      if (names.has(name)) throw commandError('FILE_DUPLICATE_PATH', `本次选择包含同名条目：${name}`)
      names.add(name)
      roots.push({ name, source })
    }
    const manifest = await this.collectUpload(roots)
    const response = await this.port.fileRequest(input.serviceId, {
      action: 'prepareUpload', path: input.targetDir, overwrite: input.overwrite ?? 'skip', manifest,
    }, requestKey)
    const prepared = expectPrepared(response, true)
    const targetDir = prepared.task.request?.path ?? filePath(input.targetDir)
    const job: UploadJob = { direction: 'upload', serviceId: input.serviceId, targetDir, roots }
    this.remember(prepared.task.id, job)
    this.launch(this.runUpload(job, prepared.task.id, prepared.tickets))
    return { task: prepared.task, meta: { direction: 'upload', target: targetDir, source: commonDirectory(roots.map(root => root.source)) } }
  }

  async download(input: { serviceId: string; paths: string[]; targetDir: string; overwrite?: 'skip' | 'replace' }, requestKey: string): Promise<LocalTransferResult> {
    const targetDir = await this.validateLocalDirectory(input.targetDir)
    const selected = this.selectedPaths(input.paths).map(filePath)
    if (selected.includes('/')) throw commandError('FILE_INVALID_PATH', '不能下载远程根目录')
    const roots: RemoteRoot[] = []
    const names = new Set<string>()
    for (const remote of selected) {
      const name = posix.basename(remote)
      if (!name || name === '.' || name === '..') throw commandError('FILE_INVALID_PATH', '远程条目名称无效')
      if (names.has(name)) throw commandError('FILE_DUPLICATE_PATH', `本次选择包含同名条目：${name}`)
      names.add(name)
      roots.push({ remote, name })
    }
    const overwrite = input.overwrite ?? 'skip'
    const response = await this.port.fileRequest(input.serviceId, {
      action: 'prepareDownloadSet', paths: roots.map(root => root.remote), overwrite, acknowledgeDirectories: true,
    }, requestKey)
    const prepared = expectPrepared(response, false, true)
    const job: DownloadJob = { direction: 'download', serviceId: input.serviceId, targetDir, roots, overwrite }
    this.remember(prepared.task.id, job)
    this.launch(this.runDownload(job, prepared.task.id, prepared.entries, prepared.tickets))
    return { task: prepared.task, meta: { direction: 'download', target: targetDir, source: roots.length === 1 ? roots[0].remote : `${posix.dirname(roots[0].remote)} 等 ${roots.length} 项` } }
  }

  async retry(input: { serviceId: string; taskId: string }, requestKey: string): Promise<LocalTransferResult> {
    const job = this.jobs.get(input.taskId)
    if (!job) throw commandError('FILE_RETRY_REQUIRES_NEW_CONFIRMATION', '本地文件清单已释放，请重新发送')
    if (job.serviceId !== input.serviceId) throw commandError('FILE_ACCESS_DENIED', '任务不属于当前连接')
    const response = await this.port.fileRequest(input.serviceId, { action: 'retry', taskId: input.taskId }, requestKey)
    if (!response || typeof response !== 'object' || !('task' in response)) throw commandError('FILE_RETRY_REQUIRES_NEW_CONFIRMATION', '任务无法重试')
    const record = response as { task?: FileTask; tickets?: FileTransferTicket[]; entries?: FileEntry[] }
    if (!record.task || !Array.isArray(record.tickets)) throw commandError('FILE_RETRY_REQUIRES_NEW_CONFIRMATION', '任务无法重试')
    this.remember(record.task.id, job)
    if (job.direction === 'upload') {
      this.launch(this.runUpload(job, record.task.id, record.tickets))
      return { task: record.task, meta: { direction: 'upload', target: job.targetDir, source: commonDirectory(job.roots.map(root => root.source)) } }
    }
    this.launch(this.runDownload(job, record.task.id, record.entries ?? [], record.tickets))
    return { task: record.task, meta: { direction: 'download', target: job.targetDir, source: job.roots.length === 1 ? job.roots[0].remote : `${posix.dirname(job.roots[0].remote)} 等 ${job.roots.length} 项` } }
  }

  /** 宿主关闭或服务替换时取消仍在进行的任务，避免后台继续读本地或写本地。 */
  async dispose(): Promise<void> {
    const tasks: Promise<void>[] = []
    for (const [taskId, job] of this.jobs) {
      if (!this.running.size) break
      tasks.push(this.cancelRemaining(job.serviceId, taskId))
    }
    await Promise.allSettled(tasks)
  }

  private selectedPaths(raw: unknown): string[] {
    if (!Array.isArray(raw) || !raw.length || raw.length > 1000 || raw.some(item => typeof item !== 'string')) throw commandError('FILE_INVALID_PATH', '未选择要发送的条目')
    return [...new Set(raw as string[])]
  }

  private remember(taskId: string, job: Job): void {
    this.jobs.delete(taskId)
    this.jobs.set(taskId, job)
    while (this.jobs.size > this.maxJobs) {
      const oldest = this.jobs.keys().next().value
      if (oldest === undefined) break
      this.jobs.delete(oldest)
    }
  }

  private launch(operation: Promise<void>): void {
    const tracked = operation.catch(error => {
      console.error(`[remote-exec] 本地文件复制任务失败: ${errorText(error)}`)
    }).finally(() => { this.running.delete(tracked) })
    this.running.add(tracked)
  }

  private async collectUpload(roots: readonly LocalRoot[]): Promise<FileManifestEntry[]> {
    const entries: FileManifestEntry[] = []
    const queue: Array<{ absolute: string; relative: string; depth: number }> = roots.map(root => ({ absolute: root.source, relative: root.name, depth: 0 }))
    for (let index = 0; index < queue.length; index++) {
      const item = queue[index]
      if (entries.length >= this.maxEntries) throw commandError('FILE_ENTRY_LIMIT', `本次发送的条目超过 ${this.maxEntries} 个`)
      if (item.depth > this.maxDepth) throw commandError('FILE_DEPTH_LIMIT', `目录层级超过 ${this.maxDepth} 层`)
      let info: Stats
      try { info = await fsp.lstat(item.absolute) } catch (error) { throw localFsError(error, `无法读取 ${item.relative}`) }
      if (info.isSymbolicLink()) throw commandError('FILE_SYMLINK_UNSUPPORTED', `不支持发送符号链接：${item.relative}`)
      if (info.isDirectory()) {
        entries.push({ path: relativePath(item.relative), type: 'directory', size: 0 })
        let children: string[]
        try { children = (await fsp.readdir(item.absolute)).sort((a, b) => a.localeCompare(b)) } catch (error) { throw localFsError(error, `无法读取目录 ${item.relative}`) }
        for (const name of children) {
          if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) throw commandError('FILE_INVALID_PATH', `名称包含不支持的字符：${name}`)
          queue.push({ absolute: path.join(item.absolute, name), relative: `${item.relative}/${name}`, depth: item.depth + 1 })
          if (queue.length + entries.length > this.maxEntries * 2) throw commandError('FILE_ENTRY_LIMIT', `本次发送的条目超过 ${this.maxEntries} 个`)
        }
      } else if (info.isFile()) {
        if (!Number.isSafeInteger(info.size) || info.size < 0) throw commandError('FILE_LOCAL_IO_FAILED', `无法读取文件大小：${item.relative}`)
        entries.push({ path: relativePath(item.relative), type: 'file', size: info.size })
      } else {
        throw commandError('FILE_UNSUPPORTED', `不支持发送特殊文件：${item.relative}`)
      }
    }
    return entries
  }

  private async validateLocalDirectory(raw: string): Promise<string> {
    const target = normalizeLocalPath(raw)
    let info: Stats
    try { info = await fsp.lstat(target) } catch (error) { throw localFsError(error, '无法读取本地目标目录') }
    if (info.isSymbolicLink()) throw commandError('FILE_SYMLINK_UNSUPPORTED', '不支持写入符号链接目录')
    if (!info.isDirectory()) throw commandError('FILE_NOT_DIRECTORY', '本地目标路径不是目录')
    try { await fsp.access(target, fsConstants.W_OK) } catch { throw commandError('FILE_PERMISSION_DENIED', '本地目标目录不可写') }
    return target
  }

  private uploadSource(job: UploadJob, ticketPath: string): string {
    const rel = posix.relative(job.targetDir, ticketPath)
    const segments = relativePath(rel).split('/')
    const root = job.roots.find(candidate => candidate.name === segments[0])
    if (!root) throw commandError('FILE_INVALID_ENTRY', '上传票据路径不在本地选择范围内')
    return path.join(root.source, ...segments.slice(1))
  }

  private localTarget(job: DownloadJob, remotePath: string): string {
    const root = job.roots
      .filter(candidate => remotePath === candidate.remote || remotePath.startsWith(`${candidate.remote}/`))
      .sort((a, b) => b.remote.length - a.remote.length)[0]
    if (!root) throw commandError('FILE_INVALID_ENTRY', '远端票据路径不在下载选择范围内')
    const rel = posix.relative(root.remote, remotePath)
    const base = path.join(job.targetDir, root.name)
    if (!rel) return base
    const destination = path.join(base, ...relativePath(rel).split('/'))
    if (!isInside(job.targetDir, destination)) throw commandError('FILE_INVALID_PATH', '本地目标路径越界')
    return destination
  }

  private async ensureDirectory(directory: string, baseDir: string): Promise<void> {
    if (!isInside(baseDir, directory)) throw commandError('FILE_INVALID_PATH', '本地目标路径越界')
    const rel = path.relative(baseDir, directory)
    const segments = rel ? rel.split(path.sep).filter(Boolean) : []
    let current = baseDir
    for (const segment of ['', ...segments]) {
      if (segment) current = path.join(current, segment)
      let info: Stats | null = null
      try { info = await fsp.lstat(current) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw localFsError(error, '无法访问本地目标目录')
      }
      if (info) {
        if (info.isSymbolicLink()) throw commandError('FILE_SYMLINK_UNSUPPORTED', '本地目标目录含符号链接')
        if (!info.isDirectory()) throw commandError('FILE_LOCAL_CONFLICT', '本地已有同名文件，无法创建目录')
        continue
      }
      try { await fsp.mkdir(current) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw localFsError(error, '无法创建本地目录')
        try { info = await fsp.lstat(current) } catch (statError) { throw localFsError(statError, '无法访问本地目标目录') }
        if (info.isSymbolicLink()) throw commandError('FILE_SYMLINK_UNSUPPORTED', '本地目标目录含符号链接')
        if (!info.isDirectory()) throw commandError('FILE_LOCAL_CONFLICT', '本地已有同名文件，无法创建目录')
      }
    }
  }

  private async runUpload(job: UploadJob, taskId: string, tickets: readonly FileTransferTicket[]): Promise<void> {
    let stop = false
    try {
      for (const ticket of tickets) {
        const signal = await this.port.taskSignal(taskId)
        if (signal?.aborted) { stop = true; break }
        let source: string
        try { source = this.uploadSource(job, ticket.path) } catch (error) {
          if (!await this.rejectTicket(job.serviceId, ticket.id, errorText(error))) { stop = true; break }
          continue
        }
        try {
          await this.port.uploadFile(ticket.id, streamLocalFile(source, signal), job.serviceId)
        } catch (error) {
          if (fatal(error)) { stop = true; break }
        }
      }
    } finally {
      if (stop) await this.cancelRemaining(job.serviceId, taskId)
    }
  }

  private async runDownload(job: DownloadJob, taskId: string, entries: readonly FileEntry[], tickets: readonly FileTransferTicket[]): Promise<void> {
    let stop = false
    const signalOf = () => this.port.taskSignal(taskId)
    try {
      const directories = entries.filter(entry => entry.type === 'directory').sort((a, b) => a.path.length - b.path.length)
      for (const entry of directories) {
        const signal = await signalOf()
        if (signal?.aborted) { stop = true; break }
        try {
          const destination = this.localTarget(job, entry.path)
          await this.ensureDirectory(destination, job.targetDir)
        } catch (error) {
          if (fatal(error)) { stop = true; break }
          try { await this.completeDirectory(job.serviceId, taskId, entry.path, 'failed', errorText(error)) } catch { stop = true; break }
          continue
        }
        try { await this.completeDirectory(job.serviceId, taskId, entry.path, 'succeeded') } catch { stop = true; break }
      }
      if (!stop) {
        for (const ticket of tickets) {
          const signal = await signalOf()
          if (signal?.aborted) { stop = true; break }
          try {
            const destination = this.localTarget(job, ticket.path)
            await this.ensureDirectory(path.dirname(destination), job.targetDir)
            const existing = await this.localExistingFile(destination)
            if (existing && job.overwrite !== 'replace') {
              await this.port.skipDownload(ticket.id, job.serviceId)
              continue
            }
            await this.downloadOne(job, ticket, destination, signalOf)
          } catch (error) {
            if (fatal(error)) throw error
            if (!await this.rejectTicket(job.serviceId, ticket.id, errorText(error))) { stop = true; break }
          }
        }
      }
    } catch (error) {
      if (fatal(error)) stop = true
      else throw error
    } finally {
      if (stop) await this.cancelRemaining(job.serviceId, taskId)
    }
  }

  private async localExistingFile(destination: string): Promise<boolean> {
    try {
      const info = await fsp.lstat(destination)
      if (info.isSymbolicLink()) throw commandError('FILE_SYMLINK_UNSUPPORTED', '本地目标路径含符号链接')
      if (!info.isFile()) throw commandError('FILE_LOCAL_CONFLICT', '本地同名路径不是文件')
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      if (error instanceof Error && error.message.startsWith('FILE_')) throw error
      throw localFsError(error, '无法检查本地同名文件')
    }
  }

  private async downloadOne(job: DownloadJob, ticket: FileTransferTicket, destination: string, signalOf: () => Promise<AbortSignal | undefined>): Promise<void> {
    const temporary = path.join(path.dirname(destination), `.dsh-download-${randomUUID()}`)
    let handle: fsp.FileHandle | undefined
    let preserveTemporary = false
    try {
      try { handle = await fsp.open(temporary, 'wx', 0o600) } catch (error) { throw localFsError(error, '无法创建本地临时文件') }
      for await (const chunk of this.port.downloadFile(ticket.id, job.serviceId)) {
        const signal = await signalOf()
        if (signal?.aborted) throw commandError('FILE_CANCELLED', '下载已取消')
        let offset = 0
        while (offset < chunk.length) {
          const written = await handle.write(chunk, offset, chunk.length - offset)
          if (!written.bytesWritten) throw commandError('FILE_LOCAL_IO_FAILED', '本地写入未完成')
          offset += written.bytesWritten
        }
      }
      const signal = await signalOf()
      if (signal?.aborted) throw commandError('FILE_CANCELLED', '下载已取消')
      await handle.close(); handle = undefined
      if (job.overwrite === 'replace') {
        try { await replaceHostFile(temporary, destination) } catch (error) {
          if ((error as { preserveTemporary?: boolean }).preserveTemporary) preserveTemporary = true
          throw error
        }
        await this.port.finishDownload(ticket.id, job.serviceId, true)
        return
      }
      try {
        await fsp.link(temporary, destination)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          await fsp.rm(temporary, { force: true }).catch(() => {})
          await this.port.finishDownload(ticket.id, job.serviceId, true, undefined, true)
          return
        }
        throw localFsError(error, '无法写入本地目标文件')
      }
      await fsp.rm(temporary, { force: true }).catch(() => {})
      await this.port.finishDownload(ticket.id, job.serviceId, true)
    } catch (error) {
      const raw = errorText(error)
      const failure = preserveTemporary ? `FILE_UNKNOWN: ${raw}` : raw
      await this.port.finishDownload(ticket.id, job.serviceId, false, failure).catch(() => {})
      if (fatal(error) && !preserveTemporary) throw error
    } finally {
      await handle?.close().catch(() => {})
      if (!preserveTemporary) await fsp.rm(temporary, { force: true }).catch(() => {})
    }
  }

  private async completeDirectory(serviceId: string, taskId: string, pathName: string, status: 'succeeded' | 'failed', error?: string): Promise<void> {
    await this.port.fileRequest(serviceId, { action: 'completeEntry', taskId, path: pathName, status, ...(error ? { error } : {}) }, `local-complete-${randomUUID()}`)
  }

  /** 返回 false 表示票据既未拒绝成功也无法判定已结算，调用方应取消剩余工作避免悬挂。 */
  private async rejectTicket(serviceId: string, ticketId: string, error: string): Promise<boolean> {
    try {
      await this.port.fileRequest(serviceId, { action: 'rejectTransfer', ticketId, error: error.slice(0, 2048) }, `local-reject-${randomUUID()}`)
      return true
    } catch (failure) {
      // 票据已被 FileService 自行结算（例如下载流开始后失败或已过期）时无需重复标记。
      if (/FILE_(TICKET_EXPIRED|TRANSFER_ALREADY_CLAIMED|TRANSFER_ALREADY_SETTLED)/.test(errorText(failure))) return true
      return false
    }
  }

  private async cancelRemaining(serviceId: string, taskId: string): Promise<void> {
    try {
      await this.port.fileRequest(serviceId, { action: 'cancel', taskId }, `local-cancel-${randomUUID()}`)
    } catch {
      // 目标已断开 / 任务已结算时没有可取消的远端工作。
    }
  }
}

async function* streamLocalFile(source: string, signal?: AbortSignal): AsyncIterable<Uint8Array> {
  let handle: fsp.FileHandle
  try { handle = await fsp.open(source, 'r') } catch (error) { throw localFsError(error, '无法读取本地文件') }
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw commandError('FILE_LOCAL_IO_FAILED', '本地来源不是普通文件')
    const buffer = Buffer.allocUnsafe(IO_CHUNK)
    while (true) {
      if (signal?.aborted) throw commandError('FILE_CANCELLED', '上传已取消')
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      yield buffer.subarray(0, bytesRead)
    }
  } finally {
    await handle.close().catch(() => {})
  }
}

function expectPrepared(response: unknown, upload: boolean, withEntries = false): { task: FileTask; entries: FileEntry[]; tickets: FileTransferTicket[] } {
  if (!response || typeof response !== 'object') throw commandError('FILE_INVALID_RESPONSE', '文件服务未返回任务')
  const record = response as { task?: FileTask; tickets?: FileTransferTicket[]; entries?: FileEntry[] }
  if (!record.task || !Array.isArray(record.tickets)) throw commandError('FILE_INVALID_RESPONSE', '文件服务未返回传输票据')
  if (!upload && withEntries && !Array.isArray(record.entries)) throw commandError('FILE_INVALID_RESPONSE', '文件服务未返回下载清单')
  return { task: record.task, entries: record.entries ?? [], tickets: record.tickets }
}

function isInside(base: string, candidate: string): boolean {
  const rel = path.relative(base, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function commonDirectory(paths: readonly string[]): string {
  if (!paths.length) return ''
  if (paths.length === 1) {
    const value = paths[0]
    // 单个目录发送显示其父目录；单个文件发送显示所在目录。
    const parent = path.dirname(value)
    if (parent !== value) return parent
  }
  let parts = path.dirname(paths[0]).split(path.sep)
  for (const next of paths.slice(1)) {
    const candidate = path.dirname(next).split(path.sep)
    let i = 0
    while (i < parts.length && i < candidate.length && parts[i] === candidate[i]) i++
    parts = parts.slice(0, i)
  }
  return parts.join(path.sep) || path.sep
}

/** 供客户端/测试复用的任务方向判断，兼容新下载集合动作。 */
export function fileTaskDirection(task: Pick<FileTask, 'request' | 'items'>): 'upload' | 'download' | 'other' {
  const action = task.request?.action
  if (action === 'prepareUpload') return 'upload'
  if (action === 'prepareDownload' || action === 'prepareDownloadSet') return 'download'
  return 'other'
}

export type { FileTaskItem }