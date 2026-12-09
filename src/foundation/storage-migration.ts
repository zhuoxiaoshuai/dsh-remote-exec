import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { atomicWrite } from './atomic-json.ts'
import { withAsyncFileLock } from './file-lock.ts'

export interface MigrationFile { source: string; target: string }
export interface MigrationValidation { path: string; version: number; phase: 'source' | 'target' }
export interface StorageMigrationOptions {
  directory: string
  id: string
  fromVersion: number
  toVersion: number
  files: readonly MigrationFile[]
  /** Required source and target schema validation. Never inferred from field names. */
  validate(bytes: Buffer, context: MigrationValidation): void
  transform(bytes: Buffer, context: MigrationFile): Buffer | string | Promise<Buffer | string>
  maxFileBytes?: number
  /** Optional observability/fault injection; called only after an atomic marker. */
  checkpoint?(phase: string): void
}
interface FileEntry extends MigrationFile {
  sourceHash: string
  sourceBackup: string
  targetBeforeHash?: string
  targetBackup?: string
  staged: string
  transformedHash?: string
  applied?: boolean
  archive?: string
  archiveHash?: string
  archiveMissing?: boolean
  restored?: boolean
}
export interface MigrationManifest {
  version: 1
  id: string
  fromVersion: number
  toVersion: number
  status: 'preparing' | 'prepared' | 'applying' | 'committed' | 'rolling-back' | 'rolled-back'
  files: FileEntry[]
  revision: number
}
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const validHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const ARTIFACTS = '.remote-migrations'
const WINDOWS = process.platform === 'win32'
const DEFAULT_LIMIT = 32 * 1024 * 1024

function rootOf(directory: string): string {
  const root = resolve(directory)
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error('Migration directory must already exist')
  const canonical = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
  if (canonical(realpathSync(root)) !== canonical(root)) throw new Error('Migration directory cannot traverse symbolic links')
  return root
}
function inside(root: string, name: string): string {
  if (typeof name !== 'string' || !name || isAbsolute(name) || /[:\x00-\x1f]/.test(name) || name.split(/[\\/]/).some(part => !part || part === '..' || part === '.')) throw new Error('Invalid migration path')
  const target = resolve(root, name), suffix = relative(root, target)
  if (!suffix || suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) throw new Error('Migration path escapes directory')
  let cursor = root
  for (const part of suffix.split(sep)) {
    cursor = resolve(cursor, part)
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) throw new Error('Migration paths cannot traverse symbolic links')
  }
  return target
}
function userPath(root: string, name: string): string {
  if (name.split(/[\\/]/)[0].toLowerCase() === ARTIFACTS) throw new Error('Migration input cannot address its own artifacts')
  return inside(root, name)
}
function read(root: string, name: string, limit: number): Buffer {
  const path = inside(root, name), stat = statSync(path)
  if (!stat.isFile() || stat.size > limit) throw new Error('Migration input is not a bounded regular file')
  return readFileSync(path)
}
function atomic(root: string, name: string, bytes: Buffer | string): void {
  const path = inside(root, name)
  atomicWrite(path, bytes, { dirMode: 0o700, syncDirectory: true, strictDirectorySync: true })
}
function prefix(id: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id)) throw new Error('Invalid migration id')
  return `${ARTIFACTS}/${id}`
}
function writeManifest(root: string, manifest: MigrationManifest): void {
  manifest.revision++
  const json = JSON.stringify(manifest)
  atomic(root, `${prefix(manifest.id)}/manifest.json`, JSON.stringify({ checksum: digest(json), manifest }))
}
function loadManifest(root: string, id: string, limit: number): MigrationManifest | undefined {
  const name = `${prefix(id)}/manifest.json`
  if (!existsSync(inside(root, name))) return
  const envelope = JSON.parse(read(root, name, limit).toString('utf8'))
  const manifest = envelope.manifest as MigrationManifest
  if (!manifest || envelope.checksum !== digest(JSON.stringify(manifest)) || manifest.version !== 1 || manifest.id !== id || !Number.isSafeInteger(manifest.revision) || !Array.isArray(manifest.files) || !['preparing','prepared','applying','committed','rolling-back','rolled-back'].includes(manifest.status)) throw new Error('Migration manifest integrity check failed')
  const targets = new Set<string>()
  if (!Number.isSafeInteger(manifest.fromVersion) || !Number.isSafeInteger(manifest.toVersion) || manifest.fromVersion < 1 || manifest.toVersion <= manifest.fromVersion) throw new Error('Invalid migration manifest version')
  for (const entry of manifest.files) {
    const target = userPath(root, entry.target)
    userPath(root, entry.source)
    const canonicalTarget = (target: string) => process.platform === 'win32' ? target.toLowerCase() : target
    if (targets.has(canonicalTarget(target)) || !validHash(entry.sourceHash) || (entry.targetBeforeHash !== undefined && !validHash(entry.targetBeforeHash)) || (entry.transformedHash !== undefined && !validHash(entry.transformedHash)) || (entry.archiveHash !== undefined && !validHash(entry.archiveHash))) throw new Error('Invalid migration manifest entries')
    if (!!entry.targetBackup !== !!entry.targetBeforeHash || !!entry.archive !== !!entry.archiveHash || [entry.applied,entry.archiveMissing,entry.restored].some(value => value !== undefined && typeof value !== 'boolean')) throw new Error('Invalid migration entry state')
    targets.add(canonicalTarget(target))
    for (const artifact of [entry.sourceBackup,entry.targetBackup,entry.staged,entry.archive]) if (artifact !== undefined) {
      if (!artifact.startsWith(`${prefix(id)}/`)) throw new Error('Migration artifact escapes transaction')
      inside(root, artifact)
    }
  }
  return manifest
}
function verify(root: string, name: string, hash: string, limit: number): Buffer {
  const bytes = read(root, name, limit)
  if (digest(bytes) !== hash) throw new Error('Migration file integrity check failed')
  return bytes
}
function currentHash(root: string, name: string, limit: number): string | undefined {
  return existsSync(inside(root, name)) ? digest(read(root, name, limit)) : undefined
}
function withLock<T>(root: string, id: string, action: () => Promise<T>): Promise<T> {
  const path = inside(root, `${ARTIFACTS}/migration.lock`)
  if (existsSync(inside(root, `${ARTIFACTS}/lock-recovery`))) throw new Error('Migration lock recovery is already in progress')
  return withAsyncFileLock(path, action, {
    meta: { id },
    // 迁移锁不做 stale 回收：遇到残留锁必须由人工按 lock-recovery 流程处理。
    staleMs: 0,
    locked: () => new Error('Migration is locked; inspect the lock before explicit recovery'),
  })
}
function limitOf(limit = DEFAULT_LIMIT): number {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid migration file limit')
  return limit
}

/** Explicit invocation only. All backups and validated staged files precede target writes. */
export async function migrateStorage(options: StorageMigrationOptions): Promise<MigrationManifest> {
  const root = rootOf(options.directory), limit = limitOf(options.maxFileBytes), base = prefix(options.id)
  if (!Number.isSafeInteger(options.fromVersion) || !Number.isSafeInteger(options.toVersion) || options.fromVersion < 1 || options.toVersion <= options.fromVersion || !options.files.length || typeof options.validate !== 'function' || typeof options.transform !== 'function') throw new Error('Invalid migration version or file plan')
  const targets = new Set<string>()
  const canonicalTarget = (target: string) => process.platform === 'win32' ? target.toLowerCase() : target
  for (const file of options.files) {
    userPath(root, file.source)
    const target = userPath(root, file.target)
    if (targets.has(canonicalTarget(target))) throw new Error('Duplicate migration target')
    targets.add(canonicalTarget(target))
  }
  return withLock(root, options.id, async () => {
    let manifest = loadManifest(root, options.id, limit)
    if (manifest && (manifest.fromVersion !== options.fromVersion || manifest.toVersion !== options.toVersion || JSON.stringify(manifest.files.map(({source,target}) => ({source,target}))) !== JSON.stringify(options.files.map(({source,target}) => ({source,target}))))) throw new Error('Migration recipe differs from its recorded plan')
    if (manifest?.status === 'rolling-back' || manifest?.status === 'rolled-back') throw new Error('Migration has entered rollback; use a new migration id')
    if (!manifest) {
      const files = options.files.map((file,index) => {
        const bytes = read(root,file.source,limit)
        options.validate(bytes,{path:file.source,version:options.fromVersion,phase:'source'})
        const targetBeforeHash = currentHash(root,file.target,limit)
        if (targetBeforeHash) options.validate(read(root,file.target,limit),{path:file.target,version:options.fromVersion,phase:'source'})
        return {...file,sourceHash:digest(bytes),sourceBackup:`${base}/originals/source-${index}.bin`,targetBeforeHash,targetBackup:targetBeforeHash ? `${base}/originals/target-${index}.bin` : undefined,staged:`${base}/staged/${index}.bin`}
      })
      manifest = {version:1,id:options.id,fromVersion:options.fromVersion,toVersion:options.toVersion,status:'preparing',files,revision:0}
      writeManifest(root,manifest)
      options.checkpoint?.('planned')
    }
    for (const entry of manifest.files) {
      if (!existsSync(inside(root,entry.sourceBackup))) atomic(root,entry.sourceBackup,verify(root,entry.source,entry.sourceHash,limit))
      verify(root,entry.sourceBackup,entry.sourceHash,limit)
      if (entry.targetBackup && entry.targetBeforeHash) {
        if (!existsSync(inside(root,entry.targetBackup))) atomic(root,entry.targetBackup,verify(root,entry.target,entry.targetBeforeHash,limit))
        verify(root,entry.targetBackup,entry.targetBeforeHash,limit)
      }
    }
    options.checkpoint?.('backed-up')
    if (manifest.status === 'committed') return manifest
    for (const entry of manifest.files) {
      if (entry.transformedHash) { verify(root,entry.staged,entry.transformedHash,limit); continue }
      const source = verify(root,entry.sourceBackup,entry.sourceHash,limit)
      const transformed = Buffer.from(await options.transform(source,{source:entry.source,target:entry.target}))
      if (transformed.length > limit) throw new Error('Transformed migration file exceeds limit')
      options.validate(transformed,{path:entry.target,version:options.toVersion,phase:'target'})
      atomic(root,entry.staged,transformed)
      entry.transformedHash = digest(transformed)
      writeManifest(root,manifest)
      options.checkpoint?.(`staged:${entry.target}`)
    }
    manifest.status = 'prepared';writeManifest(root,manifest);options.checkpoint?.('prepared')
    manifest.status = 'applying';writeManifest(root,manifest)
    for (const entry of manifest.files) {
      const hash = currentHash(root,entry.target,limit)
      if (hash === entry.transformedHash) entry.applied = true
      else {
        if (entry.applied || hash !== entry.targetBeforeHash) throw new Error('Migration target changed during apply')
        atomic(root,entry.target,verify(root,entry.staged,entry.transformedHash!,limit))
        entry.applied = true
      }
      writeManifest(root,manifest)
      options.checkpoint?.(`applied:${entry.target}`)
    }
    manifest.status = 'committed';writeManifest(root,manifest);options.checkpoint?.('committed')
    return manifest
  })
}

export interface RollbackStorageOptions { directory: string; id: string; maxFileBytes?: number; checkpoint?(phase: string): void }
/** Archive current affected files, then restore their pre-migration versions. */
export async function rollbackStorage(options: RollbackStorageOptions): Promise<MigrationManifest> {
  const root = rootOf(options.directory), limit = limitOf(options.maxFileBytes), base = prefix(options.id)
  return withLock(root,options.id,async () => {
    const manifest = loadManifest(root,options.id,limit)
    if (!manifest) throw new Error('Migration manifest is missing')
    for (const entry of manifest.files) {
      verify(root,entry.sourceBackup,entry.sourceHash,limit)
      if (entry.targetBackup && entry.targetBeforeHash) verify(root,entry.targetBackup,entry.targetBeforeHash,limit)
    }
    if (manifest.status === 'rolled-back') return manifest
    if (!['committed','applying','rolling-back'].includes(manifest.status)) throw new Error('Migration has not begun writing targets')
    manifest.status = 'rolling-back';writeManifest(root,manifest)
    for (const [index,entry] of manifest.files.entries()) {
      if (entry.archive || entry.archiveMissing) {
        if (entry.archive && entry.archiveHash) verify(root,entry.archive,entry.archiveHash,limit)
        continue
      }
      const hash = currentHash(root,entry.target,limit)
      if (hash === undefined) entry.archiveMissing = true
      else {
        entry.archive = `${base}/rollback-archive/${index}.bin`
        atomic(root,entry.archive,verify(root,entry.target,hash,limit));entry.archiveHash = hash
      }
      writeManifest(root,manifest);options.checkpoint?.(`archived:${entry.target}`)
    }
    options.checkpoint?.('archived')
    for (const entry of manifest.files) {
      const hash = currentHash(root,entry.target,limit)
      if (hash !== entry.targetBeforeHash) {
        if (entry.restored || hash !== entry.archiveHash) throw new Error('Rollback target changed after archive')
        if (entry.targetBackup && entry.targetBeforeHash) atomic(root,entry.target,verify(root,entry.targetBackup,entry.targetBeforeHash,limit))
        else rmSync(inside(root,entry.target),{force:true})
      }
      entry.restored = true;writeManifest(root,manifest);options.checkpoint?.(`restored:${entry.target}`)
    }
    manifest.status = 'rolled-back';writeManifest(root,manifest);options.checkpoint?.('rolled-back')
    return manifest
  })
}

export function inspectStorageMigration(directory: string, id: string): MigrationManifest | undefined {
  return loadManifest(rootOf(directory),id,DEFAULT_LIMIT)
}

export function inspectStorageMigrationLock(directory: string, id: string): { pid: number; checksum: string } | undefined {
  prefix(id)
  const root = rootOf(directory), name = `${ARTIFACTS}/migration.lock`
  if (!existsSync(inside(root,name))) return
  const bytes = read(root,name,4096), lock = JSON.parse(bytes.toString('utf8')) as {pid:number;id:string}
  if (!Number.isSafeInteger(lock.pid) || lock.pid < 1 || lock.id !== id) throw new Error('Invalid migration lock owner or migration id')
  return {pid:lock.pid,checksum:digest(bytes)}
}

/** Explicit dead-owner recovery; require the exact inspected lock hash. */
export function recoverStorageMigrationLock(directory: string, id: string, expectedHash: string): void {
  prefix(id)
  const root = rootOf(directory), path = inside(root,`${ARTIFACTS}/migration.lock`), recovery = inside(root,`${ARTIFACTS}/lock-recovery`)
  mkdirSync(recovery,{mode:0o700})
  try {
    const lock = inspectStorageMigrationLock(directory,id)
    if (!lock || lock.checksum !== expectedHash) throw new Error('Migration lock changed since inspection')
    try { process.kill(lock.pid,0);throw new Error('Migration owner is still running') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    // Archive the dead owner's lock so the interrupted run remains inspectable.
    renameSync(path,`${path}.abandoned.${randomUUID()}`)
  } finally { rmdirSync(recovery) }
}
