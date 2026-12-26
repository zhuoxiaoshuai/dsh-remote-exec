export type FileSortColumn = 'name' | 'size' | 'time'
export type FileSortDirection = 'asc' | 'desc'

export interface FileSort {
  column: FileSortColumn
  direction: FileSortDirection
}

/** 远端 FileEntry 与本地条目共用的排序字段，连接树以外的文件列表都按同一规则排序。 */
export interface SortableFileEntry {
  name: string
  path: string
  type: string
  size: number
  mtimeMs: number
}

/** 默认按名称升序；文件夹始终排在文件前面。 */
export const DEFAULT_FILE_SORT: FileSort = { column: 'name', direction: 'asc' }

// 数字感知、忽略大小写的名称比较；中文名称沿用运行环境语言环境。
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function compareBy(column: FileSortColumn, a: SortableFileEntry, b: SortableFileEntry): number {
  if (column === 'size') return (a.size ?? 0) - (b.size ?? 0)
  if (column === 'time') return (a.mtimeMs ?? 0) - (b.mtimeMs ?? 0)
  return collator.compare(a.name, b.name)
}

/**
 * 排序副本：先按目录/文件分组，再在组内按列排序。
 * 文件夹优先不受升降序影响，保证任何列排序都不会把文件插到文件夹前面。
 */
export function sortEntries<T extends SortableFileEntry>(entries: T[], sort: FileSort = DEFAULT_FILE_SORT): T[] {
  const direction = sort.direction === 'asc' ? 1 : -1
  return [...entries].sort((a, b) => {
    const folderFirst = Number(b.type === 'directory') - Number(a.type === 'directory')
    if (folderFirst !== 0) return folderFirst
    const byColumn = compareBy(sort.column, a, b)
    if (byColumn !== 0) return byColumn * direction
    // 同值时用名称和路径稳定兜底，避免刷新后顺序跳动。
    return collator.compare(a.name, b.name) || a.path.localeCompare(b.path)
  })
}

/** 点击列头：同一列切换升降序，换列时从升序开始。 */
export function nextSort(current: FileSort, column: FileSortColumn): FileSort {
  if (current.column !== column) return { column, direction: 'asc' }
  return { column, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}
