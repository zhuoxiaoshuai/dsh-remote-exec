import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { Client, SFTPWrapper, Stats } from 'ssh2'
import { abortError } from '../adapter.ts'
import type { FileEntry, FileHandle, FileWriteStage } from './contracts.ts'

const DEFAULT_CALL_TIMEOUT_MS = 30_000

interface CallContext {
  timeoutMs: number
  inflight: Set<(error: Error) => void>
  isClosed: () => boolean
}

/**
 * SFTP 回调转 Promise。超时与断链必须给出可区分的失败，
 * 否则通道断开时任务会永久停在运行态且没有任何提示。
 */
function call<T>(
  invoke: (done: (error: Error | null | undefined, value?: T) => void) => void,
  context?: CallContext,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (error: Error | null | undefined, value?: T): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      context?.inflight.delete(fail)
      if (error) reject(error)
      else resolve(value as T)
    }
    const fail = (error: Error): void => settle(error)
    if (context?.isClosed()) { fail(new Error('CONNECTION_LOST: SFTP channel closed')); return }
    if (context) {
      context.inflight.add(fail)
      timer = setTimeout(() => fail(new Error(`SFTP_TIMEOUT: SFTP 调用超过 ${context.timeoutMs}ms 未响应`)), context.timeoutMs)
    }
    try { invoke((error, value) => settle(error, value)) }
    catch (error) { settle(error instanceof Error ? error : new Error(String(error))) }
  })
}
function check(signal?: AbortSignal): void { if (signal?.aborted) throw abortError() }
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
export interface SshIdentity { uid: number; gid: number }
/** 按当前远端用户判断目录可读/可写；root 直接放行。 */
export function sshAccess(type: FileEntry['type'], mode: number, uid: number, gid: number, me?: SshIdentity): { denied?: boolean; readonly?: boolean } {
  if (!me || me.uid === 0) return {}
  const shift = uid === me.uid ? 6 : gid === me.gid ? 3 : 0
  const bits = (mode >> shift) & 7
  const need = type === 'directory' ? 5 : 4
  return { ...((bits & need) === need ? {} : { denied: true }), ...((bits & 2) === 0 ? { readonly: true } : {}) }
}
function entry(path: string, attrs: Stats, me?: SshIdentity): FileEntry {
  const type: FileEntry['type'] = attrs.isSymbolicLink() ? 'symlink' : attrs.isDirectory() ? 'directory' : attrs.isFile() ? 'file' : 'other'
  return { name: posix.basename(path), path, type, size: attrs.size, mtimeMs: attrs.mtime * 1000, mode: attrs.mode, ...sshAccess(type, attrs.mode, attrs.uid, attrs.gid, me), version: `${attrs.mode}:${attrs.size}:${attrs.mtime}:${attrs.uid}:${attrs.gid}` }
}

export interface SshFilesOptions {
  /** 单次 SFTP 调用超时；测试可注入较短值。 */
  callTimeoutMs?: number
}

/** An independent SFTP channel on the authenticated target client. */
export async function openSshFiles(client: Client, options: SshFilesOptions = {}): Promise<FileHandle> {
  const inflight = new Set<(error: Error) => void>()
  let closed = false
  const context: CallContext = { timeoutMs: options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, inflight, isClosed: () => closed }
  const run = <T>(invoke: (done: (error: Error | null | undefined, value?: T) => void) => void): Promise<T> => call<T>(invoke, context)
  /** A timed-out mutation may still complete remotely; never present it as a safe, known failure. */
  const mutate = async <T>(invoke: (done: (error: Error | null | undefined, value?: T) => void) => void): Promise<T> => {
    try { return await run(invoke) }
    catch (error) {
      if (/^SFTP_TIMEOUT:/.test(messageOf(error))) throw new Error(`FILE_UNKNOWN: ${messageOf(error)}`)
      throw error
    }
  }
  // 断链时先拒绝所有在途调用，避免任务挂在 running 上等一个永远不会来的回调。
  const lost = (reason: string): void => {
    closed = true
    const pending = [...inflight]
    inflight.clear()
    for (const fail of pending) fail(new Error(reason))
  }
  const sftp = await run<SFTPWrapper>(done => client.sftp(done)).catch(error => {
    if (/subsystem/i.test(String((error as Error)?.message ?? error))) throw new Error('FILE_SFTP_UNAVAILABLE: 该 SSH 服务器未启用 SFTP，文件功能不可用；可继续使用终端')
    throw error
  })
  sftp.on('close', () => lost('CONNECTION_LOST: SFTP channel closed'))
  sftp.on('error', () => lost('CONNECTION_LOST: SFTP channel error'))
  const extensions = (sftp as SFTPWrapper & { _extensions?: Record<string, string> })._extensions
  const supportsHardlink = extensions?.['hardlink@openssh.com'] === '1'
  const valid = (signal?: AbortSignal) => { check(signal); if (closed) throw new Error('CONNECTION_LOST: SFTP channel closed') }
  const hardlink = async (target: string, linkPath: string, signal?: AbortSignal): Promise<void> => {
    valid(signal)
    if (!supportsHardlink) throw new Error('FILE_UNSUPPORTED: server cannot safely commit files without replacing racers')
    await run<void>(done => sftp.ext_openssh_hardlink(target, linkPath, done))
  }
  // 读取当前远端用户的 uid/gid，用于判断目录是否真的可读；失败时退回纯 mode 展示。
  let identityTimer: NodeJS.Timeout | undefined
  let stopIdentity = () => {}
  const identity = await new Promise<SshIdentity | undefined>(resolve => {
    let settled = false
    const finish = (value?: SshIdentity) => { if (!settled) { settled = true; if (identityTimer) clearTimeout(identityTimer); stopIdentity(); resolve(value) } }
    identityTimer = setTimeout(() => finish(), 2000)
    try {
      client.exec('id -u; id -g', (error, stream) => {
        if (error) return finish()
        let output = ''
        stopIdentity = () => stream.destroy()
        stream.on('data', (chunk: Buffer) => {
          if (output.length >= 128) { stream.destroy(); return }
          output += chunk.toString().slice(0, 128 - output.length)
        })
        stream.on('error', () => finish())
        stream.on('close', () => {
          const [uid, gid] = output.trim().split(/\s+/).map(Number)
          finish(Number.isInteger(uid) && Number.isInteger(gid) ? { uid, gid } : undefined)
        })
      })
    } catch { finish() }
  })
  const stages = new Set<FileWriteStage>()
  const stat = async (path: string, signal?: AbortSignal): Promise<FileEntry | null> => {
    valid(signal)
    try { return entry(path, await run<Stats>(done => sftp.lstat(path, done)), identity) }
    catch (error) { if ((error as { code?: number }).code === 2) return null; throw error }
  }
  return {
    capabilities: { read: true, write: true, mkdir: true, rename: true, remove: true, safeReplace: supportsHardlink },
    stat,
    async list(path, signal) {
      valid(signal)
      const directory = await run<Buffer>(done => sftp.opendir(path, done)).catch(error => {
        if ((error as { code?: number }).code === 3) throw new Error('FILE_PERMISSION_DENIED: 没有权限访问该目录')
        throw error
      })
      let parentLocked = false
      if (identity) {
        const parent = await run<Stats>(done => sftp.lstat(path, done))
        const access = sshAccess('directory', parent.mode, parent.uid, parent.gid, identity)
        parentLocked = access.denied === true || access.readonly === true
      }
      const entries: FileEntry[] = []
      let metadataBytes = 0
      try {
        while (true) {
          valid(signal)
          let rows: Array<{ filename: string; attrs: Stats }> | false
          try { rows = await run(done => sftp.readdir(directory, done)) }
          catch (error) { if ((error as { code?: number }).code === 1) break; throw error }
          if (!rows) break
          for (const row of rows) {
            if (row.filename === '.' || row.filename === '..') continue
            metadataBytes += Buffer.byteLength(row.filename) + 128
            if (entries.length >= 100_000 || metadataBytes > 16 * 1024 * 1024) throw new Error('FILE_LIMIT: directory metadata exceeds limit')
            entries.push(entry(posix.join(path, row.filename), row.attrs, identity))
          }
        }
        return parentLocked ? entries.map(entry => ({ ...entry, locked: true })) : entries
      } finally { await run<void>(done => sftp.close(directory, done)) }
    },
    async *read(path, signal) {
      valid(signal)
      const stream = sftp.createReadStream(path, { highWaterMark: 256 * 1024 })
      const abort = () => stream.destroy(abortError())
      signal?.addEventListener('abort', abort, { once: true })
      try { check(signal); for await (const chunk of stream) { check(signal); yield chunk as Buffer } }
      finally { signal?.removeEventListener('abort', abort); stream.destroy() }
    },
    async beginWrite(path, signal) {
      valid(signal)
      const temporary = posix.join(posix.dirname(path), `.dsh-upload-${randomUUID()}`)
      const fd = await run<Buffer>(done => sftp.open(temporary, 'wx', 0o600, done))
      let position = 0
      let finished = false
      let fdClosed = false
      const closeFd = async () => { if (!fdClosed) { fdClosed = true; await run<void>(done => sftp.close(fd, done)) } }
      const stage: FileWriteStage = {
        async write(bytes) {
          valid(signal)
          if (finished) throw new Error('FILE_STAGE_CLOSED: upload already finished')
          const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          await run<void>(done => sftp.write(fd, buffer, 0, buffer.length, position, done))
          position += buffer.length
        },
        async commit(expectedVersion) {
          valid(signal)
          if (finished) throw new Error('FILE_STAGE_CLOSED: upload already finished')
          await closeFd()
          const current = await stat(path, signal)
          if ((current?.version ?? null) !== expectedVersion) throw new Error('FILE_CONFLICT: target changed before save')
          if (current && current.type !== 'file') throw new Error('FILE_CONFLICT: target is not a regular file')
          if (!supportsHardlink) throw new Error('FILE_UNSUPPORTED: server cannot safely commit files without replacing racers')
          if (current) {
            const attrs = await run<Stats>(done => sftp.lstat(path, done))
            await run<void>(done => sftp.chmod(temporary, attrs.mode & 0o777, done))
          }
          const backup = current ? posix.join(posix.dirname(path), `.dsh-upload-backup-${randomUUID()}`) : undefined
          let moved = false
          try {
            if (backup) {
              // The destination is unique, so this rename cannot overwrite a racing file.
              await run<void>(done => sftp.rename(path, backup, done))
              moved = true
              const saved = await stat(backup, signal)
              if (!saved || saved.type !== 'file' || saved.version !== current!.version) throw new Error('FILE_CONFLICT: target changed before save')
            }
            // link(2) fails with EEXIST instead of overwriting a file created after stat.
            await hardlink(temporary, path, signal)
            finished = true
            stages.delete(stage)
            await Promise.allSettled([
              run<void>(done => sftp.unlink(temporary, done)),
              ...(backup ? [run<void>(done => sftp.unlink(backup, done))] : []),
            ])
          } catch (error) {
            const code = (error as { code?: number }).code
            if (typeof code !== 'number') {
              if (moved) {
                // The install acknowledgement may have been lost. Preserve both copies for inspection.
                finished = true
                stages.delete(stage)
                throw new Error(`FILE_UNKNOWN: save acknowledgement was lost; original retained at ${backup}`)
              }
              throw new Error('FILE_UNKNOWN: save acknowledgement was lost')
            }
            if (moved) {
              try {
                await hardlink(backup!, path, signal)
                await run<void>(done => sftp.unlink(backup!, done)).catch(() => {})
                moved = false
              } catch (restoreError) {
                const detail = (restoreError as { code?: number }).code === 4 ? 'another writer created the target' : messageOf(restoreError)
                throw new Error(`FILE_CONFLICT: target changed before save; original retained at ${backup} (${detail})`)
              }
            }
            throw error
          }
        },
        async abort() {
          if (finished) return
          finished = true
          stages.delete(stage)
          try { await closeFd() } finally { try { await run<void>(done => sftp.unlink(temporary, done)) } catch (error) { if ((error as { code?: number }).code !== 2) throw error } }
        },
      }
      stages.add(stage)
      return stage
    },
    async mkdir(path, signal) { valid(signal); await mutate<void>(done => sftp.mkdir(path, done)) },
    async rename(from, to, signal) {
      valid(signal)
      if (await stat(to, signal)) throw new Error('FILE_CONFLICT: destination already exists')
      try { await mutate<void>(done => sftp.rename(from, to, done)) }
      catch (error) {
        const detail = String((error as Error)?.message ?? error)
        if (/CONNECTION_|FILE_(CANCELLED|UNKNOWN)|AbortError/i.test(detail)) throw error
        throw new Error('FILE_RENAME_BLOCKED: 目标可能是只读挂载点、正在使用或权限不足')
      }
    },
    async remove(path, type, signal) { valid(signal); await mutate<void>(done => type === 'directory' ? sftp.rmdir(path, done) : sftp.unlink(path, done)) },
    async close() {
      if (closed) return
      await Promise.allSettled([...stages].map(stage => stage.abort()))
      closed = true
      sftp.end()
    },
  }
}
