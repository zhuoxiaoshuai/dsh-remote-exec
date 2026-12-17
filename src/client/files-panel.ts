import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { ClientReply } from './client-requests.ts'
import { button, colors, errorSummary, Feedback, inputStyle } from './ui.ts'
import { collectDirectory, completeDirectory, directorySink, downloadBlob, ensureDirectory, transferFile, type BrowserFile, type DirectoryHandle, type FilePickerWindow, type TransferTicket } from './file-transfer.ts'
import { PathInput } from './path-input.ts'
import { createFileZip, FALLBACK_LIMIT, localFilePath, type ZipEntry } from './file-zip.ts'
import { fileKind, fileKindTextColor } from './file-kind.ts'
import { FileEntryRow, FileTreeStyle, FileColumnHeader } from './file-row.ts'
import { DEFAULT_FILE_SORT, nextSort, sortEntries, type FileSort, type FileSortColumn } from './file-sort.ts'
import { TreeContextMenu, type TreeMenuState } from './connection-tree-menu.ts'
import type { FileEntry as Entry, FileTask as Task } from '../files/contracts.ts'

interface Props {
  conversationId: string; serviceId: string; active: boolean; connected: boolean
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
  receive?(listener: (reply: ClientReply) => void): () => void
  onDirty?(serviceId: string, dirty: boolean): void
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
/** Settled tasks older than this are dropped together with their retained browser handles. */
export const SETTLED_TASK_LIMIT = 10
const join = (root: string, name: string) => `${root.replace(/\/$/, '')}/${name}`
const parent = (path: string) => path.slice(0, path.replace(/\/$/, '').lastIndexOf('/')) || '/'
export function fileSize(bytes: number): string { return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB` }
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
/** Known file/transfer codes use the shared Chinese mapping; browser-local Chinese messages stay as-is. */
export function fileErrorSummary(message: string): string {
  return /^(FILES?_[A-Z0-9_]+|LOCAL_FILE_[A-Z0-9_]+|TRANSFER_[A-Z0-9_]+|CONVERSATION_CHANGED|OPERATION_[A-Z0-9_]+|RESOURCE_LIMIT|REQUEST_CONFLICT)(?::|$)/.test(message) ? errorSummary(message) : message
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
const STALE_TRANSFER = Symbol('stale file transfer')
/** Cancelling the host task also releases all of its prepared, unused tickets. */
async function cancelPreparedTask(request: FilePanelRequest, taskId: string): Promise<void> {
  await request('cancel', { taskId }).catch(() => {})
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
/* ===== 文件区工具条 =====
   与弹窗/工具栏同档：高 26、圆角 6、字号 12、图标 14。
   颜色只取 theme.ts 的既有令牌，tonal 与 hover 由令牌 color-mix 派生，不新增色值。 */
const LIST_COLUMNS: Array<{ label: string; sort?: FileSortColumn }> = [
  { label: '名称', sort: 'name' },
  { label: '大小', sort: 'size' },
  { label: '修改时间', sort: 'time' },
  { label: '权限' },
]
const TOOLBAR_HEIGHT = 26
const TOOLBAR_RADIUS = 6
const TOOLBAR_FONT_SIZE = 12
const TOOLBAR_ICON_SIZE = 14
const TOOLBAR_ICON_GAP = 6
const TOOLBAR_ICON_GROUP_GAP = 2
const TOOLBAR_GROUP_GAP = 8
/** 禁用态保持可辨：压到 0.5 而不是接近不可见。 */
const TOOLBAR_DISABLED_OPACITY = 0.5
const TOOLBAR_HOVER_BG = `color-mix(in srgb, ${colors.text} 5%, ${colors.bg})`
const TOOLBAR_TONAL_BG = `color-mix(in srgb, ${colors.accent} 8%, ${colors.panel})`
const TOOLBAR_TONAL_HOVER_BG = `color-mix(in srgb, ${colors.accent} 13%, ${colors.panel})`
const TOOLBAR_DANGER = `color-mix(in srgb, ${colors.dangerText} 82%, ${colors.text})`

/** 工具条里的线性图标统一 14px，描边与连接树保持一致。 */
function toolbarGlyph(...paths: string[]): React.ReactElement {
  return h('svg', { width: TOOLBAR_ICON_SIZE, height: TOOLBAR_ICON_SIZE, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
    ...paths.map((d, index) => h('path', { key: index, d })))
}
const ICON_UP = toolbarGlyph('M8 12.4V3.9', 'M4.5 7.4 8 3.9l3.5 3.5')
const ICON_FORWARD = toolbarGlyph('M3.5 8h9', 'M9 4.5 12.5 8 9 11.5')
const ICON_REFRESH = toolbarGlyph('M12.7 8a4.7 4.7 0 1 1-1.4-3.3', 'M12.9 3.4v3.1h-3.1')
const ICON_DOWNLOAD = toolbarGlyph('M8 3.6v7.4', 'M4.6 7.6 8 11l3.4-3.4', 'M3.6 12.8h8.8')
const ICON_RENAME = toolbarGlyph('m3.1 12.9.55-2.55 5.9-5.9a1.15 1.15 0 0 1 1.63 0l1.27 1.27a1.15 1.15 0 0 1 0 1.63l-5.9 5.9-2.55.55z', 'm9.1 5.5 1.5 1.5')
const ICON_DELETE = toolbarGlyph('M2.8 4.6h10.4', 'M6.1 4.6V3.4c0-.4.3-.7.7-.7h2.4c.4 0 .7.3.7.7v1.2', 'M4.2 4.6l.5 7.6c0 .6.5 1 1 1h4.6c.55 0 1-.4 1-1l.5-7.6')
const toolbarRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: TOOLBAR_GROUP_GAP, padding: '0 10px 10px' }
const toolbarTextGroupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }
const toolbarIconGroupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: TOOLBAR_ICON_GROUP_GAP }

interface ToolbarButtonProps {
  /** 可见文字；纯图标按钮省略。 */
  label?: string
  /** 纯图标按钮的无障碍名称，同时作为 title 提示。 */
  ariaLabel?: string
  /** 覆盖 title，用于解释禁用原因。 */
  title?: string
  /** 图标；省略时为纯文字按钮。 */
  icon?: React.ReactElement
  /** 主操作：tonal 浅底 + accent 文字。 */
  primary?: boolean
  /** 危险动作：仅 hover / 聚焦时转红。 */
  danger?: boolean
  disabled?: boolean
  type?: 'button' | 'submit'
  onClick?: () => void
}

function ToolbarButton(props: ToolbarButtonProps): React.ReactElement {
  const [hovered, setHovered] = useState(false)
  const [focusRing, setFocusRing] = useState(false)
  const disabled = props.disabled === true
  const active = !disabled && (hovered || focusRing)
  const iconOnly = !props.label
  const background = props.primary ? (active ? TOOLBAR_TONAL_HOVER_BG : TOOLBAR_TONAL_BG) : active ? TOOLBAR_HOVER_BG : 'transparent'
  const tone = props.danger && active ? TOOLBAR_DANGER : props.primary ? colors.accent : active ? colors.text : colors.muted
  return h('button', {
    type: props.type ?? 'button',
    disabled,
    'aria-label': props.ariaLabel,
    title: props.title ?? props.ariaLabel,
    onClick: props.onClick,
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    // 鼠标点击不画焦点环，键盘 Tab 才画。
    onFocus: (event: React.FocusEvent<HTMLButtonElement>) => setFocusRing(event.currentTarget.matches(':focus-visible')),
    onBlur: () => setFocusRing(false),
    style: {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: TOOLBAR_ICON_GAP,
      height: TOOLBAR_HEIGHT, width: iconOnly ? TOOLBAR_HEIGHT : undefined, padding: iconOnly ? 0 : '0 8px',
      boxSizing: 'border-box', border: 0, borderRadius: TOOLBAR_RADIUS, background, color: tone,
      fontFamily: 'inherit', fontSize: TOOLBAR_FONT_SIZE, lineHeight: '11px', whiteSpace: 'nowrap',
      cursor: disabled ? 'default' : 'pointer', flexShrink: 0, opacity: disabled ? TOOLBAR_DISABLED_OPACITY : 1,
      outline: focusRing ? `2px solid ${colors.accent}` : 'none', outlineOffset: 1,
    },
  }, props.icon ?? null, props.label ? h('span', null, props.label) : null)
}

export function FilesPanel(props: Props): React.ReactElement {
  const [path, setPath] = useState('/'), [input, setInput] = useState('/')
  const [entries, setEntries] = useState<Entry[]>([]), [selected, setSelected] = useState<Entry>()
  const [capabilities, setCapabilities] = useState<Record<string, unknown>>()
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ entry: Entry; text: string; original: string; version: string; generation: number; targetRevision: string }>()
  const [tasks, setTasks] = useState<Task[]>([]), [details, setDetails] = useState<string>()
  const [mkdirDialog, setMkdirDialog] = useState<string>()
  const [editing, setEditing] = useState<{ path: string; value: string }>()
  const editingRef = useRef(editing); editingRef.current = editing
  const renamePending = useRef(false)
  // 后端确认只读的路径：mode 777 的挂载点/符号链接靠权限位看不出来，失败一次后直接禁用。
  const [blocked, setBlocked] = useState<Record<string, true>>({})
  const [expanded, setExpanded] = useState<Record<string, Entry[]>>({})
  const [sort, setSort] = useState<FileSort>(DEFAULT_FILE_SORT)
  const [menu, setMenu] = useState<TreeMenuState>()
  const skipRenameCommit = useRef(false)
  const tasksRef = useRef<Task[]>([])
  const pathRef = useRef(path); pathRef.current = path
  const expandedRef = useRef(expanded); expandedRef.current = expanded
  const selectedRef = useRef(selected); selectedRef.current = selected
  const mounted = useRef(false), serviceGeneration = useRef(0)
  const serviceIdRef = useRef(props.serviceId); serviceIdRef.current = props.serviceId
  const loadEpoch = useRef(0), editorEpoch = useRef(0)
  const controllers = useRef(new Map<string, AbortController>())
  const files = useRef(new Map<string, BrowserFile[]>())
  const uploadRoots = useRef(new Map<string, string>())
  const downloads = useRef(new Map<string, Entry>())
  const fileInput = useRef<HTMLInputElement>(null), folderInput = useRef<HTMLInputElement>(null)
  const mkdirInputRef = useRef<HTMLInputElement>(null), renameInputRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef(props.request); requestRef.current = props.request
  const api = async (action: string, values: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const reply = await requestRef.current('files-request', { serviceId: props.serviceId, action, ...values })
    if (reply.error) throw new Error(reply.error)
    return (reply.result ?? reply.data ?? reply) as Record<string, unknown>
  }
  const dirty = !!editor && editor.text !== editor.original
  useEffect(() => { props.onDirty?.(props.serviceId, dirty) }, [dirty, props.serviceId])
  // 面板隐藏或切换服务时关闭右键菜单，避免浮层留在旧目标上。
  useEffect(() => { setMenu(undefined) }, [props.active, props.serviceId])
  useEffect(() => {
    mounted.current = true
    serviceGeneration.current++
    setBusy(false)
    return () => {
      mounted.current = false
      serviceGeneration.current++
      loadEpoch.current++; editorEpoch.current++
      // Switching services must stop in-flight transfers instead of letting their sockets outlive the panel.
      for (const controller of controllers.current.values()) controller.abort()
      controllers.current.clear(); files.current.clear(); uploadRoots.current.clear(); downloads.current.clear()
      props.onDirty?.(props.serviceId, false)
    }
  }, [props.serviceId])
  useEffect(() => { const handler = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = '' } }; window.addEventListener('beforeunload', handler); return () => window.removeEventListener('beforeunload', handler) }, [dirty])
  const updateTask = (task: Task, append = false) => {
    const refs = { controllers: controllers.current, files: files.current, uploadRoots: uploadRoots.current, downloads: downloads.current }
    releaseTaskRefs(task, refs)
    const current = tasksRef.current
    const previous = current.find(row => row.id === task.id)
    const merged = mergeTaskPage(previous, task, append)
    const { kept, dropped } = trimSettledTasks([merged, ...current.filter(row => row.id !== task.id)])
    for (const row of dropped) discardTaskRefs(row.id, refs)
    tasksRef.current = kept
    setTasks(kept)
  }
  const dismissTask = (id: string) => {
    discardTaskRefs(id, { controllers: controllers.current, files: files.current, uploadRoots: uploadRoots.current, downloads: downloads.current })
    const next = tasksRef.current.filter(row => row.id !== id)
    tasksRef.current = next
    setTasks(next)
    setDetails(current => current === id ? undefined : current)
  }
  useEffect(() => {
    const waiting = new Map<string, ReturnType<typeof setTimeout>>()
    const release = props.receive?.(reply => {
      if (reply.type !== 'files-update' || !reply.task || (reply.task as Task).serviceId !== props.serviceId) return
      const id = (reply.task as Task).id
      if (!waiting.has(id)) waiting.set(id, setTimeout(() => { waiting.delete(id); void api('task', { taskId: id, limit: 200 }).then(result => updateTask(result.task as Task)).catch(() => {}) }, 600))
    })
    return () => { release?.(); for (const timer of waiting.values()) clearTimeout(timer) }
  }, [props.receive, props.serviceId])
  const load = async (next = path) => {
    const epoch = ++loadEpoch.current, preserveTree = next === pathRef.current
    setBusy(true); setError('')
    try {
      const reply = await api('list', { path: next })
      if (epoch !== loadEpoch.current) return
      const children = reply.entries as Entry[]
      const tree = preserveTree ? reconcileDirectoryState(children, expandedRef.current, selectedRef.current) : { expanded: {}, selected: undefined }
      setEntries(children); setCapabilities(reply.capabilities as Record<string, unknown>); setPath(next); setInput(next); setSelected(tree.selected); setExpanded(tree.expanded)
    } catch (failure) { if (epoch === loadEpoch.current) setError(String((failure as Error).message)) } finally { if (epoch === loadEpoch.current) setBusy(false) }
  }
  useEffect(() => { if (props.active && props.connected && !capabilities) api('capabilities').then(reply => { const caps = (reply.capabilities ?? reply) as Record<string, unknown>; setCapabilities(caps); if (caps.supported !== false && caps.read !== false) void load() }).catch(failure => setError(failure.message)) }, [props.active, props.connected])
  useEffect(() => {
    if (!props.connected || !tasks.some(task => task.phase !== 'settled')) return
      const timer = setInterval(() => { for (const task of tasks) if (task.phase !== 'settled') api('task', { taskId: task.id, limit: 200 }).then(reply => updateTask(reply.task as Task)).catch(() => {}) }, 1200)
    return () => clearInterval(timer)
  }, [tasks, props.connected])
  const toggleExpanded = async (entry: Entry) => {
    if (expanded[entry.path]) {
      setExpanded(prev => { const next = { ...prev }; delete next[entry.path]; return next })
      return
    }
    try {
      const reply = await api('list', { path: entry.path })
      setExpanded(prev => ({ ...prev, [entry.path]: reply.entries as Entry[] }))
    } catch (failure) { setError((failure as Error).message) }
  }
  // 只刷新受影响的目录，保留已展开的树和滚动位置。
  const refreshDirectory = async (directory: string) => {
    try {
      const reply = await api('list', { path: directory })
      const children = reply.entries as Entry[]
      if (directory === pathRef.current) {
        const tree = reconcileDirectoryState(children, expandedRef.current, selectedRef.current)
        setEntries(children); setExpanded(tree.expanded); setSelected(tree.selected)
        if (reply.capabilities) setCapabilities(reply.capabilities as Record<string, unknown>)
      } else if (expandedRef.current[directory]) {
        const nextExpanded = { ...expandedRef.current, [directory]: children }
        const nextSelected = selectedRef.current ? visibleEntry(entries, nextExpanded, selectedRef.current.path) : undefined
        setExpanded(nextExpanded); setSelected(nextSelected)
      }
    } catch (failure) { setError((failure as Error).message) }
  }
  const run = async (action: string, values: Record<string, unknown>, refreshDirectoryPath = path): Promise<string | undefined> => {
    setBusy(true); setError('')
    try {
      const reply = await api(action, values)
      if (reply.task) updateTask(reply.task as Task)
    } catch (failure) { const message = (failure as Error).message; setError(message); setBusy(false); return message }
    setBusy(false)
    // 刷新失败不能再被当成操作失败。
    await refreshDirectory(refreshDirectoryPath)
    return undefined
  }
  const open = async (entry: Entry) => {
    if (busy) return
    if (entry.type === 'directory') { if (!dirty || window.confirm('有未保存内容，是否保留编辑内容并浏览其他目录？')) await load(entry.path); return }
    if (dirty && !window.confirm('丢弃当前未保存内容并打开其他文件？')) return
    const epoch = ++editorEpoch.current
    setError('')
    try { const reply = await api('readText', { path: entry.path }); if (epoch !== editorEpoch.current) return; setEditor({ entry, text: reply.text as string, original: reply.text as string, version: reply.version as string, generation: reply.generation as number, targetRevision: reply.targetRevision as string }) } catch (failure) { if (epoch === editorEpoch.current) setError((failure as Error).message) }
  }
  const upload = async (manifest: BrowserFile[], overwrite: 'skip' | 'replace' | 'cancel' = 'skip', previousTask?: string) => {
    const generation = serviceGeneration.current, serviceId = props.serviceId
    const current = () => mounted.current && generation === serviceGeneration.current && serviceId === serviceIdRef.current
    const ensureCurrent = (): void => { if (!current()) throw STALE_TRANSFER }
    let taskId: string | undefined
    setError(''); setBusy(true)
    try {
      const reply = await api(previousTask ? 'retry' : 'prepareUpload', previousTask ? { taskId: previousTask } : { path, overwrite, manifest: manifest.map(({ file: _file, ...entry }) => entry) })
      const task = reply.task as Task, tickets = reply.tickets as TransferTicket[] ?? []
      taskId = task.id
      ensureCurrent()
      updateTask(task); files.current.set(task.id, manifest)
      const root = previousTask ? uploadRoots.current.get(previousTask)! : path
      uploadRoots.current.set(task.id, root)
      ensureCurrent()
      const controller = new AbortController(); controllers.current.set(task.id, controller)
      // 每张票按路径直接取回本地文件：目录上传几万条目时线性查找会退化成平方级。
      const uploadByPath = new Map<string, BrowserFile>()
      for (const row of manifest) {
        if (!uploadByPath.has(row.path)) uploadByPath.set(row.path, row)
        const absolute = join(root, row.path)
        if (!uploadByPath.has(absolute)) uploadByPath.set(absolute, row)
      }
      for (const ticket of tickets) {
        ensureCurrent()
        const item = uploadByPath.get(ticket.path)
        if (!item?.file) {
          // Release the remote ticket and cancel the task so remaining tickets do not linger for ten minutes.
          await abandonUpload(api, ticket.id, task.id, `找不到上传文件：${ticket.path}`)
        } else try { await transferFile(props.conversationId, ticket, { file: item.file, signal: controller.signal }); ensureCurrent() }
        catch (failure) {
          ensureCurrent()
          const message = (failure as Error).message
          setError(message)
          if (controller.signal.aborted || /TARGET_CHANGED|CONNECTION|通道连接失败/.test(message)) { await api('cancel', { taskId: task.id }); ensureCurrent(); throw failure }
        }
      }
      ensureCurrent()
      const status = await api('task', { taskId: task.id, limit: 200 }); ensureCurrent(); updateTask(status.task as Task); await load(); ensureCurrent()
    } catch (failure) {
      if (!current() || failure === STALE_TRANSFER) { if (taskId) await cancelPreparedTask(api, taskId); return }
      setError((failure as Error).message)
    } finally { if (current()) setBusy(false) }
  }
  const selectUpload = (picked: BrowserFile[]) => {
    const clashes = picked.filter(item => entries.some(entry => entry.name === item.path.split('/')[0]))
    let overwrite: 'skip' | 'replace' | 'cancel' = 'skip'
    if (clashes.length) { if (window.confirm(`${clashes.length} 个条目已存在。覆盖当前任务中的同名文件？`)) overwrite = 'replace'; else if (!window.confirm('跳过同名文件并继续上传？')) overwrite = 'cancel' }
    if (overwrite !== 'cancel') void upload(picked, overwrite)
  }
  const pickDirectory = async () => {
    const generation = serviceGeneration.current, serviceId = props.serviceId
    const current = () => mounted.current && generation === serviceGeneration.current && serviceId === serviceIdRef.current
    const picker = (window as unknown as FilePickerWindow).showDirectoryPicker
    if (!picker) { folderInput.current?.click(); return }
    try {
      const root = await picker({ mode: 'read' })
      if (!current()) return
      const picked = await collectDirectory(root)
      if (!current()) return
      selectUpload(picked)
    } catch (failure) { if (current() && (failure as Error).name !== 'AbortError') setError((failure as Error).message) }
  }
  const download = async (entry: Entry, previousTask?: string) => {
    const generation = serviceGeneration.current, serviceId = props.serviceId
    const current = () => mounted.current && generation === serviceGeneration.current && serviceId === serviceIdRef.current
    const ensureCurrent = (): void => { if (!current()) throw STALE_TRANSFER }
    // Acquire local permission during the user gesture, before any host request.
    const picker = window as unknown as FilePickerWindow
    const destination = entry.type === 'directory' ? picker.showDirectoryPicker?.({ mode: 'readwrite' }) : picker.showSaveFilePicker?.({ suggestedName: entry.name })
    setBusy(true); setError('')
    let taskId: string | undefined
    try {
      const handle = await destination
      ensureCurrent()
      const reply = await api(previousTask ? 'retry' : 'prepareDownload', previousTask ? { taskId: previousTask } : { path: entry.path, acknowledgeDirectories: true }), task = reply.task as Task, tickets = reply.tickets as TransferTicket[]
      taskId = task.id
      ensureCurrent()
      updateTask(task)
      downloads.current.set(task.id, entry)
      const listing = reply.entries as Entry[] ?? [], relative = (path: string) => entry.type === 'directory' ? path.slice(parent(entry.path).length).replace(/^\//, '') : entry.name
      const localNames = new Map<string, string>(), collisions = new Set<string>()
      for (const row of listing) { const key = relative(row.path).toLowerCase(), previous = localNames.get(key); if (previous) { collisions.add(previous); collisions.add(row.path) }; localNames.set(key, row.path) }
      if (!handle && (task.total > FALLBACK_LIMIT || listing.reduce((sum, row) => sum + row.size, 0) > FALLBACK_LIMIT)) throw new Error('下载超过 64 MiB，请使用支持流式保存的浏览器')
      ensureCurrent()
      const archive: ZipEntry[] = [], controller = new AbortController(); controllers.current.set(task.id, controller)
      for (const row of listing.filter(row => row.type === 'directory')) {
        ensureCurrent()
        try {
          await completeDirectory(async () => {
            ensureCurrent()
            const name = localFilePath(relative(row.path))
            if (collisions.has(row.path)) throw new Error(`本地文件名冲突：${name}`)
            if (controller.signal.aborted) throw new Error('传输已取消')
            if (handle && entry.type === 'directory') { await ensureDirectory(handle as DirectoryHandle, name); ensureCurrent() }
            else archive.push({ path: name, data: new Uint8Array(), directory: true })
          }, async (status, error) => { await api('completeEntry', { taskId: task.id, path: row.path, status, error }); ensureCurrent() })
          ensureCurrent()
        } catch (failure) {
          if (!current() || failure === STALE_TRANSFER) throw STALE_TRANSFER
          if (controller.signal.aborted || /TARGET_CHANGED|CONNECTION/.test((failure as Error).message)) throw failure
          setError((failure as Error).message)
        }
      }
      let fallbackBytes = 0
      for (const ticket of tickets) {
        ensureCurrent()
        let writable: Awaited<ReturnType<import('./file-transfer.ts').BrowserFileHandle['createWritable']>> | undefined
        try {
          if (collisions.has(ticket.path)) throw new Error(`本地文件名冲突：${relative(ticket.path)}`)
          const name = localFilePath(relative(ticket.path)), target = handle ? entry.type === 'directory' ? await directorySink(handle as DirectoryHandle, name, path => window.confirm(`本地 ${path} 已存在，是否覆盖？`)) : handle : undefined
          ensureCurrent()
          writable = target && 'createWritable' in target ? await target.createWritable() : undefined
          ensureCurrent()
          const chunks: Uint8Array[] = []
          await transferFile(props.conversationId, ticket, { signal: controller.signal, complete: async () => { ensureCurrent(); await writable?.close(); ensureCurrent() }, write: async data => { ensureCurrent(); if (writable) { await writable.write(data); ensureCurrent() } else { fallbackBytes += data.length; if (fallbackBytes > FALLBACK_LIMIT) throw new Error('下载超过 64 MiB'); chunks.push(data) } } })
          ensureCurrent()
          if (!writable) { const data = new Uint8Array(chunks.reduce((sum, row) => sum + row.length, 0)); let offset = 0; for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length }; archive.push({ path: name, data }) }
        } catch (failure) {
          await writable?.abort().catch(() => {})
          if (!current() || failure === STALE_TRANSFER) throw STALE_TRANSFER
          ensureCurrent()
          const message = (failure as Error).message
          if (controller.signal.aborted || /TARGET_CHANGED|CONNECTION|通道连接失败|通道已断开/.test(message)) throw failure
          // Best effort even before the handshake: otherwise the host keeps the ticket for ten minutes.
          await rejectTicketQuietly(api, ticket.id, message)
          ensureCurrent()
          setError(message)
        }
      }
      ensureCurrent()
      if (!handle && (archive.length || entry.type === 'directory')) downloadBlob(entry.type === 'directory' ? createFileZip(archive) : new Blob([archive[0].data] as BlobPart[]), entry.name + (entry.type === 'directory' ? '.zip' : ''))
      ensureCurrent()
      const status = await api('task', { taskId: task.id, limit: 200 }); ensureCurrent(); updateTask(status.task as Task)
    } catch (failure) {
      if (taskId) { const reply = await api('cancel', { taskId }).catch(() => undefined); if (current() && reply) updateTask(reply.task as Task) }
      if (current() && failure !== STALE_TRANSFER && (failure as Error).name !== 'AbortError') setError((failure as Error).message)
    } finally { if (current()) setBusy(false) }
  }
  const remove = async (entry: Entry) => { try { const plan = await api('planDelete', { path: entry.path }); if (window.confirm(`删除 ${entry.name} 及其 ${plan.entries} 个条目？此操作不可撤销。`)) await run('delete', { planId: plan.planId, path: entry.path }, parent(entry.path)) } catch (failure) { setError((failure as Error).message) } }
  const createDirectory = () => setMkdirDialog('')
  const renameSelected = () => { if (selected) { skipRenameCommit.current = false; setEditing({ path: selected.path, value: selected.name }) } }
  // 失败响应与 busy=false 可能在同一异步批次提交；等下一帧渲染完成后再恢复焦点。
  const focusMkdirInput = () => requestAnimationFrame(() => requestAnimationFrame(() => mkdirInputRef.current?.focus()))
  const focusRenameInput = (path: string) => requestAnimationFrame(() => requestAnimationFrame(() => { if (editingRef.current?.path === path) renameInputRef.current?.focus() }))
  const commitMkdir = async () => {
    if (mkdirDialog === undefined) return
    try {
      const name = fileName(mkdirDialog.trim())
      const failure = await run('mkdir', { path: join(path, name) })
      if (failure !== undefined) { focusMkdirInput(); return }
      setMkdirDialog(undefined)
    } catch (failure) { setError((failure as Error).message); focusMkdirInput() }
  }
  // 资源管理器式改名：在原始行内编辑，Enter/失焦提交，Esc 取消。
  const commitRename = async () => {
    if (skipRenameCommit.current) { skipRenameCommit.current = false; return }
    if (!editing || renamePending.current) return
    const current = editing
    const entry = visibleEntry(entries, expanded, current.path)
    const value = current.value.trim()
    if (!entry || value === entry.name) { setEditing(undefined); return }
    renamePending.current = true
    let failure: string | undefined
    try {
      const name = fileName(value)
      failure = await run('rename', { path: entry.path, to: join(parent(entry.path), name), version: entry.version }, parent(entry.path))
      if (failure !== undefined) focusRenameInput(current.path)
      else setEditing(undefined)
    } catch (failure) { setError((failure as Error).message); focusRenameInput(current.path) }
    finally { renamePending.current = false }
    if (failure?.includes('FILE_RENAME_BLOCKED')) setBlocked(prev => ({ ...prev, [entry.path]: true }))
  }
  const unavailable = capabilities?.supported === false || capabilities?.read === false
  const locked = busy || !props.connected
  // 排序状态变化时重算可见行；目录内子项也走同一比较器。
  const rows = useMemo(() => visibleRows(entries, expanded, 0, [], sort), [entries, expanded, sort])
  /** 右键菜单：目录直接作为目标，文件取其父目录。 */
  const openEntryMenu = (entry: Entry, event: React.MouseEvent): void => {
    const target = entry.type === 'directory' ? entry.path : parent(entry.path)
    const available = props.connected && props.onGoToTerminal !== undefined
    setMenu({
      x: event.clientX,
      y: event.clientY,
      title: entry.name,
      trigger: event.currentTarget as HTMLElement,
      items: [{
        id: 'terminal',
        label: '转到命令行',
        disabled: !available,
        title: available ? `在命令行打开 ${target}` : !props.connected ? '连接未就绪' : '当前配置不允许终端输入',
        run: () => props.onGoToTerminal?.(target),
      }],
    })
  }
  /** 上下方向键在可见行之间移动焦点；焦点落在行上时同步选中。 */
  const moveFileSelection = (event: React.KeyboardEvent<HTMLTableSectionElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const target = event.target as Element
    if (target.closest?.('input,textarea,select')) return
    const visible = [...event.currentTarget.querySelectorAll<HTMLElement>('tr[data-file-row]')]
    if (!visible.length) return
    const current = target.closest?.('tr[data-file-row]') as HTMLElement | null
    const index = current ? visible.indexOf(current) : -1
    const next = index < 0
      ? visible[event.key === 'ArrowDown' ? 0 : visible.length - 1]
      : visible[index + (event.key === 'ArrowDown' ? 1 : -1)]
    event.preventDefault()
    if (!next) return
    next.focus()
    next.scrollIntoView({ block: 'nearest' })
  }
  return h('section', { 'aria-label': '远程文件', style: { display: props.active ? 'flex' : 'none', flexDirection: 'column', height: '100%', minHeight: 0, color: colors.text, background: colors.bg } },
    unavailable ? h('div', { style: { padding: 24, color: colors.muted } }, '文件能力暂未接入。可继续使用终端。') : h(React.Fragment, {},
      h('form', { onSubmit: (event: React.FormEvent) => { event.preventDefault(); void load(input) }, style: { display: 'flex', alignItems: 'center', gap: 6, padding: 10 } },
        h(ToolbarButton, { ariaLabel: '上级目录', icon: ICON_UP, disabled: busy, onClick: () => void load(parent(path)) }),
        h(PathInput, {
          value: input, disabled: busy, connected: props.connected,
          listDirectory: async path => (await api('list', { path })).entries as Entry[],
          onChange: setInput,
          onSubmit: next => { void load(next) },
        }),
        h(ToolbarButton, { type: 'submit', label: '前往', icon: ICON_FORWARD, disabled: locked }),
        h(ToolbarButton, { ariaLabel: '刷新', icon: ICON_REFRESH, disabled: busy, onClick: () => void load() })),
      h('div', { style: toolbarRowStyle },
        h('div', { style: toolbarTextGroupStyle },
          h(ToolbarButton, { key: 'upload', label: '上传文件', disabled: locked || capabilities?.write === false, onClick: () => fileInput.current?.click() }),
          h(ToolbarButton, { key: 'upload-directory', label: '上传目录', disabled: locked || capabilities?.write === false, onClick: () => void pickDirectory() }),
          h(ToolbarButton, { key: 'mkdir', label: '新建目录', primary: true, disabled: locked || capabilities?.mkdir === false, onClick: createDirectory })),
        h('div', { style: toolbarIconGroupStyle },
          h(ToolbarButton, { key: 'download', ariaLabel: '下载', icon: ICON_DOWNLOAD, disabled: locked || !selected, onClick: () => selected && void download(selected) }),
          h(ToolbarButton, { key: 'rename', ariaLabel: '重命名', title: selected && !canModify(selected) ? '当前目录不可写，无法重命名' : '重命名', icon: ICON_RENAME, disabled: locked || !selected || !canModify(selected) || capabilities?.rename === false, onClick: renameSelected }),
          h(ToolbarButton, { key: 'remove', ariaLabel: '删除', title: selected && !canModify(selected) ? '当前目录不可写，无法删除' : '删除', icon: ICON_DELETE, danger: true, disabled: locked || !selected || !canModify(selected) || capabilities?.remove === false, onClick: () => selected && void remove(selected) }))),
      mkdirDialog !== undefined ? h('form', { onSubmit: (event: React.FormEvent) => { event.preventDefault(); commitMkdir() }, style: { display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px 10px' } },
        h('span', { style: { color: colors.muted, fontSize: 11, flexShrink: 0 } }, '目录名称'),
        h('input', { ref: mkdirInputRef, autoFocus: true, 'aria-label': '目录名称', value: mkdirDialog, disabled: busy, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setMkdirDialog(event.target.value), onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Escape') setMkdirDialog(undefined) }, style: { ...inputStyle, flex: 1 } }),
        h('button', { type: 'submit', style: button, disabled: busy || !mkdirDialog.trim() }, '确定'),
        h('button', { type: 'button', style: button, onClick: () => setMkdirDialog(undefined) }, '取消')) : null,
      h('input', { ref: fileInput, type: 'file', multiple: true, hidden: true, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { selectUpload(Array.from(event.target.files ?? [], file => ({ path: file.name, type: 'file' as const, size: file.size, file }))); event.target.value = '' } }),
      h('input', { ref: folderInput, type: 'file', multiple: true, hidden: true, ...{ webkitdirectory: '' }, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { const selected = Array.from(event.target.files ?? []), manifest: BrowserFile[] = [], directories = new Set<string>(); for (const file of selected) { const name = file.webkitRelativePath || file.name, parts = name.split('/'); for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join('/')); manifest.push({ path: name, type: 'file', size: file.size, file }) }; selectUpload([...Array.from(directories, path => ({ path, type: 'directory' as const, size: 0 })), ...manifest]); event.target.value = ''; setError('当前浏览器的目录选择无法读取空目录；需要保留空目录时请使用支持目录选择器的浏览器') } }),
      error ? h(Feedback, { message: error, summary: fileErrorSummary(error), style: { marginTop: 0, padding: '8px 10px 0' } }) : null,
      h('div', { style: { flex: 1, minHeight: 120, overflow: 'auto' } },
        h(FileTreeStyle),
        h('table', { 'data-file-list': true, style: { width: '100%', borderCollapse: 'separate', borderSpacing: '0 1px', fontSize: 12 } },
          h('thead', {}, h('tr', {}, ...LIST_COLUMNS.map(column => {
            const active = column.sort !== undefined && sort.column === column.sort
            return h('th', {
              key: column.label,
              'aria-sort': column.sort ? (active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none') : undefined,
              style: { textAlign: 'left', padding: 0, color: colors.muted, fontWeight: 500, borderBottom: '1px solid ' + colors.border },
            }, h(FileColumnHeader, {
              label: column.label,
              column: column.sort,
              sort,
              onSort: value => setSort(current => nextSort(current, value)),
            }))
          }))),
          h('tbody', { onKeyDown: moveFileSelection }, ...rows.map(({ entry, depth }) => h(FileEntryRow, {
            key: entry.path,
            entry,
            depth,
            selected: selected?.path === entry.path,
            expanded: expanded[entry.path] !== undefined,
            editingValue: editing?.path === entry.path ? editing.value : undefined,
            busy,
            sizeText: displaySize(entry),
            timeText: entry.mtimeMs ? new Date(entry.mtimeMs).toLocaleString() : '—',
            permissionText: modeText(entry) + (entry.denied ? ' · 无权限' : entry.readonly || blocked[entry.path] ? ' · 只读' : ''),
            denied: !canAccess(entry),
            renameInputRef,
            onSelect: () => setSelected(entry),
            onOpen: () => void open(entry),
            onToggle: () => void toggleExpanded(entry),
            onRenameChange: value => setEditing({ path: entry.path, value }),
            onRenameCommit: commitRename,
            onRenameKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
              event.stopPropagation()
              if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
              else if (event.key === 'Escape') { event.preventDefault(); skipRenameCommit.current = true; setEditing(undefined) }
            },
            onContextMenu: event => openEntryMenu(entry, event),
          }))))
      ),
      editor ? h('div', { style: { borderTop: `1px solid ${colors.border}`, padding: 10 } }, h('div', { style: { display: 'flex', gap: 8, marginBottom: 6 } }, h('span', { style: { flex: 1, overflowWrap: 'anywhere' } }, `${editor.entry.name}${dirty ? ' · 未保存' : ''}`), h('button', { type: 'button', style: button, disabled: !dirty || busy || capabilities?.write === false || capabilities?.safeReplace === false, onClick: async () => { setBusy(true); const epoch = ++editorEpoch.current; try { const reply = await api('saveText', { path: editor.entry.path, text: editorSaveText(editor.text, editor.original), version: editor.version, generation: editor.generation, targetRevision: editor.targetRevision }); if (reply.task) updateTask(reply.task as Task); requireSuccessfulSave(reply.task as Task); const refreshed = await api('readText', { path: editor.entry.path }); if (refreshed.generation !== editor.generation || refreshed.targetRevision !== editor.targetRevision) throw new Error('连接目标已变化，编辑内容已保留，请重新打开文件'); if (epoch !== editorEpoch.current) return; setEditor({ ...editor, text: refreshed.text as string, original: refreshed.text as string, version: refreshed.version as string }); await load() } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) } } }, '保存'), h('button', { type: 'button', style: button, disabled: busy, onClick: () => { if (!dirty || window.confirm('丢弃未保存内容？')) { editorEpoch.current++; setEditor(undefined) } } }, '关闭')), h('textarea', { 'aria-label': '文件内容', value: editor.text, disabled: busy, spellCheck: false, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setEditor({ ...editor, text: event.target.value }), style: { ...inputStyle, height: 180, resize: 'vertical', fontFamily: 'monospace', whiteSpace: 'pre' } })) : null,
    ),
    menu ? h(TreeContextMenu, { state: menu, onClose: () => setMenu(undefined) }) : null,
    tasks.length ? h('div', { 'aria-label': '文件任务', style: { maxHeight: 180, overflow: 'auto', borderTop: `1px solid ${colors.border}`, padding: 10 } }, ...tasks.map(task => h('div', { key: task.id, style: { marginBottom: 8 } }, h('span', { title: task.items.find(item => item.error)?.error }, `${taskLabel(task)} · ${fileSize(task.bytes)} / ${fileSize(task.total)}${task.items.find(item => item.error) ? ` · ${fileErrorSummary(task.items.find(item => item.error)!.error!)}` : ''}`), h('progress', { value: task.bytes, max: Math.max(task.total, 1), style: { width: '100%' } }), h('button', { type: 'button', style: button, onClick: () => setDetails(details === task.id ? undefined : task.id) }, '逐项结果'), task.phase === 'settled' ? h('button', { type: 'button', style: button, onClick: () => dismissTask(task.id) }, '关闭') : h('button', { type: 'button', style: button, onClick: () => { controllers.current.get(task.id)?.abort(); void api('cancel', { taskId: task.id }).then(reply => updateTask(reply.task as Task)).catch(failure => setError(failure.message)) } }, '取消'), task.phase === 'settled' && task.outcome === 'failed' && (files.current.has(task.id) || downloads.current.has(task.id)) ? h('button', { type: 'button', style: button, onClick: () => { if (files.current.has(task.id)) void upload(files.current.get(task.id)!, 'skip', task.id); else void download(downloads.current.get(task.id)!, task.id) } }, '重试失败项') : null, details === task.id ? h(React.Fragment, {}, h('ul', { style: { paddingLeft: 18 } }, ...task.items.map(item => h('li', { key: item.path, title: item.error, style: { overflowWrap: 'anywhere' } }, `${item.path} · ${fileState(item.status)}${item.error ? ` · ${fileErrorSummary(item.error)}` : ''}`))), (task.totalItems ?? task.items.length) > task.items.length && task.itemsTruncated !== true ? h('button', { type: 'button', style: button, onClick: () => void api('task', { taskId: task.id, offset: task.items.length, limit: 200 }).then(reply => updateTask(reply.task as Task, true)).catch(failure => setError(failure.message)) }, '加载更多') : null) : null))) : null)
}











