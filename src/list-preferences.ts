/**
 * 连接树显示偏好：两态模型与旧三态值的迁移规则。
 * host（view-state）与 browser（connection-drawer）共用，避免两边判断漂移。
 */

/** docked = 常驻左侧停靠；collapsed = 收起，浮层只是临时展开。 */
export type ListMode = 'docked' | 'collapsed'

/** 停靠宽度（px）：默认值、拖拽下限/上限。三处共用，避免 CSS 与拖拽逻辑各写一套。 */
export const TREE_WIDTH_DEFAULT = 240
export const TREE_WIDTH_MIN = 200
export const TREE_WIDTH_MAX = 640
/**
 * 停靠宽度只经这一个 CSS 变量下发：抽屉拖拽时直接改它，
 * 主区的 `marginLeft` 与抽屉自身的 `width` 同时跟随，不必为每一帧重渲染 React。
 */
export const TREE_WIDTH_VAR = '--re-tree-width'
/** 停靠宽度最多占容器宽度的比例，保证终端始终留出操作空间。 */
const TREE_WIDTH_SHARE = 0.6

export interface ListPreferences {
  mode: ListMode
  expanded: string[]
  /** 停靠态连接树宽度；缺失表示沿用默认值（旧文件没有这个字段）。 */
  width?: number
}

/**
 * 把任意输入钳到 [TREE_WIDTH_MIN, TREE_WIDTH_MAX]，并且不超过容器宽度的 60%。
 * available 未知（SSR / 尚未布局）时只按上下限钳制。
 */
export function clampTreeWidth(value: unknown, available?: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : TREE_WIDTH_DEFAULT
  const share = typeof available === 'number' && Number.isFinite(available) && available > 0 ? Math.round(available * TREE_WIDTH_SHARE) : TREE_WIDTH_MAX
  // 容器极窄时上限可能低于下限：此时以上限为准，绝不把终端挤成 0。
  const cap = Math.max(120, Math.min(TREE_WIDTH_MAX, share))
  return Math.max(Math.min(TREE_WIDTH_MIN, cap), Math.min(numeric, cap))
}

/**
 * 旧值迁移：
 * - pinned（固定）/ auto（跟随宽度）→ docked：保留“常驻”语义，宽屏用户升级后无感；
 * - floating（悬浮）→ collapsed：保留“不常驻、按需弹出”语义；
 * - 缺失或未知值 → docked：兜底到默认展示态，绝不抛错导致白屏。
 */
export function migrateListMode(value: unknown): ListMode {
  return value === 'collapsed' || value === 'floating' ? 'collapsed' : 'docked'
}

/** 读取旧文件时的清洗：结构不合法返回 undefined，模式一律走迁移。 */
export function cleanListPreferences(value: unknown): ListPreferences | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Partial<ListPreferences>
  if (!Array.isArray(row.expanded) || row.expanded.length > 10000) return undefined
  const expanded = row.expanded.filter((id): id is string => typeof id === 'string' && id.length <= 200)
  // 宽度只在确实写过一个有限数时才落库，老文件保持原样（否则 deepEqual 会多出一个键）。
  const width = typeof row.width === 'number' && Number.isFinite(row.width) ? clampTreeWidth(row.width) : undefined
  return { mode: migrateListMode(row.mode), expanded: [...new Set(expanded)], ...(width === undefined ? {} : { width }) }
}
