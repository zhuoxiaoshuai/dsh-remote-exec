import { indexTree, nearestGroupPath, nodeKey, type TreeSnapshot } from '../workspace/connection-tree.ts'

export interface PendingFolderActions {
  /** 读取最新树；失败时返回 error。 */
  read(): Promise<{ snapshot?: TreeSnapshot; error?: string }>
  /** 按 revision 提交移动，返回错误码。 */
  move(serviceId: string, folderId: string, revision: number): Promise<{ error?: string }>
  /** 失败时给用户可见提示。 */
  notify(message: string): void
}

/** 读取并清空待落组目标，任何取消路径都不会残留。 */
export function takePendingFolder(state: { current?: string }): string | undefined {
  const folder = state.current
  state.current = undefined
  return folder
}

export interface OverlaySetters {
  drawer(value: boolean): void
}

export interface DrawerController {
  /** 收起抽屉与其它浮层，并清空落组目标。 */
  close(): void
  /** 打开对话框等流程时只收浮层，保留落组目标。 */
  hideOverlays(): void
  /** 只清空落组目标，不改变浮层。 */
  clearPending(): void
  /** 切换抽屉开关，开与关都清空落组目标。 */
  toggle(open: boolean): void
}

/** 所有关闭路径的唯一出口：清 pending 与收浮层只在这里发生。 */
export function createDrawerController(pending: { current?: string }, ui: OverlaySetters, clearPath?: () => void): DrawerController {
  const clear = (): void => { pending.current = undefined; clearPath?.() }
  const hide = (): void => { ui.drawer(false) }
  return {
    close() { hide(); clear() },
    hideOverlays() { hide() },
    clearPending() { clear() },
    toggle(open) { ui.drawer(open); clear() },
  }
}

const pathKey = (path: readonly string[]): string => path.join('\u0000')

/**
 * 新建连接后落组：revision 冲突时重读并重试，最多 3 次。
 * folderPath 是点击位置最近的归属标记；新目标变更时连接已被自动放进新目录，不能再拉回点击位置。
 */
export async function placeInFolder(serviceId: string, folderId: string | undefined, folderPath: string[] | undefined, actions: PendingFolderActions): Promise<void> {
  if (!folderId) return
  for (let attempt = 0; attempt < 3; attempt++) {
    const latest = await actions.read()
    if (latest.error || !latest.snapshot) { actions.notify('连接已创建，但读取分组失败，请稍后重试'); return }
    const index = indexTree(latest.snapshot.tree)
    const key = nodeKey({ kind: 'connection', serviceId })
    const located = index.get(key)
    // 连接还没进树时区分同步未完成与树只读/损坏，后者不能再承诺“同步完成后会出现”。
    if (!located) {
      actions.notify(latest.snapshot.writable
        ? '分组同步尚未完成，已显示在根目录'
        : '连接已创建，但连接分组当前不可修改，请检查文件权限或等待连接恢复')
      return
    }
    // 创建请求已带上目标分组，首次入树就在目标文件夹里：不必再 move（否则多一次写盘与 revision）。
    if (located.parentId === folderId) return
    // 自动分组已被同步改到别处时，不把连接拉回点击位置（这是 placement 的既有语义，先于目标存在性判断）。
    const currentPath = nearestGroupPath(index, key)
    if (folderPath && currentPath && pathKey(currentPath) !== pathKey(folderPath)) return
    // 目标分组已被删除：连接按创建时的规则落在根目录，这里只告知落点，不再发一次必败的移动。
    if (!index.has(`folder:${folderId}`)) {
      actions.notify('连接已创建，但目标分组已不存在，可在列表中拖拽调整')
      return
    }
    const reply = await actions.move(serviceId, folderId, latest.snapshot.tree.revision)
    if (!reply.error) return
    if (!/REVISION/i.test(reply.error)) {
      actions.notify(/PARENT_NOT_FOUND|NODE_NOT_FOUND/.test(reply.error)
        ? '连接已创建，但目标分组已不存在，可在列表中拖拽调整'
        : `连接已创建，但移入分组失败：${reply.error}`)
      return
    }
  }
  actions.notify('连接已创建，但目录正在被其他窗口修改，未能移入分组；可在终端列表中拖拽调整')
}
