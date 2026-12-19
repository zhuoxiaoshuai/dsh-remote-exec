/**
 * 统一「新建连接」弹窗的连接类型默认值：
 * 上次成功创建时记录类型到 localStorage，下次打开弹窗默认选中它。
 */

/** 统一「新建连接」弹窗的连接类型；finos 仅在覆盖层可用时可选。 */
export type NewConnectionType = 'ssh' | 'docker' | 'finos'

export const LAST_CONNECTION_TYPE_KEY = 'dsh-remote-exec:last-connection-type'

/** 未知值一律退回 ssh，保证类型收窄可信。 */
export const isConnectionType = (value: unknown): value is NewConnectionType =>
  value === 'ssh' || value === 'docker' || value === 'finos'

/** 新建连接类型单选行的显示顺序：有 FinOS 覆盖层时置顶，否则 SSH 开头。 */
export function connectionTypeOrder(overlayAvailable: boolean): NewConnectionType[] {
  return overlayAvailable ? ['finos', 'ssh', 'docker'] : ['ssh', 'docker']
}

/** 读取上次使用的类型：finos 记录在覆盖层不可用时退回 ssh；存储异常或非法值一律 ssh。 */
export function readLastConnectionType(
  storage: { getItem(key: string): string | null } | undefined,
  overlayAvailable: boolean,
): NewConnectionType {
  try {
    const raw = storage?.getItem(LAST_CONNECTION_TYPE_KEY)
    if (!isConnectionType(raw)) return 'ssh'
    if (raw === 'finos' && !overlayAvailable) return 'ssh'
    return raw
  } catch {
    return 'ssh'
  }
}

/** 写入上次使用的类型；storage 缺失或抛错时静默忽略（持久化失败不影响流程）。 */
export function writeLastConnectionType(
  storage: { setItem(key: string, value: string): void } | undefined,
  type: NewConnectionType,
): void {
  try { storage?.setItem(LAST_CONNECTION_TYPE_KEY, type) } catch { /* 隐私模式等场景写入失败可接受 */ }
}
