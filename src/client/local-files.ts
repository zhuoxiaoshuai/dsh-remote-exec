import { LOCAL_COMPUTER_PATH, type LocalFileEntry, type LocalFilesRequest } from '../files/local-contracts.ts'
import { DEFAULT_FILE_SORT, type FileSort, type FileSortColumn } from './file-sort.ts'
import type { ClientReply } from './client-requests.ts'

export interface LocalSelection {
  selected: ReadonlySet<string>
  anchor?: string
  focus?: string
}

export const EMPTY_LOCAL_SELECTION: LocalSelection = { selected: new Set() }

/** 侧栏之间拖拽条目的自定义 MIME，载荷为 { source, paths } JSON。 */
export const DRAG_MIME = 'application/x-dsh-file-paths'

export interface LocalCrumb { label: string; path: string }

export type LocalFilesApi = (action: LocalFilesRequest['action'], values?: Partial<LocalFilesRequest>) => Promise<unknown>

/** 把控制通道 reply 收敛成宿主本地文件请求；错误保留原始错误码。 */
export function localFilesRequester(request: (type: string, values?: Record<string, unknown>) => Promise<ClientReply>): LocalFilesApi {
  return async (action, values = {}) => {
    const reply = await request('local-files-request', { action, ...values })
    if (reply.error) throw new Error(String(reply.error))
    return (reply.result ?? reply.data ?? reply) as unknown
  }
}

export function isComputerPath(value: string): boolean {
  return value === LOCAL_COMPUTER_PATH
}

export function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/]+\\[^\\/]+/.test(value)
}

/** 面包屑：此电脑 › C: › Users › alice；POSIX 根路径也以「此电脑」为第一级。 */
export function localBreadcrumbs(location: string): LocalCrumb[] {
  const computer: LocalCrumb = { label: '此电脑', path: LOCAL_COMPUTER_PATH }
  if (!location || isComputerPath(location)) return [computer]
  if (isWindowsPath(location)) {
    const drive = /^([A-Za-z]:)[\\/]/.exec(location)
    if (drive) {
      const root = `${drive[1]}\\`
      const crumbs: LocalCrumb[] = [computer, { label: drive[1], path: root }]
      let current = root
      for (const part of location.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
        current = current.endsWith('\\') ? `${current}${part}` : `${current}\\${part}`
        crumbs.push({ label: part, path: current })
      }
      return crumbs
    }
    const unc = /^(\\\\[^\\/]+\\[^\\/]+)(.*)$/.exec(location)
    if (unc) {
      const root = unc[1].replace(/[\\/]+$/, '') + '\\'
      const crumbs: LocalCrumb[] = [computer, { label: unc[1], path: root }]
      let current = root
      for (const part of unc[2].split(/[\\/]+/).filter(Boolean)) {
        current = `${current.endsWith('\\') ? current : `${current}\\`}${part}`
        crumbs.push({ label: part, path: current })
      }
      return crumbs
    }
  }
  if (location.startsWith('/')) {
    const crumbs: LocalCrumb[] = [computer, { label: '/', path: '/' }]
    let current = ''
    for (const part of location.split('/').filter(Boolean)) {
      current = `${current}/${part}`
      crumbs.push({ label: part, path: current })
    }
    return crumbs
  }
  return [computer]
}

/** 窄栏只留最后一级；调用方在前方补 `…`。 */
export function compactCrumbs(crumbs: readonly LocalCrumb[]): LocalCrumb | undefined {
  return crumbs[crumbs.length - 1]
}

export function sortLocalEntries(entries: readonly LocalFileEntry[], sort: FileSort = DEFAULT_FILE_SORT): LocalFileEntry[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const direction = sort.direction === 'asc' ? 1 : -1
  const folderRank = (entry: LocalFileEntry): number => entry.type === 'drive' ? 0 : entry.type === 'directory' ? 1 : 2
  return [...entries].sort((a, b) => {
    const group = folderRank(a) - folderRank(b)
    if (group !== 0) return group
    let compare = 0
    if (sort.column === 'size') compare = a.size - b.size
    else if (sort.column === 'time') compare = a.mtimeMs - b.mtimeMs
    else compare = collator.compare(a.name, b.name)
    if (compare !== 0) return compare * direction
    return collator.compare(a.name, b.name) || a.path.localeCompare(b.path)
  })
}

export function nextLocalSort(current: FileSort, column: FileSortColumn): FileSort {
  if (current.column !== column) return { column, direction: 'asc' }
  return { column, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}

export type SelectMode = 'replace' | 'toggle' | 'range'

export function selectLocalRow(current: LocalSelection, path: string, orderedPaths: readonly string[], mode: SelectMode, additive = false): LocalSelection {
  const index = orderedPaths.indexOf(path)
  if (index < 0) return current
  if (mode === 'range' && current.anchor && orderedPaths.includes(current.anchor)) {
    const from = orderedPaths.indexOf(current.anchor)
    const [start, end] = from <= index ? [from, index] : [index, from]
    const range = orderedPaths.slice(start, end + 1)
    const selected = additive ? new Set([...current.selected, ...range]) : new Set(range)
    return { selected, anchor: current.anchor, focus: path }
  }
  if (mode === 'toggle') {
    const selected = new Set(current.selected)
    if (selected.has(path)) selected.delete(path); else selected.add(path)
    return { selected, anchor: path, focus: path }
  }
  return { selected: new Set([path]), anchor: path, focus: path }
}

export function selectLocalAll(orderedPaths: readonly string[]): LocalSelection {
  return { selected: new Set(orderedPaths), anchor: orderedPaths[0], focus: orderedPaths[0] }
}

/** 方向键移动焦点；Shift 扩展范围，Ctrl 保持其他已选条目。 */
export function moveLocalFocus(current: LocalSelection, orderedPaths: readonly string[], delta: number, extend: boolean, additive = false): LocalSelection {
  if (!orderedPaths.length) return EMPTY_LOCAL_SELECTION
  const currentIndex = current.focus !== undefined ? orderedPaths.indexOf(current.focus) : current.anchor !== undefined ? orderedPaths.indexOf(current.anchor) : -1
  const nextIndex = Math.max(0, Math.min(orderedPaths.length - 1, currentIndex < 0 ? (delta >= 0 ? 0 : orderedPaths.length - 1) : currentIndex + delta))
  const next = orderedPaths[nextIndex]
  if (extend && current.anchor && orderedPaths.includes(current.anchor)) {
    const anchorIndex = orderedPaths.indexOf(current.anchor)
    const [start, end] = anchorIndex <= nextIndex ? [anchorIndex, nextIndex] : [nextIndex, anchorIndex]
    const range = orderedPaths.slice(start, end + 1)
    const selected = additive ? new Set([...current.selected, ...range]) : new Set(range)
    return { selected, anchor: current.anchor, focus: next }
  }
  return { selected: new Set([next]), anchor: next, focus: next }
}

export function pruneLocalSelection(current: LocalSelection, available: readonly Pick<LocalFileEntry, 'path'>[]): LocalSelection {
  const paths = new Set(available.map(entry => entry.path))
  const selected = new Set([...current.selected].filter(path => paths.has(path)))
  const anchor = current.anchor && paths.has(current.anchor) ? current.anchor : undefined
  const focus = current.focus && paths.has(current.focus) ? current.focus : undefined
  if (selected.size === current.selected.size && anchor === current.anchor && focus === current.focus) return current
  return { selected, ...(anchor ? { anchor } : {}), ...(focus ? { focus } : {}) }
}

export function selectedLocalEntries(entries: readonly LocalFileEntry[], selection: LocalSelection): LocalFileEntry[] {
  return entries.filter(entry => selection.selected.has(entry.path))
}

/** 本地发送限制只取决于条目类型，目标侧（远程连接/只读/本地不可写）由组件另行判断。 */
export function localSendBlockReason(items: readonly LocalFileEntry[]): string | undefined {
  if (!items.length) return '请先选择要发送的条目'
  if (items.some(item => item.type === 'drive')) return '不能直接发送驱动器'
  if (items.some(item => item.type === 'symlink')) return '不支持发送符号链接'
  if (items.some(item => item.type === 'other')) return '不支持发送特殊文件'
  return undefined
}

export interface LocalHistoryState {
  back: string[]
  forward: string[]
  current: string
}

export function navigateLocalHistory(state: LocalHistoryState, target: string, options: { replace?: boolean } = {}): LocalHistoryState {
  if (!target || target === state.current) return state
  if (options.replace) return { ...state, current: target }
  return { back: [...state.back.slice(-49), state.current], forward: [], current: target }
}

export function goLocalBack(state: LocalHistoryState): LocalHistoryState | null {
  if (!state.back.length) return null
  const target = state.back[state.back.length - 1]
  return { back: state.back.slice(0, -1), forward: [state.current, ...state.forward].slice(0, 50), current: target }
}

export function goLocalForward(state: LocalHistoryState): LocalHistoryState | null {
  if (!state.forward.length) return null
  const target = state.forward[0]
  return { back: [...state.back.slice(-49), state.current], forward: state.forward.slice(1), current: target }
}

