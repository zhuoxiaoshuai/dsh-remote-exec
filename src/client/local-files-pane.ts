import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { ClientReply } from './client-requests.ts'
import type { LocalFileEntry, LocalListing, LocalRoots } from '../files/local-contracts.ts'
import { DEFAULT_FILE_SORT, type FileSort, type FileSortColumn } from './file-sort.ts'
import {
  EMPTY_LOCAL_SELECTION, DRAG_MIME, compactCrumbs, goLocalBack, goLocalForward, isComputerPath, localBreadcrumbs,
  localFilesRequester, localSendBlockReason, moveLocalFocus, navigateLocalHistory, nextLocalSort,
  pruneLocalSelection, selectLocalAll, selectLocalRow, selectedLocalEntries, sortLocalEntries,
  type LocalFilesApi, type LocalHistoryState, type LocalSelection,
} from './local-files.ts'
import { FileGlyph } from './files-icons.ts'
import { FileContextMenu, type FileMenuState, type FileMenuItem } from './file-context-menu.ts'
import { FileKindIcon } from './icons/index.ts'
import { fileKind } from './file-kind.ts'
import { formatFileSize, formatFileTime } from './file-format.ts'
import { fileErrorSummary } from './file-errors.ts'

const h = React.createElement

export interface FileDragPayload {
  source: 'local' | 'remote'
  paths: string[]
}

export interface LocalFilesPaneHandle {
  /** 重新读取当前目录并保留仍存在的选择、焦点与滚动位置。 */
  reload(): void
  getListing(): LocalListing | null
  /** 在本地窗格顶部显示错误条与「重试」；用于目标目录失效、发送前预检失败等。 */
  showError(message: string): void
}

export interface LocalFilesPaneProps {
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
  /** DSH 宿主控制通道是否可用；只用于断线恢复后自动重试失败或尚未加载的目录，初始化请求由网关排队。 */
  connected?: boolean
  /** 右侧当前目录不可接收上传时的原因（连接断开 / 只读 / 加载中）。 */
  uploadBlockedReason?: string
  /** 当前从任一侧拖起的条目，用于本地窗格判断是否接受远程拖入。 */
  dragging?: FileDragPayload
  onDragStart(payload: FileDragPayload): void
  onDragEnd(): void
  onSend(paths: string[]): void
  onDropRemote(paths: string[], targetDir: string): void
}

interface PaneError {
  message: string
  retry?: () => void
  source: 'load' | 'action'
}

const LOCAL_COLUMNS: Array<{ key: string; label: string; sort?: FileSortColumn; className: string }> = [
  { key: 'name', label: '名称', sort: 'name', className: 're-col-name' },
  { key: 'size', label: '大小', sort: 'size', className: 're-col-size' },
  { key: 'type', label: '类型', className: 're-col-type re-local-type' },
  { key: 'time', label: '修改时间', sort: 'time', className: 're-col-time re-local-time' },
]

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)
const errorSummary = (message: string): string => fileErrorSummary(message)

function sortAria(sort: FileSort, column?: FileSortColumn): 'ascending' | 'descending' | 'none' | undefined {
  if (!column) return undefined
  if (sort.column !== column) return 'none'
  return sort.direction === 'asc' ? 'ascending' : 'descending'
}

function localIcon(entry: LocalFileEntry, icons: Record<string, string>): React.ReactElement {
  if (entry.type === 'drive') return h(FileGlyph, { name: 'drive', size: 15 })
  if (entry.type === 'directory') return h(FileKindIcon, { kind: 'directory', size: 15 })
  if (entry.type === 'symlink') return h(FileKindIcon, { kind: 'symlink', size: 15 })
  if (entry.type === 'other') return h(FileKindIcon, { kind: 'other', size: 15 })
  const data = entry.ext ? icons[entry.ext] : undefined
  if (data) return h('img', { className: 're-file-sys-icon', src: data, alt: '', draggable: false })
  return h(FileKindIcon, { kind: fileKind({ name: entry.name, type: 'file', path: entry.path }), size: 15 })
}

/** 左侧本地资源管理器式窗格：宿主侧目录列表、会话级历史、面包屑地址栏与右键发送。 */
export const LocalFilesPane = forwardRef<LocalFilesPaneHandle, LocalFilesPaneProps>(function LocalFilesPane(p, ref) {
  const paneRef = useRef<HTMLElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef(false)
  const connectedRef = useRef(p.connected !== false)
  const epochRef = useRef(0)
  const requestRef = useRef(p.request)
  requestRef.current = p.request
  const apiRef = useRef<LocalFilesApi>()
  if (!apiRef.current) apiRef.current = localFilesRequester((type, values) => requestRef.current(type, values))
  const api = apiRef.current

  const [history, setHistory] = useState<LocalHistoryState>({ back: [], forward: [], current: '' })
  const historyRef = useRef(history)
  const [listing, setListing] = useState<LocalListing>()
  const listingRef = useRef<LocalListing>()
  const [sort, setSort] = useState<FileSort>(DEFAULT_FILE_SORT)
  const sortRef = useRef(sort)
  const [selection, setSelection] = useState<LocalSelection>(EMPTY_LOCAL_SELECTION)
  const selectionRef = useRef(selection)
  const [loading, setLoading] = useState(false)
  const loadingRef = useRef(false)
  const [error, setError] = useState<PaneError>()
  const errorRef = useRef<PaneError>()
  const [editingPath, setEditingPath] = useState(false)
  const editingRef = useRef(editingPath)
  const [inputValue, setInputValue] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [icons, setIcons] = useState<Record<string, string>>({})
  const iconsRef = useRef<Record<string, string>>({})
  const requestedExts = useRef(new Set<string>())
  const [menu, setMenu] = useState<FileMenuState>()
  const [dropTarget, setDropTarget] = useState<string>()
  const dropTargetRef = useRef<string>()
  const rootsRef = useRef<LocalRoots>()
  const [shellSupported, setShellSupported] = useState(false)
  const [picking, setPicking] = useState(false)
  const pickingRef = useRef(false)
  const upClickAtRef = useRef(0)

  const ordered = useMemo(() => listing ? sortLocalEntries(listing.entries, sort) : [], [listing, sort])
  const orderedRef = useRef(ordered)
  orderedRef.current = ordered

  const commitHistory = (next: LocalHistoryState): void => {
    historyRef.current = next
    setHistory(next)
  }
  const commitSelection = (next: LocalSelection): void => {
    selectionRef.current = next
    setSelection(next)
  }
  const commitSort = (next: FileSort): void => {
    sortRef.current = next
    setSort(next)
  }
  const commitError = (next: PaneError | undefined): void => {
    errorRef.current = next
    setError(next)
  }
  const commitListing = (next: LocalListing | undefined): void => {
    listingRef.current = next
    setListing(next)
  }
  const commitDropTarget = (path: string | undefined): void => {
    dropTargetRef.current = path
    setDropTarget(path)
  }
  const beginEdit = (): void => {
    if (!historyRef.current.current) return
    setInputValue(historyRef.current.current)
    setInvalid(false)
    editingRef.current = true
    setEditingPath(true)
  }
  const endEdit = (restoreOnError: boolean): void => {
    if (!editingRef.current) return
    editingRef.current = false
    setEditingPath(false)
    setInvalid(false)
    if (!restoreOnError) return
    const failure = errorRef.current
    if (failure?.source !== 'load' || listingRef.current) return
    // 地址栏输入失败后按 Esc：还原到进入编辑前的目录与面包屑，不把失败路径留在历史里。
    const current = historyRef.current
    const previous = current.back.at(-1)
    if (!previous) return
    const restored: LocalHistoryState = { back: current.back.slice(0, -1), forward: current.forward, current: previous }
    commitHistory(restored)
    commitError(undefined)
    void loadListing(previous, { selection: 'prune', scroll: 'keep' })
  }

  const requestIcons = (entries: readonly LocalFileEntry[]): void => {
    const pending = [...new Set(entries.filter(entry => entry.type === 'file' && entry.ext).map(entry => entry.ext!))]
      .filter(ext => /^[a-z0-9]{1,16}$/.test(ext) && !requestedExts.current.has(ext) && !iconsRef.current[ext])
    if (!pending.length) return
    const batch = pending.slice(0, 32)
    for (const ext of batch) requestedExts.current.add(ext)
    void api('icons', { extensions: batch }).then(result => {
      if (!mountedRef.current) return
      const raw = result && typeof result === 'object' ? result as Record<string, unknown> : {}
      let changed = false
      for (const ext of batch) {
        const value = raw[ext]
        if (typeof value !== 'string' || !value) continue
        const src = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value)
          ? value
          : /^[A-Za-z0-9+/=]+$/.test(value) ? `data:image/png;base64,${value}` : ''
        if (!src) continue
        iconsRef.current = { ...iconsRef.current, [ext]: src }
        changed = true
      }
      if (changed) setIcons(iconsRef.current)
    }).catch(() => {
      for (const ext of batch) requestedExts.current.delete(ext)
    })
  }

  interface LoadOptions {
    selection: 'clear' | 'prune'
    scroll: 'top' | 'keep'
    fromEdit?: boolean
  }

  async function loadListing(target: string, options: LoadOptions): Promise<void> {
    const epoch = ++epochRef.current
    loadingRef.current = true
    setLoading(true)
    commitError(undefined)
    try {
      const raw = await api('list', { path: target })
      if (!mountedRef.current || epoch !== epochRef.current) return
      const nextListing = raw as LocalListing
      commitListing(nextListing)
      const normalized = nextListing.path
      const current = historyRef.current
      if (normalized && normalized !== current.current) commitHistory({ ...current, current: normalized })
      commitSelection(options.selection === 'prune' ? pruneLocalSelection(selectionRef.current, nextListing.entries) : EMPTY_LOCAL_SELECTION)
      editingRef.current = false
      setEditingPath(false)
      setInvalid(false)
      if (options.scroll === 'top' && scrollRef.current) scrollRef.current.scrollTop = 0
      requestIcons(nextListing.entries)
    } catch (failure) {
      if (!mountedRef.current || epoch !== epochRef.current) return
      const message = errorMessage(failure)
      commitListing(undefined)
      commitSelection(EMPTY_LOCAL_SELECTION)
      if (!options.fromEdit) {
        editingRef.current = false
        setEditingPath(false)
        setInvalid(false)
      } else {
        setInvalid(true)
      }
      commitError({
        message,
        source: 'load',
        retry: () => {
          if (!historyRef.current.current) { void initialize(); return }
          void loadListing(historyRef.current.current, { selection: 'prune', scroll: 'keep', fromEdit: editingRef.current })
        },
      })
    } finally {
      if (mountedRef.current && epoch === epochRef.current) {
        loadingRef.current = false
        setLoading(false)
      }
    }
  }

  async function initialize(): Promise<void> {
    if (!mountedRef.current) return
    const epoch = ++epochRef.current
    loadingRef.current = true
    setLoading(true)
    commitError(undefined)
    try {
      const roots = await api('roots') as LocalRoots
      if (!mountedRef.current || epoch !== epochRef.current) return
      rootsRef.current = roots
      setShellSupported(roots.shellSupported === true)
      const start = roots.home || roots.computerPath
      const nextHistory: LocalHistoryState = { back: [], forward: [], current: start }
      commitHistory(nextHistory)
      await loadListing(start, { selection: 'clear', scroll: 'top' })
    } catch (failure) {
      if (!mountedRef.current || epoch !== epochRef.current) return
      loadingRef.current = false
      setLoading(false)
      commitError({
        message: errorMessage(failure),
        source: 'load',
        retry: () => { void initialize() },
      })
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void initialize()
    return () => {
      mountedRef.current = false
      pickingRef.current = false
      epochRef.current++
    }
    // 仅在挂载时读取宿主默认目录；request 通过 ref 取最新值，控制通道尚未就绪时由请求网关排队。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!editingPath) return
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [editingPath])

  useEffect(() => {
    if (!p.dragging || p.dragging.source !== 'remote') commitDropTarget(undefined)
  }, [p.dragging])

  const reloadCurrent = (): void => {
    const current = historyRef.current.current
    if (!current) { void initialize(); return }
    void loadListing(current, { selection: 'prune', scroll: 'keep' })
  }

  useEffect(() => {
    const connected = p.connected !== false
    const wasConnected = connectedRef.current
    connectedRef.current = connected
    if (!connected || wasConnected || !mountedRef.current || loadingRef.current) return
    if (!listingRef.current) { void initialize(); return }
    if (errorRef.current) reloadCurrent()
  }, [p.connected])

  const navigateTarget = (raw: string, mode: 'push' | 'back' | 'forward', fromEdit = false): void => {
    const target = raw
    if (mode === 'push' && !target.trim()) return
    const current = historyRef.current
    let next: LocalHistoryState | null
    if (mode === 'back') next = goLocalBack(current)
    else if (mode === 'forward') next = goLocalForward(current)
    else next = navigateLocalHistory(current, target)
    if (!next) {
      if (fromEdit) endEdit(false)
      return
    }
    const same = next.current === current.current && listingRef.current?.path === next.current
    commitHistory(next)
    if (!fromEdit) {
      editingRef.current = false
      setEditingPath(false)
      setInvalid(false)
    } else {
      // 地址栏 Enter 跳转：在结果返回前保持输入框与输入内容；失败时保留并标红。
      setInvalid(false)
    }
    void loadListing(next.current, { selection: same ? 'prune' : 'clear', scroll: same ? 'keep' : 'top', fromEdit })
  }

  const navigatePickedDirectory = (target: string): void => {
    const next = navigateLocalHistory(historyRef.current, target)
    commitHistory(next)
    editingRef.current = false
    setEditingPath(false)
    setInvalid(false)
    // 选中目录后即使与当前目录相同，也按设计清空选择并回到顶部。
    void loadListing(next.current, { selection: 'clear', scroll: 'top' })
  }

  const pickDirectory = (): void => {
    if (pickingRef.current) return
    if (!rootsRef.current?.shellSupported) {
      showActionError('当前宿主不支持系统目录选择窗口')
      return
    }
    const current = historyRef.current.current
    const initialPath = current && !isComputerPath(current) ? current : undefined
    pickingRef.current = true
    setPicking(true)
    // 不清除目录读取错误：取消选择时原错误条与重试仍需保留；仅收起上一次选择操作错误。
    if (errorRef.current?.source === 'action') commitError(undefined)
    void api('pickDirectory', initialPath ? { path: initialPath } : {}).then(result => {
      if (!mountedRef.current) return
      const picked = result && typeof result === 'object' ? (result as { path?: unknown }).path : undefined
      if (typeof picked !== 'string' || !picked) return
      navigatePickedDirectory(picked)
    }).catch(failure => {
      if (!mountedRef.current) return
      showActionError(errorMessage(failure), () => { pickDirectory() })
    }).finally(() => {
      pickingRef.current = false
      if (mountedRef.current) setPicking(false)
    })
  }

  const goUp = (guardDoubleClick: boolean): void => {
    const parent = listingRef.current?.parent
    if (!parent) return
    if (guardDoubleClick) {
      const now = Date.now()
      if (now - upClickAtRef.current < 450) return
      upClickAtRef.current = now
    }
    navigateTarget(parent, 'push')
  }

  const showActionError = (message: string, retry?: () => void): void => {
    commitError({ message, source: 'action', retry })
  }

  const showError = (message: string): void => {
    commitError({
      message,
      source: 'action',
      retry: () => {
        commitError(undefined)
        reloadCurrent()
      },
    })
  }

  useImperativeHandle(ref, () => ({
    reload: () => { reloadCurrent() },
    getListing: () => listingRef.current ?? null,
    showError: (message: string) => { showError(message) },
  }))

  const selectAll = (): void => {
    const paths = orderedRef.current.map(entry => entry.path)
    if (!paths.length) return
    commitSelection(selectLocalAll(paths))
  }

  const requestSend = (items: readonly LocalFileEntry[], explicitPaths?: string[]): void => {
    const paths = explicitPaths ?? items.map(entry => entry.path)
    if (!paths.length) return
    const reason = localSendBlockReason(items)
    if (reason) {
      showActionError(reason)
      return
    }
    p.onSend(paths)
  }

  const scrollRowIntoView = (path?: string): void => {
    if (!path) return
    const index = orderedRef.current.findIndex(entry => entry.path === path)
    const row = index >= 0 ? scrollRef.current?.querySelector<HTMLElement>(`[data-row-index="${index}"]`) : null
    row?.scrollIntoView({ block: 'nearest' })
  }

  const focusList = (): void => {
    scrollRef.current?.focus({ preventScroll: true })
  }

  const handleRowClick = (entry: LocalFileEntry, event: React.MouseEvent): void => {
    event.stopPropagation()
    const current = selectionRef.current
    const paths = orderedRef.current.map(item => item.path)
    let next: LocalSelection
    if (event.shiftKey) next = selectLocalRow(current, entry.path, paths, 'range', event.ctrlKey || event.metaKey)
    else if (event.ctrlKey || event.metaKey) next = selectLocalRow(current, entry.path, paths, 'toggle')
    else if (current.selected.has(entry.path)) {
      // 已多选的条目上再次点击先保留多选，双击时才能发送整个选择集；空白或其它行会正常收敛选择。
      next = current.selected.size > 1 ? { ...current, focus: entry.path } : selectLocalRow(current, entry.path, paths, 'replace')
    } else next = selectLocalRow(current, entry.path, paths, 'replace')
    commitSelection(next)
    focusList()
  }

  const openOrSend = (entry: LocalFileEntry, fromDoubleClick: boolean): void => {
    if (entry.type === 'directory' || entry.type === 'drive') {
      navigateTarget(entry.path, 'push')
      return
    }
    if (entry.type !== 'file') return
    const current = selectionRef.current
    const multiple = current.selected.has(entry.path) && current.selected.size > 1
    const targets = multiple ? selectedLocalEntries(orderedRef.current, current) : [entry]
    if (fromDoubleClick && !multiple && !current.selected.has(entry.path)) commitSelection(selectLocalRow(current, entry.path, orderedRef.current.map(item => item.path), 'replace'))
    requestSend(targets)
  }

  const handleRowDoubleClick = (entry: LocalFileEntry, event: React.MouseEvent): void => {
    event.stopPropagation()
    event.preventDefault()
    openOrSend(entry, true)
  }

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!listingRef.current) return
    if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      selectAll()
      return
    }
    const paths = orderedRef.current.map(entry => entry.path)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!paths.length) return
      event.preventDefault()
      const next = moveLocalFocus(selectionRef.current, paths, event.key === 'ArrowDown' ? 1 : -1, event.shiftKey, event.ctrlKey || event.metaKey)
      commitSelection(next)
      scrollRowIntoView(next.focus)
      return
    }
    if (event.key === 'Enter') {
      const focus = selectionRef.current.focus
      const entry = orderedRef.current.find(item => item.path === focus)
      if (!entry) return
      event.preventDefault()
      openOrSend(entry, false)
      return
    }
    if (event.key === 'Escape' && selectionRef.current.selected.size) {
      event.preventDefault()
      commitSelection(EMPTY_LOCAL_SELECTION)
    }
  }

  const shellAction = (action: 'open' | 'reveal' | 'properties', path: string): void => {
    if (!rootsRef.current?.shellSupported) {
      showActionError('当前宿主不支持系统 Shell 操作')
      return
    }
    void api(action, { path }).catch(failure => showActionError(errorMessage(failure)))
  }

  const openItem = (entry: LocalFileEntry): void => {
    if (entry.type === 'directory' || entry.type === 'drive') navigateTarget(entry.path, 'push')
    else if (entry.type === 'file') shellAction('open', entry.path)
  }

  const copyPaths = (paths: readonly string[]): void => {
    const text = paths.join('\n')
    if (!navigator.clipboard?.writeText) {
      showActionError('剪贴板不可用，无法复制路径')
      return
    }
    void navigator.clipboard.writeText(text).catch(failure => showActionError(`复制路径失败：${errorMessage(failure)}`))
  }

  const menuBounds = (): { left: number; top: number; width: number; height: number } => {
    const rect = paneRef.current?.getBoundingClientRect()
    return rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : { left: 0, top: 0, width: 0, height: 0 }
  }

  const openBlankMenu = (x: number, y: number, trigger?: HTMLElement | null): void => {
    commitSelection(EMPTY_LOCAL_SELECTION)
    const hasEntries = orderedRef.current.length > 0
    const items: FileMenuItem[] = [
      { id: 'select-all', label: '全选', disabled: !hasEntries, title: hasEntries ? undefined : '当前目录没有条目', run: selectAll },
      { id: 'refresh', label: '刷新', disabled: loading, run: () => { reloadCurrent() } },
    ]
    setMenu({ x, y, bounds: menuBounds(), label: '本地', items, trigger })
  }

  const openRowMenu = (entry: LocalFileEntry, event: React.MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    const trigger = event.currentTarget as HTMLElement
    const current = selectionRef.current
    let items: LocalFileEntry[]
    if (current.selected.has(entry.path)) items = selectedLocalEntries(orderedRef.current, current)
    else {
      const next = selectLocalRow(current, entry.path, orderedRef.current.map(item => item.path), 'replace')
      commitSelection(next)
      items = [entry]
    }
    const single = items.length === 1 ? items[0] : undefined
    const sendPaths = items.map(item => item.path)
    const sendReason = localSendBlockReason(items) ?? p.uploadBlockedReason
    const shellSupported = rootsRef.current?.shellSupported === true
    const isShellOnlyFile = single?.type === 'file'
    const openDisabled = !single
      ? '多选时不能打开'
      : single.type === 'symlink' || single.type === 'other'
        ? '不支持打开该条目'
        : isShellOnlyFile && !shellSupported
          ? '当前宿主不支持系统 Shell 操作'
          : undefined
    const menuItems: FileMenuItem[] = []
    menuItems.push({
      id: 'send', label: `发送到右侧（${items.length} 项）`, icon: h(FileGlyph, { name: 'arrowRight', size: 12 }),
      tone: 'primary', disabled: !!sendReason, title: sendReason,
      run: () => requestSend(items, sendPaths),
    })
    if (single) {
      if (single.type === 'file') {
        // 文件「打开」依赖系统 Shell；非 Windows / Shell 不可用时直接隐藏。
        if (shellSupported) {
          menuItems.push({
            id: 'open', label: '打开', icon: h(FileGlyph, { name: 'openExternal', size: 12 }),
            separatorBefore: true, disabled: false, run: () => openItem(single),
          })
        }
      } else {
        menuItems.push({
          id: 'open', label: '打开', icon: h(FileGlyph, { name: 'folderGo', size: 12 }),
          separatorBefore: true, disabled: !!openDisabled, title: openDisabled, run: () => openItem(single),
        })
      }
    } else {
      menuItems.push({
        id: 'open', label: '打开', icon: h(FileGlyph, { name: 'folderGo', size: 12 }),
        separatorBefore: true, disabled: true, title: '多选时不能打开', run: () => {},
      })
    }
    if (shellSupported) {
      menuItems.push({
        id: 'reveal', label: '在资源管理器中打开', icon: h(FileGlyph, { name: 'openExternal', size: 12 }),
        run: () => shellAction('reveal', items[0]!.path),
      })
    }
    menuItems.push({
      id: 'copy-path', label: '复制路径', icon: h(FileGlyph, { name: 'copy', size: 12 }),
      run: () => copyPaths(sendPaths),
    })
    if (shellSupported) {
      menuItems.push({
        id: 'properties', label: '属性', icon: h(FileGlyph, { name: 'info', size: 12 }),
        run: () => shellAction('properties', items[0]!.path),
      })
    }
    const hasEntries = orderedRef.current.length > 0
    menuItems.push({
      id: 'select-all', label: '全选', separatorBefore: true,
      disabled: !hasEntries, title: hasEntries ? undefined : '当前目录没有条目', run: selectAll,
    })
    menuItems.push({ id: 'refresh', label: '刷新', disabled: loading, run: () => { reloadCurrent() } })
    setMenu({ x: event.clientX, y: event.clientY, bounds: menuBounds(), label: '本地', items: menuItems, trigger })
  }

  const handleDragStart = (entry: LocalFileEntry, event: React.DragEvent): void => {
    if (entry.type !== 'file' && entry.type !== 'directory') { event.preventDefault(); return }
    const current = selectionRef.current
    let items: LocalFileEntry[]
    if (current.selected.has(entry.path)) items = selectedLocalEntries(orderedRef.current, current)
    else {
      const next = selectLocalRow(current, entry.path, orderedRef.current.map(item => item.path), 'replace')
      commitSelection(next)
      items = [entry]
    }
    const reason = localSendBlockReason(items)
    if (reason) {
      event.preventDefault()
      showActionError(reason)
      return
    }
    const paths = items.map(item => item.path)
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify({ source: 'local', paths }))
    event.dataTransfer.setData('text/plain', paths.join('\n'))
    p.onDragStart({ source: 'local', paths })
  }

  const remoteDrag = p.dragging?.source === 'remote' ? p.dragging : undefined

  const acceptDrop = (targetDir: string, event: React.DragEvent): boolean => {
    if (!remoteDrag) return false
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    commitDropTarget(undefined)
    p.onDropRemote([...remoteDrag.paths], targetDir)
    return true
  }

  const rowDragOver = (entry: LocalFileEntry, event: React.DragEvent): void => {
    if (!remoteDrag) return
    event.stopPropagation()
    if (entry.type !== 'directory') return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (dropTargetRef.current !== entry.path) commitDropTarget(entry.path)
  }

  const rowDrop = (entry: LocalFileEntry, event: React.DragEvent): void => {
    if (!remoteDrag) return
    event.stopPropagation()
    if (entry.type !== 'directory') return
    acceptDrop(entry.path, event)
  }

  const listDragOver = (event: React.DragEvent): void => {
    if (!remoteDrag) return
    const target = event.target as HTMLElement
    if (target.closest('.re-file-row')) return
    if (!listingRef.current) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (dropTargetRef.current !== listingRef.current.path) commitDropTarget(listingRef.current.path)
  }

  const listDrop = (event: React.DragEvent): void => {
    if (!remoteDrag) return
    const target = event.target as HTMLElement
    if (target.closest('.re-file-row')) return
    const current = listingRef.current
    if (!current) return
    acceptDrop(current.path, event)
  }

  const handleDragLeave = (event: React.DragEvent): void => {
    if (!remoteDrag) return
    const next = event.relatedTarget as Node | null
    if (!next || !paneRef.current?.contains(next)) commitDropTarget(undefined)
  }

  const crumbs = history.current ? localBreadcrumbs(history.current) : []
  const compact = crumbs.length ? compactCrumbs(crumbs) : undefined
  const upDisabled = loading || !listing?.parent
  const addressInvalid = !!error && (!listing || error.source === 'load')
  const blankDrop = !!remoteDrag && !!listing && dropTarget === listing.path
  const focusIndex = selection.focus ? ordered.findIndex(entry => entry.path === selection.focus) : -1

  const renderHeader = (): React.ReactElement => h('div', { className: 're-table-head', role: 'row' },
    ...LOCAL_COLUMNS.map(column => {
      const active = column.sort ? sort.column === column.sort : false
      return h('div', {
        key: column.key, className: `re-th ${column.className}`, role: 'columnheader',
        'aria-sort': sortAria(sort, column.sort),
      }, column.sort
        ? h('button', {
            type: 'button', className: 're-th-btn', 'data-active': active ? 'true' : undefined,
            title: `按${column.label}排序`, 'aria-label': `按${column.label}排序`,
            onClick: () => commitSort(nextLocalSort(sortRef.current, column.sort!)),
          }, column.label, h('span', { className: 're-sort-arrow', 'aria-hidden': true }, active ? (sort.direction === 'desc' ? '↓' : '↑') : ''))
        : h('span', { className: 're-th-label' }, column.label))
    })
  )

  const renderUpRow = (): React.ReactElement => h('div', {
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
      goUp(true)
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === 'Enter' && !upDisabled) { event.preventDefault(); event.stopPropagation(); goUp(false) }
    },
    onContextMenu: (event: React.MouseEvent) => openBlankMenu(event.clientX, event.clientY, event.currentTarget as HTMLElement),
  },
    h('span', { className: 're-cell re-col-name' }, h('span', { className: 're-file-icon' }, h(FileGlyph, { name: 'folderGo', size: 15 })), h('span', { className: 're-file-name' }, '../')),
    h('span', { className: 're-cell re-col-size' }, ''),
    h('span', { className: 're-cell re-col-type re-local-type' }, ''),
    h('span', { className: 're-cell re-col-time re-local-time' }, ''),
  )

  const renderEntryRow = (entry: LocalFileEntry, index: number): React.ReactElement => {
    const selected = selection.selected.has(entry.path)
    const focused = selection.focus === entry.path
    const isDir = entry.type === 'directory'
    const drop = remoteDrag && dropTarget === entry.path
    return h('div', {
      key: entry.path,
      className: `re-file-row${selected ? ' is-selected' : ''}${focused ? ' is-focused' : ''}${drop ? ' is-drop-target' : ''}`,
      role: 'row',
      'data-path': entry.path,
      'data-row-index': index,
      'data-entry-type': entry.type,
      'aria-selected': selected,
      'aria-describedby': undefined,
      id: `re-local-row-${index}`,
      draggable: entry.type === 'file' || entry.type === 'directory',
      onClick: (event: React.MouseEvent) => handleRowClick(entry, event),
      onDoubleClick: (event: React.MouseEvent) => handleRowDoubleClick(entry, event),
      onContextMenu: (event: React.MouseEvent) => openRowMenu(entry, event),
      onDragStart: (event: React.DragEvent) => handleDragStart(entry, event),
      onDragEnd: () => p.onDragEnd(),
      onDragOver: (event: React.DragEvent) => rowDragOver(entry, event),
      onDrop: (event: React.DragEvent) => rowDrop(entry, event),
    },
      h('span', { className: 're-cell re-col-name' },
        h('span', { className: 're-file-icon' }, localIcon(entry, icons)),
        h('span', { className: 're-file-name', title: entry.name }, entry.name)),
      h('span', { className: 're-cell re-col-size' }, entry.type === 'file' ? formatFileSize(entry.size) : '—'),
      h('span', { className: 're-cell re-col-type re-local-type', title: entry.typeLabel }, entry.typeLabel),
      h('span', { className: 're-cell re-col-time re-local-time' }, entry.type === 'drive' || entry.type === 'symlink' || entry.type === 'other' ? '—' : formatFileTime(entry.mtimeMs)),
    )
  }

  let errorView: React.ReactNode = null
  if (error && listing) {
    errorView = h('div', { className: 're-pane-error', role: 'alert' },
      h('span', { className: 're-pane-error-text', title: error.message }, errorSummary(error.message)),
      error.retry
        ? h('button', { type: 'button', className: 're-mini-btn', onClick: error.retry }, '重试')
        : h('button', { type: 'button', className: 're-icon-btn', 'aria-label': '关闭错误提示', title: '关闭错误提示', onClick: () => commitError(undefined) }, h(FileGlyph, { name: 'x', size: 11 })))
  }

  return h('section', {
    ref: paneRef,
    className: 're-pane re-local',
    'aria-label': '本地文件',
    'data-loading': loading || undefined,
    'data-invalid': addressInvalid || undefined,
    onDragLeave: handleDragLeave,
    onContextMenu: (event: React.MouseEvent) => {
      if (!(event.target as HTMLElement).closest('.re-list-scroll, .re-pane-toolbar')) return
      if ((event.target as HTMLElement).closest('.re-file-row')) return
      event.preventDefault()
      openBlankMenu(event.clientX, event.clientY)
    },
  },
    h('div', { className: 're-pane-head' },
      h('div', { className: 're-pane-tabs' },
        h('button', { type: 'button', className: 're-pane-tab', 'aria-selected': true, tabIndex: -1 },
          h(FileGlyph, { name: 'monitor', size: 13 }), '本地')),
      h('div', { className: 're-pane-toolbar re-local-toolbar' },
        h('button', {
          type: 'button', className: 're-icon-btn', 'aria-label': '后退', title: '后退',
          disabled: !history.back.length, onClick: () => navigateTarget('', 'back'),
        }, h(FileGlyph, { name: 'back', size: 14 })),
        h('button', {
          type: 'button', className: 're-icon-btn', 'aria-label': '前进', title: '前进',
          disabled: !history.forward.length, onClick: () => navigateTarget('', 'forward'),
        }, h(FileGlyph, { name: 'forward', size: 14 })),
        h('button', {
          type: 'button', className: 're-icon-btn', 'aria-label': '上一级', title: '上一级',
          disabled: upDisabled, onClick: () => goUp(false),
        }, h(FileGlyph, { name: 'up', size: 14 })),
        editingPath
          ? h('input', {
              ref: inputRef,
              className: 're-path-input re-local-path-input',
              value: inputValue,
              'aria-label': '本地路径',
              'aria-invalid': invalid || undefined,
              'data-invalid': invalid || undefined,
              spellCheck: false,
              autoComplete: 'off',
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => { setInputValue(event.target.value); if (invalid) setInvalid(false) },
              onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.stopPropagation()
                  if (!inputValue.trim()) { setInvalid(true); return }
                  navigateTarget(inputValue, 'push', true)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  endEdit(true)
                }
              },
              onBlur: (event: React.FocusEvent<HTMLInputElement>) => {
                // 点击窗格内的重试/导航控件不视为取消编辑；Esc 与点击窗格外会还原到进入编辑前的目录。
                const next = event.relatedTarget as Node | null
                if (next && paneRef.current?.contains(next)) return
                if (editingRef.current) endEdit(true)
              },
            })
          : h('div', {
              className: 're-crumbs',
              role: 'navigation',
              'aria-label': '本地路径',
              'data-invalid': addressInvalid || undefined,
              title: crumbs.length ? '点击空白处输入路径' : undefined,
              onClick: (event: React.MouseEvent) => {
                event.stopPropagation()
                if (!historyRef.current.current) return
                const target = event.target as HTMLElement
                if (target.closest('.re-crumb')) return
                beginEdit()
              },
            },
              crumbs.length ? h(React.Fragment, {},
                h('span', { className: 're-crumbs-full' },
                  ...crumbs.map((crumb, index) => {
                    const current = index === crumbs.length - 1
                    const button = current
                      ? h('span', { key: `${crumb.path}:${index}`, className: 're-crumb re-crumb-current', 'aria-current': 'page' }, crumb.label)
                      : h('button', {
                          key: `${crumb.path}:${index}`, type: 'button', className: 're-crumb', title: crumb.path,
                          onClick: (event: React.MouseEvent) => {
                            event.stopPropagation()
                            if (!isComputerPath(crumb.path) && crumb.path === historyRef.current.current) return
                            navigateTarget(crumb.path, 'push')
                          },
                        }, crumb.label)
                    return h(React.Fragment, { key: `${crumb.path}:${index}:frag` },
                      button,
                      current ? null : h('span', { className: 're-crumb-sep', 'aria-hidden': true }, h(FileGlyph, { name: 'chevronRight', size: 10 })))
                  })),
                h('span', { className: 're-crumbs-compact' }, compact ? `… ${compact.label}` : '此电脑'))
              : null),
        shellSupported ? h('button', {
          type: 'button',
          className: `re-icon-btn re-pick-dir-btn${picking ? ' re-pick-busy' : ''}`,
          'aria-label': picking ? '正在选择目录…' : '选择目录',
          title: picking ? '正在选择目录…' : '选择目录',
          'aria-busy': picking || undefined,
          'data-picking': picking || undefined,
          disabled: picking || loading || !history.current,
          onClick: pickDirectory,
        }, picking
          ? h('span', { className: 're-spin-dot', 'aria-hidden': true })
          : h(FileGlyph, { name: 'folder', size: 14 })) : null,
        h('button', {
          type: 'button', className: 're-icon-btn', 'aria-label': '刷新', title: '刷新',
          disabled: loading || !history.current,
          onClick: () => {
            if (editingRef.current) { editingRef.current = false; setEditingPath(false); setInvalid(false) }
            reloadCurrent()
          },
        }, h(FileGlyph, { name: 'refresh', size: 14 }))),
    ),
    errorView,
    h('div', { className: 're-table re-table-local' },
      renderHeader(),
      h('div', {
        ref: scrollRef,
        className: `re-list-scroll${blankDrop ? ' is-drop-blank' : ''}`,
        role: 'grid',
        tabIndex: 0,
        'aria-label': '本地文件列表',
        'aria-busy': loading || undefined,
        'aria-multiselectable': true,
        'aria-activedescendant': focusIndex >= 0 ? `re-local-row-${focusIndex}` : undefined,
        onClick: (event: React.MouseEvent) => {
          const target = event.target as HTMLElement
          if (target === event.currentTarget || !target.closest('.re-file-row')) commitSelection(EMPTY_LOCAL_SELECTION)
        },
        onKeyDown: handleListKeyDown,
        onDragOver: listDragOver,
        onDrop: listDrop,
        onContextMenu: (event: React.MouseEvent) => {
          const target = event.target as HTMLElement
          if (target.closest('.re-file-row')) return
          event.preventDefault()
          openBlankMenu(event.clientX, event.clientY)
        },
        'data-loaded': listing ? 'true' : undefined,
        'data-drop-target': dropTarget || undefined,
      },
        renderUpRow(),
        ...(error && !listing
          ? [h('div', { key: 'error', className: 're-list-state re-list-error', role: 'alert' },
              h('span', { className: 're-list-error-text', title: error.message }, errorSummary(error.message)),
              error.retry ? h('button', { type: 'button', className: 're-mini-btn', onClick: error.retry }, '重试') : null)]
          : loading && !listing
            ? [h('div', { key: 'loading', className: 're-list-state', role: 'status' }, '正在读取…')]
            : listing && ordered.length === 0
              ? [h('div', { key: 'empty', className: 're-list-state', role: 'status' }, '此目录为空')]
              : ordered.map(renderEntryRow)),
      ),
    ),
    menu ? h(FileContextMenu, { state: menu, onClose: () => setMenu(undefined) }) : null,
  )
})