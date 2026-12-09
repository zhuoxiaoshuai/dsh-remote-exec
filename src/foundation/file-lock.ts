import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, open, readFile, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** 无主锁（owner.json 缺失/损坏）可回收的最小锁龄：建立目录到写入 owner 的窗口只有毫秒级。 */
const UNOWNED_LOCK_STALE_MS = 10_000
/** 同进程残留锁（释放失败）可回收的最小锁龄：同进程不会重叠持有同一把同步锁。 */
const SELF_LOCK_STALE_MS = 5_000
/** 持有者 pid 看似存活但锁龄超过该值时按遗弃处理：临界区只做本地短读写，不可能合法持有半小时。 */
const ABANDONED_LOCK_STALE_MS = 30 * 60_000

interface FileLockOwner { pid: number; nonce: string }

/** 读取 owner.json；缺失、损坏或字段不合法都视为「无主」。 */
function lockOwner(ownerPath: string): FileLockOwner | undefined {
  try {
    const owner = JSON.parse(readFileSync(ownerPath, 'utf8')) as FileLockOwner
    return Number.isSafeInteger(owner?.pid) && owner.pid > 0 && typeof owner.nonce === 'string' ? owner : undefined
  } catch { return undefined }
}

/** ESRCH 才代表进程已不存在；EPERM 等一律按存活处理，宁可 fail closed。 */
function ownerAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
}

function lockAge(directory: string): number | undefined {
  try { return Math.max(0, Date.now() - statSync(directory).mtimeMs) } catch { return undefined }
}

/**
 * 陈旧锁判定：只有能证明持有者已无法继续持有（进程退出、无主超龄），
 * 或锁明显超过临界区合理时长时才回收；存活持有者的新锁一律不碰。
 */
function staleLockReason(directory: string, ownerPath: string): string | undefined {
  const age = lockAge(directory)
  if (age === undefined) return
  const owner = lockOwner(ownerPath)
  if (!owner) return age >= UNOWNED_LOCK_STALE_MS ? 'unowned' : undefined
  if (owner.pid === process.pid) return age >= SELF_LOCK_STALE_MS ? 'self' : undefined
  if (!ownerAlive(owner.pid)) return 'dead-owner'
  return age >= ABANDONED_LOCK_STALE_MS ? 'abandoned' : undefined
}

/**
 * 原子认领并删除陈旧锁：整个目录先改名到唯一路径，再核对拿到的确实是刚才判定为陈旧的同一把锁。
 * 改名与核对之间若持有者正常释放并被新持有者取代，必须把新锁放回原位并放弃本次回收。
 */
function reclaimStaleLock(directory: string, ownerPath: string): boolean {
  if (!staleLockReason(directory, ownerPath)) return false
  const expected = lockOwner(ownerPath)
  const stale = `${directory}.${randomUUID()}.stale`
  try { renameSync(directory, stale) } catch { return false }
  try {
    const moved = lockOwner(join(stale, 'owner.json'))
    const same = expected ? moved?.pid === expected.pid && moved.nonce === expected.nonce : moved === undefined
    if (!same) {
      try { renameSync(stale, directory) } catch { /* 原路径已被新锁占用，保留移动后的目录交给后续清理 */ }
      return false
    }
    return true
  } finally {
    try { rmSync(stale, { recursive: true, force: true }) } catch { /* 残留 .stale 目录不影响后续获取 */ }
  }
}

function createLock(directory: string, ownerPath: string, token: string): boolean {
  try { mkdirSync(directory, { mode: 0o700 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  try { writeFileSync(ownerPath, token, { flag: 'wx', mode: 0o600 }) }
  catch (error) {
    // 目录由本次独占创建；owner 写入失败时清掉空目录，避免留下无主锁。
    try { if (!existsSync(ownerPath)) rmdirSync(directory) } catch { /* 无主锁超龄后会被自动回收 */ }
    throw error
  }
  return true
}

function releaseLock(directory: string, ownerPath: string, token: string): void {
  try {
    if (!existsSync(ownerPath) || readFileSync(ownerPath, 'utf8') !== token) return
    rmSync(ownerPath, { force: true })
    try { rmdirSync(directory) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
    }
  } catch { /* 释放失败保留残留锁；下一次获取会按陈旧锁自动回收。 */ }
}

/**
 * 崩溃遗留的目录锁会阻塞后续所有读写，因此不能永久 fail closed：
 * 持有者进程已退出、owner 缺失超龄、或锁龄明显超过临界区时长时自动回收；
 * 存活持有者的新锁仍 fail closed，回收使用目录改名原子认领，避免误删刚建立的新锁。
 */
export function withFileLock<T>(path: string, action: () => T): T {
  mkdirSync(dirname(path), { recursive: true })
  const directory = `${path}.lock`
  const ownerPath = join(directory, 'owner.json')
  const token = JSON.stringify({ pid: process.pid, nonce: randomUUID(), at: Date.now() })
  const acquired = createLock(directory, ownerPath, token)
    || (reclaimStaleLock(directory, ownerPath) && createLock(directory, ownerPath, token))
  if (!acquired) {
    const owner = lockOwner(ownerPath)
    throw new Error(`FILE_LOCKED: ${path} 正由其他进程${owner ? `（pid ${owner.pid}）` : ''}占用；确认无写入进程后可手动检查并清理 ${directory}`)
  }
  try { return action() } finally { releaseLock(directory, ownerPath, token) }
}

/** 单个锁文件的持有句柄：token 用于释放时确认锁仍属于自己。 */
export interface LockFileHandle {
  readonly token: string
  release(): Promise<void>
}

export interface LockFileOptions {
  /** Extra metadata written beside pid/token. */
  meta?: Record<string, unknown>
  /** Age before an unreadable owner is treated as stale; 0 disables stale recovery. */
  staleMs?: number
  isProcessAlive?: (pid: number) => boolean
  /** Defaults to `${lockPath}.recovery`. */
  recoveryPath?: (lockPath: string) => string
  recoveryHook?: (stage: 'beforeClaim' | 'claimed', path: string) => Promise<void>
  /** Error factory for lock contention; callers keep their own machine-readable code. */
  locked?: (detail: string) => Error
  /** Error factory when the lock changed owner before release. */
  changed?: () => Error
}

interface Owner { pid: number; token: string }

function defaultProcessAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
}

function validOwner(value: unknown): Owner {
  const owner = value as Owner
  if (!owner || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.token !== 'string') throw new Error('invalid lock metadata')
  return owner
}

/**
 * 单文件排他锁。算法与 OperationStore 原有实现一致：
 * 先 wx 抢锁；失败时只有“持有者已退出且文件足够旧”才进入带 recovery 标记的回收，
 * 回收本身也串行化，避免两个竞争者同时删掉对方的新锁。
 */
export async function acquireLockFile(lockPath: string, options: LockFileOptions = {}): Promise<LockFileHandle> {
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 })
  const read = (path: string) => readFile(path, 'utf8')
  const alive = options.isProcessAlive ?? defaultProcessAlive
  const locked = options.locked ?? (detail => new Error(`FILE_LOCKED: ${detail}`))
  const changed = options.changed ?? (() => new Error('FILE_LOCK_CHANGED'))
  const staleMs = options.staleMs ?? 0
  const recoveryPath = options.recoveryPath ?? (path => `${path}.recovery`)

  const take = async (): Promise<string> => {
    const token = randomUUID()
    let file: FileHandle | undefined
    try {
      file = await open(lockPath, 'wx', 0o600)
      await file.writeFile(JSON.stringify({ pid: process.pid, token, ...(options.meta ?? {}) }), 'utf8')
      await file.sync()
    } catch (error) {
      // 只有自己创建出来的文件才能清理；EEXIST 时 file 为 undefined，绝不能删别人的锁。
      if (file) {
        await file.close().catch(() => {})
        await rm(lockPath, { force: true }).catch(() => {})
      }
      throw error
    }
    await file.close()
    return token
  }

  const releaseHandle = (token: string): LockFileHandle => ({
    token,
    async release() {
      const owner = validOwner(JSON.parse(await read(lockPath)))
      if (owner.token !== token) throw changed()
      await rm(lockPath)
    },
  })

  try { return releaseHandle(await take()) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  if (staleMs <= 0) throw locked('lock held')

  let owner: Owner | undefined
  let unreadable = false
  try {
    owner = validOwner(JSON.parse(await read(lockPath)))
  } catch {
    if (Date.now() - (await stat(lockPath)).mtimeMs < staleMs) throw locked('lock metadata unreadable')
    unreadable = true
  }
  if (owner && alive(owner.pid)) throw locked('lock held by a live process')

  const markerPath = recoveryPath(lockPath)
  const recovery = await acquireRecovery(markerPath)
  await options.recoveryHook?.('claimed', markerPath)
  try {
    if (unreadable) {
      if (Date.now() - (await stat(lockPath)).mtimeMs < staleMs) throw locked('lock held')
    } else {
      const current = validOwner(JSON.parse(await read(lockPath)))
      if (current.token !== owner!.token) throw locked('lock held')
    }
    await rm(lockPath)
    return releaseHandle(await take())
  } finally {
    await recovery.handle.close()
    // 只移除自己的 marker；回收期间可能已有新的竞争者替换。
    try {
      const current = JSON.parse(await read(markerPath)) as Owner
      if (current.token === recovery.token) await rm(markerPath, { force: true })
    } catch { /* marker 已消失或属于其他竞争者 */ }
  }

  async function acquireRecovery(path: string): Promise<{ handle: FileHandle; token: string }> {
    const takeMarker = async (): Promise<{ handle: FileHandle; token: string }> => {
      const token = randomUUID()
      const handle = await open(path, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, token, at: Date.now() }), 'utf8')
        await handle.sync()
      } catch (error) {
        await handle.close()
        await rm(path, { force: true })
        throw error
      }
      return { handle, token }
    }
    try { return await takeMarker() } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    let holder: Owner | undefined
    let markerUnreadable = false
    try {
      holder = validOwner(JSON.parse(await read(path)))
    } catch {
      if (Date.now() - (await stat(path)).mtimeMs < staleMs) throw locked('recovery in progress')
      markerUnreadable = true
    }
    if (holder && alive(holder.pid)) throw locked('recovery in progress')
    // 原子认领：只有一个竞争者能 rename 成功，其余 fail closed，绝不删除更新的 marker。
    const stale = `${path}.${randomUUID()}.stale`
    await options.recoveryHook?.('beforeClaim', path)
    try { await rename(path, stale) } catch { throw locked('recovery in progress') }
    try {
      let current: Owner | undefined
      try { current = validOwner(JSON.parse(await read(stale))) } catch {
        if (!markerUnreadable || Date.now() - (await stat(stale)).mtimeMs < staleMs) {
          await rename(stale, path).catch(() => rm(stale, { force: true }).catch(() => {}))
          throw locked('recovery in progress')
        }
      }
      if (current && (markerUnreadable || current.pid !== holder!.pid || current.token !== holder!.token || alive(current.pid))) {
        await rename(stale, path).catch(() => rm(stale, { force: true }).catch(() => {}))
        throw locked('recovery in progress')
      }
      await rm(stale, { force: true }).catch(() => {})
      return takeMarker()
    } catch (error) {
      if (!(error instanceof Error) || !String(error.message).includes('LOCKED')) await rm(stale, { force: true }).catch(() => {})
      throw error
    }
  }
}

/** 短临界区的异步锁：拿到句柄，执行动作，最后尽力释放。 */
export async function withAsyncFileLock<T>(lockPath: string, action: () => Promise<T>, options: LockFileOptions = {}): Promise<T> {
  const handle = await acquireLockFile(lockPath, options)
  try { return await action() }
  finally { await handle.release().catch(() => {}) }
}
