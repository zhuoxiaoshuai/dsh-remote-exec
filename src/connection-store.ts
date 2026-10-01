import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

type SavedCommon = { id: string; name: string; baseName?: string }

export type SavedSsh = SavedCommon & { type: 'ssh'; host: string; port: number; user: string; passwordAuth: boolean }
export type SavedDockerEngine = SavedCommon & { type: 'docker'; engine: true; containerId: string; containerName: string }
export type SavedDockerSsh = SavedCommon & { type: 'docker'; engine?: false; host: string; port: number; user: string; passwordAuth: boolean; containerId: string; containerName: string }
export type SavedDocker = SavedDockerEngine | SavedDockerSsh
declare const overlaySaved: unique symbol
export type SavedOverlay = SavedCommon & { readonly [overlaySaved]: true; type: string; platform?: unknown; target?: unknown }
export type SavedConnection = SavedSsh | SavedDocker | SavedOverlay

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
  private broken = false
  readonly path: string
  private conversationId: string
  constructor(conversationId: string, directory = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'remote-exec', 'connections')) {
    this.conversationId = conversationId
    this.path = join(directory, createHash('sha256').update(conversationId).digest('hex') + '.json')
  }
  load(): SavedConnection[] {
    if (!existsSync(this.path)) return []
    try {
      const file = JSON.parse(readFileSync(this.path, 'utf8'))
      if (file.version !== 1 || file.conversationId !== this.conversationId || !Array.isArray(file.connections)) throw new Error()
      const rows = file.connections.map(sanitize)
      if (new Set(rows.map((row: SavedConnection) => row.id)).size !== rows.length) throw new Error()
      return rows
    } catch { this.broken = true; throw new Error('无法读取此对话的连接记录，原文件已保留') }
  }
  save(rows: SavedConnection[]): void {
    if (this.broken) throw new Error('连接记录文件损坏，本次连接信息未保存，原文件已保留')
    const connections = rows.map(sanitize)
    mkdirSync(dirname(this.path), {recursive:true})
    const temp = `${this.path}.${randomUUID()}.tmp`
    try { writeFileSync(temp, JSON.stringify({version:1,conversationId:this.conversationId,connections}), {mode:0o600,flag:'wx'}); renameSync(temp,this.path) }
    finally { rmSync(temp,{force:true}) }
  }
  remove(): void { rmSync(this.path,{force:true}) }
}
function text(value: unknown): string { if (typeof value !== 'string' || !value.trim()) throw new Error('连接信息不完整'); return value }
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
    const commonSsh = {...common,host:text(value.host),port:value.port,user:text(value.user),passwordAuth:value.passwordAuth}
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
