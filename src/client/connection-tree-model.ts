/** 行高与缩进规格：与 artifacts/ui-redesign 的设计稿保持一致。 */
export const ROW_HEIGHT = 30
/** 连接行两行式高度：1 + 3 + 16 + 2 + 12 + 3 + 1；文件夹行仍用 ROW_HEIGHT。 */
export const CONNECTION_ROW_HEIGHT = 38
export const ROW_GAP = 1
export const ROW_RADIUS = 6
export const INDENT = 14
export const ROW_PADDING_START = 5
export const ROW_PADDING_END = 4
export const ROW_GAP_X = 6
export const SLOT_WIDTH = 14

/** 拖拽阈值：位移达到 4px 即拿起；未达阈值仍按点击/展开处理。 */
export const DRAG_THRESHOLD = 4
/** 浮层态区分单击/双击的等待窗口：先等第二次点击，避免单击立即关掉浮层。 */
export const SELECT_DOUBLE_CLICK_MS = 220
export const EDGE_SCROLL = 32
export const EDGE_SCROLL_STEP = 8
export const HOVER_EXPAND = 600

/** 拿起：卡片放大与源行抽离。 */
export const LIFT_MS = 140
/** 空隙撑开/合拢与下方行让位。 */
export const GAP_MS = 180
/** 松手吸入与空隙合拢。 */
export const SETTLE_MS = 160
/** 取消时卡片飞回源槽。 */
export const FLY_BACK_MS = 220
/** 拖拽落位指示：固定一条扁槽，不再用高度表达条数，避免遮住下方分组。 */
export const GAP_INDICATOR_HEIGHT = 10
export const GAP_EASING = 'cubic-bezier(.2,.8,.2,1)'
/** 根目录末尾投放区高度，参与拖拽布局的总高计算。 */
export const ROOT_DROP_HEIGHT = 36
/** 拖拽卡片：宽 176、高 34，底边在指针上方 6px。 */
export const DRAG_CARD_WIDTH = 176
export const DRAG_CARD_HEIGHT = 34
export const DRAG_CARD_GAP = 6
export const DRAG_CARD_MARGIN = 8

/** 树结构最多 4 层，depth 3 的分组不能再建子文件夹。 */
export const MAX_CHILD_DEPTH = 3
export const DEFAULT_FOLDER_NAME = '新建文件夹'
/** 与服务端 connection-tree.ts 的 80 码点上限保持一致。 */
export const NAME_MAX_LENGTH = 80

/** 提交前统一裁剪空白并归一化为 NFC，避免分解形式被判成不同名称。 */
export function normalizeName(value: string): string {
  return value.trim().normalize('NFC')
}

/** 先 NFC 归一化再按码点截断；truncated 表示输入被裁剪，需要在编辑行提示。 */
export function clampName(value: string): { name: string; truncated: boolean } {
  const points = [...value.normalize('NFC')]
  return points.length > NAME_MAX_LENGTH
    ? { name: points.slice(0, NAME_MAX_LENGTH).join(''), truncated: true }
    : { name: points.join(''), truncated: false }
}

export type DropZone = 'before' | 'into' | 'after'

/** 行左内边距：基础 5px + 每层 14px。 */
export function rowIndent(depth: number): number {
  return ROW_PADDING_START + Math.max(0, depth) * INDENT
}

/** 依据指针在行内的纵向比例判定落点位置；只有文件夹的中段才是“移入”。 */
export function dropZone(fraction: number, folder: boolean): DropZone {
  if (folder && fraction >= 0.25 && fraction <= 0.75) return 'into'
  return fraction < 0.5 ? 'before' : 'after'
}

/** 位移是否已达到拖拽阈值。 */
export function dragActivated(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD
}

/**
 * 拖拽会话状态机：按下只记录原点，位移达到 DRAG_THRESHOLD 立即拿起。
 * 松手、Esc、pointercancel 等结束路径统一走 cancel()。
 *
 * 不要再引入「长按 X ms 才允许拿起」的计时器：真实鼠标是按下即拖动，
 * 等待期内的位移门槛会把整次手势判死。0.2.78 曾这样回归，真机完全拖不动。
 */
export class RowDragHold {
  private readonly onBegin: () => void
  private phase: 'idle' | 'armed' | 'dragging' = 'idle'
  private originX = 0
  private originY = 0
  constructor(onBegin: () => void) {
    this.onBegin = onBegin
  }
  /** 开始一次按下：重新记录原点，旧会话直接作废。 */
  press(x: number, y: number): void {
    this.phase = 'armed'
    this.originX = x
    this.originY = y
  }
  /** 位移达标即拿起并返回 true；未拿起时返回 false。 */
  move(x: number, y: number): boolean {
    if (this.phase === 'armed' && dragActivated(x - this.originX, y - this.originY)) {
      this.phase = 'dragging'
      this.onBegin()
    }
    return this.phase === 'dragging'
  }
  /** 是否已进入拖拽。 */
  get active(): boolean {
    return this.phase === 'dragging'
  }
  /** 结束当前会话并回到 idle。 */
  cancel(): void {
    this.phase = 'idle'
  }
}

export interface GapLayout {
  /** 与输入行一一对应的 y 坐标。 */
  ys: number[]
  /** 空隙顶部的 y。 */
  gapY: number
  /** 内容总高（含行距）。 */
  total: number
}

/**
 * 拖拽布局：行用绝对定位，空隙插入后所有后续行整体下移。
 * 空隙高度与行位移来自同一次计算，保证同一帧、同一缓动。
 */
export function gapLayout(heights: readonly number[], gapIndex: number, gapHeight: number): GapLayout {
  const ys: number[] = []
  // 高度为 0 时视为没有空隙，后续行保持原位置。
  const at = gapHeight > 0 ? Math.max(-1, Math.min(gapIndex, heights.length)) : -1
  let y = 0
  let gapY = 0
  for (let index = 0; index < heights.length; index++) {
    if (index === at) { gapY = y; y += gapHeight + ROW_GAP }
    ys.push(y)
    y += heights[index] + ROW_GAP
  }
  if (at === heights.length) { gapY = y; y += gapHeight + ROW_GAP }
  return { ys, gapY, total: y }
}

export interface HitRow {
  key: string
  top: number
  height: number
  folder: boolean
}

export interface DragHitItem {
  key: string
  kind: 'folder' | 'connection' | 'edit'
  edit?: { kind: 'folder' | 'connection' }
}

/** 与渲染行同源的命中快照；展开/过滤导致 flat 变化后必须重新调用。 */
export function dragHitRows(items: readonly DragHitItem[], hidden: ReadonlySet<string>): HitRow[] {
  const visible = items.filter(item => !hidden.has(item.key))
  const heights = visible.map(item => item.kind === 'folder' ? ROW_HEIGHT : item.kind === 'connection' ? CONNECTION_ROW_HEIGHT : item.edit?.kind === 'connection' ? CONNECTION_ROW_HEIGHT : ROW_HEIGHT)
  const layout = gapLayout(heights, -1, 0)
  return [
    ...visible.map((item, at) => ({ key: item.key, top: layout.ys[at] ?? 0, height: heights[at] ?? 0, folder: item.kind === 'folder' })),
    { key: 'root', top: layout.total, height: ROOT_DROP_HEIGHT, folder: false },
  ]
}

/** 用拿起时缓存的矩形命中行：拖拽期间行在过渡中，实时矩形会抖动。 */
export function hitRowAt(rows: readonly HitRow[], contentY: number): HitRow | undefined {
  return rows.find(row => contentY >= row.top && contentY < row.top + row.height + ROW_GAP)
}

/** 卡片跟随指针：底边在指针上方 6px，横向在面板内留 8px。 */
export function cardPlacement(pointer: { x: number; y: number }, panel: { left: number; width: number }): { left: number; top: number } {
  const minLeft = panel.left + DRAG_CARD_MARGIN
  const maxLeft = Math.max(minLeft, panel.left + panel.width - DRAG_CARD_WIDTH - DRAG_CARD_MARGIN)
  return {
    left: Math.max(minLeft, Math.min(pointer.x - 14, maxLeft)),
    top: pointer.y - DRAG_CARD_GAP - DRAG_CARD_HEIGHT,
  }
}

export interface EditDecisionInput {
  key: string
  value: string
  composing: boolean
  submitting: boolean
  cancelled: boolean
}

export type EditDecision = 'submit' | 'cancel' | 'ignore'

/** 输入态按键决策：Esc 取消、Enter 提交、输入法组合期间忽略 Enter。 */
export function editDecision(input: EditDecisionInput): EditDecision {
  if (input.cancelled || input.submitting) return 'ignore'
  if (input.key === 'Escape') return 'cancel'
  if (input.key !== 'Enter' || input.composing) return 'ignore'
  return input.value.trim() ? 'submit' : 'cancel'
}

/** Esc 或提交中触发的 blur 不再重复提交。 */
export function shouldCommitOnBlur(input: { cancelled: boolean; submitting: boolean }): boolean {
  return !input.cancelled && !input.submitting
}

/** 行内「断开连接」只在会话存在（在线/连接中）时可用。 */
export function rowCanDisconnect(status?: string): boolean {
  return status === 'online' || status === 'connecting'
}

/** 双击连接行：未连接时发起恢复，已连接/连接中只切过去。 */
export function rowOpenResumes(status?: string): boolean {
  return status !== 'online' && status !== 'connecting'
}

/** 连接树一次勾选手势的输入。 */
export interface PickConnectionsInput {
  /** 当前可见且可勾选的连接 id，按树中显示顺序排列。 */
  order: readonly string[]
  /** 已勾选的连接 id。 */
  selected: readonly string[]
  /** 上一次勾选/点击的锚点；不在 order 中时退化为普通切换。 */
  anchor?: string
  /** 本次点击的连接 id。 */
  target: string
  /** Shift+单击：连续范围选择。 */
  range: boolean
  /** Ctrl/Cmd：保留已有勾选。 */
  additive: boolean
}

export interface PickConnectionsResult {
  selected: string[]
  anchor?: string
}

/**
 * 连接树的一次勾选手势：
 * - Shift+单击：从锚点到目标按可见顺序连续选择，默认替换现有勾选；带 Ctrl/Cmd 时并入。
 * - 其余：切换目标，并把锚点移到目标。
 * 文件夹与不可用连接不进入 order，因此范围只会覆盖真正可勾选的行。
 */
export function pickConnections(input: PickConnectionsInput): PickConnectionsResult {
  const targetAt = input.order.indexOf(input.target)
  if (targetAt < 0) return { selected: [...input.selected], anchor: input.anchor }
  const anchorAt = input.anchor === undefined ? -1 : input.order.indexOf(input.anchor)
  if (input.range && anchorAt >= 0) {
    const from = Math.min(anchorAt, targetAt), to = Math.max(anchorAt, targetAt)
    const range = input.order.slice(from, to + 1)
    const kept = input.additive ? input.selected.filter(id => !range.includes(id)) : []
    return { selected: [...kept, ...range], anchor: input.anchor }
  }
  const selected = input.selected.includes(input.target)
    ? input.selected.filter(id => id !== input.target)
    : [...input.selected, input.target]
  return { selected, anchor: input.target }
}

/** 操作方筛选：全部 / AI 负责 / 人工接管。 */
export type OperatorFilter = 'all' | 'ai' | 'human'

/** 行首图标与筛选共用同一判定：只有接管算人工，其余（含未取到状态）都归 AI。 */
export function operatorMatches(mode: string | undefined, filter: OperatorFilter): boolean {
  if (filter === 'all') return true
  return filter === 'human' ? mode === 'human' : mode !== 'human'
}

/**
 * 文件夹行是否展开：筛选期间默认全部展开（保证命中项可见），但允许手动收起——
 * 收起记录在独立的 filterFolded，不污染持久化的 expanded；普通态按展开记忆。
 */
export function folderIsOpen(id: string, filtering: boolean, expanded: readonly string[], filterFolded: readonly string[]): boolean {
  return filtering ? !filterFolded.includes(id) : expanded.includes(id)
}

/** 树操作错误码到中文提示的映射；未列出的错误码保留原始文本。 */
const TREE_ERROR_TEXT: Record<string, string> = {
  TREE_NAME_CONFLICT: '已有同名文件夹，请换一个名称',
  TREE_INVALID_NAME: '名称不合法',
  TREE_PARENT_NOT_FOUND: '目标文件夹已不存在',
  TREE_NODE_NOT_FOUND: '连接或分组已不存在，请刷新后重试',
  TREE_REVISION_CONFLICT: '连接分组已被其他窗口修改，请重试',
  TREE_READ_ONLY: '连接分组当前不可修改，请检查文件权限或等待连接恢复',
}

/** 这些错误由输入引起，应贴着编辑行展示。 */
const TREE_INPUT_ERRORS = new Set(['TREE_NAME_CONFLICT', 'TREE_INVALID_NAME'])

/**
 * 哪些连接可以编辑目标配置：SSH、Docker-over-SSH，以及宿主声明的覆盖层类型（如 FinOS）。
 * Docker 引擎连接没有可编辑的远端目标，仍只支持重命名。
 */
export function canEditConnection(row: { type?: string; engine?: boolean } | undefined, overlayKind?: string): boolean {
  if (!row) return false
  if (row.type === 'ssh') return true
  if (row.type === 'docker') return row.engine !== true
  return !!overlayKind && row.type === overlayKind
}

/** 只有保存型 SSH / Docker 记录能克隆；覆盖层类型没有保存记录克隆。 */
export function canCloneConnection(row: { type?: string } | undefined): boolean {
  return row?.type === 'ssh' || row?.type === 'docker'
}

/**
 * 把树操作错误转成用户可读文本：去掉 Error: 前缀，已知错误码映射成中文，
 * 未知错误码保留原始信息；同时标记是否属于输入相关错误。
 */
export function treeErrorText(message: string): { text: string; input: boolean } {
  const raw = message.replace(/^Error:\s*/, '').trim()
  const code = raw.match(/TREE_[A-Z_]+/)?.[0]
  return { text: code && TREE_ERROR_TEXT[code] ? TREE_ERROR_TEXT[code] : raw, input: !!code && TREE_INPUT_ERRORS.has(code) }
}

/** 拖拽状态提示文案，保持与实际落点一致。 */
export function dropLabel(zone: DropZone, name: string): string {
  if (zone === 'into') return `移入 ${name}`
  return zone === 'before' ? `放到 ${name} 前` : `放到 ${name} 后`
}

export interface DropTarget {
  /** 命中行的键，或根投放区的 'root'。 */
  key: string
  zone: DropZone
}

/** 命中元素的最小接口，便于测试传入普通对象而不依赖 DOM。 */
export interface DropAnchorElement {
  closest(selector: string): DropAnchorElement | null
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  getBoundingClientRect(): { top: number; height: number }
}

/**
 * 用指针坐标命中行/根投放区，再按行内纵向比例算出分区。
 * 搜索框、标题、遮罩等空白区域返回 undefined，调用方必须视为取消。
 */
export function dropTargetFrom(element: DropAnchorElement | null | undefined, clientY: number): DropTarget | undefined {
  const anchor = element?.closest('[data-tree-row],[data-tree-root-drop]')
  if (!anchor) return undefined
  if (anchor.hasAttribute('data-tree-root-drop')) return { key: 'root', zone: 'into' }
  const key = anchor.getAttribute('data-tree-row')
  if (!key) return undefined
  const bounds = anchor.getBoundingClientRect()
  const fraction = bounds.height > 0 ? (clientY - bounds.top) / bounds.height : 0
  return { key, zone: dropZone(fraction, key.startsWith('folder:')) }
}

/** 松手复核：命中目标必须与悬停时记录的行及分区一致，否则取消，避免放进错误分组。 */
export function confirmDrop<T extends DropTarget>(drop: T | undefined, target: DropTarget | undefined): T | undefined {
  return drop && target && dropAccepted(target.key, drop.key) && target.zone === drop.zone ? drop : undefined
}

/** 松手位置必须与缓存的落点键一致，遮罩或空白处一律视为取消。 */
export function dropAccepted(anchorKey: string, dropKey: string | undefined): boolean {
  return !!dropKey && anchorKey === dropKey
}

/** 浮层方向键导航：跳过禁用项并循环，返回目标下标。 */
export function menuTarget(key: string, current: number, disabled: readonly boolean[]): number | undefined {
  if (!disabled.length || disabled.every(Boolean)) return undefined
  const lastEnabled = (): number | undefined => {
    for (let index = disabled.length - 1; index >= 0; index--) if (!disabled[index]) return index
    return undefined
  }
  const from = (delta: 1 | -1): number | undefined => {
    for (let offset = 1; offset <= disabled.length; offset++) {
      const index = (current + delta * offset + disabled.length) % disabled.length
      if (!disabled[index]) return index
    }
    return undefined
  }
  if (key === 'Home') return disabled.findIndex(item => !item)
  if (key === 'End') return lastEnabled()
  if (key === 'ArrowDown') return from(1)
  if (key === 'ArrowUp') return current < 0 ? lastEnabled() : from(-1)
  return undefined
}

/** 树内方向键：在终端项与文件夹展开控件之间循环移动焦点，无焦点项时落到首/末项。 */
export function moveTreeFocus(choices: readonly { focus(): void }[], active: unknown, step: 1 | -1): void {
  if (!choices.length) return
  const at = active === undefined || active === null ? -1 : choices.indexOf(active as { focus(): void })
  const target = at < 0 ? (step === 1 ? 0 : choices.length - 1) : (at + step + choices.length) % choices.length
  choices[target]?.focus()
}

export type EscapeTarget = 'drag' | 'edit' | 'moving' | 'drawer'

/** Esc 分层：拖拽 > 编辑 > 移动模式 > 关闭抽屉，只有所有层级都为空时才关抽屉。 */
export function escapeTarget(state: { dragging: boolean; editing: boolean; moving: boolean; docked: boolean }): EscapeTarget | undefined {
  if (state.dragging) return 'drag'
  if (state.editing) return 'edit'
  if (state.moving) return 'moving'
  // 展示态常驻，Esc 不收起；收起态的浮层才响应 Esc。
  return state.docked ? undefined : 'drawer'
}
