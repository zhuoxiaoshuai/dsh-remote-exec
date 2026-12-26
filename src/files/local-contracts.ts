/** 宿主本地文件窗格与控制方法共用的序列化结构。 */
export const LOCAL_COMPUTER_PATH = 'computer://'

export type LocalEntryType = 'file' | 'directory' | 'drive' | 'symlink' | 'other'

export interface LocalFileEntry {
  name: string
  path: string
  type: LocalEntryType
  size: number
  mtimeMs: number
  /** 资源管理器“类型”列：文件夹 / 本地磁盘 / 日志文件 / 文件等。 */
  typeLabel: string
  /** 小写扩展名（不含点），无扩展名时省略。 */
  ext?: string
}

export interface LocalListing {
  path: string
  name: string
  parent: string | null
  entries: LocalFileEntry[]
  writable: boolean
}

export interface LocalRoots {
  home: string
  computerPath: string
  shellSupported: boolean
}

export interface LocalTransferMeta {
  direction: 'upload' | 'download'
  /** 上传为远程目标目录；下载为本地目标目录。 */
  target: string
  /** 下载为远端来源列表；上传为本地来源列表。 */
  source?: string
}

export interface LocalPickResult {
  /** 用户选中的目录；取消选择时为 null。 */
  path: string | null
}

export type LocalRequestAction = 'roots' | 'list' | 'icons' | 'pickDirectory' | 'open' | 'reveal' | 'properties' | 'upload' | 'download' | 'retry'

export interface LocalFilesRequest {
  action: LocalRequestAction
  path?: string
  paths?: string[]
  targetDir?: string
  overwrite?: 'skip' | 'replace'
  serviceId?: string
  taskId?: string
  extensions?: string[]
}