import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { remoteExecDir } from '../dsh-home.ts'
import { cleanListPreferences, migrateListMode } from '../list-preferences.ts'
import type { ListPreferences } from '../list-preferences.ts'
import { atomicWrite } from '../foundation/atomic-json.ts'
import { withFileLock } from '../foundation/file-lock.ts'
export interface ViewLayout { primary?: string; secondary?: string; focused?: string; ratio: number }
export interface ViewState { listPreferences?: Record<string, ListPreferences>; defaultListPreferences?: ListPreferences; views: Record<string, ViewLayout>; default?: ViewLayout }
export interface ViewStateSnapshot extends ViewState { warning?: string }
/** 逐项清洗历史偏好表；损坏项丢弃，不影响整个文件。 */
function cleanListMap(value: unknown): Record<string, ListPreferences> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, ListPreferences> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!key || key.length > 200 || ['__proto__', 'constructor', 'prototype'].includes(key)) continue
    const prefs = cleanListPreferences(raw)
    if (prefs) out[key] = prefs
  }
  return out
}
export function cleanLayout(value: unknown, ids?: Set<string>): ViewLayout {
  const row = value as Partial<ViewLayout>
  if (!row || typeof row !== 'object') throw new Error('Invalid view layout')
  const valid = (id: unknown): string | undefined => typeof id === 'string' && id.length <= 200 && (!ids || ids.has(id)) ? id : undefined
  let primary = valid(row.primary), secondary = valid(row.secondary)
  if (!primary) { primary = secondary; secondary = undefined }
  if (secondary === primary) secondary = undefined
  const focused = valid(row.focused)
  return { primary, secondary, focused: focused === primary || focused === secondary ? focused : primary, ratio: typeof row.ratio === 'number' && Number.isFinite(row.ratio) ? Math.max(25, Math.min(75, row.ratio)) : 50 }
}
const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const BROKEN_WARNING = '视图状态文件损坏或版本不支持，原文件已保留'
export class ViewStateStore {
  private state: ViewState = { views: {} }
  private broken = false
  private savedHash?: string
  readonly path: string
  constructor(path = remoteExecDir('workspace', 'view-state.json')) {
    this.path = path
    if (existsSync(path)) try {
      const bytes = readFileSync(path)
      const file = JSON.parse(bytes.toString('utf8'))
      if (file.version !== 1 || !file.views || typeof file.views !== 'object' || Array.isArray(file.views)) throw new Error()
      this.state = {
        // 旧版本落盘的是 auto / pinned / floating；读取时逐个清洗并迁移，未知模式兜底 docked。
        listPreferences: cleanListMap(file.listPreferences),
        defaultListPreferences: cleanListPreferences(file.defaultListPreferences),
        views: Object.fromEntries(Object.entries(file.views).map(([key, value]) => [key, cleanLayout(value)])),
        default: file.default ? cleanLayout(file.default) : undefined,
      }
      this.savedHash = hash(bytes)
    } catch { this.broken = true }
  }
  private project(ids: string[]): ViewState {
    const alive = new Set(ids)
    return { ...this.state, views: Object.fromEntries(Object.entries(this.state.views).map(([key, value]) => [key, cleanLayout(value, alive)])), default: this.state.default ? cleanLayout(this.state.default, alive) : undefined }
  }
  snapshot(ids: string[]): ViewStateSnapshot {
    return { ...this.project(ids), ...(this.broken ? { warning: BROKEN_WARNING } : {}) }
  }
  prune(ids: string[]): void {
    const next = this.project(ids)
    if (JSON.stringify(next) === JSON.stringify(this.state)) return
    this.commit(next)
  }
  private commit(next: ViewState): void {
    if (this.broken) throw new Error(BROKEN_WARNING)
    withFileLock(this.path, () => {
      let current: Buffer | undefined
      try { current = readFileSync(this.path) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if ((current ? hash(current) : undefined) !== this.savedHash) throw new Error('VIEW_STATE_CHANGED: 视图状态已被其他实例修改，本次写入已拒绝')
      const bytes = Buffer.from(JSON.stringify({ version: 1, ...next }))
      atomicWrite(this.path, bytes)
      this.savedHash = hash(bytes)
      this.state = next
    })
  }
  updateList(key: string, value: unknown): void {
    const row = value as Partial<ListPreferences>
    if (!key || key.length > 200 || ['__proto__', 'constructor', 'prototype'].includes(key) || !row || typeof row !== 'object' || !Array.isArray(row.expanded) || row.expanded.length > 10000 || row.expanded.some(id => typeof id !== 'string' || id.length > 200)) throw new Error('Invalid list preferences')
    // 模式不因未知值报错：旧客户端的 auto/pinned/floating 与新值都在这里归一化后落盘。
    const prefs: ListPreferences = { mode: migrateListMode(row.mode), expanded: [...new Set(row.expanded)] }
    const entries = new Map(Object.entries(this.state.listPreferences ?? {}))
    entries.delete(key); entries.set(key, prefs)
    this.commit({ ...this.state, listPreferences: Object.fromEntries([...entries].slice(-64)), defaultListPreferences: prefs })
  }
  update(key: string, layout: unknown, ids: string[]): void {
    if (this.broken) throw new Error(BROKEN_WARNING)
    if (!key || key.length > 200 || ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Invalid viewport key')
    const next = this.project(ids), value = cleanLayout(layout, new Set(ids))
    next.views[key] = value; next.default = value
    const entries = Object.entries(next.views)
    if (entries.length > 64) next.views = Object.fromEntries(entries.slice(-64))
    this.commit(next)
  }
}
