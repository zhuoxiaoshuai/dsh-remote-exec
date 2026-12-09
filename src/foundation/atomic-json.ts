import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, open, rename as renameAsync, rm as rmAsync } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * 唯一的 JSON 原子写实现。
 *
 * 行为与各 store 原有写法逐字节一致：同目录临时文件 + wx + 0o600 + fsync + rename。
 * `syncDirectory` 只给迁移这类需要保证目录项落盘的场景使用。
 */
export interface AtomicWriteOptions {
  /** File mode for the target file; default 0o600. */
  mode?: number
  /** Directory mode when creating the parent; default 0o755. */
  dirMode?: number
  /** fsync the containing directory after rename; default false. */
  syncDirectory?: boolean
  /** Directory fsync failures are fatal except on Windows where the call is unsupported; default false. */
  strictDirectorySync?: boolean
}

export function atomicWrite(path: string, contents: Buffer | string, options: AtomicWriteOptions = {}): void {
  mkdirSync(dirname(path), { recursive: true, mode: options.dirMode ?? 0o755 })
  const temporary = `${path}.${randomUUID()}.tmp`
  let descriptor: number | undefined
  try {
    descriptor = openSync(temporary, 'wx', options.mode ?? 0o600)
    writeFileSync(descriptor, contents)
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(temporary, path)
    if (options.syncDirectory) syncDirectory(dirname(path), options.strictDirectorySync === true)
  } finally {
    if (descriptor !== undefined) try { closeSync(descriptor) } catch { /* ignore */ }
    rmSync(temporary, { force: true })
  }
}

export async function atomicWriteAsync(path: string, contents: Buffer | string, options: AtomicWriteOptions = {}): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: options.dirMode ?? 0o755 })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const file = await open(temporary, 'wx', options.mode ?? 0o600)
    try {
      await file.writeFile(contents, typeof contents === 'string' ? 'utf8' : undefined)
      await file.sync()
    } finally { await file.close() }
    await renameAsync(temporary, path)
    if (options.syncDirectory) await syncDirectoryAsync(dirname(path), options.strictDirectorySync === true)
  } finally { await rmAsync(temporary, { force: true }).catch(() => {}) }
}

function syncDirectory(path: string, strict: boolean): void {
  let descriptor: number | undefined
  try {
    descriptor = openSync(path, 'r')
    fsyncSync(descriptor)
  } catch (error) {
    // 目录 fsync 在部分平台（Windows、部分网络文件系统）本就不可用；这些错误不改变提交结果。
    const code = (error as NodeJS.ErrnoException).code
    if (strict && !['EISDIR', 'EPERM', 'EINVAL', 'ENOTSUP'].includes(code ?? '')) throw error
  } finally { if (descriptor !== undefined) try { closeSync(descriptor) } catch { /* ignore */ } }
}

async function syncDirectoryAsync(path: string, strict: boolean): Promise<void> {
  try {
    const directory = await open(path, 'r')
    try { await directory.sync() } finally { await directory.close() }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (strict && !['EISDIR', 'EPERM', 'EINVAL', 'ENOTSUP'].includes(code ?? '')) throw error
  }
}
