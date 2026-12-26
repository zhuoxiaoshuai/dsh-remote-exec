import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { filterTerminals, type TerminalRow } from './terminal-drawer.ts'
import { button, inputStyle, colors } from './ui.ts'
import { beginBodyDrag, type BodyDragHandle } from './body-drag.ts'
import { ConnectionTreeRow, InlineFolderEditRow, TreeHoverStyle } from './connection-tree-row.ts'
import { ConnectionHoverCard, type HoverRect } from './connection-tree-hover-card.ts'
import { DragCard, DragStyle, useRowDrag } from './connection-tree-drag.ts'
import { CONNECTION_ROW_HEIGHT, DEFAULT_FOLDER_NAME, EDGE_SCROLL, EDGE_SCROLL_STEP, FLY_BACK_MS, GAP_INDICATOR_HEIGHT, GAP_MS, HOVER_EXPAND, MAX_CHILD_DEPTH, NAME_MAX_LENGTH, ROOT_DROP_HEIGHT, ROW_HEIGHT, ROW_PADDING_END, SELECT_DOUBLE_CLICK_MS, SETTLE_MS, canCloneConnection, canEditConnection, cardPlacement, clampName, confirmDrop, dragHitRows, dropLabel, dropZone, escapeTarget, folderIsOpen, gapLayout, hitRowAt, moveTreeFocus, normalizeName, operatorMatches, pickConnections, rowCanDisconnect, rowIndent, treeErrorText, type DropZone, type HitRow, type OperatorFilter } from './connection-tree-model.ts'
import { TreeContextMenu, buildRowMenu, type TreeMenuState } from './connection-tree-menu.ts'
import { FolderDeleteDialog, folderDeleteImpact } from './connection-tree-delete.ts'
import { SelectionToolbar } from './connection-tree-selection.ts'
import { IconCheck, IconFolder, IconSearch, IconTerminal, IconUser, IconX } from './workspace-ui.ts'
import { useDismissOnOutside } from './use-dismiss.ts'
import { popoverKeyDown } from './connection-tree-popover.ts'
import { canMoveNodes, nodeKey, moveNodes, indexTree, nearestGroupPath, type NodeRef, type TreeNode, type TreeSnapshot } from '../workspace/connection-tree.ts'
import { clampTreeWidth, migrateListMode, TREE_WIDTH_DEFAULT, TREE_WIDTH_MAX, TREE_WIDTH_MIN, TREE_WIDTH_VAR, type ListPreferences } from '../list-preferences.ts'
import type { ClientReply } from './client-requests.ts'
const h = React.createElement
/**
 * 停靠态宽度拖拽条：贴在面板右缘，平时完全透明（不把面板切一道竖线），
 * 悬停、聚焦或拖动时显一条 1px accent 线。绝对定位由这里承担，JSX 只挂语义与事件。
 */
const RESIZE_CSS = `
[data-tree-resizer]{position:absolute;top:0;bottom:0;right:-3px;width:7px;z-index:2;cursor:col-resize;touch-action:none}
[data-tree-resizer]::after{content:'';position:absolute;top:0;bottom:0;left:3px;width:1px;background:transparent}
[data-tree-resizer]:hover::after,[data-tree-resizer]:focus-visible::after,[data-tree-resizer][data-resizing=true]::after{background:${colors.accent}}
[data-tree-resizer]:focus-visible{outline:none}
`
/** 树头 v4：默认单行标题 + 搜索/筛选/新建三个入口；搜索按需展开，筛选与新建收进浮层。 */
const TREE_HEADER_CSS = `
.th-row{position:relative;display:flex;align-items:center;gap:8px;height:32px;min-width:0;padding:0 2px}
.th-title{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;font-size:13.5px;font-weight:600;line-height:18px;letter-spacing:.005em;color:${colors.text};white-space:nowrap;overflow:hidden}
.th-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;box-sizing:border-box;background:color-mix(in srgb,${colors.text} 6%,transparent);color:${colors.muted};font-size:10px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums;flex:none}
.th-tools{display:flex;align-items:center;gap:3px;flex:none;margin-left:auto}
.th-btn{position:relative;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:7px;background:transparent;color:${colors.muted};cursor:pointer;flex:none;transition:background-color .12s ease,color .12s ease}
.th-btn:hover:not(:disabled){background:color-mix(in srgb,${colors.text} 6%,transparent);color:${colors.text}}
.th-btn.on{background:color-mix(in srgb,${colors.accent} 10%,transparent);color:${colors.accent}}
.th-btn.on::after{content:"";position:absolute;top:5px;right:5px;width:5px;height:5px;border-radius:50%;background:${colors.accent};box-shadow:0 0 0 1.5px ${colors.panel}}
.th-btn:disabled{opacity:.45;cursor:default}
.th-new{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px;border:1px solid color-mix(in srgb,${colors.accent} 22%,transparent);border-radius:7px;background:linear-gradient(180deg,color-mix(in srgb,${colors.accent} 7%,${colors.panel}),color-mix(in srgb,${colors.accent} 12%,${colors.panel}));color:color-mix(in srgb,${colors.accent} 92%,${colors.text});font:inherit;font-size:11.5px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;flex:none;box-shadow:0 1px 1px color-mix(in srgb,${colors.accent} 6%,transparent);transition:background-color .12s ease,border-color .12s ease}
.th-new:hover{background:linear-gradient(180deg,color-mix(in srgb,${colors.accent} 10%,${colors.panel}),color-mix(in srgb,${colors.accent} 16%,${colors.panel}));border-color:color-mix(in srgb,${colors.accent} 30%,transparent)}
.th-new.on{background:color-mix(in srgb,${colors.accent} 16%,${colors.panel});border-color:color-mix(in srgb,${colors.accent} 38%,transparent)}
.th-btn:focus-visible,.th-new:focus-visible,.th-clear:focus-visible,.th-pop-item:focus-visible{outline:2px solid ${colors.accent};outline-offset:1px}
.th-search{display:flex;align-items:center;gap:7px;height:30px;min-width:0;margin-top:8px;padding:0 6px 0 9px;box-sizing:border-box;border:1px solid color-mix(in srgb,${colors.accent} 45%,transparent);border-radius:8px;background:${colors.panel};box-shadow:0 0 0 3px color-mix(in srgb,${colors.accent} 9%,transparent)}
.th-search input{flex:1 1 0;min-width:0;height:26px;padding:0;border:0;outline:none;background:transparent;color:${colors.text};font:inherit;font-size:12px}
.remote-chrome .th-search input:focus-visible,.th-search input:focus-visible{outline:none}
.th-search input::placeholder{color:${colors.muted};opacity:.85}
.th-search input::-webkit-search-cancel-button{-webkit-appearance:none}
.th-clear{display:grid;place-items:center;width:20px;height:20px;padding:0;border:0;border-radius:5px;background:transparent;color:${colors.muted};cursor:pointer;flex:none}
.th-clear:hover{background:color-mix(in srgb,${colors.text} 6%,transparent);color:${colors.text}}
.th-pop{position:absolute;top:calc(100% + 8px);right:0;z-index:40;box-sizing:border-box;padding:5px;border:1px solid color-mix(in srgb,${colors.text} 10%,transparent);border-radius:10px;background:${colors.panel};color:${colors.text};box-shadow:0 12px 32px rgba(17,26,44,.14),0 2px 6px rgba(17,26,44,.06);font-size:11.5px}
body[data-ds-dark-theme] .th-pop{box-shadow:0 12px 32px rgba(0,0,0,.48),0 2px 6px rgba(0,0,0,.32)}
.th-pop-filter{width:min(196px,calc(100% - 4px))}
.th-pop-new{width:min(168px,calc(100% - 4px))}
.th-pop-title{padding:4px 8px 5px;color:${colors.muted};font-size:9.5px;font-weight:700;line-height:14px;letter-spacing:.05em}
.th-pop-item{display:flex;align-items:center;gap:7px;width:100%;height:29px;padding:0 8px;box-sizing:border-box;border:0;border-radius:6px;background:transparent;color:color-mix(in srgb,${colors.text} 88%,${colors.muted});font:inherit;font-size:11.5px;font-weight:500;line-height:1;text-align:left;white-space:nowrap;cursor:pointer}
.th-pop-item:hover:not(:disabled){background:color-mix(in srgb,${colors.text} 5%,transparent)}
.th-pop-item.on{background:color-mix(in srgb,${colors.accent} 10%,transparent);color:${colors.accent};font-weight:600}
.th-pop-item:disabled{opacity:.42;cursor:not-allowed}
.th-pop-item>svg{flex:none;color:${colors.muted}}
.th-pop-item.on>svg{color:${colors.accent}}
.th-pop-mark{display:grid;place-items:center;width:16px;height:16px;flex:none;color:${colors.muted}}
.th-pop-mark.ai{color:#5b3fc4;font-size:8px;font-weight:800;letter-spacing:.02em}
.th-pop-mark.human{color:#0f6b63}
.th-pop-item.on .th-pop-mark{color:${colors.accent}}
.th-pop-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.th-pop-count{flex:none;color:${colors.muted};font-size:10px;font-weight:600;font-variant-numeric:tabular-nums}
.th-pop-item.on .th-pop-count{color:${colors.accent}}
.th-pop-check{display:grid;place-items:center;flex:none;color:${colors.accent}}
.th-pop-sep{height:1px;margin:4px 6px;background:color-mix(in srgb,${colors.text} 8%,transparent)}
`
/** 小号线性字形：统一 16 视窗、1.5 线宽，与树头 28px 控件对齐。 */
function headGlyph(size: number, ...paths: string[]): React.ReactElement {
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
    ...paths.map((d, index) => h('path', { key: index, d })))
}
const HeadFilterGlyph = headGlyph(14, 'M2.6 3.4h10.8L9.4 8.2v3.5l-2.8 1V8.2L2.6 3.4Z')
const HeadPlusGlyph = headGlyph(12, 'M8 3.2v9.6M3.2 8h9.6')
const HeadChevronGlyph = headGlyph(9, 'm3.6 6 4.4 4.4L12.4 6')
const HeadFolderPlusGlyph = headGlyph(14, 'M2.2 4.1h4l1.3 1.4h6.3v6.3H2.2V4.1Z', 'M8 7.2v3.2M6.4 8.8h3.2')
const HeadExpandGlyph = headGlyph(14, 'm3 4 4-3 4 3', 'm3 12 4 3 4-3', 'M8 1.6v7.6', 'M8 14.4V10')
const HeadCollapseGlyph = headGlyph(14, 'm3 3 4 3 4-3', 'm3 13 4-3 4 3', 'M8 6V1.6', 'M8 13.4v-4')
/** 操作方筛选的固定顺序与文案。 */
const OPERATOR_FILTERS: { id: OperatorFilter; label: string; title: string }[] = [
  { id: 'all', label: '全部连接', title: '显示全部连接' },
  { id: 'ai', label: 'AI 执行', title: '只看 AI 负责的连接' },
  { id: 'human', label: '人工接管', title: '只看人工接管的连接' },
]
/** 服务端渲染（对照截图/测试）退化为 useEffect，避免 useLayoutEffect 警告。 */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect
/** 输入被截断时贴在编辑行的提示；与 model 层的 80 码点上限共用同一常量。 */
const NAME_LENGTH_HINT = `文件夹名称不能超过 ${NAME_MAX_LENGTH} 个字符`
/** 连接重命名共用同一上限，只换提示里的对象名称。 */
const CONNECTION_NAME_LENGTH_HINT = `连接名称不能超过 ${NAME_MAX_LENGTH} 个字符`
type Props = {
  rows: TerminalRow[]
  active?: string
  connected: boolean
  busy: boolean
  select(id: string): void
  closeTerminals(ids: string[]): void
  /** 打开选中连接：复用离线 state 重连并聚焦第一个，不新建 id。 */
  openConnections(ids: string[]): void
  /** 双击连接行：首次连接入口；已连接时仅切到该终端。 */
  onOpen?(id: string): void
  /** 删除保存的连接记录；names 仅用于确认文案。 */
  deleteConnections(ids: string[], names: string[]): void
  split(id: string): void
  /** 新建连接入口：直接打开统一的新建弹窗。 */
  create(trigger?: HTMLElement | null): void
  dismiss(): void
  tree?: TreeSnapshot
  open: boolean
  preferences?: ListPreferences
  ready: boolean
  request(type: string, params?: Record<string, unknown>): Promise<ClientReply>
  savePreferences(value: ListPreferences): Promise<void>
  /** 停靠态变化（docked=true 表示常驻展示，主区需要让出左边距）。 */
  onDocked(value: boolean): void
  /** 从收起态打开浮层。 */
  show?(): void
  /** 顶栏「切换终端列表」每次点击递增；由抽屉统一决定收起 / 浮层 / 停靠。 */
  toggleSeq?: number
  /** 顶栏停靠图标每次点击递增；展示 ↔ 收起，两态都由抽屉内的同一份 mode 决定。 */
  dockSeq?: number
  onInteract(): void
  /** 在指定分组内新建连接；parentPath 是点击位置最近的归属标记（手工分组为空）。 */
  createInFolder?(parentId: string, parentPath: string[] | undefined, trigger?: HTMLElement | null): void
  /** 打开连接配置编辑弹窗。 */
  onEdit?(id: string): void
  /** 克隆一条保存的连接记录，成功后由上层刷新树并聚焦新连接。 */
  onClone?(id: string): void
  /** 宿主覆盖层类型（如 finos）；该类型的连接同样可以编辑目标。 */
  editableKind?: string
}
interface Drop { parentId: string | null; before: NodeRef | null; key: string; zone: DropZone }
/** 渲染用的扁平行：拖拽布局需要按可见顺序算 y 与空隙位置。 */
interface FlatItem { key: string; node?: TreeNode; depth: number; parentId: string | null; fullPath: string; kind: 'folder' | 'connection' | 'edit'; edit?: InlineEdit }
interface InlineEdit { mode: 'create' | 'rename'; kind: 'folder' | 'connection'; id?: string; parentId: string | null; depth: number; value: string }
export function ConnectionDrawer(p: Props): React.ReactElement {
  const root = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(38)
  useIsomorphicLayoutEffect(() => {
    const host = root.current?.closest('.remote-shell-root'), panes = host?.querySelector('[data-tree-panes]')
    if (!host || !panes) return
    // 取整到设备像素：小数 top 会让整块面板的文字落到半像素上发虚。
    const measure = (): void => setTop(Math.round(panes.getBoundingClientRect().top - host.getBoundingClientRect().top))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    // header 窄屏换行会改变主区顶部；宿主与主区尺寸变化都必须重新实测。
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    observer.observe(panes)
    return () => observer.disconnect()
  }, [])
  // 两态：docked 常驻展示；collapsed 收起。浮层只是 collapsed 下的临时 open，不落盘。
  const [mode, setMode] = useState<ListPreferences['mode']>(() => migrateListMode(p.preferences?.mode))
  const [expanded, setExpanded] = useState<string[]>(p.preferences?.expanded ?? [])
  /** 停靠宽度：真值同时写在 `TREE_WIDTH_VAR` 上，拖拽期间只改变量、不回灌 React。 */
  const [treeWidth, setTreeWidth] = useState(() => clampTreeWidth(p.preferences?.width))
  const widthRef = useRef(treeWidth)
  const resizeStart = useRef<{ x: number; width: number }>()
  const [resizing, setResizing] = useState(false)
  const hydrated = useRef(false)
  const [query, setQuery] = useState('')
  const [operator, setOperator] = useState<OperatorFilter>('all')
  const [searchOpen, setSearchOpen] = useState(false)
  const [headMenu, setHeadMenu] = useState<'new' | 'filter'>()
  const headRef = useRef<HTMLDivElement>(null)
  const headPopRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchToggleRef = useRef<HTMLButtonElement>(null)
  const filterToggleRef = useRef<HTMLButtonElement>(null)
  const newToggleRef = useRef<HTMLButtonElement>(null)
  const operatorCounts = useMemo(() => ({
    all: p.rows.length,
    ai: p.rows.filter(row => operatorMatches(row.mode, 'ai')).length,
    human: p.rows.filter(row => operatorMatches(row.mode, 'human')).length,
  }), [p.rows])
  const [picked, setPicked] = useState<string[]>([])
  /** 连续选择的锚点：上一次普通/Ctrl 勾选或单击的行；Shift 勾选从它扩展到目标。 */
  const [anchor, setAnchor] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editError, setEditError] = useState('')
  const [menu, setMenu] = useState<TreeMenuState>()
  /** 悬停详情卡：固定定位，不占用树的行高/槽位；只读且不接指针。 */
  const [hoverInfo, setHoverInfo] = useState<{ row: TerminalRow; name: string; fullPath: string; rect: HoverRect }>()
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>()
  const clearHover = (): void => { clearTimeout(hoverTimer.current); hoverTimer.current = undefined; setHoverInfo(undefined) }
  const scheduleHover = (row: TerminalRow, name: string, fullPath: string, anchor: HTMLElement): void => {
    clearTimeout(hoverTimer.current)
    const rect = anchor.getBoundingClientRect()
    hoverTimer.current = setTimeout(() => {
      if (suppress.current) return
      setHoverInfo({ row, name, fullPath, rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } })
    }, 350)
  }
  useEffect(() => () => { clearTimeout(hoverTimer.current) }, [])
  const panelRef = useRef<HTMLElement>(null)
  useEffect(() => { if (searchOpen) searchInputRef.current?.focus() }, [searchOpen])
  useEffect(() => {
    if (!headMenu) return
    headPopRef.current?.querySelector<HTMLElement>('[data-head-menu-item]:not(:disabled)')?.focus()
  }, [headMenu])
  useDismissOnOutside(headRef, !!headMenu, () => setHeadMenu(undefined), { resize: false, scroll: 'any' })
  const [edit, setEdit] = useState<InlineEdit>()
  const editBusy = useRef(false)
  const [folderDelete, setFolderDelete] = useState<{ node: TreeNode; stage: 'choose' | 'confirm'; revision: number }>()
  const [moving, setMoving] = useState<NodeRef[]>()
  const [destination, setDestination] = useState('')
  const drag = useRef<{ refs: NodeRef[] }>()
  const point = useRef({ x: 0, y: 0 })
  const hitRows = useRef<HitRow[]>([])
  /** 按下前源行的内容坐标顶部，仅用于取消时的飞回动画。 */
  const sourceSlot = useRef<number>()
  const cardRef = useRef<HTMLDivElement>(null)
  const cardPos = useRef({ left: 0, top: 0 })
  const settleTimer = useRef<ReturnType<typeof setTimeout>>()
  const cardTimer = useRef<ReturnType<typeof setTimeout>>()
  const pulseTimer = useRef<ReturnType<typeof setTimeout>>()
  /** 浮层态的单击延迟：给第二次点击留出双击窗口，避免第一次点击就把浮层关掉。 */
  const selectTimer = useRef<ReturnType<typeof setTimeout>>()
  const clearSelectTimer = (): void => { clearTimeout(selectTimer.current); selectTimer.current = undefined }
  const [card, setCard] = useState<{ name: string; count: number; phase: 'dragging' | 'settling' | 'returning'; flight?: { x: number; y: number } }>()
  const rowDrag = useRowDrag({ onBegin: () => {
    clearSelectTimer()
    suppress.current = true
    const refs = drag.current?.refs ?? []
    setDragLabel(`移动 ${refs.length} 项`)
    cacheHitRows()
    const panel = panelRef.current?.getBoundingClientRect()
    cardPos.current = panel ? cardPlacement(point.current, { left: panel.left, width: panel.width }) : { left: 0, top: 0 }
    setCard({ name: dragName(refs), count: refs.length, phase: 'dragging' })
    p.onInteract()
  } })
  const drop = useRef<Drop>()
  const [dragLabel, setDragLabel] = useState('')
  const [dropTarget, setDropTarget] = useState<{ key: string; zone: DropZone; depth: number }>()
  const [settling, setSettling] = useState(false)
  const [pulseKey, setPulseKey] = useState('')
  /** 行位移过渡只在拖拽/归位期间开启；首帧不开启，避免拿起的瞬间从顶部滑落。 */
  const [rowMotion, setRowMotion] = useState(false)
  const edgeScroll = useRef(0)
  useEffect(() => {
    if (!dragLabel) return
    let frame: number
    const tick = () => { if (scroller.current) scroller.current.scrollTop += edgeScroll.current; frame = requestAnimationFrame(tick) }
    frame = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(frame); edgeScroll.current = 0 }
  }, [!!dragLabel])
  const hover = useRef<ReturnType<typeof setTimeout>>()
  const scroller = useRef<HTMLDivElement>(null)
  const suppress = useRef(false)
  const docked = mode === 'docked'
  const skipRestore = useRef(false)
  /** 连接行单击：停靠态立即切换；浮层态等双击窗口结束再切换。 */
  const scheduleSelect = (id: string): void => {
    clearSelectTimer()
    if (docked) { p.select(id); return }
    selectTimer.current = setTimeout(() => { selectTimer.current = undefined; p.select(id) }, SELECT_DOUBLE_CLICK_MS)
  }
  /** 双击：取消待执行的单击切换，把首次连接动作交给外壳。 */
  const openRow = (id: string): void => { clearSelectTimer(); p.onOpen?.(id) }
  useEffect(() => clearSelectTimer, [])
  /** 打开行菜单的触发元素：菜单内新建连接时复用它的位置作为弹窗锚点。 */
  const menuTrigger = useRef<HTMLElement | null>(null)
  /** 展示 → 收起：树不再常驻，顶栏图标保留为「展开」。 */
  const collapseDrawer = (): void => { setMode('collapsed'); p.dismiss() }
  /** 收起 → 展示：回到左侧常驻停靠，主区让位。 */
  const pinDrawer = (): void => { setMode('docked'); p.dismiss() }
  /** 收起 → 浮层：模式仍是 collapsed，关闭后自然回到收起态。 */
  const floatDrawer = (): void => { setMode('collapsed'); p.show?.() }
  /** 顶栏「终端列表」与停靠图标共用同一状态机，避免两边各自维护 open 造成分裂。 */
  const lastToggle = useRef(0)
  useEffect(() => {
    const sequence = p.toggleSeq ?? 0
    if (!sequence || sequence === lastToggle.current) return
    lastToggle.current = sequence
    if (docked) collapseDrawer()
    else if (p.open) p.dismiss()
    else floatDrawer()
  }, [p.toggleSeq])
  const lastDock = useRef(0)
  useEffect(() => {
    const sequence = p.dockSeq ?? 0
    if (!sequence || sequence === lastDock.current) return
    lastDock.current = sequence
    if (docked) collapseDrawer()
    else pinDrawer()
  }, [p.dockSeq])
  useEffect(() => {
    if (!p.open || docked) return
    skipRestore.current = false
    const previous = document.activeElement as HTMLElement | null
    // 树头默认收起搜索框：浮层打开后把焦点放到首个树头控件，Esc 才能沿抽屉键盘链关闭浮层。
    searchToggleRef.current?.focus()
    return () => { if (!skipRestore.current && previous?.isConnected) previous.focus() }
  }, [p.open, docked])
  const visible = docked || p.open
  const writable = !!p.tree?.writable && p.connected && !busy && p.ready
  type TreeIndex = ReturnType<typeof indexTree>
  const index = useMemo<TreeIndex>(() => p.tree ? indexTree(p.tree.tree) : new Map(), [p.tree?.tree])
  const nodes = useMemo(() => (p.tree?.warning ? undefined : p.tree?.tree.roots) ?? p.rows.map(row => ({ kind: 'connection' as const, serviceId: row.id })), [p.tree?.warning, p.tree?.tree, p.rows])
  // 一次遍历收集已存在的连接，避免每行都对整棵列表做 some。
  const displayNodes = useMemo(() => {
    const known = new Set<string>()
    for (const node of nodes) if (node.kind === 'connection') known.add(node.serviceId)
    for (const key of index.keys()) if (key.startsWith('connection:')) known.add(key.slice('connection:'.length))
    return [...nodes, ...p.rows.filter(row => !known.has(row.id)).map(row => ({ kind: 'connection' as const, serviceId: row.id }))]
  }, [nodes, index, p.rows])
  const rows = useMemo(() => new Map(p.rows.map(row => [row.id, row])), [p.rows])
  // 命中行键后需要它的父级、兄弟与顺序来算 before，预先建索引避免拖拽时重复遍历。
  const dropRows = useMemo(() => {
    const map = new Map<string, { node: TreeNode; parentId: string | null; siblings: TreeNode[]; position: number; depth: number }>()
    const walk = (items: TreeNode[], parentId: string | null, depth: number): void => {
      items.forEach((node, position) => {
        map.set(nodeKey(node), { node, parentId, siblings: items, position, depth })
        if (node.kind === 'folder') walk(node.children, node.id, depth + 1)
      })
    }
    walk(nodes, null, 0)
    return map
  }, [nodes])
  /**
   * 拿起时缓存命中矩形。拿起后源行立即卸载、子树隐藏，行会重排；快照必须与用户
   * 看到的重排后布局一致，所以改用与渲染同源的 flat + 高度算出无空隙布局，
   * 而不是按下前的 DOM 矩形（旧实现会让命中比视觉高出一整行）。
   * 空隙只是 180ms 过渡指示，不参与命中，避免指针—空隙互相推动的抖动。
   */
  const cacheHitRows = (): void => {
    const container = scroller.current
    const refs = drag.current?.refs ?? []
    if (!container || !refs.length) return
    // 飞回动画仍要回到按下前的源槽：先记录那一行的实时位置。
    const source = container.querySelector<HTMLElement>(`[data-tree-row="${nodeKey(refs[0])}"]`)
    if (source) {
      const rect = container.getBoundingClientRect(), box = source.getBoundingClientRect()
      sourceSlot.current = box.top - rect.top + container.scrollTop
    }
    const hidden = new Set<string>()
    for (const ref of refs) collectNodeKeys(ref, hidden)
    hitRows.current = dragHitRows(flat, hidden)
  }
  /** 卡片标题取首个被拖项的名称；多选只显示一项加计数。 */
  const dragName = (refs: NodeRef[]): string => {
    const first = refs[0]
    if (!first) return ''
    if (first.kind === 'folder') {
      const node = dropRows.get(nodeKey(first))?.node
      return node?.kind === 'folder' ? node.name : first.id
    }
    return rows.get(first.serviceId)?.name || first.serviceId
  }
  /** 只在落点真正变化时写状态，避免每帧 pointermove 都触发整棵树重渲染。 */
  const setTarget = (next?: { key: string; zone: DropZone; depth: number }): void => {
    setDropTarget(current => current && next && current.key === next.key && current.zone === next.zone && current.depth === next.depth ? current : next)
  }
  /** 指针坐标换算到滚动内容坐标，再用拿起时的快照命中行并判定分区。 */
  const targetAt = (x: number, y: number): { key: string; zone: DropZone; hit: HitRow } | undefined => {
    const container = scroller.current
    if (!container) return undefined
    const rect = container.getBoundingClientRect()
    if (x < rect.left || x > rect.right) return undefined
    const contentY = y - rect.top + container.scrollTop
    const hit = hitRowAt(hitRows.current, contentY)
    if (!hit) return undefined
    if (hit.key === 'root') return { key: 'root', zone: 'into', hit }
    const fraction = hit.height > 0 ? (contentY - hit.top) / hit.height : 0
    return { key: hit.key, zone: dropZone(fraction, hit.folder), hit }
  }
  // 删除后记录与树节点同时消失，选中态要跟着清掉，避免留下点不动的幽灵选中项。
  const selected = picked.filter(id => rows.has(id) && index.has(nodeKey({ kind: 'connection', serviceId: id })))
  const matches = useMemo(() => new Set(filterTerminals(p.rows, query).map(row => row.id)), [p.rows, query])
  /**
   * 搜索或操作方筛选生效时，目录默认自动展开并禁用拖拽，避免看不到命中项；
   * 筛选期间仍可通过行首箭头或「全部收起」手动收起。
   */
  const filtering = !!query || operator !== 'all'
  useEffect(() => {
    if (dragLabel || edit || menu || filtering) { clearTimeout(hoverTimer.current); hoverTimer.current = undefined; setHoverInfo(undefined) }
  }, [dragLabel, edit, menu, filtering])
  /**
   * 筛选期间文件夹默认全部展开，但允许手动收起：收起状态记在独立的 filterFolded，
   * 不污染持久化的 expanded；筛选结束后自动清空，回到普通态的展开记忆。
   */
  const [filterFolded, setFilterFolded] = useState<string[]>([])
  const isExpanded = (id: string): boolean => folderIsOpen(id, filtering, expanded, filterFolded)
  const folded = (id: string) => {
    if (filtering) setFilterFolded(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id])
    else setExpanded(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id])
  }
  useEffect(() => { if (!filtering) setFilterFolded([]) }, [filtering])
  useEffect(() => { p.onDocked(docked) }, [docked])
  /** 宽度只写这一个变量：抽屉自身与主区左边距都读它，拖拽期间不必重渲染。 */
  const shellRoot = (): HTMLElement | null => root.current?.closest<HTMLElement>('.remote-shell-root') ?? null
  const paintWidth = (next: number): number => {
    const clamped = clampTreeWidth(next, shellRoot()?.clientWidth)
    widthRef.current = clamped
    shellRoot()?.style.setProperty(TREE_WIDTH_VAR, `${clamped}px`)
    return clamped
  }
  /** 落定宽度：变量立即生效，React 状态只为持久化与 aria-valuenow 留档。 */
  const commitWidth = (next: number): void => { setTreeWidth(paintWidth(next)) }
  // 停靠态挂上变量，收起/卸载时摘掉，避免主区留着一条旧的左边距。
  useEffect(() => {
    const host = shellRoot()
    if (!docked || !host) { host?.style.removeProperty(TREE_WIDTH_VAR); return }
    host.style.setProperty(TREE_WIDTH_VAR, `${widthRef.current}px`)
    if (typeof ResizeObserver === 'undefined') return () => host.style.removeProperty(TREE_WIDTH_VAR)
    // 容器变窄时按新的可用宽度重新钳制，别让侧栏把终端挤成一条缝。
    const observer = new ResizeObserver(() => paintWidth(widthRef.current))
    observer.observe(host)
    return () => { observer.disconnect(); host.style.removeProperty(TREE_WIDTH_VAR) }
  }, [docked])
  // 偏好异步到位（或键盘调整）后，把状态里的宽度落到变量上。
  useEffect(() => { if (docked) { widthRef.current = treeWidth; shellRoot()?.style.setProperty(TREE_WIDTH_VAR, `${treeWidth}px`) } }, [treeWidth, docked])
  // 拖拽：按下记录起点，移动只改变量，松手才提交状态并触发保存。
  // body 光标恢复交给 beginBodyDrag 的引用计数句柄：卸载、pointercancel、异常都能收尾。
  const dragGuard = useRef<BodyDragHandle | undefined>(undefined)
  useEffect(() => {
    if (!resizing) return
    const move = (event: PointerEvent): void => {
      const start = resizeStart.current
      if (start) paintWidth(start.width + event.clientX - start.x)
    }
    const end = (): void => {
      resizeStart.current = undefined
      dragGuard.current?.release()
      dragGuard.current = undefined
      setResizing(false)
      setTreeWidth(widthRef.current)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      // 组件先卸载、指针后抬起：cleanup 必须自己把 body 恢复掉。
      dragGuard.current?.release()
      dragGuard.current = undefined
    }
  }, [resizing])
  const beginResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!docked) return
    // 不清 pointerdown 的默认行为：保持焦点与双击复位可用；拖拽期间靠 user-select:none 防选中。
    event.stopPropagation()
    resizeStart.current = { x: event.clientX, width: widthRef.current }
    dragGuard.current?.release()
    dragGuard.current = beginBodyDrag('col-resize')
    setResizing(true)
  }
  /** 键盘等价操作：左右各 16px（Shift 48），Home/Enter 回到默认宽度。 */
  const resizeKeys = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 48 : 16
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      commitWidth(widthRef.current + (event.key === 'ArrowRight' ? step : -step))
    } else if (event.key === 'Home' || event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      commitWidth(TREE_WIDTH_DEFAULT)
    }
  }
  useEffect(() => {
    if (!p.ready || hydrated.current) return
    hydrated.current = true
    // 旧文件里的 auto / pinned / floating 在这里再兜底一次，避免异常 props 把状态机带偏。
    if (p.preferences) { saved.current = JSON.stringify(p.preferences); setMode(migrateListMode(p.preferences.mode)); setExpanded(p.preferences.expanded); setTreeWidth(clampTreeWidth(p.preferences.width)) }
  }, [p.ready, p.preferences])
  const saved = useRef('')
  useEffect(() => {
    if (!p.ready || !hydrated.current) return
    const prefs = { mode, expanded, width: treeWidth }, serialized = JSON.stringify(prefs)
    if (!saved.current) { saved.current = serialized; return }
    if (saved.current === serialized) return
    const timer = setTimeout(() => { void p.savePreferences(prefs).then(() => { saved.current = serialized }).catch(err => setError(String(err))) }, 180)
    return () => clearTimeout(timer)
  }, [mode, expanded, treeWidth, p.ready])
  // 筛选变化后可见顺序也变了，锚点继续保留会让 Shift 选择跨到用户看不到的行。
  useEffect(() => { setPicked([]); setAnchor(undefined) }, [query, operator])
  // 取消拖拽只清拖拽状态，不碰点击抑制位；抑制位的放行统一收敛到 releaseSuppress。
  const cancelDrag = (): void => {
    clearTimeout(hover.current); clearTimeout(settleTimer.current); clearTimeout(cardTimer.current); clearTimeout(pulseTimer.current)
    drag.current = undefined
    drop.current = undefined
    rowDrag.reset()
    hitRows.current = []
    setDropTarget(undefined)
    setDragLabel('')
    setSettling(false)
    setPulseKey('')
    setCard(undefined)
  }
  /** 取消时卡片 220ms 飞回源槽，全程不发 move。 */
  const flyBack = (): void => {
    const node = cardRef.current
    const container = scroller.current
    const sourceTop = sourceSlot.current
    // 命中快照已改为拿起后的布局（不含源行），飞回位置单独取按下前的源槽。
    if (!node || !container || sourceTop === undefined) { setCard(undefined); return }
    const box = node.getBoundingClientRect(), rect = container.getBoundingClientRect()
    const left = rect.left + 8, top = rect.top + sourceTop - container.scrollTop
    setCard(current => current ? { ...current, phase: 'returning', flight: { x: left - box.left, y: top - box.top } } : current)
    clearTimeout(cardTimer.current)
    cardTimer.current = setTimeout(() => setCard(undefined), FLY_BACK_MS)
  }
  /**
   * 松手/取消后先合拢空隙，保留 180ms 位移过渡再撤掉拖拽样式。
   * settle=false 用于从未进入拖拽会话的指针释放（例如右键菜单），
   * 否则会闪一下拖拽布局，让「右键不进入拖拽态」名存实亡。
   */
  const resetDragVisual = (settle = true): void => {
    drag.current = undefined
    drop.current = undefined
    rowDrag.reset()
    clearTimeout(hover.current)
    setDropTarget(undefined)
    setDragLabel('')
    setSettling(settle)
    clearTimeout(settleTimer.current)
    if (settle) settleTimer.current = setTimeout(() => setSettling(false), GAP_MS)
  }
  /** Esc / 失焦 / pointercancel 走同一条取消动画；没有进行中的拖拽时不动状态。 */
  const abortDrag = (): void => { if (!drag.current) return; flyBack(); resetDragVisual() }
  /** 拖拽后浏览器仍会派发 click：本轮事件（含 click）结束后再统一放行。 */
  const releaseSuppress = (): void => { if (!suppress.current) return; setTimeout(() => { suppress.current = false }, 0) }
  useEffect(() => { cancelDrag(); clearSelectTimer() }, [p.tree?.tree.revision, visible])
  // 拖拽是否复位不能依赖指针仍在面板内：指针拖出面板或插件容器后，pointerup 可能落到别处。
  // 窗口级监听只做取消与抑制位复位，绝不提交落点；落点始终由 endDrag 用命中复核判定。
  useEffect(() => {
    const cancel = (): void => { abortDrag(); releaseSuppress() }
    const outside = (event: PointerEvent): void => { if (!root.current?.contains(event.target as Node)) cancel() }
    window.addEventListener('blur', cancel)
    window.addEventListener('pointerup', outside)
    window.addEventListener('pointercancel', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('pointerup', outside)
      window.removeEventListener('pointercancel', cancel)
      clearTimeout(hover.current)
    }
  }, [])
  // 拖拽取消挂到 window，焦点在面板外也能用 Esc 结束；Esc 保留抑制位，等指针释放时统一放行。
  useEffect(() => {
    if (!dragLabel) return
    const cancel = (event: KeyboardEvent): void => { if (event.key !== 'Escape') return; event.preventDefault(); abortDrag() }
    window.addEventListener('keydown', cancel)
    return () => window.removeEventListener('keydown', cancel)
  }, [!!dragLabel])
  // 指针离开行与根投放区后只作废落点；状态行与边缘滚动反馈保留到抖动结束。
  useEffect(() => {
    if (!dragLabel) return
    const clear = (event: PointerEvent): void => {
      if (targetAt(event.clientX, event.clientY)) return
      drop.current = undefined
      setTarget(undefined)
    }
    window.addEventListener('pointermove', clear)
    return () => window.removeEventListener('pointermove', clear)
  }, [!!dragLabel])
  const run = async (action: string, params: Record<string, unknown>): Promise<boolean> => {
    if (!writable || !p.tree) return false
    setBusy(true); setError(''); setEditError('')
    // 连接改名采用「后写覆盖」：不比对 expectedRevision，也不改变树 revision。
    // 否则两个窗口先后改名会互相打回，用户刚输入的名称被丢弃。
    const payload = action === 'renameConnection' ? params : { ...params, expectedRevision: p.tree.tree.revision }
    try {
      const reply = await p.request(`workspace-tree-${action}`, payload)
      if (reply.error) throw new Error(reply.error)
      setMoving(undefined); setEdit(undefined)
      return true
    } catch (err) {
      // 输入相关错误贴着编辑行；其余仍走底部提示。
      const mapped = treeErrorText(String(err))
      setEditError(mapped.input ? mapped.text : '')
      setError(mapped.input ? '' : mapped.text)
      try {
        // get 不再触发 roster 广播；这次点对点回复里的 connectionTree 由控制层直接落本地快照。
        await p.request('workspace-tree-get')
      } catch {
        // 刷新失败不影响已经展示的校验提示。
      }
      return false
    }
    finally { setBusy(false) }
  }
  const beginCreate = (parentId: string | null, depth: number): void => {
    if (!writable) return
    setError(''); setEditError(''); editBusy.current = false
    if (parentId) setExpanded(current => current.includes(parentId) ? current : [...current, parentId])
    setEdit({ mode: 'create', kind: 'folder', parentId, depth, value: DEFAULT_FOLDER_NAME })
  }
  const beginRename = (kind: 'folder' | 'connection', id: string, parentId: string | null, depth: number, value: string): void => {
    if (!writable) return
    setError(''); setEditError(''); editBusy.current = false
    setEdit({ mode: 'rename', kind, id, parentId, depth, value })
  }
  const cancelEdit = (): void => { editBusy.current = false; setEditError(''); setEdit(undefined) }
  const submitEdit = async (): Promise<void> => {
    if (!edit || editBusy.current) return
    const name = normalizeName(edit.value)
    if (!name) { cancelEdit(); return }
    editBusy.current = true
    const ok = await run(edit.kind === 'connection' ? 'renameConnection' : edit.mode === 'rename' ? 'renameFolder' : 'createFolder', { id: edit.id, parentId: edit.parentId, name })
    // 失败时保留编辑行（重名、revision 冲突），由 run 刷新树后重试。
    if (!ok) editBusy.current = false
  }
  const editRow = (state: InlineEdit): React.ReactElement => h(InlineFolderEditRow, {
    key: `edit:${state.mode}:${state.id ?? state.parentId ?? 'root'}`,
    depth: state.depth,
    kind: state.kind,
    value: state.value,
    busy,
    error: editError,
    // 输入即做 NFC + 码点截断，超长时在编辑行给出提示（与提交校验共用同一上限）。
    onChange: (value: string) => {
      const next = clampName(value), hint = state.kind === 'connection' ? CONNECTION_NAME_LENGTH_HINT : NAME_LENGTH_HINT
      setEdit(current => current ? { ...current, value: next.name } : current)
      setEditError(current => next.truncated ? hint : current === NAME_LENGTH_HINT || current === CONNECTION_NAME_LENGTH_HINT ? '' : current)
    },
    onCommit: () => { void submitEdit() },
    onCancel: cancelEdit,
  })
  const attemptMove = (refs: NodeRef[], target: Drop) => {
    if (!p.tree) return
    try {
      const next = moveNodes(p.tree.tree, refs, target.parentId, target.before)
      if (JSON.stringify(next.roots) !== JSON.stringify(p.tree.tree.roots)) void run('move', { nodes: refs, parentId: target.parentId, before: target.before })
    } catch (err) { setError(treeErrorText(String(err)).text) }
  }
  /**
   * 指针坐标统一走拿起时缓存的矩形：行在过渡中，实时矩形会让落点抖动；
   * 指针事件只会回到源行（捕获后尤其如此），用 currentTarget 的矩形会永远是源行。
   */
  const trackDrop = (event: React.PointerEvent): void => {
    const refs = drag.current?.refs
    if (!refs || !rowDrag.track(event)) return
    point.current = { x: event.clientX, y: event.clientY }
    const panel = panelRef.current?.getBoundingClientRect()
    if (panel) {
      cardPos.current = cardPlacement(point.current, { left: panel.left, width: panel.width })
      if (cardRef.current) {
        cardRef.current.style.left = `${cardPos.current.left}px`
        cardRef.current.style.top = `${cardPos.current.top}px`
      }
    }
    const hit = targetAt(event.clientX, event.clientY)
    const row = hit && hit.key !== 'root' ? dropRows.get(hit.key) : undefined
    if (!hit || (hit.key !== 'root' && !row)) { drop.current = undefined; setTarget(undefined); return }
    if (!row) {
      drop.current = { parentId: null, before: null, key: 'root', zone: 'into' }
      setTarget({ key: 'root', zone: 'into', depth: 0 })
      setDragLabel('移到根目录末尾')
      return
    }
    const movingKeys = new Set(refs.map(nodeKey))
    const inside = hit.zone === 'into' && row.node.kind === 'folder'
    let next: TreeNode | null = null
    if (!inside) for (let at = row.position + 1; at < row.siblings.length; at++) { const item = row.siblings[at]; if (!movingKeys.has(nodeKey(item))) { next = item; break } }
    const target: Drop = { parentId: row.node.kind === 'folder' && inside ? row.node.id : row.parentId, before: inside ? null : hit.zone === 'before' ? row.node : next, key: hit.key, zone: inside ? 'into' : hit.zone }
    // 轻量校验复用已算好的 index，避免每次 pointermove 复制整棵树；真正移动在松手时做一次。
    const allowed = !p.tree || canMoveNodes(p.tree.tree, refs, target.parentId, target.before, index)
    if (allowed) {
      drop.current = target
      setTarget({ key: hit.key, zone: inside ? 'into' : hit.zone, depth: inside ? row.depth + 1 : row.depth })
      setDragLabel(dropLabel(inside ? 'into' : hit.zone, row.node.kind === 'folder' ? row.node.name : rows.get(row.node.serviceId)?.name || row.node.serviceId))
    } else {
      drop.current = undefined
      setTarget(undefined)
      setDragLabel('此处不能放置')
    }
    clearTimeout(hover.current)
    const expandId = inside && row.node.kind === 'folder' ? row.node.id : undefined
    if (expandId && !expanded.includes(expandId)) hover.current = setTimeout(() => setExpanded(current => current.includes(expandId) ? current : [...current, expandId]), HOVER_EXPAND)
    const scroll = scroller.current
    if (scroll) { const rect = scroll.getBoundingClientRect(); edgeScroll.current = event.clientY < rect.top + EDGE_SCROLL ? -EDGE_SCROLL_STEP : event.clientY > rect.bottom - EDGE_SCROLL ? EDGE_SCROLL_STEP : 0 }
  }
  /** 松手时用命中快照复核落点：遮罩、搜索框或空白处一律取消。 */
  const endDrag = (event: React.PointerEvent): void => {
    const refs = drag.current?.refs
    const wasActive = rowDrag.active()
    const hit = wasActive ? targetAt(event.clientX, event.clientY) : undefined
    const target = confirmDrop(drop.current, hit ? { key: hit.key, zone: drop.current?.zone === 'into' ? 'into' : hit.zone } : undefined)
    if (wasActive && refs && target) {
      attemptMove(refs, target)
      setCard(current => current ? { ...current, phase: 'settling' } : current)
      setPulseKey(target.key)
      clearTimeout(pulseTimer.current)
      pulseTimer.current = setTimeout(() => setPulseKey(''), 600)
      clearTimeout(cardTimer.current)
      cardTimer.current = setTimeout(() => setCard(undefined), SETTLE_MS)
    } else if (wasActive) {
      flyBack()
    }
    resetDragVisual(wasActive)
    // 拖拽后浏览器仍会派发 click；与其它取消路径共用同一处延时放行。
    releaseSuppress()
  }
  const terminalsIn = (node: TreeNode): string[] => node.kind === 'connection' ? [node.serviceId] : node.children.flatMap(terminalsIn)
  const closeNode = (node: TreeNode): void => {
    const ids = terminalsIn(node)
    if (p.connected && ids.length) p.closeTerminals(ids)
  }
  /** 删除分组先确认影响面：默认只删分组，连同子项必须二次确认。 */
  const deleteFolder = (node: TreeNode): void => {
    if (node.kind === 'folder' && p.tree) setFolderDelete({ node, stage: 'choose', revision: p.tree.tree.revision })
  }
  // 影响文案来自打开时的旧节点；其它窗口改动树后必须重新确认，不能按旧快照删除。
  useEffect(() => {
    setFolderDelete(current => current && current.revision !== p.tree?.tree.revision ? undefined : current)
  }, [p.tree?.tree.revision])
  // 其它视口删除或移动编辑目标后，隐藏的编辑行不能继续占用 Esc 等交互状态。
  useEffect(() => {
    if (!edit) return
    const key = edit.mode === 'create' ? `folder:${edit.parentId}` : nodeKey(edit.kind === 'folder' ? { kind: 'folder', id: edit.id! } : { kind: 'connection', serviceId: edit.id! })
    const valid = edit.mode === 'create' ? edit.parentId === null || index.has(key) : index.get(key)?.parentId === edit.parentId
    if (valid) return
    editBusy.current = false
    setEditError('')
    setEdit(undefined)
  }, [edit, index, p.tree?.tree.revision])
  const commitFolderDelete = (withChildren: boolean): void => {
    const target = folderDelete
    if (!target || target.node.kind !== 'folder' || target.revision !== p.tree?.tree.revision) return
    setFolderDelete(undefined)
    void run('deleteFolder', { id: target.node.id, withChildren })
  }
  const folderOptions: { id: string; label: string }[] = [{ id: '', label: '根目录' }]
  const gather = (items: TreeNode[], path = '') => items.forEach(node => { if (node.kind === 'folder') { const name = path ? `${path} / ${node.name}` : node.name; folderOptions.push({ id: node.id, label: name }); gather(node.children, name) } })
  gather(nodes)
  /** 拖走文件夹时整棵子树一起隐藏，避免子项留在原位错位。 */
  const collectNodeKeys = (ref: NodeRef, out: Set<string>): void => {
    out.add(nodeKey(ref))
    const node = dropRows.get(nodeKey(ref))?.node
    if (node?.kind === 'folder') for (const child of node.children) collectNodeKeys(child, out)
  }
  /** 空隙插入位置：移入与放到之后都排在目标行后面。 */
  const gapIndexFor = (items: FlatItem[], target: { key: string; zone: DropZone }): number => {
    if (target.key === 'root') return items.length
    const at = items.findIndex(item => item.key === target.key)
    if (at < 0) return -1
    return target.zone === 'before' ? at : at + 1
  }
  // 先拍扁成可见行，拖拽布局与空隙位置都基于同一份顺序。
  /** 递归收集全部文件夹 id：一键展开/收起只用直接遍历，不递归显示层级。 */
  const allFolderIds = useMemo(() => {
    const out: string[] = []
    const gather = (items: TreeNode[]): void => items.forEach(node => { if (node.kind === 'folder') { out.push(node.id); gather(node.children) } })
    gather(displayNodes)
    return out
  }, [displayNodes])
  const expandAllFolders = (): void => { filtering ? setFilterFolded([]) : setExpanded(allFolderIds) }
  const collapseAllFolders = (): void => { filtering ? setFilterFolded([...allFolderIds]) : setExpanded([]) }
  /** 全部文件夹是否已展开：决定行尾单图标按钮的动作与朝向。 */
  const allFoldersOpen = allFolderIds.length > 0 && allFolderIds.every(id => isExpanded(id))
  const anyFolderOpen = allFolderIds.some(id => isExpanded(id))
  const flat = useMemo<FlatItem[]>(() => {
    const out: FlatItem[] = []
    const needle = query.trim().toLowerCase()
    const entryName = (entry: TreeNode): string => entry.kind === 'folder' ? entry.name : rows.get(entry.serviceId)?.name || entry.serviceId
    /**
     * 搜索与操作方筛选同时作用：
     * - 连接：必须先满足操作方；有关键词时再要求自身命中或祖先路径命中（保留旧的路径搜索）。
     * - 目录：有关键词时按自身名称/路径或后代命中保留；只有操作方筛选时必须有命中的后代。
     */
    const keep = (entry: TreeNode, entryPath: string): boolean => {
      if (entry.kind === 'connection') {
        const matched = matches.has(entry.serviceId) || (!!needle && entryPath.toLowerCase().includes(needle))
        return operatorMatches(rows.get(entry.serviceId)?.mode, operator) && (!query || matched)
      }
      const self = !!needle && (entryPath.toLowerCase().includes(needle) || entry.name.toLowerCase().includes(needle))
      const descendants = entry.children.some(child => keep(child, `${entryPath} / ${entryName(child)}`))
      return query ? self || descendants : operator !== 'all' ? descendants : true
    }
    const walk = (items: TreeNode[], parentId: string | null, depth: number, path: string): void => {
      for (const node of items) {
        const folder = node.kind === 'folder', row = !folder ? rows.get(node.serviceId) : undefined
        const name = folder ? node.name : row?.name || node.serviceId
        const fullPath = [path, name].filter(Boolean).join(' / ')
        if (filtering && !keep(node, fullPath)) continue
        const renaming = !!edit && edit.mode === 'rename' && edit.kind === (folder ? 'folder' : 'connection') && edit.id === (folder ? node.id : node.serviceId)
        out.push({ key: folder ? `folder:${node.id}` : `connection:${node.serviceId}`, node, depth, parentId, fullPath, kind: renaming ? 'edit' : folder ? 'folder' : 'connection', edit: renaming ? edit : undefined })
        if (folder && isExpanded(node.id)) walk(node.children, node.id, depth + 1, fullPath)
        const createHere = folder && !!edit && edit.mode === 'create' && edit.parentId === node.id
        if (createHere) out.push({ key: 'edit:create:' + edit!.parentId, depth: depth + 1, parentId: edit!.parentId, fullPath: '', kind: 'edit', edit: edit! })
      }
      if (parentId === null && edit && edit.mode === 'create' && edit.parentId === null) {
        out.push({ key: 'edit:create:root', depth, parentId: null, fullPath: '', kind: 'edit', edit })
      }
    }
    walk(displayNodes, null, 0, '')
    return out
  }, [displayNodes, rows, query, operator, filtering, expanded, filterFolded, edit, matches])
  /** 可勾选连接的可见顺序：文件夹、来源缺失与未保存行都不参与 Shift 连选。 */
  const selectableIds = useMemo(() => flat.flatMap(item => {
    if (item.kind !== 'connection' || !item.node || item.node.kind !== 'connection') return []
    return rows.has(item.node.serviceId) && index.has(item.key) ? [item.node.serviceId] : []
  }), [flat, rows, index])
  /** 统一处理勾选、Ctrl 切换与 Shift 连选；selected 已过滤掉被删除的 id。 */
  const pick = (id: string, event?: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): void => {
    const result = pickConnections({
      order: selectableIds,
      selected,
      anchor,
      target: id,
      range: !!event?.shiftKey,
      additive: !!event?.ctrlKey || !!event?.metaKey,
    })
    setPicked(result.selected)
    setAnchor(result.anchor)
  }
  // 拖拽悬停展开会插入子树行；布局提交后必须刷新命中快照，不能继续命中旧坐标。
  useIsomorphicLayoutEffect(() => {
    if (drag.current?.refs.length) cacheHitRows()
  }, [expanded])
  const rowElement = (item: FlatItem): React.ReactElement => {
    if (item.kind === 'edit' && item.edit) return editRow(item.edit)
    const node = item.node as TreeNode
    const folder = node.kind === 'folder'
    const row = !folder ? rows.get(node.serviceId) : undefined
    const serviceId = node.kind === 'connection' ? node.serviceId : ''
    const displayName = folder ? node.name : row?.name || item.key
    const open = folder && isExpanded(node.id)
    const refs: NodeRef[] = !folder && selected.includes(serviceId) ? selected.map(id => ({ kind: 'connection', serviceId: id })) : [node]
    // SSH / Docker（含本机引擎）/ 宿主覆盖层（FinOS）都可编辑配置。
    const editable = !folder && !!row && writable && canEditConnection(row, p.editableKind)
    // 只有保存型 SSH / Docker 记录能克隆；覆盖层类型不显示，避免点击后才报不支持。
    const cloneable = !!p.onClone && !folder && canCloneConnection(row)
    // 连接行悬停时出现编辑/删除；文件夹行保留垃圾桶，其余动作仍在右键菜单。
    const menuItems = () => buildRowMenu({
      folder, writable, connected: p.connected, depth: item.depth,
      childCount: folder ? node.children.length : 0,
      terminalCount: folder ? terminalsIn(node).length : (row ? 1 : 0),
      active: !folder && p.active === serviceId,
      hasRow: !folder && !!row,
      editable, cloneable, maxDepth: MAX_CHILD_DEPTH,
      actions: {
        // 右键文件夹直接给两项：新建连接带目标分组打开统一弹窗，新建文件夹就地起名。
        createConnection: () => {
          if (node.kind !== 'folder') return
          const path = nearestGroupPath(index, nodeKey(node))
          const trigger = menuTrigger.current
          if (p.createInFolder) p.createInFolder(node.id, path, trigger)
          else p.create(trigger)
        },
        createFolder: () => { if (node.kind === 'folder') beginCreate(node.id, item.depth + 1) },
        rename: () => beginRename(folder ? 'folder' : 'connection', folder ? node.id : node.serviceId, folder ? (index.get(`folder:${node.id}`)?.parentId ?? item.parentId) : item.parentId, item.depth, displayName),
        close: () => closeNode(node),
        removeFolder: () => deleteFolder(node),
        split: () => { skipRestore.current = true; p.split(serviceId) },
        edit: () => p.onEdit?.(serviceId),
        clone: () => p.onClone?.(serviceId),
      },
    })
    const openMenu = (trigger: HTMLElement, x: number, y: number): void => {
      p.onInteract()
      menuTrigger.current = trigger
      // 指针/矩形坐标可能是小数，取整后再定位，避免菜单文字落在半像素上。
      setMenu({ x: Math.round(x), y: Math.round(y), title: displayName, trigger, items: menuItems() })
    }
    return h(ConnectionTreeRow, { rowKey: item.key, parentKey: item.parentId ?? '', depth: item.depth, folder, name: displayName, fullPath: item.fullPath, highlight: query.trim(), open: folder ? open : undefined, count: folder ? node.children.length : undefined, active: !folder && p.active === serviceId, checked: !folder && selected.includes(serviceId), row, known: index.has(item.key), canDrag: writable && !filtering && index.has(item.key), dropKey: dropTarget?.key ?? '', onActivate: () => { if (suppress.current) return; if (folder) { p.onInteract(); folded(node.id) } else if (row) { setAnchor(serviceId); skipRestore.current = true; scheduleSelect(serviceId) } }, onOpen: folder || !row ? undefined : () => { if (suppress.current) return; skipRestore.current = true; openRow(serviceId) }, onCheck: (event: React.MouseEvent) => pick(serviceId, event), onContextMenu: (event: React.MouseEvent) => { const trigger = event.currentTarget as HTMLElement; openMenu(trigger, event.clientX, event.clientY) }, onMenuKey: (trigger: HTMLElement) => { const rect = trigger.getBoundingClientRect(); openMenu(trigger, rect.left + 14, rect.bottom) }, onHoverStart: folder || !row ? undefined : (anchor: HTMLElement) => { if (!suppress.current) scheduleHover(row, displayName, item.fullPath, anchor) }, onHoverEnd: folder ? undefined : clearHover, onPointerDown: (event: React.PointerEvent) => { clearHover(); setMenu(undefined); if (rowDrag.start(event)) drag.current = { refs } }, onEdit: folder ? undefined : () => p.onEdit?.(serviceId), onDisconnect: folder ? undefined : () => closeNode(node), canEdit: editable, canDisconnect: !folder && !!row && p.connected && rowCanDisconnect(row.status), canDelete: !folder && writable, onDelete: folder ? () => deleteFolder(node) : () => { p.deleteConnections([serviceId], [row?.name || item.key]) } })
  }
  // 拖拽：隐藏被拖行（文件夹连同子树），按可见顺序算空隙与每行 y。
  const dragRefs = drag.current?.refs
  const dragging = !!dragLabel && !!dragRefs
  const hiddenKeys = new Set<string>()
  if (dragging && dragRefs) for (const ref of dragRefs) collectNodeKeys(ref, hiddenKeys)
  const shown = dragging ? flat.filter(item => !hiddenKeys.has(item.key)) : flat
  const heightOf = (item: FlatItem): number => {
    if (item.kind === 'folder') return ROW_HEIGHT
    if (item.kind === 'connection') return CONNECTION_ROW_HEIGHT
    return item.edit?.kind === 'connection' ? CONNECTION_ROW_HEIGHT : ROW_HEIGHT
  }
  const heights = shown.map(heightOf)
  const gapIndex = dragging && dropTarget ? gapIndexFor(shown, dropTarget) : -1
  // 落位指示固定为一条扁槽：条数改由卡片角标表达，避免空隙遮住下方分组。
  const gapHeight = dragging ? GAP_INDICATOR_HEIGHT : 0
  const layout = gapLayout(heights, gapIndex, gapHeight)
  const dragActive = dragging || settling
  // 拖拽开启后等一帧再打开过渡：首帧从 top 切换到位移基准，不能触发动画。
  useEffect(() => {
    if (!dragActive) { setRowMotion(false); return }
    const frame = requestAnimationFrame(() => setRowMotion(true))
    return () => cancelAnimationFrame(frame)
  }, [dragActive])
  const interaction = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      // 删除确认是最上层：先关确认框，再关菜单，最后才收起抽屉。
      if (folderDelete) { event.stopPropagation(); setFolderDelete(undefined); return }
      if (menu) { event.stopPropagation(); setMenu(undefined); return }
      // 分层处理：只有当前所有层级都为空时才关闭抽屉，移动态/编辑态按 Esc 不应连带关掉面板。
      const layer = escapeTarget({ dragging: !!dragLabel, editing: !!edit, moving: !!moving, docked })
      event.stopPropagation()
      if (layer === 'drag') abortDrag()
      else if (layer === 'edit') cancelEdit()
      else if (layer === 'moving') setMoving(undefined)
      else if (layer === 'drawer') p.dismiss()
      return
    }
    const tag = (event.target as HTMLElement).tagName
    if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) {
      const key = (event.target as HTMLElement).closest('[data-tree-row]')?.getAttribute('data-tree-row')
      const location = key ? index.get(key) : undefined
      if (location?.node.kind === 'folder') {
        const id = location.node.id
        if (event.key === 'ArrowRight' && !expanded.includes(id) || event.key === 'ArrowLeft' && expanded.includes(id)) folded(id)
      }
      event.preventDefault()
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) {
      const choices = [...(root.current?.querySelectorAll<HTMLButtonElement>('[data-terminal-choice],button[aria-expanded]') ?? [])]
      moveTreeFocus(choices, document.activeElement, event.key === 'ArrowDown' ? 1 : -1)
      event.preventDefault()
    }
  }
  const closeHeadMenu = (restore = false): void => {
    const current = headMenu
    setHeadMenu(undefined)
    if (restore && current) (current === 'filter' ? filterToggleRef : newToggleRef).current?.focus()
  }
  const onHeadMenuKeyDown = (event: React.KeyboardEvent): void => {
    const buttons = [...(headPopRef.current?.querySelectorAll<HTMLButtonElement>('[data-head-menu-item]') ?? [])]
    popoverKeyDown(event, buttons, document.activeElement, buttons.map(item => item.disabled), () => closeHeadMenu(true))
  }
  const onTitlebarKeyDown = (event: React.KeyboardEvent): void => {
    if (headMenu && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeHeadMenu(true) }
  }
  const toggleSearch = (): void => {
    setHeadMenu(undefined)
    if (searchOpen) { setQuery(''); setSearchOpen(false) } else setSearchOpen(true)
  }
  const closeSearch = (): void => { setQuery(''); setSearchOpen(false); searchToggleRef.current?.focus() }
  // 浮层在收起态下临时查看：宽度按面板常规宽度，高度由内容决定；
  // 圆角/双层阴影/30% 遮罩全部复用 dialog-kit 的浮动壳，不另造数值。
  const panel = h('section', { ref: panelRef, className: docked ? 'remote-chrome' : 're-dialog remote-chrome', 'aria-label': '连接分组', 'data-drawer-panel': docked ? 'docked' : visible ? 'floating' : 'collapsed', 'data-shell': docked ? undefined : 'floating', onPointerDown: p.onInteract, style: {
      position: 'relative',
      // 宽度与停靠态同一量级；高度由内容决定，视口上限交给浮层留白。
      width: docked ? '100%' : 'min(320px, 100%)',
      height: docked ? '100%' : 'auto',
      maxHeight: docked ? undefined : '100%',
      display: visible ? 'flex' : 'none', flexDirection: 'column', gap: 6, padding: 8, boxSizing: 'border-box',
      color: colors.text,
      // 浮层的圆角/阴影/背景由 dialog-kit 的 re-dialog[data-shell=floating] 提供。
      border: docked ? 'none' : undefined,
      borderRight: docked ? `1px solid ${colors.border}` : undefined,
      // 覆盖 grid 子项默认的内容最小高度，让 maxHeight 仍能把长树钳制在视口内。
      minHeight: 0,
      // 浮层壳默认裁切溢出；树头筛选/新建浮层要越过面板底边显示。
      overflow: docked ? undefined : 'visible',
    } },
      h(TreeHoverStyle),
      h(DragStyle),
      h('style', {}, TREE_HEADER_CSS),
      h('div', { ref: headRef, 'data-tree-head': true, style: { display: 'flex', flexDirection: 'column', flex: 'none', minWidth: 0, padding: '8px 10px 0' } },
        h('div', { 'data-tree-titlebar': true, className: 'th-row', onKeyDown: onTitlebarKeyDown },
          h('div', { className: 'th-title' },
            h('strong', { style: { fontSize: 13.5, fontWeight: 600, lineHeight: '18px', letterSpacing: '.005em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 'none' } }, '连接'),
            h('span', { 'data-tree-count': true, className: 'th-count' }, p.rows.length)),
          h('div', { 'data-tree-tools': true, className: 'th-tools' },
            h('button', {
              ref: searchToggleRef, type: 'button', className: `th-btn${searchOpen ? ' on' : ''}`, 'data-tree-search-toggle': true,
              'aria-label': searchOpen ? '收起搜索' : '搜索连接', 'aria-expanded': searchOpen, title: searchOpen ? '收起搜索' : '搜索连接',
              onClick: toggleSearch,
            }, h(IconSearch, { size: 15 })),
            h('button', {
              ref: filterToggleRef, type: 'button', className: `th-btn${headMenu === 'filter' ? ' on' : ''}${operator !== 'all' && headMenu !== 'filter' ? ' on' : ''}`,
              'data-tree-filter-toggle': true, 'aria-label': '筛选操作方', title: '筛选操作方', 'aria-haspopup': 'menu', 'aria-expanded': headMenu === 'filter',
              onClick: () => setHeadMenu(current => current === 'filter' ? undefined : 'filter'),
            }, HeadFilterGlyph),
            h('button', {
              ref: newToggleRef, type: 'button', className: `th-new${headMenu === 'new' ? ' on' : ''}`, 'data-tree-new-toggle': true,
              'aria-label': '新建菜单', title: '新建连接、文件夹与折叠', 'aria-haspopup': 'menu', 'aria-expanded': headMenu === 'new',
              onClick: () => setHeadMenu(current => current === 'new' ? undefined : 'new'),
            }, HeadPlusGlyph, '新建', HeadChevronGlyph)),
          headMenu === 'filter' ? h('div', {
            ref: headPopRef, className: 'th-pop th-pop-filter', role: 'menu', 'aria-label': '按操作方筛选', 'data-head-menu': 'filter', 'data-tree-filter-menu': true, onKeyDown: onHeadMenuKeyDown,
          },
            h('div', { className: 'th-pop-title' }, '操作方筛选'),
            ...OPERATOR_FILTERS.map(item => {
              const selected = operator === item.id
              return h('button', {
                key: item.id, type: 'button', role: 'menuitemradio', 'aria-checked': selected, 'data-head-menu-item': item.id, 'data-operator-filter': item.id,
                className: `th-pop-item${selected ? ' on' : ''}`, title: item.title,
                onClick: () => { setOperator(item.id); setHeadMenu(undefined); filterToggleRef.current?.focus() },
              },
                h('span', { className: `th-pop-mark ${item.id}`, 'aria-hidden': true }, item.id === 'ai' ? 'AI' : item.id === 'human' ? h(IconUser, { size: 12 }) : h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }, h('path', { d: 'M2.6 4.4h10.8M2.6 8h10.8M2.6 11.6h10.8' }))),
                h('span', { className: 'th-pop-label' }, item.label),
                h('span', { className: 'th-pop-count' }, operatorCounts[item.id]),
                selected ? h('span', { className: 'th-pop-check', 'aria-hidden': true }, h(IconCheck, { size: 11 })) : null)
            })) : headMenu === 'new' ? h('div', {
            ref: headPopRef, className: 'th-pop th-pop-new', role: 'menu', 'aria-label': '新建与折叠', 'data-head-menu': 'new', 'data-tree-new-menu': true, onKeyDown: onHeadMenuKeyDown,
          },
            h('button', {
              type: 'button', role: 'menuitem', 'data-head-menu-item': 'newConnection', className: 'th-pop-item',
              disabled: !p.connected || p.busy, title: !p.connected ? '连接服务不可用' : undefined,
              onClick: () => { setHeadMenu(undefined); p.create(newToggleRef.current) },
            }, h(IconTerminal, { size: 14 }), h('span', { className: 'th-pop-label' }, '新建连接')),
            h('button', {
              type: 'button', role: 'menuitem', 'data-head-menu-item': 'newFolder', className: 'th-pop-item',
              disabled: !writable, title: !writable ? '只读连接树' : undefined,
              onClick: () => { setHeadMenu(undefined); beginCreate(null, 0) },
            }, HeadFolderPlusGlyph, h('span', { className: 'th-pop-label' }, '新建文件夹')),
            h('div', { className: 'th-pop-sep', role: 'separator' }),
            h('button', {
              type: 'button', role: 'menuitem', 'data-head-menu-item': 'expandAll', className: 'th-pop-item',
              disabled: !allFolderIds.length || allFoldersOpen, title: !allFolderIds.length ? '没有可展开的文件夹' : allFoldersOpen ? '文件夹已全部展开' : undefined,
              onClick: () => { setHeadMenu(undefined); expandAllFolders(); newToggleRef.current?.focus() },
            }, HeadExpandGlyph, h('span', { className: 'th-pop-label' }, '全部展开')),
            h('button', {
              type: 'button', role: 'menuitem', 'data-head-menu-item': 'collapseAll', className: 'th-pop-item',
              disabled: !allFolderIds.length || !anyFolderOpen, title: !allFolderIds.length ? '没有可收起的文件夹' : !anyFolderOpen ? '文件夹已全部收起' : undefined,
              onClick: () => { setHeadMenu(undefined); collapseAllFolders(); newToggleRef.current?.focus() },
            }, HeadCollapseGlyph, h('span', { className: 'th-pop-label' }, '全部收起'))) : null),
        searchOpen ? h('div', { className: 'th-search', 'data-tree-search': true, role: 'search' },
          h('span', { 'aria-hidden': true, style: { color: colors.accent, display: 'grid', placeItems: 'center', flex: 'none' } }, h(IconSearch, { size: 13 })),
          h('input', {
            ref: searchInputRef, type: 'search', value: query, 'aria-label': '搜索终端', placeholder: '搜索连接或文件夹…',
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value),
            onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
              if (event.key !== 'Escape') return
              event.preventDefault(); event.stopPropagation(); closeSearch()
            },
          }),
          h('button', { type: 'button', className: 'th-clear', 'aria-label': '清空搜索', title: '清空搜索', onClick: closeSearch }, h(IconX, { size: 11 }))) : null),
      moving ? h('div', { style: { display: 'flex', gap: 4 } }, h('select', { 'aria-label': '目标文件夹', value: destination, style: inputStyle, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setDestination(event.target.value) }, ...folderOptions.map(option => h('option', { key: option.id, value: option.id }, option.label))), h('button', { style: button, disabled: busy, onClick: () => attemptMove(moving, { parentId: destination || null, before: null, key: 'root', zone: 'into' }) }, '移动'), h('button', { style: button, onClick: () => setMoving(undefined) }, '取消')) : null,
      // 停靠态撑满剩余高度；浮层态由内容撑高，超出视口上限时才在内部滚动。
      h('div', { ref: scroller, 'data-tree-scroller': true, style: { flex: docked ? 1 : '0 1 auto', minHeight: 0, overflow: 'auto' }, onScroll: clearHover },
        h('div', { 'data-tree-dragging': dragActive ? 'true' : undefined, style: { position: 'relative', height: layout.total + (dragging ? ROOT_DROP_HEIGHT : 0) } },
          dragging && gapHeight > 0 && gapIndex >= 0 ? h('div', { 'data-tree-gap': true, 'data-tree-gap-depth': dropTarget?.depth ?? 0, style: { position: 'absolute', left: rowIndent(dropTarget?.depth ?? 0), right: ROW_PADDING_END, top: 0, height: gapHeight, borderRadius: 2, transform: `translateY(${layout.gapY}px)` } }) : null,
          ...shown.map((item, at) => h('div', { key: item.key, 'data-drag-slot': dragActive ? 'true' : undefined, 'data-drag-motion': rowMotion ? 'true' : undefined, 'data-row-height': heightOf(item), 'data-tree-pulse': pulseKey === item.key ? 'true' : undefined, style: dragActive ? { position: 'absolute', top: 0, left: 0, right: 0, transform: `translateY(${layout.ys[at] ?? 0}px)` } : { position: 'absolute', top: layout.ys[at] ?? 0, left: 0, right: 0 } }, rowElement(item))),
          // 根投放区只在拖拽时渲染，非拖拽态不占高度，避免浮层底部出现空白块。
          dragging ? h('div', { 'data-tree-root-drop': true, style: { position: 'absolute', top: 0, left: 0, right: 0, height: ROOT_DROP_HEIGHT, transform: `translateY(${layout.total}px)`, padding: 10, boxSizing: 'border-box', border: `1px dashed ${colors.border}`, color: colors.muted, fontSize: 12 } }, '根目录 · 拖到此处移出分组') : null),
        filtering && !shown.length ? h('div', { role: 'status', style: { padding: '8px 4px', fontSize: 12, color: colors.muted } }, '没有符合筛选条件的连接') : null),
      selected.length ? h(SelectionToolbar, {
        count: selected.length,
        canOpen: p.connected,
        canClose: p.connected,
        canDelete: writable && selected.length <= 64,
        canMove: writable && selected.length <= 64,
        onOpen: () => p.openConnections(selected),
        onClose: () => p.closeTerminals(selected),
        onDelete: () => p.deleteConnections(selected, selected.map(id => rows.get(id)?.name || id)),
        onMove: () => { setMoving(selected.map(serviceId => ({ kind: 'connection', serviceId }))); setDestination('') },
        onCancel: () => { setPicked([]); setAnchor(undefined) },
      }) : null,
      dragLabel ? h('div', { role: 'status', style: { color: colors.accent, fontSize: 13 } }, dragLabel) : null,
      error || p.tree?.warning ? h('div', { role: 'status', style: { fontSize: 13, color: colors.dangerText } }, error || p.tree?.warning) : null,
      folderDelete ? h(FolderDeleteDialog, {
        key: `${folderDelete.node.kind === 'folder' ? folderDelete.node.id : ''}:${folderDelete.stage}`,
        name: folderDelete.node.kind === 'folder' ? folderDelete.node.name : '',
        impact: folderDeleteImpact(folderDelete.node),
        stage: folderDelete.stage,
        // 遮罩挂到整个 Remote Shell：留在抽屉面板内会被窄侧栏压窄。
        host: (root.current?.closest('.remote-shell-root') as HTMLElement | null | undefined) ?? null,
        onCancel: () => setFolderDelete(undefined),
        onOnly: () => commitFolderDelete(false),
        onAll: () => setFolderDelete(current => current ? { ...current, stage: 'confirm' } : current),
        onConfirmAll: () => commitFolderDelete(true),
      }) : null,
      menu ? h(TreeContextMenu, { key: `${menu.title}:${menu.x}:${menu.y}`, state: menu, onClose: () => setMenu(undefined) }) : null,
      card ? h(DragCard, { name: card.name, count: card.count, phase: card.phase, left: cardPos.current.left, top: cardPos.current.top, flight: card.flight, nodeRef: cardRef }) : null)
  return h('div', { ref: root, 'data-drawer-state': docked ? 'docked' : 'collapsed', 'data-drawer-open': !docked && p.open ? 'true' : 'false', style: { display: 'block', pointerEvents: visible ? undefined : 'none', position: 'absolute', inset: `${top}px 0 0`, zIndex: 30, width: docked ? `var(${TREE_WIDTH_VAR}, ${TREE_WIDTH_DEFAULT}px)` : undefined }, onKeyDown: interaction,
    onPointerMove: trackDrop, onPointerUp: endDrag, onPointerCancel: () => { abortDrag(); releaseSuppress() },
  },
    // 浮层直接挂在 dialog-kit 的遮罩里：点击遮罩关闭，面板作为直接子节点拿到 30% 遮罩。
    !docked && visible ? h('div', {
      className: 're-dialog-overlay', 'data-drawer-scrim': 'true', style: { placeItems: 'start' },
      onClick: (event: React.MouseEvent<HTMLDivElement>) => { if (!suppress.current && event.target === event.currentTarget) p.dismiss() },
    }, panel) : panel,
    visible && hoverInfo ? h(ConnectionHoverCard, { key: hoverInfo.row.id, row: hoverInfo.row, name: hoverInfo.name, fullPath: hoverInfo.fullPath, rect: hoverInfo.rect }) : null,
    // 停靠态的左右拖拽条：贴在面板右缘，悬停/拖动时才显形。
    docked ? h('style', {}, RESIZE_CSS) : null,
    docked ? h('div', {
      'data-tree-resizer': true,
      role: 'separator', 'aria-orientation': 'vertical', 'aria-label': '调整连接树宽度',
      'aria-valuenow': treeWidth, 'aria-valuemin': TREE_WIDTH_MIN, 'aria-valuemax': TREE_WIDTH_MAX,
      'aria-valuetext': `${treeWidth} 像素`,
      'data-resizing': resizing ? 'true' : undefined,
      tabIndex: 0,
      title: '拖动调整宽度，双击恢复默认',
      onPointerDown: beginResize,
      onDoubleClick: () => commitWidth(TREE_WIDTH_DEFAULT),
      onKeyDown: resizeKeys,
    }) : null)
}
