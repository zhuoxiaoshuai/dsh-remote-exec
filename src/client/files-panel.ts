import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { ClientReply } from './client-requests.ts'
import { PathInput } from './path-input.ts'
import { fileKind, fileKindTextColor } from './file-kind.ts'
import { DEFAULT_FILE_SORT, nextSort, sortEntries, type FileSort, type FileSortColumn } from './file-sort.ts'
import type { FileEntry as Entry, FileTask as Task } from '../files/contracts.ts'
import type { LocalFileEntry, LocalListing } from '../files/local-contracts.ts'
import { FileGlyph } from './files-icons.ts'
import { FileContextMenu, type FileMenuState, type FileMenuItem } from './file-context-menu.ts'
import { FileConflictDialog, type FileConflictEntry } from './file-conflict-dialog.ts'
import { FileTransferList, canClearSettledTask, taskDirection, type PendingUpload, type TransferTaskMeta } from './file-transfer-list.ts'
import type { FileDragPayload, LocalFilesPaneHandle } from './local-files-pane.ts'
import { FileKindIcon } from './icons/index.ts'
import { fileErrorSummary } from './file-errors.ts'
import { formatFileSize, formatFileTime } from './file-format.ts'
import {
  EMPTY_LOCAL_SELECTION, DRAG_MIME, moveLocalFocus, pruneLocalSelection, selectLocalAll, selectLocalRow,
  type LocalSelection,
} from './local-files.ts'
import type { BrowserFile } from './file-transfer.ts'

export { fileErrorSummary }

export interface FilesPanelHandle {
  sendLocal(paths: string[], targetDirOverride?: string): Promise<void>
  sendRemote(paths: string[], targetDirOverride?: string): Promise<void>
}

interface Props {
  serviceId: string; active: boolean; connected: boolean
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
  receive?(listener: (reply: ClientReply) => void): () => void
  onDirty?(serviceId: string, dirty: boolean): void
  /** 工作台唯一本地窗格的句柄：读取当前列表、显示发送前错误、下载完成后刷新。 */
  localPaneRef: { current: LocalFilesPaneHandle | null }
  /** 工作台共享拖拽状态：本地与远程窗格之间发送/下载的拖拽源。 */
  dragging?: FileDragPayload
  onDragStart(payload: FileDragPayload): void
  onDragEnd(): void
  /** 把当前远程接收阻塞原因上报给工作台，供唯一本地窗格禁用发送并展示提示。 */
  onUploadBlockedReason?(serviceId: string, reason: string | undefined): void
  /** 在命令行打开目标目录；未提供表示当前配置不允许终端输入。 */
  onGoToTerminal?(path: string): void
}
const h = React.createElement

/** Merge one polled page into the task list; a refresh keeps the tail the user already paged in. */
export function mergeTaskPage(previous: Task | undefined, task: Task, append: boolean): Task {
  const totalItems = task.totalItems ?? task.items.length
  const incoming = task.items.slice(0, 200)
  const items = append ? [...(previous?.items ?? []), ...incoming] : [...incoming, ...(previous?.items.slice(incoming.length) ?? [])]
  return { ...task, totalItems, items }
}
/** Settled tasks older than this are dropped together with their retained metadata. */
export const SETTLED_TASK_LIMIT = 10
export const SPLIT_DEFAULT = 0.5
/** 横向双栏时每侧最小宽度：保证完整四列表头与行内容显示，不因拖拽删减列布局。 */
export const SPLIT_MIN_PANE_WIDTH = 412
/** 容器较窄时四列改用紧凑列宽，仍保持左右双栏，不上下堆叠；此宽度下每侧最小 300px。 */
export const SPLIT_COMPACT_PANE_WIDTH = 300
export const SPLIT_COMPACT_BREAKPOINT = 830
export const SPLIT_RESIZER_WIDTH = 7

export function clampSplitRatio(ratio: number, usable: number, minPaneWidth = SPLIT_MIN_PANE_WIDTH): number {
  if (!Number.isFinite(ratio) || !(usable > 0)) return SPLIT_DEFAULT
  const lower = Math.min(SPLIT_DEFAULT, minPaneWidth / usable)
  const upper = Math.max(SPLIT_DEFAULT, 1 - minPaneWidth / usable)
  return Math.min(upper, Math.max(lower, ratio))
}

const join = (root: string, name: string) => `${root.replace(/\/$/, '')}/${name}`
const parent = (path: string) => path.slice(0, path.replace(/\/$/, '').lastIndexOf('/')) || '/'
export function fileSize(bytes: number): string { return formatFileSize(bytes) }
export function fileState(state: string): string {
  return ({ queued: '等待执行', checking: '正在检查', awaitingApproval: '等待审批', pending: '等待传输', running: '执行中', settled: '已结束', succeeded: '已完成', failed: '失败', skipped: '已跳过', cancelled: '已取消', unknown: '结果未知，请先核验', 'not-run': '未执行' } as Record<string, string>)[state] ?? state
}
/** 类似 ls 的配色：目录/链接蓝、可执行绿、压缩包红、媒体紫、配置青、隐藏文件弱化。 */
export function nameColor(entry: Pick<Entry, 'name' | 'type' | 'mode'> & { path?: string }): string {
  return fileKindTextColor(fileKind(entry))
}
/** /proc、/sys 的虚拟文件 stat 大小为 0，但内容非空；显示为 — 避免误判为空文件。 */
export function displaySize(entry: Pick<Entry, 'type' | 'size' | 'path'>): string {
  if (entry.type === 'directory') return '—'
  if (entry.size === 0 && /^\/(?:proc|sys)(?:\/|$)/.test(entry.path)) return '—'
  return fileSize(entry.size)
}
/** POSIX 权限串；后端没有 mode 时显示 —。 */
export function modeText(entry: Pick<Entry, 'type' | 'mode'>): string {
  if (typeof entry.mode !== 'number') return '—'
  const type = entry.type === 'directory' ? 'd' : entry.type === 'symlink' ? 'l' : entry.type === 'file' ? '-' : '?'
  const triad = (shift: number) => `${entry.mode! & (4 << shift) ? 'r' : '-'}${entry.mode! & (2 << shift) ? 'w' : '-'}${entry.mode! & (1 << shift) ? 'x' : '-'}`
  return `${type}${triad(6)}${triad(3)}${triad(0)}`
}
/** 只有确实读不到/进不去的条目才整体变灰；只读目录仍可正常打开。 */
export function canAccess(entry: Pick<Entry, 'denied'>): boolean { return entry.denied !== true }
/** 改名/删除还需要父目录可写；父目录只读时直接禁用，避免提交后必然失败。 */
export function canModify(entry: Pick<Entry, 'denied' | 'locked'>): boolean { return entry.denied !== true && entry.locked !== true }
/** Textarea normalizes line endings; restore the original convention on save. */
export function editorSaveText(text: string, original: string): string {
  const separators = original.match(/\r\n|\r|\n/g) ?? []
  const fallback = separators[0] ?? '\n'
  let index = 0
  const body = text.replace(/\r\n|\r|\n/g, () => separators[index++] ?? fallback)
  return original.startsWith('\ufeff') && !body.startsWith('\ufeff') ? `\ufeff${body}` : body
}
export function fileName(name: string): string {
  if (!name || name === '.' || name === '..' || /[\/\\\0]/.test(name)) throw new Error('请输入单个文件名，不能包含路径')
  return name
}
export function requireSuccessfulSave(task: Task | undefined): void {
  if (task?.outcome !== 'succeeded') throw new Error(task?.outcome === 'unknown' ? '保存结果未知，请先核验远端文件；编辑内容已保留' : task?.items.find(item => item.error)?.error || '文件未保存，编辑内容已保留')
}
export type FilePanelRequest = (action: string, values?: Record<string, unknown>) => Promise<unknown>
/** A local failure must release the host ticket even if the handshake never completed; never mask the original error. */
export async function rejectTicketQuietly(request: FilePanelRequest, ticketId: string, error: string): Promise<void> {
  try { await request('rejectTransfer', { ticketId, error }) } catch { /* The host may already have settled this ticket; the original failure wins. */ }
}
/** Local manifest failure: release the ticket, then cancel the task so remaining tickets do not linger until expiry. */
export async function abandonUpload(request: FilePanelRequest, ticketId: string, taskId: string, reason: string): Promise<never> {
  await rejectTicketQuietly(request, ticketId, reason)
  await request('cancel', { taskId }).catch(() => {})
  throw new Error(reason)
}
export interface TaskRefMaps {
  controllers: Map<string, AbortController>
  files: Map<string, BrowserFile[]>
  uploadRoots: Map<string, string>
  downloads: Map<string, Entry>
}
export function discardTaskRefs(id: string, maps: TaskRefMaps): void {
  maps.controllers.delete(id)
  maps.files.delete(id)
  maps.uploadRoots.delete(id)
  maps.downloads.delete(id)
}
/** Settled tasks drop local handles; failed ones keep their manifest so "重试失败项" stays usable. */
export function releaseTaskRefs(task: Pick<Task, 'id' | 'phase' | 'outcome'>, maps: TaskRefMaps): void {
  if (task.phase !== 'settled') return
  maps.controllers.delete(task.id)
  if (task.outcome === 'failed') return
  maps.files.delete(task.id)
  maps.uploadRoots.delete(task.id)
  maps.downloads.delete(task.id)
}
/** 部分删除成功时不能只显示“失败”，否则会误导成目标还在。 */
export function taskLabel(task: Pick<Task, 'phase' | 'outcome' | 'items' | 'totalItems' | 'request'>): string {
  const total = task.totalItems ?? task.items.length
  const done = task.items.filter(item => item.status === 'succeeded').length
  if (task.phase === 'settled' && task.outcome === 'failed' && task.request?.action === 'delete' && done > 0) return `部分失败（已删除 ${done}/${total}）`
  return fileState(task.outcome ?? task.phase)
}
/** 把当前目录和已展开的子目录摊平成表格行，depth 用于缩进。 */
export interface VisibleRow { entry: Entry; depth: number }
export function visibleRows(entries: Entry[], expanded: Record<string, Entry[]>, depth = 0, rows: VisibleRow[] = [], sort?: FileSort): VisibleRow[] {
  // 未传 sort 时保持调用方给的顺序（既有测试与工具函数依赖），面板渲染时再传排序状态。
  for (const entry of sort ? sortEntries(entries, sort) : entries) {
    rows.push({ entry, depth })
    if (entry.type === 'directory') {
      const children = expanded[entry.path]
      if (children) visibleRows(children, expanded, depth + 1, rows, sort)
    }
  }
  return rows
}
/** 在根列表和已展开的子目录里一起查找条目，避免树形模式下找不到子项。 */
export function visibleEntry(entries: Entry[], expanded: Record<string, Entry[]>, path: string): Entry | undefined {
  return visibleRows(entries, expanded).find(row => row.entry.path === path)?.entry
}
/** 刷新只保留仍存在的展开目录，并按路径更新仍可见的选择。 */
export function reconcileDirectoryState(entries: Entry[], expanded: Record<string, Entry[]>, selected?: Entry): { expanded: Record<string, Entry[]>; selected?: Entry } {
  const retained: Record<string, Entry[]> = {}, pending = [...entries]
  while (pending.length) {
    const entry = pending.pop()!
    if (entry.type !== 'directory' || retained[entry.path]) continue
    const children = expanded[entry.path]
    if (!children) continue
    retained[entry.path] = children
    pending.push(...children)
  }
  return { expanded: retained, selected: selected ? visibleEntry(entries, retained, selected.path) : undefined }
}
/** Newest tasks stay first, so only tasks beyond the settled window are dropped. */
export function trimSettledTasks(tasks: Task[], limit = SETTLED_TASK_LIMIT): { kept: Task[]; dropped: Task[] } {
  const settled = tasks.filter(task => task.phase === 'settled')
  if (settled.length <= limit) return { kept: tasks, dropped: [] }
  const dropped = settled.slice(limit)
  const ids = new Set(dropped.map(task => task.id))
  return { kept: tasks.filter(task => !ids.has(task.id)), dropped }
}

const REMOTE_COLUMNS: Array<{ key: string; label: string; sort?: FileSortColumn; className: string }> = [
  { key: 'name', label: '名称', sort: 'name', className: 're-col-name' },
  { key: 'size', label: '大小', sort: 'size', className: 're-col-size' },
  { key: 'time', label: '修改时间', sort: 'time', className: 're-col-time re-remote-time' },
  { key: 'perm', label: '权限', className: 're-col-perm re-remote-perm' },
]

interface ConflictState {
  direction: 'upload' | 'download'
  target: string
  paths: string[]
  conflicts: FileConflictEntry[]
}

interface PrepSpec {
  key: string
  mode: 'create' | 'retry'
  direction: 'upload' | 'download'
  targetPath: string
  paths?: string[]
  targetDir?: string
  overwrite?: 'skip' | 'replace'
  taskId?: string
  cancelled: boolean
  attempt: number
  generation: number
  serviceId: string
  running: boolean
}

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)

function canonicalRemote(value: string): string {
  const raw = value.trim()
  if (!raw.startsWith('/')) return raw
  const parts: string[] = []
  for (const piece of raw.split('/')) {
    if (!piece || piece === '.') continue
    if (piece === '..') { parts.pop(); continue }
    parts.push(piece)
  }
  return '/' + parts.join('/')
}

function localPathKey(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function localParentPath(value: string): string {
  const trimmed = value.replace(/[\\/]+$/, '')
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (slash < 0) return trimmed
  if (slash === 0) return '/'
  const head = trimmed.slice(0, slash)
  if (/^[A-Za-z]:$/.test(head)) return `${head}${value.includes('\\') ? '\\' : '/'}`
  return head
}

export const filesCss = `
.re-files-root{display:flex;flex-direction:column;gap:6px;padding:6px;box-sizing:border-box;height:100%;min-height:0;min-width:0;color:var(--re-text);background:var(--re-bg);position:relative;container-type:inline-size;font-family:inherit}
.re-files-root *,.re-files-root *::before,.re-files-root *::after{box-sizing:border-box}
.re-files-root button,.re-files-root input,.re-files-root textarea{font-family:inherit}
.re-files-root button:focus-visible,.re-files-root summary:focus-visible{outline:2px solid var(--re-accent);outline-offset:-2px}
.re-files-panes{display:grid;grid-template-columns:minmax(min(var(--re-pane-min,${SPLIT_MIN_PANE_WIDTH}px),calc((100% - ${SPLIT_RESIZER_WIDTH}px) / 2)),var(--re-split-local,0.5fr)) ${SPLIT_RESIZER_WIDTH}px minmax(min(var(--re-pane-min,${SPLIT_MIN_PANE_WIDTH}px),calc((100% - ${SPLIT_RESIZER_WIDTH}px) / 2)),var(--re-split-remote,0.5fr));grid-template-rows:minmax(0,1fr) auto;row-gap:6px;flex:1;min-height:0;min-width:0;--re-split-local:0.5fr;--re-split-remote:0.5fr}
.re-pane{display:flex;flex-direction:column;min-width:0;min-height:0;box-sizing:border-box;background:var(--re-panel);border:1px solid var(--re-border);border-radius:8px;overflow:hidden;position:relative}
.re-files-panes>.re-pane.re-local{grid-column:1;grid-row:1}
.re-files-panes .re-pane.re-remote{grid-column:3;grid-row:1}
.re-files-panes .re-transfer{grid-column:1 / -1;grid-row:2}
.re-files-resizer{grid-column:2;grid-row:1;width:${SPLIT_RESIZER_WIDTH}px;align-self:stretch;position:relative;z-index:5;cursor:col-resize;touch-action:none;background:transparent;outline:none}
.re-files-resizer::after{content:'';position:absolute;top:2px;bottom:2px;left:3px;width:1px;border-radius:1px;background:transparent;transition:background-color .12s}
.re-files-resizer:hover::after,.re-files-resizer:focus-visible::after,.re-files-resizer[data-resizing=true]::after{background:var(--re-accent)}
.re-files-resizer:focus-visible{outline:2px solid color-mix(in srgb,var(--re-accent) 42%,transparent);outline-offset:-2px;border-radius:4px}
.re-pane-head{display:flex;flex-direction:column;flex:none;min-width:0;position:relative;z-index:3}
.re-pane-tabs{display:flex;align-items:stretch;height:26px;min-height:26px;flex:none;background:var(--re-panel);border-bottom:1px solid var(--re-line,var(--re-border))}
.re-pane-tab{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-width:64px;height:26px;padding:0 10px;border:0;border-radius:6px 6px 0 0;background:transparent;color:var(--re-muted);font-size:11.5px;font-weight:500;cursor:default;flex:none}
.re-pane-tab[aria-selected=true]{color:var(--re-text);font-weight:600;box-shadow:inset 0 2px 0 var(--re-accent)}
.re-pane-toolbar{display:flex;align-items:center;gap:4px;height:30px;min-height:30px;flex:none;padding:0 6px;border-bottom:1px solid var(--re-line,var(--re-border));background:var(--re-panel);min-width:0;position:relative}
.re-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;flex:none;padding:0;border:0;border-radius:5px;background:transparent;color:var(--re-muted);cursor:pointer}
.re-icon-btn:hover:not(:disabled){background:var(--re-hover,color-mix(in srgb,var(--re-text) 5%,var(--re-panel)));color:var(--re-text)}
.re-icon-btn:disabled{opacity:.4;cursor:default}
.re-icon-btn.re-pick-busy:disabled{opacity:.75}
.re-pane-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:24px;padding:0 7px;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--re-muted);font-size:11px;line-height:16px;white-space:nowrap;cursor:pointer;flex:none}
.re-pane-btn:hover:not(:disabled){background:var(--re-hover,color-mix(in srgb,var(--re-text) 5%,var(--re-panel)));color:var(--re-text)}
.re-pane-btn.bordered{border-color:var(--re-border);color:var(--re-text)}
.re-pane-btn.primary{background:color-mix(in srgb,var(--re-accent) 12%,var(--re-panel));color:var(--re-accent);font-weight:500}
.re-pane-btn.primary:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 19%,var(--re-panel));color:var(--re-accent)}
.re-pane-btn:disabled{opacity:.45;cursor:default}
.re-local-toolbar{gap:2px}
.re-local-toolbar .re-icon-btn{width:22px;height:22px}
.re-crumbs{display:flex;align-items:center;gap:1px;flex:1;min-width:0;height:24px;padding:0 5px;border:1px solid var(--re-border);border-radius:5px;background:var(--re-input);overflow:hidden;white-space:nowrap;cursor:text}
.re-crumbs:hover{border-color:color-mix(in srgb,var(--re-accent) 45%,var(--re-border))}
.re-crumbs[data-invalid=true]{border-color:var(--re-danger-text);background:color-mix(in srgb,var(--re-danger-text) 5%,var(--re-input))}
.re-crumbs-full{display:flex;align-items:center;gap:1px;min-width:0;overflow:hidden}
.re-crumbs-compact{display:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--re-text)}
.re-crumb{display:inline-flex;align-items:center;max-width:108px;height:20px;padding:0 4px;border:0;border-radius:4px;background:transparent;color:var(--re-muted);font-size:11px;line-height:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;flex:none}
.re-crumb:hover{background:var(--re-hover,color-mix(in srgb,var(--re-text) 5%,var(--re-panel)));color:var(--re-text)}
.re-crumb-current{color:var(--re-text);cursor:text;max-width:180px}
.re-crumb-sep{display:inline-flex;align-items:center;color:var(--re-muted);font-size:9px;opacity:.65;flex:none}
.re-local-path-input{flex:1;min-width:0;height:24px!important;min-height:24px!important;padding:0 7px!important;border-radius:5px!important;font-size:11px!important}
.re-path-form{display:flex;align-items:center;gap:4px;flex:1;min-width:0;margin:0}
.re-path-field{position:relative;flex:1;min-width:0;display:flex}
.re-path-input{width:100%;min-width:0;height:24px;padding:0 7px;border:1px solid var(--re-border);border-radius:5px;background:var(--re-input);color:var(--re-text);font-family:"Cascadia Mono",Consolas,"Microsoft YaHei UI",monospace;font-size:11px;outline:none}
.re-path-input:focus{border-color:var(--re-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--re-accent) 22%,transparent)}
.re-path-input:disabled{opacity:.55}
.re-path-input[data-invalid=true]{border-color:var(--re-danger-text);box-shadow:0 0 0 2px color-mix(in srgb,var(--re-danger-text) 18%,transparent)}
.re-path-suggest{position:absolute;left:0;right:0;top:calc(100% + 2px);z-index:40;max-height:200px;overflow:auto;padding:3px 0;border:1px solid var(--re-border);border-radius:6px;background:var(--re-panel);box-shadow:var(--re-dialog-shadow,0 8px 20px rgba(0,0,0,.24));color:var(--re-text)}
.re-path-option{display:flex;align-items:center;height:23px;padding:0 8px;font-family:"Cascadia Mono",Consolas,"Microsoft YaHei UI",monospace;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.re-path-option:hover,.re-path-option[data-selected=true]{background:color-mix(in srgb,var(--re-accent) 12%,var(--re-panel));color:var(--re-text)}
.re-path-option-name{min-width:0;overflow:hidden;text-overflow:ellipsis}
.re-pane-body{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;position:relative;overflow:hidden}
.re-table{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;position:relative}
.re-table-head{display:grid;align-items:center;height:21px;min-height:21px;flex:none;padding:0 6px;border-bottom:1px solid var(--re-line,var(--re-border));background:var(--re-panel);color:var(--re-muted);font-size:10.5px;font-weight:500;white-space:nowrap}
.re-table-local .re-table-head,.re-table-local .re-file-row{grid-template-columns:minmax(120px,1fr) 64px 104px 110px}
.re-table-remote .re-table-head,.re-table-remote .re-file-row{grid-template-columns:minmax(120px,1fr) 64px 104px 76px}
.re-th{min-width:0;overflow:hidden;display:flex;align-items:center;padding:0 4px}
.re-th-btn{display:inline-flex;align-items:center;gap:3px;height:21px;padding:0;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;white-space:nowrap}
.re-th-btn:hover,.re-th-btn[data-active=true]{color:var(--re-text)}
.re-th-label{display:inline-flex;align-items:center}
.re-sort-arrow{width:8px;font-size:9px;line-height:12px;color:var(--re-accent);text-align:center}
.re-list-scroll{flex:1;min-height:0;overflow:auto;position:relative;outline:none;padding:0 0 2px}
.re-list-scroll:focus-visible{outline:2px solid var(--re-accent);outline-offset:-2px}
.re-file-row{display:grid;align-items:center;height:27px;min-height:27px;padding:0 6px;font-size:11px;color:var(--re-muted);cursor:default;border-radius:3px;transition:background-color .12s}
.re-file-row:hover{background:var(--re-hover,color-mix(in srgb,var(--re-text) 4%,var(--re-panel)))}
.re-file-row.is-selected{background:color-mix(in srgb,var(--re-accent) 11%,var(--re-panel));box-shadow:inset 2px 0 0 var(--re-accent)}
.re-file-row.is-selected:hover{background:color-mix(in srgb,var(--re-accent) 14%,var(--re-panel))}
.re-file-row.is-drop-target{background:color-mix(in srgb,var(--re-accent) 9%,var(--re-panel));outline:1px dashed var(--re-accent);outline-offset:-2px}
.re-file-row.re-row-up{cursor:pointer;color:var(--re-muted)}
.re-file-row.re-row-up.is-disabled{opacity:.42;cursor:default}
.re-file-row.re-row-up:focus-visible{outline:2px solid var(--re-accent);outline-offset:-2px}
.re-cell{display:flex;align-items:center;min-width:0;height:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 4px;font-size:11px}
.re-col-name{justify-content:flex-start;gap:6px}
.re-file-icon{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none}
.re-file-sys-icon{display:block;width:15px;height:15px;object-fit:contain}
.re-file-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--re-text);font-size:11.5px}
.re-row-up .re-file-name{color:var(--re-muted);font-weight:400}
.re-file-row[data-entry-type=directory] .re-file-name,.re-file-row[data-entry-type=drive] .re-file-name{font-weight:500}
.re-rename-input{width:100%;min-width:0;height:21px;padding:0 4px;border:1px solid var(--re-accent);border-radius:4px;background:var(--re-input);color:var(--re-text);font-size:11.5px;outline:none}
.re-list-scroll.is-drop-blank{outline:1px dashed var(--re-accent);outline-offset:-3px;background:color-mix(in srgb,var(--re-accent) 4%,var(--re-panel))}
.re-list-state{display:flex;align-items:center;gap:8px;min-height:27px;padding:4px 10px;color:var(--re-muted);font-size:11px}
.re-list-error{color:var(--re-danger-text);background:color-mix(in srgb,var(--re-danger-text) 6%,var(--re-panel));border-radius:4px;margin:2px 4px;padding:4px 8px}
.re-list-error-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-pane-error{display:flex;align-items:center;gap:6px;flex:none;min-height:24px;padding:2px 8px;border-bottom:1px solid color-mix(in srgb,var(--re-danger-text) 24%,var(--re-border));background:color-mix(in srgb,var(--re-danger-text) 7%,var(--re-panel));color:var(--re-danger-text);font-size:11px;min-width:0;position:relative;z-index:4}
.re-pane-error-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-pane-status{display:flex;align-items:center;gap:6px;flex:none;min-height:24px;padding:2px 8px;border-bottom:1px solid var(--re-line,var(--re-border));background:var(--re-input);color:var(--re-muted);font-size:11px}
.re-error-details{flex:none;font-size:10px;color:var(--re-muted);position:relative}
.re-error-details summary{cursor:pointer;user-select:none;white-space:nowrap}
.re-error-details code{display:block;position:absolute;right:0;top:18px;z-index:35;width:min(420px,70vw);max-height:120px;overflow:auto;margin:0;padding:4px 6px;border:1px solid var(--re-border);border-radius:4px;background:var(--re-panel);color:var(--re-danger-text);font-family:"Cascadia Mono",Consolas,"Microsoft YaHei UI",monospace;font-size:10px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere;box-shadow:var(--re-dialog-shadow,0 8px 20px rgba(0,0,0,.24))}
.re-mkdir-row{display:flex;align-items:center;gap:6px;flex:none;padding:4px 8px;border-bottom:1px solid var(--re-line,var(--re-border));background:var(--re-panel)}
.re-mkdir-row input{flex:1;min-width:0;height:22px;padding:0 6px;border:1px solid var(--re-border);border-radius:4px;background:var(--re-input);color:var(--re-text);font-size:11px;outline:none}
.re-mkdir-row input:focus{border-color:var(--re-accent)}
.re-editor{display:flex;flex-direction:column;gap:6px;flex:none;padding:8px;border-top:1px solid var(--re-line,var(--re-border));background:var(--re-panel)}
.re-editor-head{display:flex;align-items:center;gap:6px;min-width:0}
.re-editor-title{flex:1;min-width:0;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-editor textarea{width:100%;height:140px;max-height:220px;padding:6px 8px;border:1px solid var(--re-border);border-radius:6px;background:var(--re-input);color:var(--re-text);font-family:"Cascadia Mono",Consolas,"Microsoft YaHei UI",monospace;font-size:11px;line-height:1.5;resize:vertical;white-space:pre}
.re-file-menu-item{display:flex;align-items:center;gap:8px;width:100%;height:26px;padding:0 10px;border:0;background:transparent;color:var(--re-text);font-size:11.5px;text-align:left;white-space:nowrap;cursor:pointer}
.re-file-menu-item:hover:not(:disabled),.re-file-menu-item:focus-visible{background:var(--re-hover,color-mix(in srgb,var(--re-text) 5%,var(--re-panel)));outline:none}
.re-file-menu-item[data-tone=primary]{color:var(--re-accent)}
.re-file-menu-item[data-tone=danger]{color:var(--re-danger-text)}
.re-file-menu-item[data-tone=danger]:hover:not(:disabled),.re-file-menu-item[data-tone=danger]:focus-visible{background:color-mix(in srgb,var(--re-danger-text) 9%,var(--re-panel))}
.re-file-menu-item:disabled{opacity:.45;cursor:default}
.re-file-menu-icon{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;color:currentColor}
.re-file-menu-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
.re-file-menu-sep{height:1px;margin:3px 0;background:var(--re-line,var(--re-border))}
.re-conflict-lead{margin:0 0 8px;font-size:12px;line-height:18px;color:var(--re-muted);overflow-wrap:anywhere}
.re-conflict-lead code{color:var(--re-text);font-family:"Cascadia Mono",Consolas,monospace;font-size:11px;padding:1px 4px;border-radius:3px;background:var(--re-input)}
.re-conflict-list{display:flex;flex-direction:column;gap:2px;max-height:180px;overflow:auto;padding:4px;border:1px solid var(--re-line,var(--re-border));border-radius:6px;background:var(--re-input)}
.re-conflict-row{display:flex;align-items:center;gap:8px;min-width:0;padding:3px 5px}
.re-conflict-icon{display:inline-flex;flex:none}
.re-conflict-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--re-text)}
.re-conflict-meta{flex:none;font-size:10.5px;color:var(--re-muted);white-space:nowrap}
.re-conflict-note{margin:8px 0 0;font-size:10.5px;line-height:16px;color:var(--re-muted)}
.re-transfer{display:flex;flex-direction:column;flex:none;height:150px;min-width:0;background:var(--re-panel);border:1px solid var(--re-border);border-radius:8px;overflow:hidden;color:var(--re-text)}
.re-transfer-minimal{height:32px;flex-direction:row;align-items:center;gap:8px;padding:0 10px;font-size:11px;color:var(--re-muted)}
.re-transfer-minimal b{font-size:11.5px;font-weight:600;color:var(--re-text)}
.re-transfer-expand{display:flex;align-items:center;gap:8px;width:100%;height:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.re-transfer-expand span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-transfer-head{display:flex;align-items:center;gap:8px;height:32px;min-height:32px;flex:none;padding:0 10px;border-bottom:1px solid var(--re-line,var(--re-border));min-width:0}
.re-transfer-title{font-size:11.5px;font-weight:600;white-space:nowrap;flex:none}
.re-filter-tabs{display:flex;align-items:center;gap:2px;min-width:0;overflow:hidden}
.re-ftab{display:inline-flex;align-items:center;gap:3px;height:22px;padding:0 7px;border:0;border-radius:5px;background:transparent;color:var(--re-muted);font-size:11px;white-space:nowrap;cursor:pointer;flex:none}
.re-ftab i{font-style:normal;font-size:10px;opacity:.8}
.re-ftab:hover{background:var(--re-hover,color-mix(in srgb,var(--re-text) 5%,var(--re-panel)));color:var(--re-text)}
.re-ftab[data-active=true]{background:color-mix(in srgb,var(--re-accent) 12%,var(--re-panel));color:var(--re-accent)}
.re-ftab[data-danger=true][data-active=true]{background:color-mix(in srgb,var(--re-danger-text) 10%,var(--re-panel));color:var(--re-danger-text)}
.re-transfer-actions{display:flex;align-items:center;gap:6px;margin-left:auto;flex:none}
.re-collapse-btn{display:inline-flex;align-items:center;gap:3px;height:24px;padding:0 5px;border:0;border-radius:5px;background:transparent;color:var(--re-muted);font-size:11px;white-space:nowrap;cursor:pointer}
.re-collapse-btn:hover{background:var(--re-hover,color-mix(in srgb,var(--re-text) 5%,var(--re-panel)));color:var(--re-text)}
.re-link-btn{border:0;background:transparent;color:var(--re-accent);font-size:11px;padding:2px 4px;border-radius:4px;white-space:nowrap;cursor:pointer;flex:none}
.re-link-btn:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 10%,var(--re-panel))}
.re-link-btn:disabled{color:var(--re-muted);opacity:.45;cursor:default}
.re-clear-done:disabled{color:var(--re-muted);opacity:.5}
.re-transfer-body{display:flex;flex-direction:column;gap:2px;flex:1;min-height:0;overflow:auto;padding:4px 6px 6px}
.re-transfer-empty{padding:12px;color:var(--re-muted);font-size:11px;text-align:center}
.re-task{min-width:0;flex:none;border-radius:6px}
.re-task-line{display:flex;align-items:center;gap:6px;min-height:26px;min-width:0;padding:1px 2px;font-size:11.5px}
.re-task-toggle{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex:none;padding:0;border:0;border-radius:4px;background:transparent;color:var(--re-muted);cursor:pointer}
.re-task-toggle:hover{background:var(--re-hover,color-mix(in srgb,var(--re-text) 5%,var(--re-panel)));color:var(--re-text)}
.re-task-toggle svg{transition:transform .12s}
.re-task[data-expanded=true] .re-task-toggle svg{transform:rotate(90deg)}
.re-task-kind{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none;color:var(--re-muted)}
.re-kind-up{color:var(--re-accent)}
.re-kind-down{color:var(--re-ok)}
.re-task-title{display:flex;align-items:center;gap:4px;min-width:0;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}
.re-task-title code{max-width:260px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--re-text);font-family:"Cascadia Mono",Consolas,"Microsoft YaHei UI",monospace;font-size:10.5px;font-weight:400}
.re-spacer{flex:1;min-width:0}
.re-task-bar{width:64px;height:4px;flex:none;border-radius:999px;background:color-mix(in srgb,var(--re-text) 10%,var(--re-panel));overflow:hidden}
.re-task-bar i,.re-ti-bar i{display:block;height:100%;border-radius:inherit;background:var(--re-accent);transition:width .15s}
.re-task-pct{width:30px;flex:none;text-align:right;font-size:10px;color:var(--re-muted);white-space:nowrap}
.re-state-ok{display:inline-flex;align-items:center;gap:3px;color:var(--re-ok);font-size:11px;white-space:nowrap}
.re-state-accent{display:inline-flex;align-items:center;gap:4px;color:var(--re-accent);font-size:11px;white-space:nowrap}
.re-state-muted{display:inline-flex;align-items:center;gap:3px;color:var(--re-muted);font-size:11px;white-space:nowrap}
.re-state-danger{display:inline-flex;align-items:center;gap:3px;color:var(--re-danger-text);font-size:11px;white-space:nowrap;min-width:0}
.re-mini-btn{display:inline-flex;align-items:center;justify-content:center;height:22px;flex:none;padding:0 7px;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--re-muted);font-size:11px;white-space:nowrap;cursor:pointer}
.re-mini-btn:hover:not(:disabled){background:var(--re-hover,color-mix(in srgb,var(--re-text) 5%,var(--re-panel)));color:var(--re-text)}
.re-mini-btn.danger{color:var(--re-danger-text)}
.re-mini-btn.danger:hover:not(:disabled){background:color-mix(in srgb,var(--re-danger-text) 10%,var(--re-panel));color:var(--re-danger-text)}
.re-mini-btn.ghost{color:var(--re-muted)}
.re-mini-btn:disabled{opacity:.4;cursor:default}
.re-items{display:flex;flex-direction:column;gap:1px;padding:0 0 2px 20px;min-width:0}
.re-titem{display:grid;grid-template-columns:16px minmax(0,1fr) 74px minmax(110px,auto) auto;align-items:center;gap:6px;min-height:24px;min-width:0;padding:1px 6px 1px 2px;border-radius:4px;font-size:11px}
.re-titem[data-status=failed],.re-titem[data-status=unknown]{background:color-mix(in srgb,var(--re-danger-text) 7%,var(--re-panel))}
.re-ti-icon{display:inline-flex;align-items:center;justify-content:center;color:var(--re-muted)}
.re-titem[data-status=succeeded] .re-ti-icon{color:var(--re-ok)}
.re-titem[data-status=failed] .re-ti-icon,.re-titem[data-status=unknown] .re-ti-icon{color:var(--re-danger-text)}
.re-ti-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--re-text)}
.re-ti-size{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;font-size:10.5px;color:var(--re-muted)}
.re-ti-status{display:flex;align-items:center;justify-content:flex-end;min-width:0}
.re-ti-status .re-state-danger{max-width:230px;overflow:hidden;text-overflow:ellipsis}
.re-ti-actions{display:flex;align-items:center;justify-content:flex-end;gap:2px;flex:none}
.re-ti-progress{display:inline-flex;align-items:center;gap:5px;min-width:0}
.re-ti-bar{width:44px;height:3px;flex:none;border-radius:999px;background:color-mix(in srgb,var(--re-text) 10%,var(--re-panel));overflow:hidden}
.re-item-detail{display:flex;flex-direction:column;gap:3px;min-width:0;margin:1px 0 4px 22px;padding:5px 8px 6px;border-left:2px solid color-mix(in srgb,var(--re-danger-text) 42%,var(--re-border));border-radius:0 5px 5px 0;background:color-mix(in srgb,var(--re-danger-text) 5%,var(--re-panel));font-size:10.5px}
.re-pending-detail{margin-left:22px}
.re-detail-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.re-code-chip{flex:none;padding:1px 5px;border-radius:3px;background:color-mix(in srgb,var(--re-danger-text) 12%,var(--re-panel));color:var(--re-danger-text);font-family:"Cascadia Mono",Consolas,monospace;font-size:9.5px;line-height:15px;white-space:nowrap}
.re-detail-raw{min-width:0;color:var(--re-text);font-family:"Cascadia Mono",Consolas,"Microsoft YaHei UI",monospace;font-size:10px;overflow-wrap:anywhere;word-break:break-word}
.re-detail-target{display:flex;align-items:center;gap:4px;flex-wrap:wrap;color:var(--re-muted);font-size:10px;overflow-wrap:anywhere}
.re-detail-target code,.re-detail-line code{color:var(--re-text);font-family:"Cascadia Mono",Consolas,monospace;font-size:10px;background:var(--re-input);padding:0 3px;border-radius:3px}
.re-copy-ok{color:var(--re-ok);font-size:10px;white-space:nowrap}
.re-copy-fail{color:var(--re-danger-text);font-size:10px;white-space:nowrap}
.re-spin-dot{display:inline-block;width:10px;height:10px;flex:none;border-radius:50%;border:1.5px solid color-mix(in srgb,var(--re-accent) 28%,transparent);border-top-color:var(--re-accent);animation:re-file-spin 1s linear infinite}
@keyframes re-file-spin{to{transform:rotate(360deg)}}
.re-items-note{padding:2px 6px 2px 22px;font-size:10px;color:var(--re-muted)}
.re-items-error{color:var(--re-danger-text)}
.re-load-more{display:inline-flex;align-items:center;height:22px;margin:1px 0 2px 22px;padding:0 6px;border:0;border-radius:4px;background:transparent;color:var(--re-accent);font-size:10.5px;cursor:pointer;align-self:flex-start}
.re-load-more:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 10%,var(--re-panel))}
.re-load-more:disabled{opacity:.5;cursor:default}
@container (max-width:${SPLIT_COMPACT_BREAKPOINT}px){
.re-files-panes{--re-pane-min:${SPLIT_COMPACT_PANE_WIDTH}px}
.re-table-local .re-table-head,.re-table-local .re-file-row{grid-template-columns:minmax(76px,1fr) 52px 74px 84px}
.re-table-remote .re-table-head,.re-table-remote .re-file-row{grid-template-columns:minmax(76px,1fr) 52px 74px 54px}
}
`

const FilesPanelInner = forwardRef<FilesPanelHandle, Props>(function FilesPanel(props, ref): React.ReactElement {
  const [path, setPath] = useState('/')
  const [input, setInput] = useState('/')
  const [entries, setEntries] = useState<Entry[]>([])
  const [capabilities, setCapabilities] = useState<Record<string, unknown>>()
  const [error, setError] = useState('')
  const [errorRetryPath, setErrorRetryPath] = useState<string>()
  const [remoteInvalid, setRemoteInvalid] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [remoteSelection, setRemoteSelection] = useState<LocalSelection>(EMPTY_LOCAL_SELECTION)
  const [sort, setSort] = useState<FileSort>(DEFAULT_FILE_SORT)
  const [editor, setEditor] = useState<{ entry: Entry; text: string; original: string; version: string; generation: number; targetRevision: string }>()
  const [tasks, setTasks] = useState<Task[]>([])
  const [pending, setPending] = useState<PendingUpload[]>([])
  const [mkdirDialog, setMkdirDialog] = useState<string>()
  const [editing, setEditing] = useState<{ path: string; value: string }>()
  const [blocked, setBlocked] = useState<Record<string, true>>({})
  const [remoteMenu, setRemoteMenu] = useState<FileMenuState>()
  const [conflict, setConflict] = useState<ConflictState>()
  const [cancelling, setCancelling] = useState<Record<string, true>>({})
  const [loadingMore, setLoadingMore] = useState<Record<string, true>>({})
  const [detailsError, setDetailsError] = useState<Record<string, string>>({})
  const [taskMeta, setTaskMeta] = useState<Record<string, TransferTaskMeta>>({})
  const [remoteDropTarget, setRemoteDropTarget] = useState<string>()

  const localPaneRef = props.localPaneRef
  const remotePaneRef = useRef<HTMLElement>(null)
  const remoteScrollRef = useRef<HTMLDivElement>(null)
  const mkdirInputRef = useRef<HTMLInputElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)

  const mountedRef = useRef(false)
  const serviceGenerationRef = useRef(0)
  const serviceIdRef = useRef(props.serviceId); serviceIdRef.current = props.serviceId
  const requestRef = useRef(props.request); requestRef.current = props.request
  const connectedRef = useRef(props.connected); connectedRef.current = props.connected
  const previousConnectedRef = useRef(props.connected)
  const pathRef = useRef('/')
  const inputRef = useRef('/'); inputRef.current = input
  const entriesRef = useRef<Entry[]>([])
  const capabilitiesRef = useRef<Record<string, unknown>>()
  const busyRef = useRef(false)
  const loadedRef = useRef(false)
  const remoteSelectionRef = useRef<LocalSelection>(EMPTY_LOCAL_SELECTION)
  const loadEpochRef = useRef(0)
  const editorEpochRef = useRef(0)
  const remoteInvalidRef = useRef(false)
  const errorRetryRef = useRef<string>()
  const pendingSeqRef = useRef(0)
  const prepRef = useRef(new Map<string, PrepSpec>())
  const tasksRef = useRef<Task[]>([])
  const pendingRef = useRef<PendingUpload[]>([])
  const taskMetaRef = useRef<Record<string, TransferTaskMeta>>({})
  const cancellingRef = useRef<Record<string, true>>({})
  const loadingMoreRef = useRef<Record<string, true>>({})
  const detailsErrorRef = useRef<Record<string, string>>({})
  const dismissedTasksRef = useRef(new Set<string>())
  const refreshedTasksRef = useRef(new Set<string>())
  const editingRef = useRef(editing); editingRef.current = editing
  const renamePendingRef = useRef(false)
  const skipRenameCommitRef = useRef(false)
  const remoteDropTargetRef = useRef<string>()
  const remoteUpAtRef = useRef(0)

  const orderedRemote = useMemo(() => sortEntries(entries, sort), [entries, sort])
  const orderedRemoteRef = useRef(orderedRemote); orderedRemoteRef.current = orderedRemote
  const dirty = !!editor && editor.text !== editor.original
  const unavailable = capabilities?.supported === false || capabilities?.read === false
  const locked = busy || !props.connected
  const uploadDisabledReason = !props.connected ? '连接已断开，恢复后可继续' : unavailable ? '文件能力暂未接入' : !capabilities ? (error ? '文件能力读取失败，请重试' : '正在读取远程目录，请稍候') : capabilities?.write === false ? '当前目录只读，无法上传' : busy ? '正在读取远程目录，请稍候' : undefined

  const filesApiFor = async (serviceId: string, action: string, values: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const reply = await requestRef.current('files-request', { serviceId, action, ...values })
    if (reply.error) throw new Error(String(reply.error))
    return (reply.result ?? reply.data ?? reply) as Record<string, unknown>
  }
  const api = (action: string, values: Record<string, unknown> = {}): Promise<Record<string, unknown>> => filesApiFor(serviceIdRef.current, action, values)
  const localApi = async (action: string, values: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const reply = await requestRef.current('local-files-request', { action, ...values })
    if (reply.error) throw new Error(String(reply.error))
    return (reply.result ?? reply.data ?? reply) as Record<string, unknown>
  }

  const commitCapabilities = (next: Record<string, unknown> | undefined): void => {
    capabilitiesRef.current = next
    setCapabilities(next)
  }
  const commitBusy = (next: boolean): void => {
    busyRef.current = next
    setBusy(next)
  }
  const commitEntries = (next: Entry[]): void => {
    entriesRef.current = next
    setEntries(next)
  }
  const commitRemoteSelection = (next: LocalSelection): void => {
    remoteSelectionRef.current = next
    setRemoteSelection(next)
  }
  const commitPending = (next: PendingUpload[]): void => {
    pendingRef.current = next
    setPending(next)
  }
  const commitTaskMeta = (next: Record<string, TransferTaskMeta>): void => {
    taskMetaRef.current = next
    setTaskMeta(next)
  }
  const setTaskMetaFor = (id: string, meta: TransferTaskMeta): void => {
    commitTaskMeta({ ...taskMetaRef.current, [id]: meta })
  }
  const commitCancelling = (next: Record<string, true>): void => {
    cancellingRef.current = next
    setCancelling(next)
  }
  const commitLoadingMore = (next: Record<string, true>): void => {
    loadingMoreRef.current = next
    setLoadingMore(next)
  }
  const setDetailsErrorFor = (id: string, message: string): void => {
    const next = { ...detailsErrorRef.current, [id]: message }
    detailsErrorRef.current = next
    setDetailsError(next)
  }
  const commitDetailsError = (next: Record<string, string>): void => {
    detailsErrorRef.current = next
    setDetailsError(next)
  }
  const setRemoteInvalidState = (value: boolean): void => {
    remoteInvalidRef.current = value
    setRemoteInvalid(value)
  }
  const setErrorRetry = (value: string | undefined): void => {
    errorRetryRef.current = value
    setErrorRetryPath(value)
  }
  const clearRemoteError = (): void => { setError(''); setErrorRetry(undefined) }
  const showRemoteError = (message: string, retryPath?: string): void => { setError(message); setErrorRetry(retryPath) }
  const setRemoteDropTargetState = (value: string | undefined): void => {
    remoteDropTargetRef.current = value
    setRemoteDropTarget(value)
  }
  const forgetTaskRecords = (ids: string[]): void => {
    if (!ids.length) return
    const metas = { ...taskMetaRef.current }
    let metaChanged = false
    const errors = { ...detailsErrorRef.current }
    let errorsChanged = false
    for (const id of ids) {
      if (id in metas) { delete metas[id]; metaChanged = true }
      if (id in errors) { delete errors[id]; errorsChanged = true }
      refreshedTasksRef.current.delete(id)
    }
    if (metaChanged) commitTaskMeta(metas)
    if (errorsChanged) commitDetailsError(errors)
  }
  const updateTask = (task: Task, append = false): void => {
    if (dismissedTasksRef.current.has(task.id) && task.phase === 'settled') return
    const current = tasksRef.current
    const previous = current.find(row => row.id === task.id)
    const merged = mergeTaskPage(previous, task, append)
    const { kept, dropped } = trimSettledTasks([merged, ...current.filter(row => row.id !== task.id)])
    tasksRef.current = kept
    setTasks(kept)
    if (dropped.length) forgetTaskRecords(dropped.map(row => row.id))
  }
  const dismissTask = (id: string): void => {
    dismissedTasksRef.current.add(id)
    const next = tasksRef.current.filter(row => row.id !== id)
    tasksRef.current = next
    setTasks(next)
    forgetTaskRecords([id])
  }
  const updatePendingRow = (key: string, patch: Partial<PendingUpload>): void => {
    commitPending(pendingRef.current.map(row => row.key === key ? { ...row, ...patch } : row))
  }
  const removePendingRow = (key: string): void => {
    if (!pendingRef.current.some(row => row.key === key)) return
    commitPending(pendingRef.current.filter(row => row.key !== key))
  }

  /* ===== 远程目录读取与能力 ===== */
  async function loadRemote(next: string = pathRef.current, options: { refresh?: boolean; fromInput?: boolean } = {}): Promise<void> {
    if (!mountedRef.current) return
    const generation = serviceGenerationRef.current
    const epoch = ++loadEpochRef.current
    commitBusy(true)
    clearRemoteError()
    try {
      const reply = await api('list', { path: next })
      if (!mountedRef.current || generation !== serviceGenerationRef.current || epoch !== loadEpochRef.current) return
      const children = (reply.entries ?? []) as Entry[]
      const canonical = canonicalRemote(next)
      const refresh = options.refresh === true && canonical === pathRef.current && loadedRef.current
      commitEntries(children)
      if (reply.capabilities) commitCapabilities(reply.capabilities as Record<string, unknown>)
      if (refresh) {
        commitRemoteSelection(pruneLocalSelection(remoteSelectionRef.current, children))
      } else {
        pathRef.current = canonical
        setPath(canonical)
        inputRef.current = canonical
        setInput(canonical)
        commitRemoteSelection(EMPTY_LOCAL_SELECTION)
        if (remoteScrollRef.current) remoteScrollRef.current.scrollTop = 0
        setRemoteMenu(undefined)
      }
      loadedRef.current = true
      setLoaded(true)
      setRemoteInvalidState(false)
    } catch (failure) {
      if (!mountedRef.current || generation !== serviceGenerationRef.current || epoch !== loadEpochRef.current) return
      showRemoteError(errorMessage(failure), next)
      if (options.fromInput) setRemoteInvalidState(true)
    } finally {
      if (generation === serviceGenerationRef.current && epoch === loadEpochRef.current) commitBusy(false)
    }
  }

  async function initCapabilities(): Promise<void> {
    if (!mountedRef.current || !props.active || !connectedRef.current) return
    const generation = serviceGenerationRef.current
    commitBusy(true)
    clearRemoteError()
    try {
      const reply = await api('capabilities')
      if (!mountedRef.current || generation !== serviceGenerationRef.current) return
      const caps = (reply.capabilities ?? reply) as Record<string, unknown>
      commitCapabilities(caps)
      if (caps.supported === false || caps.read === false) {
        commitBusy(false)
        return
      }
    } catch (failure) {
      if (!mountedRef.current || generation !== serviceGenerationRef.current) return
      commitBusy(false)
      showRemoteError(errorMessage(failure), pathRef.current)
      return
    }
    await loadRemote(pathRef.current, { refresh: loadedRef.current })
  }

  const retryRemote = (): void => {
    if (!capabilitiesRef.current) { void initCapabilities(); return }
    const target = errorRetryRef.current ?? pathRef.current
    const refresh = target === pathRef.current && loadedRef.current
    void loadRemote(target, { refresh, fromInput: remoteInvalidRef.current })
  }

  const submitRemotePath = (value: string): void => {
    const next = value.trim()
    if (!next) { setRemoteInvalidState(true); return }
    void loadRemote(next, { fromInput: true })
  }

  const showPathError = (): void => {
    if (!props.connected) { showRemoteError('连接已断开，恢复后可继续', pathRef.current); return }
    if (unavailable || !capabilitiesRef.current) { showRemoteError('文件能力暂未接入', pathRef.current); return }
    if (busyRef.current) { showRemoteError('正在读取远程目录，请稍候', pathRef.current); return }
  }

  /* ===== 传输准备与任务 ===== */
  const startPrep = (init: Omit<PrepSpec, 'key' | 'cancelled' | 'attempt' | 'generation' | 'serviceId' | 'running'>): void => {
    const key = `prep-${++pendingSeqRef.current}`
    const spec: PrepSpec = { ...init, key, cancelled: false, attempt: 0, generation: serviceGenerationRef.current, serviceId: serviceIdRef.current, running: false }
    prepRef.current.set(key, spec)
    commitPending([...pendingRef.current, { key, targetPath: spec.targetPath, phase: 'preparing', direction: spec.direction }])
    void runPrep(spec)
  }

  async function runPrep(spec: PrepSpec): Promise<void> {
    const attempt = ++spec.attempt
    spec.running = true
    updatePendingRow(spec.key, { phase: 'preparing', error: undefined, targetPath: spec.targetPath })
    const current = (): boolean => mountedRef.current && serviceGenerationRef.current === spec.generation && serviceIdRef.current === spec.serviceId
    try {
      const reply = await requestRef.current('local-files-request', spec.mode === 'retry'
        ? { action: 'retry', serviceId: spec.serviceId, taskId: spec.taskId }
        : { action: spec.direction, serviceId: spec.serviceId, paths: spec.paths ?? [], targetDir: spec.targetDir ?? '', overwrite: spec.overwrite ?? 'skip' })
      if (reply.error) throw new Error(String(reply.error))
      const result = (reply.result ?? reply.data ?? reply) as { task?: Task; meta?: TransferTaskMeta }
      const task = result.task
      const meta = result.meta
      if (!task || typeof task.id !== 'string' || !meta || (meta.direction !== 'upload' && meta.direction !== 'download')) {
        throw new Error('FILE_INVALID_RESPONSE: 文件服务未返回任务')
      }
      if (!current() || spec.cancelled || spec.attempt !== attempt) {
        await filesApiFor(spec.serviceId, 'cancel', { taskId: task.id }).catch(() => {})
        return
      }
      if (prepRef.current.get(spec.key) === spec) prepRef.current.delete(spec.key)
      removePendingRow(spec.key)
      setTaskMetaFor(task.id, { direction: meta.direction, target: meta.target, source: meta.source })
      updateTask(task)
    } catch (failure) {
      if (!mountedRef.current || !current() || spec.cancelled || spec.attempt !== attempt) return
      updatePendingRow(spec.key, { phase: 'failed', error: errorMessage(failure) })
    } finally {
      if (spec.attempt === attempt) spec.running = false
    }
  }

  const cancelPending = (key: string): void => {
    const spec = prepRef.current.get(key)
    if (!spec) { removePendingRow(key); return }
    spec.cancelled = true
    spec.attempt += 1
    prepRef.current.delete(key)
    removePendingRow(key)
  }
  const retryPending = (key: string): void => {
    const spec = prepRef.current.get(key)
    const row = pendingRef.current.find(item => item.key === key)
    if (!spec || !row || row.phase !== 'failed' || spec.running) return
    spec.cancelled = false
    updatePendingRow(key, { phase: 'preparing', error: undefined })
    void runPrep(spec)
  }
  const dismissPending = (key: string): void => {
    const spec = prepRef.current.get(key)
    if (spec?.running) return
    prepRef.current.delete(key)
    removePendingRow(key)
  }

  /* ===== 本地 ↔ 远程发送与冲突预检 ===== */
  const remoteTargetBlock = (): string | undefined => {
    if (!connectedRef.current) return '连接已断开，恢复后可继续'
    const caps = capabilitiesRef.current
    if (!caps) return busyRef.current ? '正在读取远程目录，请稍候' : '文件能力暂未接入'
    if (caps.supported === false || caps.read === false) return '文件能力暂未接入'
    if (caps.write === false) return '当前目录只读，无法上传'
    return undefined
  }

  const resolveLocalItems = async (paths: string[]): Promise<LocalFileEntry[] | string> => {
    const map = new Map<string, LocalFileEntry>()
    const add = (entry: LocalFileEntry): void => {
      map.set(entry.path, entry)
      map.set(localPathKey(entry.path), entry)
    }
    const listing = localPaneRef.current?.getListing()
    for (const entry of listing?.entries ?? []) add(entry)
    const missing = paths.filter(path => !map.has(path) && !map.has(localPathKey(path)))
    const directories = new Set(missing.map(localParentPath))
    for (const directory of directories) {
      try {
        const listed = await localApi('list', { path: directory }) as unknown as LocalListing
        for (const entry of listed.entries) add(entry)
      } catch (failure) {
        return errorMessage(failure)
      }
    }
    const result: LocalFileEntry[] = []
    for (const path of paths) {
      const entry = map.get(path) ?? map.get(localPathKey(path))
      if (!entry) return 'FILE_NOT_FOUND: 无法读取所选本地条目'
      result.push(entry)
    }
    return result
  }

  const sendLocal = async (paths: string[], targetDirOverride?: string): Promise<void> => {
    if (!paths.length) return
    const generation = serviceGenerationRef.current
    const serviceId = serviceIdRef.current
    const current = (): boolean => mountedRef.current && serviceGenerationRef.current === generation && serviceIdRef.current === serviceId
    const target = targetDirOverride ?? pathRef.current
    const block = remoteTargetBlock()
    if (block) { showRemoteError(block, pathRef.current); return }
    const resolved = await resolveLocalItems(paths)
    if (!current()) return
    if (typeof resolved === 'string') { localPaneRef.current?.showError(resolved); return }
    const names = new Set<string>()
    for (const item of resolved) {
      if (names.has(item.name)) { showRemoteError(`FILE_DUPLICATE_PATH: 所选内容包含同名项：${item.name}`); return }
      names.add(item.name)
    }
    let targetEntries: Entry[]
    if (canonicalRemote(target) === pathRef.current) targetEntries = entriesRef.current
    else {
      try {
        const reply = await api('list', { path: target })
        if (!current()) return
        targetEntries = (reply.entries ?? []) as Entry[]
      } catch (failure) {
        if (current()) showRemoteError(errorMessage(failure), pathRef.current)
        return
      }
    }
    if (!current()) return
    const blockAfter = remoteTargetBlock()
    if (blockAfter) { showRemoteError(blockAfter, pathRef.current); return }
    const remoteByName = new Map(targetEntries.map(entry => [entry.name, entry]))
    const conflicts: FileConflictEntry[] = []
    for (const local of resolved) {
      const remote = remoteByName.get(local.name)
      if (!remote) continue
      conflicts.push({
        name: local.name,
        type: remote.type === 'directory' ? 'directory' : 'file',
        remoteSize: remote.type === 'file' ? remote.size : undefined,
        localSize: local.type === 'file' ? local.size : undefined,
      })
    }
    const hostPaths = resolved.map(entry => entry.path)
    if (conflicts.length) {
      setConflict({ direction: 'upload', target, paths: hostPaths, conflicts })
      return
    }
    startPrep({ mode: 'create', direction: 'upload', targetPath: target, paths: hostPaths, targetDir: target, overwrite: 'skip' })
  }

  const sendRemote = async (paths: string[], targetDirOverride?: string): Promise<void> => {
    if (!paths.length) return
    if (!connectedRef.current) { showRemoteError('连接已断开，恢复后可继续', pathRef.current); return }
    const generation = serviceGenerationRef.current
    const serviceId = serviceIdRef.current
    const current = (): boolean => mountedRef.current && serviceGenerationRef.current === generation && serviceIdRef.current === serviceId
    const wanted = new Set(paths)
    const selected = entriesRef.current.filter(entry => wanted.has(entry.path))
    if (selected.length !== wanted.size) { showRemoteError('远端所选条目已变化，请刷新后重试', pathRef.current); return }
    let localListing: LocalListing | undefined
    const currentLocal = localPaneRef.current?.getListing() ?? undefined
    if (!targetDirOverride) localListing = currentLocal
    else if (currentLocal && currentLocal.path === targetDirOverride) localListing = currentLocal
    else {
      try { localListing = await localApi('list', { path: targetDirOverride }) as unknown as LocalListing } catch (failure) {
        localPaneRef.current?.showError(errorMessage(failure))
        return
      }
      if (!current()) return
    }
    if (!localListing) { localPaneRef.current?.showError('本地目录不可用，请重新选择目标目录'); return }
    if (!localListing.writable) { localPaneRef.current?.showError('本地目标目录不可写'); return }
    if (!connectedRef.current) { showRemoteError('连接已断开，恢复后可继续', pathRef.current); return }
    const localByName = new Map(localListing.entries.map(entry => [entry.name, entry]))
    const conflicts: FileConflictEntry[] = []
    for (const remote of selected) {
      const local = localByName.get(remote.name)
      if (!local) continue
      conflicts.push({
        name: remote.name,
        type: local.type === 'directory' ? 'directory' : 'file',
        remoteSize: remote.type === 'file' ? remote.size : undefined,
        localSize: local.type === 'file' ? local.size : undefined,
      })
    }
    const remotePaths = selected.map(entry => entry.path)
    if (conflicts.length) {
      setConflict({ direction: 'download', target: localListing.path, paths: remotePaths, conflicts })
      return
    }
    startPrep({ mode: 'create', direction: 'download', targetPath: localListing.path, paths: remotePaths, targetDir: localListing.path, overwrite: 'skip' })
  }

  useImperativeHandle(ref, () => ({ sendLocal, sendRemote }), [])

  const resolveConflict = (overwrite: 'skip' | 'replace'): void => {
    const current = conflict
    setConflict(undefined)
    if (!current) return
    startPrep({ mode: 'create', direction: current.direction, targetPath: current.target, paths: current.paths, targetDir: current.target, overwrite })
  }

  /* ===== 远程导航、选择与行操作 ===== */
  const navigateRemote = (next: string, fromInput = false): void => {
    if (!props.connected) { showRemoteError('连接已断开，恢复后可继续', pathRef.current); return }
    if (unavailable) { showRemoteError('文件能力暂未接入', pathRef.current); return }
    if (busyRef.current && !fromInput) return
    if (!fromInput) { setRemoteMenu(undefined) }
    void loadRemote(next, { fromInput })
  }

  const remoteGoUp = (guardDoubleClick: boolean): void => {
    if (pathRef.current === '/') return
    if (guardDoubleClick) {
      const now = Date.now()
      if (now - remoteUpAtRef.current < 450) return
      remoteUpAtRef.current = now
    }
    navigateRemote(parent(pathRef.current))
  }

  const focusRemoteList = (): void => { remoteScrollRef.current?.focus({ preventScroll: true }) }

  const scrollRemoteRow = (target?: string): void => {
    if (!target) return
    const index = orderedRemoteRef.current.findIndex(entry => entry.path === target)
    const row = index >= 0 ? remoteScrollRef.current?.querySelector<HTMLElement>(`[data-row-index="${index}"]`) : null
    row?.scrollIntoView({ block: 'nearest' })
  }

  const handleRemoteRowClick = (entry: Entry, event: React.MouseEvent): void => {
    event.stopPropagation()
    const current = remoteSelectionRef.current
    const paths = orderedRemoteRef.current.map(item => item.path)
    let next: LocalSelection
    if (event.shiftKey) next = selectLocalRow(current, entry.path, paths, 'range', event.ctrlKey || event.metaKey)
    else if (event.ctrlKey || event.metaKey) next = selectLocalRow(current, entry.path, paths, 'toggle')
    else if (current.selected.has(entry.path)) next = current.selected.size > 1 ? { ...current, focus: entry.path } : selectLocalRow(current, entry.path, paths, 'replace')
    else next = selectLocalRow(current, entry.path, paths, 'replace')
    commitRemoteSelection(next)
    focusRemoteList()
  }

  const openOrSendRemote = (entry: Entry, fromDoubleClick: boolean): void => {
    if (entry.type === 'directory') { navigateRemote(entry.path); return }
    const current = remoteSelectionRef.current
    const multiple = current.selected.has(entry.path) && current.selected.size > 1
    if (fromDoubleClick && !multiple && !current.selected.has(entry.path)) {
      commitRemoteSelection(selectLocalRow(current, entry.path, orderedRemoteRef.current.map(item => item.path), 'replace'))
    }
    const targets = multiple ? orderedRemoteRef.current.filter(item => current.selected.has(item.path)) : [entry]
    void sendRemote(targets.map(item => item.path))
  }

  const handleRemoteDoubleClick = (entry: Entry, event: React.MouseEvent): void => {
    event.stopPropagation()
    event.preventDefault()
    openOrSendRemote(entry, true)
  }

  const handleRemoteKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement
    if (target.closest('input,textarea,select')) return
    if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      const paths = orderedRemoteRef.current.map(entry => entry.path)
      if (paths.length) commitRemoteSelection(selectLocalAll(paths))
      return
    }
    const paths = orderedRemoteRef.current.map(entry => entry.path)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!paths.length) return
      event.preventDefault()
      const next = moveLocalFocus(remoteSelectionRef.current, paths, event.key === 'ArrowDown' ? 1 : -1, event.shiftKey, event.ctrlKey || event.metaKey)
      commitRemoteSelection(next)
      scrollRemoteRow(next.focus)
      return
    }
    if (event.key === 'Enter') {
      const focus = remoteSelectionRef.current.focus
      const entry = orderedRemoteRef.current.find(item => item.path === focus)
      if (!entry) return
      event.preventDefault()
      openOrSendRemote(entry, false)
      return
    }
    if (event.key === 'Escape' && remoteSelectionRef.current.selected.size) {
      event.preventDefault()
      commitRemoteSelection(EMPTY_LOCAL_SELECTION)
    }
  }

  /* ===== 远程写操作与在线编辑 ===== */
  const focusMkdirInput = (): void => { requestAnimationFrame(() => { requestAnimationFrame(() => mkdirInputRef.current?.focus()) }) }
  const focusRenameInput = (editPath: string): void => { requestAnimationFrame(() => { requestAnimationFrame(() => { if (editingRef.current?.path === editPath) renameInputRef.current?.focus() }) }) }
  const createDirectory = (): void => { setRemoteMenu(undefined); setMkdirDialog('') }

  const runRemote = async (action: string, values: Record<string, unknown>): Promise<string | undefined> => {
    commitBusy(true)
    clearRemoteError()
    let reply: Record<string, unknown>
    try {
      reply = await api(action, values)
    } catch (failure) {
      const message = errorMessage(failure)
      showRemoteError(message)
      commitBusy(false)
      return message
    }
    if (reply.task) updateTask(reply.task as Task)
    commitBusy(false)
    await loadRemote(pathRef.current, { refresh: true })
    return undefined
  }

  const commitMkdir = async (): Promise<void> => {
    if (mkdirDialog === undefined) return
    try {
      const name = fileName(mkdirDialog.trim())
      const failure = await runRemote('mkdir', { path: join(pathRef.current, name) })
      if (failure !== undefined) { focusMkdirInput(); return }
      setMkdirDialog(undefined)
    } catch (failure) { showRemoteError(errorMessage(failure)); focusMkdirInput() }
  }

  const startRename = (entry: Entry): void => {
    skipRenameCommitRef.current = false
    setEditing({ path: entry.path, value: entry.name })
  }

  const commitRename = async (): Promise<void> => {
    if (skipRenameCommitRef.current) { skipRenameCommitRef.current = false; return }
    if (!editing || renamePendingRef.current) return
    const current = editing
    const entry = entriesRef.current.find(item => item.path === current.path)
    const value = current.value.trim()
    if (!entry || value === entry.name) { setEditing(undefined); return }
    renamePendingRef.current = true
    let failure: string | undefined
    try {
      const name = fileName(value)
      failure = await runRemote('rename', { path: entry.path, to: join(parent(entry.path), name), version: entry.version })
      if (failure !== undefined) focusRenameInput(current.path)
      else setEditing(undefined)
    } catch (failureCaught) {
      showRemoteError(errorMessage(failureCaught))
      focusRenameInput(current.path)
    } finally {
      renamePendingRef.current = false
    }
    if (failure?.includes('FILE_RENAME_BLOCKED')) setBlocked(prev => ({ ...prev, [entry.path]: true }))
  }

  const removeEntry = async (entry: Entry): Promise<void> => {
    try {
      const plan = await api('planDelete', { path: entry.path })
      if (window.confirm(`删除 ${entry.name} 及其 ${plan.entries} 个条目？此操作不可撤销。`)) await runRemote('delete', { planId: plan.planId, path: entry.path })
    } catch (failure) { showRemoteError(errorMessage(failure)) }
  }

  const openEditor = async (entry: Entry): Promise<void> => {
    if (!connectedRef.current || busyRef.current) return
    if (dirty && !window.confirm('有未保存内容，是否丢弃并打开其他文件？')) return
    const generation = serviceGenerationRef.current
    const epoch = ++editorEpochRef.current
    clearRemoteError()
    try {
      const reply = await api('readText', { path: entry.path })
      if (!mountedRef.current || generation !== serviceGenerationRef.current || epoch !== editorEpochRef.current) return
      setEditor({ entry, text: reply.text as string, original: reply.text as string, version: reply.version as string, generation: reply.generation as number, targetRevision: reply.targetRevision as string })
    } catch (failure) {
      if (mountedRef.current && generation === serviceGenerationRef.current && epoch === editorEpochRef.current) showRemoteError(errorMessage(failure))
    }
  }

  const saveEditor = async (): Promise<void> => {
    if (!editor) return
    const generation = serviceGenerationRef.current
    const epoch = ++editorEpochRef.current
    commitBusy(true)
    try {
      const reply = await api('saveText', { path: editor.entry.path, text: editorSaveText(editor.text, editor.original), version: editor.version, generation: editor.generation, targetRevision: editor.targetRevision })
      if (!mountedRef.current || generation !== serviceGenerationRef.current) return
      if (reply.task) updateTask(reply.task as Task)
      requireSuccessfulSave(reply.task as Task)
      const refreshed = await api('readText', { path: editor.entry.path })
      if (!mountedRef.current || generation !== serviceGenerationRef.current || epoch !== editorEpochRef.current) return
      if (refreshed.generation !== editor.generation || refreshed.targetRevision !== editor.targetRevision) throw new Error('连接目标已变化，编辑内容已保留，请重新打开文件')
      setEditor({ ...editor, text: refreshed.text as string, original: refreshed.text as string, version: refreshed.version as string })
      commitBusy(false)
      await loadRemote(pathRef.current, { refresh: true })
    } catch (failure) {
      if (mountedRef.current && generation === serviceGenerationRef.current) {
        showRemoteError(errorMessage(failure))
        commitBusy(false)
      }
    }
  }

  /* ===== 传输任务操作 ===== */
  const retryBlockedReason = (task: Task): string | undefined => {
    const direction = taskDirection(task, taskMetaRef.current[task.id])
    if (direction !== 'upload' && direction !== 'download') return '该任务类型不支持重试'
    if (!taskMetaRef.current[task.id]?.target) return '任务目标已失效，请重新发送'
    return undefined
  }
  const retryTask = (task: Task): void => {
    const meta = taskMetaRef.current[task.id]
    const direction = taskDirection(task, meta)
    if (direction !== 'upload' && direction !== 'download') { setDetailsErrorFor(task.id, '该任务类型不支持重试'); return }
    if (!meta?.target) { setDetailsErrorFor(task.id, '任务目标已失效，请重新发送'); return }
    startPrep({ mode: 'retry', direction, targetPath: meta.target, taskId: task.id })
  }
  const cancelTask = (taskId: string): void => {
    if (cancellingRef.current[taskId]) return
    commitCancelling({ ...cancellingRef.current, [taskId]: true })
    void api('cancel', { taskId }).then(reply => {
      if (reply.task) updateTask(reply.task as Task)
    }).catch(failure => setDetailsErrorFor(taskId, errorMessage(failure))).finally(() => {
      if (cancellingRef.current[taskId]) {
        const next = { ...cancellingRef.current }
        delete next[taskId]
        commitCancelling(next)
      }
    })
  }
  const clearSettled = (): void => {
    const removable = tasksRef.current.filter(canClearSettledTask)
    if (!removable.length) return
    const ids = new Set(removable.map(task => task.id))
    for (const id of ids) dismissedTasksRef.current.add(id)
    const next = tasksRef.current.filter(task => !ids.has(task.id))
    tasksRef.current = next
    setTasks(next)
    forgetTaskRecords([...ids])
  }
  const loadMoreTask = async (task: Task): Promise<void> => {
    if (loadingMoreRef.current[task.id]) return
    commitLoadingMore({ ...loadingMoreRef.current, [task.id]: true })
    try {
      const reply = await api('task', { taskId: task.id, offset: task.items.length, limit: 200 })
      if (reply.task) updateTask(reply.task as Task, true)
    } catch (failure) { setDetailsErrorFor(task.id, errorMessage(failure)) }
    finally {
      if (loadingMoreRef.current[task.id]) {
        const next = { ...loadingMoreRef.current }
        delete next[task.id]
        commitLoadingMore(next)
      }
    }
  }
  const openTaskTarget = (directory: string): void => {
    if (!props.connected || unavailable || busy) return
    void loadRemote(directory)
  }

  /* ===== 拖拽 ===== */
  const handleDragStart = (payload: FileDragPayload): void => {
    setRemoteMenu(undefined)
    props.onDragStart(payload)
  }
  const handleDragEnd = (): void => {
    props.onDragEnd()
    setRemoteDropTargetState(undefined)
  }
  const dragoverCurrent = props.dragging
  const dropAcceptable = (event: React.DragEvent): boolean => {
    if (dragoverCurrent?.source === 'local') return true
    if (dragoverCurrent) return false
    return Array.from(event.dataTransfer?.types ?? []).includes('Files')
  }
  const handleRemoteDrop = (targetDir: string, event: React.DragEvent): void => {
    setRemoteDropTargetState(undefined)
    const localDrag = dragoverCurrent?.source === 'local' ? dragoverCurrent : undefined
    props.onDragEnd()
    if (localDrag) { void sendLocal([...localDrag.paths], targetDir); return }
    const raw = event.dataTransfer.getData(DRAG_MIME)
    if (raw) {
      try {
        const payload = JSON.parse(raw) as { source?: unknown; paths?: unknown }
        if (payload.source === 'local' && Array.isArray(payload.paths)) {
          const paths = payload.paths.filter((value): value is string => typeof value === 'string' && !!value)
          if (paths.length) { void sendLocal(paths, targetDir); return }
        }
      } catch { /* 落回系统文件拖入 */ }
    }
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (!files.length) return
    const paths = files.map(file => (file as File & { path?: unknown }).path).filter((value): value is string => typeof value === 'string' && !!value)
    if (paths.length !== files.length) { showRemoteError('无法读取拖入文件的本地路径，请从左侧本地列表发送'); return }
    void sendLocal(paths, targetDir)
  }
  const remoteRowDragStart = (entry: Entry, event: React.DragEvent): void => {
    if (editing?.path === entry.path || busy || !canAccess(entry)) { event.preventDefault(); return }
    const current = remoteSelectionRef.current
    let items: Entry[]
    if (current.selected.has(entry.path)) items = orderedRemoteRef.current.filter(item => current.selected.has(item.path))
    else {
      const next = selectLocalRow(current, entry.path, orderedRemoteRef.current.map(item => item.path), 'replace')
      commitRemoteSelection(next)
      items = [entry]
    }
    if (items.some(item => !canAccess(item))) { event.preventDefault(); showRemoteError('没有权限读取所选条目'); return }
    const paths = items.map(item => item.path)
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify({ source: 'remote', paths }))
    event.dataTransfer.setData('text/plain', paths.join('\n'))
    handleDragStart({ source: 'remote', paths })
  }

  /* ===== 右键菜单 ===== */
  const menuBounds = (): { left: number; top: number; width: number; height: number } => {
    const rect = remotePaneRef.current?.getBoundingClientRect()
    return rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : { left: 0, top: 0, width: typeof window === 'undefined' ? 0 : window.innerWidth, height: typeof window === 'undefined' ? 0 : window.innerHeight }
  }
  const openRemoteBlankMenu = (x: number, y: number, trigger?: HTMLElement | null): void => {
    commitRemoteSelection(EMPTY_LOCAL_SELECTION)
    const canMkdir = !locked && !unavailable && capabilities?.mkdir !== false
    const items: FileMenuItem[] = [
      {
        id: 'mkdir', label: '新建目录', icon: h(FileGlyph, { name: 'folderPlus', size: 13 }),
        disabled: !canMkdir, title: canMkdir ? undefined : uploadDisabledReason ?? '当前无法新建目录',
        run: createDirectory,
      },
      { id: 'refresh', label: '刷新', icon: h(FileGlyph, { name: 'refresh', size: 13 }), disabled: busy || !props.connected || unavailable, run: () => { void loadRemote(pathRef.current, { refresh: true }) } },
    ]
    setRemoteMenu({ x, y, bounds: menuBounds(), label: '远程文件操作', items, trigger })
  }

  const openRemoteRowMenu = (entry: Entry, event: React.MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    const trigger = event.currentTarget as HTMLElement
    const current = remoteSelectionRef.current
    let items: Entry[]
    if (current.selected.has(entry.path)) items = orderedRemoteRef.current.filter(item => current.selected.has(item.path))
    else {
      const next = selectLocalRow(current, entry.path, orderedRemoteRef.current.map(item => item.path), 'replace')
      commitRemoteSelection(next)
      items = [entry]
    }
    const single = items.length === 1 ? items[0] : undefined
    const localListing = localPaneRef.current?.getListing()
    const localBlock = !localListing ? '本地目录尚未就绪' : !localListing.writable ? '本地当前目录不可写' : undefined
    const disconnected = !props.connected
    const sendBlock = disconnected ? '连接已断开，恢复后可继续'
      : busy ? '正在读取远程目录，请稍候'
      : unavailable ? '文件能力暂未接入'
      : !capabilities ? (error ? '文件能力读取失败，请重试' : '正在读取远程目录，请稍候')
      : capabilities.read === false ? '当前连接不支持读取'
      : items.some(item => !canAccess(item)) ? '没有权限读取所选条目'
      : localBlock
    const modifyBlock = (verb: string): string | undefined => {
      if (disconnected) return '连接已断开，恢复后可继续'
      if (busy) return '正在读取远程目录，请稍候'
      if (unavailable) return '文件能力暂未接入'
      if (!single) return `多选时不能${verb}`
      if (!canModify(single)) return single.denied ? '没有权限访问该条目' : `当前目录不可写，无法${verb}`
      if (capabilities?.[verb === '重命名' ? 'rename' : 'remove'] === false) return `当前连接不支持${verb}`
      return undefined
    }
    const editBlock = disconnected ? '连接已断开，恢复后可继续'
      : busy ? '正在读取远程目录，请稍候'
      : unavailable ? '文件能力暂未接入'
      : !single ? '多选时不能编辑'
      : single.type !== 'file' ? '仅支持编辑文本文件'
      : capabilities?.read === false ? '当前连接不支持读取'
      : undefined
    const renameBlock = modifyBlock('重命名')
    const removeBlock = modifyBlock('删除')
    const terminalTarget = single?.type === 'directory' ? single.path : parent(items[0]?.path ?? pathRef.current)
    const terminalAvailable = props.connected && props.onGoToTerminal !== undefined
    const menuItems: FileMenuItem[] = [
      {
        id: 'send', label: `发送到左侧（${items.length} 项）`, icon: h(FileGlyph, { name: 'download', size: 13 }),
        tone: 'primary', disabled: !!sendBlock, title: sendBlock,
        run: () => { void sendRemote(items.map(item => item.path)) },
      },
      {
        id: 'edit', label: '编辑', icon: h(FileGlyph, { name: 'rename', size: 13 }),
        disabled: !!editBlock, title: editBlock,
        run: () => { if (single) void openEditor(single) },
      },
      {
        id: 'rename', label: '重命名', icon: h(FileGlyph, { name: 'rename', size: 13 }), separatorBefore: true,
        disabled: !!renameBlock, title: renameBlock,
        run: () => { if (single) startRename(single) },
      },
      {
        id: 'remove', label: '删除', icon: h(FileGlyph, { name: 'trash', size: 13 }), tone: 'danger',
        disabled: !!removeBlock, title: removeBlock,
        run: () => { if (single) void removeEntry(single) },
      },
      {
        id: 'terminal', label: '转到命令行', icon: h(FileGlyph, { name: 'arrowRight', size: 13 }), separatorBefore: true,
        disabled: !terminalAvailable,
        title: terminalAvailable ? `在命令行打开 ${terminalTarget}` : !props.connected ? '连接已断开，恢复后可继续' : '当前配置不允许终端输入',
        run: () => props.onGoToTerminal?.(terminalTarget),
      },
    ]
    setRemoteMenu({ x: event.clientX, y: event.clientY, bounds: menuBounds(), label: '远程文件操作', items: menuItems, trigger })
  }

  /* ===== 生命周期、轮询与任务同步 ===== */
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    previousConnectedRef.current = props.connected
    serviceGenerationRef.current++
    loadEpochRef.current++
    editorEpochRef.current++
    dismissedTasksRef.current.clear()
    refreshedTasksRef.current.clear()
    prepRef.current.clear()
    tasksRef.current = []
    setTasks([])
    pendingRef.current = []
    setPending([])
    commitTaskMeta({})
    commitCancelling({})
    commitLoadingMore({})
    commitDetailsError({})
    pathRef.current = '/'
    setPath('/')
    inputRef.current = '/'
    setInput('/')
    commitEntries([])
    loadedRef.current = false
    setLoaded(false)
    commitCapabilities(undefined)
    commitRemoteSelection(EMPTY_LOCAL_SELECTION)
    setBlocked({})
    setEditing(undefined)
    setEditor(undefined)
    setMkdirDialog(undefined)
    setRemoteMenu(undefined)
    setConflict(undefined)
    setRemoteDropTargetState(undefined)
    clearRemoteError()
    setRemoteInvalidState(false)
    commitBusy(false)
    props.onDirty?.(props.serviceId, false)
    return () => {
      serviceGenerationRef.current++
      loadEpochRef.current++
      editorEpochRef.current++
      for (const spec of prepRef.current.values()) { spec.cancelled = true; spec.attempt++ }
      prepRef.current.clear()
      props.onDirty?.(props.serviceId, false)
    }
    // 仅在切换连接目标 / 卸载时重置远程状态；请求函数通过 ref 读取。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.serviceId])

  useEffect(() => {
    if (!props.active || !props.connected) return
    if (!capabilitiesRef.current) void initCapabilities()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.active, props.connected, props.serviceId])

  useEffect(() => {
    const was = previousConnectedRef.current
    previousConnectedRef.current = props.connected
    if (!props.active || !props.connected || was) return
    if (capabilitiesRef.current && loadedRef.current) {
      void loadRemote(pathRef.current, { refresh: true })
      return
    }
    if (!capabilitiesRef.current) void initCapabilities()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.connected, props.active])

  useEffect(() => { props.onDirty?.(props.serviceId, dirty) }, [dirty, props.serviceId])
  useEffect(() => {
    props.onUploadBlockedReason?.(props.serviceId, uploadDisabledReason)
  }, [uploadDisabledReason, props.serviceId, props.onUploadBlockedReason])
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent): void => { if (dirty) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])
  useEffect(() => { setRemoteMenu(undefined) }, [props.active, props.serviceId, path])
  useEffect(() => {
    if (!props.active) {
      setConflict(undefined)
      setRemoteMenu(undefined)
      setRemoteDropTargetState(undefined)
    }
  }, [props.active])
  useEffect(() => {
    if (!props.dragging) setRemoteDropTargetState(undefined)
  }, [props.dragging])
  useEffect(() => {
    if (editing?.path) requestAnimationFrame(() => { renameInputRef.current?.focus(); renameInputRef.current?.select() })
  }, [editing?.path])
  useEffect(() => {
    if (mkdirDialog === undefined) return
    requestAnimationFrame(() => mkdirInputRef.current?.focus())
  }, [mkdirDialog === undefined])
  useEffect(() => {
    const waiting = new Map<string, ReturnType<typeof setTimeout>>()
    const release = props.receive?.(reply => {
      if (reply.type !== 'files-update' || !reply.task) return
      const task = reply.task as Task
      if (task.serviceId !== serviceIdRef.current) return
      if (waiting.has(task.id)) return
      waiting.set(task.id, setTimeout(() => {
        waiting.delete(task.id)
        void api('task', { taskId: task.id, limit: 200 }).then(result => { if (result.task) updateTask(result.task as Task) }).catch(() => {})
      }, 600))
    })
    return () => { release?.(); for (const timer of waiting.values()) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.receive, props.serviceId])
  const hasActiveTasks = tasks.some(task => task.phase !== 'settled')
  useEffect(() => {
    if (!props.active || !props.connected || !hasActiveTasks) return
    const timer = setInterval(() => {
      for (const task of tasksRef.current) {
        if (task.phase === 'settled') continue
        void api('task', { taskId: task.id, limit: 200 }).then(result => { if (result.task) updateTask(result.task as Task) }).catch(() => {})
      }
    }, 1200)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasActiveTasks, props.active, props.connected, props.serviceId])
  useEffect(() => {
    for (const task of tasks) {
      if (task.phase !== 'settled' || refreshedTasksRef.current.has(task.id)) continue
      refreshedTasksRef.current.add(task.id)
      const meta = taskMetaRef.current[task.id]
      if (!meta?.target) continue
      if (meta.direction === 'upload' && pathRef.current === meta.target && connectedRef.current) {
        void loadRemote(meta.target, { refresh: true })
      } else if (meta.direction === 'download' && localPaneRef.current?.getListing()?.path === meta.target) {
        localPaneRef.current?.reload()
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks])

  /* ===== 渲染 ===== */
  const upDisabled = path === '/' || busy || !props.connected || unavailable
  const stale = !!error && loaded && !!errorRetryPath && errorRetryPath !== path
  const dropBlank = !!remoteDropTarget && remoteDropTarget === path && !orderedRemote.some(entry => entry.type === 'directory' && entry.path === remoteDropTarget)
  const activeElementId = remoteSelection.focus ? `re-remote-row-${orderedRemote.findIndex(entry => entry.path === remoteSelection.focus)}` : undefined

  const renderRemoteHeader = (): React.ReactElement => h('div', { className: 're-table-head', role: 'row' },
    ...REMOTE_COLUMNS.map(column => {
      const active = column.sort ? sort.column === column.sort : false
      return h('div', {
        key: column.key, className: `re-th ${column.className}`, role: 'columnheader',
        'aria-sort': column.sort ? (active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none') : undefined,
      }, column.sort
        ? h('button', {
            type: 'button', className: 're-th-btn', 'data-active': active ? 'true' : undefined,
            title: `按${column.label}排序`, 'aria-label': `按${column.label}排序`,
            onClick: () => setSort(current => nextSort(current, column.sort!)),
          }, column.label, h('span', { className: 're-sort-arrow', 'aria-hidden': true }, active ? (sort.direction === 'desc' ? '↓' : '↑') : ''))
        : h('span', { className: 're-th-label' }, column.label))
    })
  )

  const renderRemoteUpRow = (): React.ReactElement => h('div', {
    key: 'up',
    className: `re-file-row re-row-up${upDisabled ? ' is-disabled' : ''}`,
    role: 'row',
    tabIndex: upDisabled ? -1 : 0,
    'data-path': '../',
    'aria-disabled': upDisabled || undefined,
    title: upDisabled ? undefined : '返回上一级',
    onClick: (event: React.MouseEvent) => {
      event.stopPropagation()
      if (upDisabled) return
      remoteGoUp(true)
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === 'Enter' && !upDisabled) { event.preventDefault(); event.stopPropagation(); remoteGoUp(false) }
    },
    onContextMenu: (event: React.MouseEvent) => openRemoteBlankMenu(event.clientX, event.clientY, event.currentTarget as HTMLElement),
  },
    h('span', { className: 're-cell re-col-name' }, h('span', { className: 're-file-icon' }, h(FileGlyph, { name: 'folderGo', size: 15 })), h('span', { className: 're-file-name' }, '../')),
    h('span', { className: 're-cell re-col-size' }, ''),
    h('span', { className: 're-cell re-col-time re-remote-time' }, ''),
    h('span', { className: 're-cell re-col-perm re-remote-perm' }, ''),
  )

  const renderRemoteRow = (entry: Entry, index: number): React.ReactElement => {
    const selected = remoteSelection.selected.has(entry.path)
    const focused = remoteSelection.focus === entry.path
    const isEditing = editing?.path === entry.path
    const dropTarget = !!remoteDropTarget && remoteDropTarget === entry.path && entry.type === 'directory'
    const permission = modeText(entry) + (entry.denied ? ' · 无权限' : entry.readonly || blocked[entry.path] ? ' · 只读' : '')
    return h('div', {
      key: entry.path,
      id: `re-remote-row-${index}`,
      className: `re-file-row${selected ? ' is-selected' : ''}${focused ? ' is-focused' : ''}${dropTarget ? ' is-drop-target' : ''}${canAccess(entry) ? '' : ' is-denied'}`,
      role: 'row',
      'data-file-row': entry.path,
      'data-path': entry.path,
      'data-row-index': index,
      'data-entry-type': entry.type,
      'data-drop-target': dropTarget ? 'true' : undefined,
      'aria-selected': selected,
      draggable: !isEditing && canAccess(entry) && !busy,
      onClick: (event: React.MouseEvent) => { if (!isEditing) handleRemoteRowClick(entry, event) },
      onDoubleClick: (event: React.MouseEvent) => { if (!isEditing) handleRemoteDoubleClick(entry, event) },
      onContextMenu: (event: React.MouseEvent) => { if (!isEditing) openRemoteRowMenu(entry, event) },
      onDragStart: (event: React.DragEvent) => remoteRowDragStart(entry, event),
      onDragEnd: () => handleDragEnd(),
      onDragOver: (event: React.DragEvent) => {
        if (!dropAcceptable(event)) return
        event.stopPropagation()
        if (entry.type !== 'directory') return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        if (remoteDropTargetRef.current !== entry.path) setRemoteDropTargetState(entry.path)
      },
      onDrop: (event: React.DragEvent) => {
        if (!dropAcceptable(event)) return
        event.stopPropagation()
        if (entry.type !== 'directory') return
        event.preventDefault()
        handleRemoteDrop(entry.path, event)
      },
    },
      h('span', { className: 're-cell re-col-name' },
        h('span', { className: 're-file-icon' }, h(FileKindIcon, { kind: fileKind(entry), size: 15 })),
        isEditing
          ? h('input', {
              ref: renameInputRef,
              className: 're-rename-input',
              'aria-label': '重命名',
              value: editing.value,
              disabled: busy,
              onClick: (event: React.MouseEvent) => event.stopPropagation(),
              onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
              onContextMenu: (event: React.MouseEvent) => event.stopPropagation(),
              onMouseDown: (event: React.MouseEvent) => event.stopPropagation(),
              onDragStart: (event: React.DragEvent) => { event.preventDefault(); event.stopPropagation() },
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => setEditing({ path: entry.path, value: event.target.value }),
              onBlur: () => { void commitRename() },
              onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                event.stopPropagation()
                if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
                else if (event.key === 'Escape') { event.preventDefault(); skipRenameCommitRef.current = true; setEditing(undefined) }
              },
            })
          : h('span', { className: 're-file-name', title: entry.name }, entry.name)),
      h('span', { className: 're-cell re-col-size' }, displaySize(entry)),
      h('span', { className: 're-cell re-col-time re-remote-time' }, formatFileTime(entry.mtimeMs)),
      h('span', { className: 're-cell re-col-perm re-remote-perm', title: permission }, permission),
    )
  }

  const remoteState = unavailable
    ? '文件能力暂未接入'
    : !loaded && busy
      ? '正在读取…'
      : loaded && !entries.length
        ? '此目录为空'
        : undefined

  const remotePane = h('section', {
    ref: remotePaneRef,
    className: 're-pane re-remote',
    'aria-label': '远程文件',
    'data-files-pane': 'remote',
    onDragLeave: (event: React.DragEvent) => {
      if (!dropAcceptable(event)) return
      const next = event.relatedTarget as Node | null
      if (!next || !remotePaneRef.current?.contains(next)) setRemoteDropTargetState(undefined)
    },
    onDragOver: (event: React.DragEvent) => {
      if (!dropAcceptable(event)) return
      const target = event.target as HTMLElement
      if (target.closest('.re-file-row')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      if (remoteDropTargetRef.current !== pathRef.current) setRemoteDropTargetState(pathRef.current)
    },
    onDrop: (event: React.DragEvent) => {
      if (!dropAcceptable(event)) return
      const target = event.target as HTMLElement
      if (target.closest('.re-file-row')) return
      event.preventDefault()
      handleRemoteDrop(pathRef.current, event)
    },
  },
    h('div', { className: 're-pane-head' },
      h('div', { className: 're-pane-tabs' },
        h('button', { type: 'button', className: 're-pane-tab', 'aria-selected': true, tabIndex: -1 },
          h(FileGlyph, { name: 'server', size: 13 }), '远程')),
      h('div', { className: 're-pane-toolbar re-remote-toolbar' },
        h('form', { className: 're-path-form', onSubmit: (event: React.FormEvent) => { event.preventDefault(); submitRemotePath(inputRef.current) } },
          h(PathInput, {
            value: input,
            disabled: locked || unavailable,
            connected: props.connected,
            invalid: remoteInvalid,
            listDirectory: async listPath => (await api('list', { path: listPath })).entries as Entry[],
            onChange: next => { inputRef.current = next; setInput(next); if (remoteInvalidRef.current) setRemoteInvalidState(false) },
            onSubmit: submitRemotePath,
          }),
          h('button', { type: 'submit', className: 're-pane-btn', disabled: locked || unavailable }, '前往')),
        h('button', {
          type: 'button', className: 're-icon-btn', title: '刷新', 'aria-label': '刷新',
          disabled: busy || !props.connected || unavailable,
          onClick: () => { if (!props.connected) { showPathError(); return } if (busyRef.current) return; void loadRemote(pathRef.current, { refresh: true }) },
        }, h(FileGlyph, { name: 'refresh', size: 14 })),
        h('button', {
          type: 'button', className: 're-pane-btn primary',
          title: locked || unavailable || capabilities?.mkdir === false ? '当前无法新建目录' : '新建目录',
          disabled: locked || unavailable || capabilities?.mkdir === false,
          onClick: createDirectory,
        }, h(FileGlyph, { name: 'folderPlus', size: 13 }), '新建目录')),
    ),
    !props.connected && !error ? h('div', { className: 're-pane-status', role: 'status' }, '连接已断开') : null,
    error ? h('div', { className: 're-pane-error', role: 'alert' },
      h('span', { className: 're-pane-error-text', title: error }, fileErrorSummary(error)),
      errorRetryPath ? h('button', { type: 'button', className: 're-mini-btn', onClick: retryRemote }, '重试') : null,
      h('details', { className: 're-error-details' }, h('summary', null, '详情'), h('code', null, error))) : null,
    mkdirDialog !== undefined ? h('form', { className: 're-mkdir-row', onSubmit: (event: React.FormEvent) => { event.preventDefault(); void commitMkdir() } },
      h('input', {
        ref: mkdirInputRef, 'aria-label': '目录名称', placeholder: '新目录名称', value: mkdirDialog, disabled: busy,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => setMkdirDialog(event.target.value),
        onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setMkdirDialog(undefined) } },
      }),
      h('button', { type: 'submit', className: 're-pane-btn primary', disabled: busy || !mkdirDialog.trim() }, '确定'),
      h('button', { type: 'button', className: 're-pane-btn', onClick: () => setMkdirDialog(undefined) }, '取消')) : null,
    h('div', { className: 're-pane-body' },
      h('div', { className: 're-table re-table-remote' },
        renderRemoteHeader(),
        h('div', {
          ref: remoteScrollRef,
          className: `re-list-scroll${stale ? ' is-stale' : ''}${dropBlank ? ' is-drop-blank' : ''}`,
          role: 'grid',
          tabIndex: 0,
          'aria-label': '远程文件列表',
          'aria-multiselectable': true,
          'aria-busy': busy || undefined,
          'aria-activedescendant': activeElementId,
          'data-loaded': loaded ? 'true' : undefined,
          'data-stale': stale ? 'true' : undefined,
          onClick: (event: React.MouseEvent) => {
            const target = event.target as HTMLElement
            if (target === event.currentTarget || !target.closest('.re-file-row')) commitRemoteSelection(EMPTY_LOCAL_SELECTION)
          },
          onKeyDown: handleRemoteKeyDown,
          onContextMenu: (event: React.MouseEvent) => {
            const target = event.target as HTMLElement
            if (target.closest('.re-file-row')) return
            event.preventDefault()
            openRemoteBlankMenu(event.clientX, event.clientY)
          },
        },
          renderRemoteUpRow(),
          unavailable
            ? [h('div', { key: 'unavailable', className: 're-list-state', role: 'status' }, '文件能力暂未接入')]
            : remoteState && remoteState !== '此目录为空'
              ? [h('div', { key: 'state', className: 're-list-state', role: 'status' }, remoteState)]
              : orderedRemote.length
                ? orderedRemote.map(renderRemoteRow)
                : remoteState === '此目录为空'
                  ? [h('div', { key: 'empty', className: 're-list-state', role: 'status' }, '此目录为空')]
                  : [],
        ),
      ),
      editor ? h('div', { className: 're-editor' },
        h('div', { className: 're-editor-head' },
          h('span', { className: 're-editor-title', title: editor.entry.path }, `${editor.entry.name}${dirty ? ' · 未保存' : ''}`),
          h('button', { type: 'button', className: 're-pane-btn primary', disabled: !dirty || busy || capabilities?.write === false, onClick: () => { void saveEditor() } }, '保存'),
          h('button', { type: 'button', className: 're-pane-btn', disabled: busy, onClick: () => { if (!dirty || window.confirm('丢弃未保存内容？')) { editorEpochRef.current++; setEditor(undefined) } } }, '关闭')),
        h('textarea', {
          'aria-label': '文件内容', value: editor.text, disabled: busy, spellCheck: false,
          onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setEditor({ ...editor, text: event.target.value }),
        })) : null,
    ),
  )

  return h(React.Fragment, null,
    remotePane,
    h(FileTransferList, {
      tasks, pending, meta: taskMeta,
      cancelling, loadingMore, detailsError,
      canOpenTarget: props.connected && !unavailable && !busy,
      openTargetDisabledReason: !props.connected ? '连接已断开，恢复后可继续' : unavailable ? '文件能力暂未接入' : busy ? '正在读取远程目录，请稍候' : undefined,
      retryBlockedReason,
      onCancelTask: cancelTask,
      onRetryTask: retryTask,
      onDismissTask: dismissTask,
      onRetryPending: retryPending,
      onDismissPending: dismissPending,
      onCancelPending: cancelPending,
      onClearSettled: clearSettled,
      onLoadMore: task => { void loadMoreTask(task) },
      onOpenTarget: openTaskTarget,
    }),
    remoteMenu ? h(FileContextMenu, { state: remoteMenu, onClose: () => setRemoteMenu(undefined) }) : null,
    conflict ? h(FileConflictDialog, {
      target: conflict.target,
      conflicts: conflict.conflicts,
      direction: conflict.direction,
      onCancel: () => setConflict(undefined),
      onSkip: () => resolveConflict('skip'),
      onReplace: () => resolveConflict('replace'),
    }) : null,
  )
})

export const FilesPanel = React.memo(FilesPanelInner)
FilesPanel.displayName = 'FilesPanel'