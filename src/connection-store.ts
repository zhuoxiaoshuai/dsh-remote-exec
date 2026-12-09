import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { remoteExecSessionDir } from './dsh-home.ts'
import { dirname, join } from 'node:path'
import { withFileLock } from './foundation/file-lock.ts'
import { atomicWrite } from './foundation/atomic-json.ts'

type SavedCommon = { id: string; name: string; baseName?: string }
const fileHash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
type SavedAuthKind = 'password' | 'publickey' | 'keyboard-interactive'
export interface SavedSshJump { host: string; port: number; user: string; authKind?: SavedAuthKind; identityFile?: string }
type SavedSshMeta = { authKind?: SavedAuthKind; identityFile?: string; jump?: SavedSshJump }

export type SavedSsh = SavedCommon & SavedSshMeta & { type: 'ssh'; host: string; port: number; user: string; passwordAuth: boolean }
export type SavedDockerEngine = SavedCommon & { type: 'docker'; engine: true; containerId: string; containerName: string }
export type SavedDockerSsh = SavedCommon & SavedSshMeta & { type: 'docker'; engine?: false; host: string; port: number; user: string; passwordAuth: boolean; containerId: string; containerName: string }
export type SavedDocker = SavedDockerEngine | SavedDockerSsh
/** 两层自动目录归类数据：第一层按集群、第二层按命名空间，key 为稳定 id，name 为展示名。 */
export interface TreePlacementLevel { key: string; name: string }
export interface TreePlacement {
  cluster: TreePlacementLevel
  namespace: TreePlacementLevel
}
declare const overlaySaved: unique symbol
export type SavedOverlay = SavedCommon & { readonly [overlaySaved]: true; type: string; platform?: unknown; target?: unknown; placement?: TreePlacement }
export type SavedConnection = SavedSsh | SavedDocker | SavedOverlay
export interface ConnectionCodec {
  decode(value: unknown): SavedConnection
  encode(value: SavedConnection): SavedConnection
}

export function isSavedSsh(row: SavedConnection): row is SavedSsh {
  return row.type === 'ssh'
}

export function isSavedDockerEngine(row: SavedConnection): row is SavedDockerEngine {
  return row.type === 'docker' && (row as { engine?: unknown }).engine === true
}

export function isSavedDockerSsh(row: SavedConnection): row is SavedDockerSsh {
  return row.type === 'docker' && (row as { engine?: unknown }).engine !== true
}

export function isSavedDocker(row: SavedConnection): row is SavedDocker {
  return row.type === 'docker'
}

/** One conversation owns one file; only explicitly selected fields reach disk. */
export class ConnectionStore {
  private readonly codecs = new Map<string, ConnectionCodec>()
  migrationWarnings: string[] = []
  private broken = false
  private savedHash?: string
  readonly path: string
  private conversationId: string
  constructor(conversationId = 'workspace', directory = remoteExecSessionDir(conversationId, 'connections')) {
    this.conversationId = conversationId
    this.path = join(directory, conversationId === 'workspace' ? 'connections.json' : createHash('sha256').update(conversationId).digest('hex') + '.json')
    try { this.savedHash = fileHash(readFileSync(this.path)) } catch { /* Missing files have an undefined baseline. */ }
  }
  registerCodec(kind: string, codec: ConnectionCodec): void {
    if (this.codecs.get(kind) === codec) return
    if (!/^[a-z][a-z0-9-]*$/.test(kind) || ['ssh', 'docker'].includes(kind) || this.codecs.has(kind) || typeof codec.decode !== 'function' || typeof codec.encode !== 'function') throw new Error('Invalid connection codec')
    this.codecs.set(kind, codec)
  }
  private transform(value: SavedConnection, writing: boolean): SavedConnection {
    const codec = this.codecs.get(value?.type)
    if (!codec) return sanitize(value)
    const row = writing ? codec.encode(value) : codec.decode(value)
    if (!row || row.type !== value.type || row.id !== value.id) throw new Error('Connection codec changed identity')
    text(row.id); text(row.name)
    return row
  }
  load(): SavedConnection[] {
    return withFileLock(this.path, () => {
      if (this.conversationId === 'workspace') this.migrateLegacy()
      let bytes: Buffer
      try { bytes = readFileSync(this.path) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') { this.savedHash = undefined; return [] }
        throw error
      }
      this.savedHash = fileHash(bytes)
      try {
        const file = JSON.parse(bytes.toString('utf8'))
        if (file.version !== 1 || file.conversationId !== this.conversationId || !Array.isArray(file.connections)) throw new Error()
        const decoded = this.decodeRows(file.connections, '当前文件')
        if (new Set(decoded.rows.map(row => row.id)).size !== decoded.rows.length) throw new Error()
        this.migrationWarnings.push(...decoded.warnings)
        if (decoded.warnings.length) this.broken = true
        return decoded.rows
      } catch { this.broken = true; throw new Error('无法读取此对话的连接记录，原文件已保留') }
    })
  }
  private decodeRows(values: SavedConnection[], source: string): { rows: SavedConnection[]; warnings: string[] } {
    const rows: SavedConnection[] = []
    const warnings: string[] = []
    for (const [index, value] of values.entries()) {
      try { rows.push(this.transform(value, false)) }
      catch { warnings.push(`${source} / ${index + 1}：连接记录无效，已跳过`) }
    }
    return { rows, warnings }
  }
  save(rows: SavedConnection[], migrationMappings?: Record<string, string>): void {
    if (this.broken) throw new Error('连接记录文件损坏，本次连接信息未保存，原文件已保留')
    withFileLock(this.path, () => {
      if (migrationMappings === undefined && existsSync(this.path)) migrationMappings = JSON.parse(readFileSync(this.path, 'utf8')).migrationMappings
      this.write(rows, migrationMappings)
    })
  }
  private write(rows: SavedConnection[], migrationMappings?: Record<string, string>): void {
    let current: Buffer | undefined
    try { current = readFileSync(this.path) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if ((current ? fileHash(current) : undefined) !== this.savedHash) throw new Error('CONNECTION_FILE_CHANGED: 连接记录已被其他实例修改，本次写入已拒绝')
    const connections = rows.map(row => this.transform(row, true))
    const bytes = Buffer.from(JSON.stringify({version:1,conversationId:this.conversationId,connections,migrationMappings}))
    atomicWrite(this.path, bytes)
    this.savedHash = fileHash(bytes)
  }
  retryMigration(): void {
    withFileLock(this.path, () => this.migrateLegacy(true))
  }
  private migrateLegacy(retry = false): void {
    const marker = join(dirname(this.path), 'migration.json')
    const previous = existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) : { mappings: {} }
    if (previous.version === 2 && !retry) { this.migrationWarnings = previous.warnings ?? []; return }
    let current: { version: number; conversationId: string; connections: SavedConnection[]; migrationMappings?: Record<string, string> } | undefined
    if (existsSync(this.path)) {
      try {
        current = JSON.parse(readFileSync(this.path, 'utf8'))
        if (current?.version !== 1 || current.conversationId !== this.conversationId || !Array.isArray(current.connections)) throw new Error()
        const decoded = this.decodeRows(current.connections, '当前文件')
        current.connections = decoded.rows
        if (decoded.warnings.length) {
          this.broken = true
          return
        }
      } catch { this.broken = true; throw new Error('工作空间连接文件损坏，原文件已保留，已停止写入') }
    }
    const mappings: Record<string, string> = current?.migrationMappings ?? previous.mappings ?? {}
    const rows = current?.connections ?? []
    const warnings: string[] = [...this.migrationWarnings]
    const legacy = join(dirname(dirname(this.path)), 'connections')
    const canonical = (row: SavedConnection) => JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))
    for (const file of existsSync(legacy) ? readdirSync(legacy).filter(name => name.endsWith('.json')).sort() : []) {
      let data: { version: number; conversationId: string; connections: SavedConnection[] }
      try {
        data = JSON.parse(readFileSync(join(legacy, file), 'utf8'))
        if (data.version !== 1 || typeof data.conversationId !== 'string' || !Array.isArray(data.connections)) throw new Error()
      } catch { warnings.push(`${file}：文件损坏或格式不支持`); continue }
      for (const [index, input] of data.connections.entries()) {
        try {
          const key = JSON.stringify([data.conversationId, input?.id])
          if (mappings[key]) continue
          if (!['ssh', 'docker'].includes(input?.type) && !this.codecs.has(input?.type)) { warnings.push(`${file} / ${index + 1}：来源暂不可用`); continue }
          let row = this.transform(input, false)
          const existing = rows.find(item => item.id === row.id)
          if (existing && canonical(existing) !== canonical(row)) row = { ...row, id: `${row.type}-${createHash('sha256').update(key).digest('hex')}` }
          if (!rows.some(item => item.id === row.id)) rows.push(row)
          mappings[key] = row.id
        } catch { warnings.push(`${file} / ${index + 1}：连接记录无效`) }
      }
    }
    this.write(rows, mappings)
    atomicWrite(marker, JSON.stringify({ version: 2, mappings, warnings }))
    this.migrationWarnings = warnings
  }
  remove(): void {
    withFileLock(this.path, () => {
      let current: Buffer | undefined
      try { current = readFileSync(this.path) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      if ((current ? fileHash(current) : undefined) !== this.savedHash) {
        let validReplacement = false
        try {
          const file = JSON.parse(current?.toString('utf8') ?? '')
          validReplacement = file?.version === 1 && file.conversationId === this.conversationId && Array.isArray(file.connections)
        } catch { /* Explicit removal may clean up a corrupt file. */ }
        if (validReplacement) throw new Error('CONNECTION_FILE_CHANGED: 连接记录已被其他实例修改，本次删除已拒绝')
      }
      rmSync(this.path, { force: true })
      this.savedHash = undefined
    })
  }
}
function text(value: unknown): string { if (typeof value !== 'string' || !value.trim()) throw new Error('连接信息不完整'); return value }
function authKind(value: unknown): SavedAuthKind | undefined {
  if (value === undefined) return
  if (value === 'password' || value === 'publickey' || value === 'keyboard-interactive') return value
  throw new Error('SSH 连接记录无效')
}
function sshMeta(value: { authKind?: unknown; identityFile?: unknown; jump?: unknown }): SavedSshMeta {
  const jump = value.jump
  let saved: SavedSshJump | undefined
  if (jump !== undefined) {
    if (!jump || typeof jump !== 'object') throw new Error('SSH 连接记录无效')
    const row = jump as { host?: unknown; port?: unknown; user?: unknown; authKind?: unknown; identityFile?: unknown }
    if (typeof row.host !== 'string' || !Number.isInteger(row.port) || (row.port as number) < 1 || (row.port as number) > 65535 || typeof row.user !== 'string') throw new Error('SSH 连接记录无效')
    saved = { host: text(row.host), port: row.port as number, user: text(row.user), authKind: authKind(row.authKind), identityFile: row.identityFile === undefined ? undefined : text(row.identityFile) }
  }
  return { authKind: authKind(value.authKind), identityFile: value.identityFile === undefined ? undefined : text(value.identityFile), jump: saved }
}
function jsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === undefined) return
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(item => jsonValue(item, depth + 1)).filter(item => item !== undefined)
  if (typeof value !== 'object') return
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    if (/password|token|secret|cookie|authorization/i.test(key)) return []
    const next = jsonValue(item, depth + 1)
    return next === undefined ? [] : [[key, next]]
  }))
}
function sanitize(value: SavedConnection): SavedConnection {
  const common = {id:text(value.id),name:text(value.name),baseName:typeof value.baseName === 'string' ? value.baseName : undefined}
  if (isSavedDockerEngine(value)) {
    if ('host' in value || 'port' in value || 'user' in value) throw new Error('容器连接记录无效')
    const containerId = text(value.containerId).toLowerCase()
    if (!/^[a-f0-9]{12,64}$/.test(containerId)) throw new Error('容器连接记录无效')
    return {...common,type:'docker',engine:true,containerId,containerName:text(value.containerName)}
  }
  if (isSavedSsh(value) || isSavedDockerSsh(value)) {
    if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535 || typeof value.passwordAuth !== 'boolean') throw new Error('SSH 连接记录无效')
    const commonSsh = {...common,...sshMeta(value),host:text(value.host),port:value.port,user:text(value.user),passwordAuth:value.passwordAuth}
    if (isSavedSsh(value)) return {...commonSsh,type:'ssh'}
    const containerId = text(value.containerId).toLowerCase()
    if (!/^[a-f0-9]{12,64}$/.test(containerId)) throw new Error('容器连接记录无效')
    return {...commonSsh,type:'docker',containerId,containerName:text(value.containerName)}
  }
  const type = text(value.type)
  const extra = jsonValue({ ...value, id: undefined, name: undefined, baseName: undefined, type: undefined })
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new Error('连接类型无效')
  return { ...common, type, ...extra } as SavedOverlay
}
