import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { TerminalIdentity, connectionLabel, statusColor, treeMetaLine, treeNameLine } from './terminal-chrome.ts'
import type { TerminalRow } from './terminal-drawer.ts'
import { button, colors } from './ui.ts'
import { treeColors } from './theme.ts'
import { CONNECTION_ROW_HEIGHT, DEFAULT_FOLDER_NAME, ROW_GAP, ROW_GAP_X, ROW_HEIGHT, ROW_PADDING_END, ROW_RADIUS, SLOT_WIDTH, editDecision, rowIndent, shouldCommitOnBlur } from './connection-tree-model.ts'
import { IconDisconnect, IconPencil, IconTerminal, IconTrash } from './connection-tree-icons.ts'
import { IconChevron, IconFolder } from './icons/tree.ts'
import { TREE_ICON_SLOT_STYLE, TREE_ROW_ACTIVE_BG, TREE_ROW_HOVER_BG, treeChevronButton } from './tree-row-kit.ts'
import { ConnectionTypeIcon, OperatorMark, operatorKind } from './workspace-ui.ts'
import { SearchHighlight } from './search-highlight.ts'

const h = React.createElement
// 服务端渲染（测试）时退化为 useEffect，避免 useLayoutEffect 警告。
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export interface ConnectionTreeRowProps {
  /** 行唯一键，文件夹为 folder:id，连接为 connection:id。 */
  rowKey: string
  /** 父文件夹 id，根级为空字符串。 */
  parentKey: string
  /** 缩进层级，0 为根级。 */
  depth: number
  /** 是否为文件夹行。 */
  folder: boolean
  /** 展示名称。 */
  name: string
  /** 完整路径，用于 title 提示。 */
  fullPath: string
  /** 文件夹是否展开。 */
  open?: boolean
  /** 文件夹直接下一级的条目数（含子文件夹与连接），不递归；仅文件夹行传入。 */
  count?: number
  /** 是否为当前激活终端。 */
  active?: boolean
  /** 是否在多选中。 */
  checked?: boolean
  /** 终端航行信息，缺失表示来源暂不可用。 */
  row?: TerminalRow
  /** 该行是否已存在于持久化树中。 */
  known: boolean
  /** 是否允许拖拽。 */
  canDrag: boolean
  /** 当前落点高亮的行键。 */
  dropKey: string
  /** 展开/收起或进入终端。 */
  onActivate(): void
  /** 切换勾选；带 Ctrl/Shift 时由抽屉按批量选择语义处理。 */
  onCheck(event: React.MouseEvent): void
  /** 行级右键：打开同一份操作菜单，作用对象仅限该行。 */
  onContextMenu?(event: React.MouseEvent): void
  /** Shift+F10 / 菜单键：在行上打开同一份操作菜单。 */
  onMenuKey?(trigger: HTMLElement): void
  /** 连接行行内编辑：与右键菜单共用同一动作。 */
  onEdit?(): void
  /** 连接行双击：首次连接入口；单击只切换视图。 */
  onOpen?(): void
  /** 连接行断开连接（打开关闭确认框）。 */
  onDisconnect?(): void
  /** 文件夹行删除；连接行删除（打开确认框）。 */
  onDelete?(): void
  /** 连接行编辑是否可用；默认可用。 */
  canEdit?: boolean
  /** 连接行断开是否可用；默认可用。 */
  canDisconnect?: boolean
  /** 连接行删除是否可用；默认可用。 */
  canDelete?: boolean
  /** 行指针按下，启动整行拖拽。 */
  onPointerDown(event: React.PointerEvent): void
  /** 悬停连接名称：用于显示不占布局的详情卡（仅连接行触发）。 */
  onHoverStart?(anchor: HTMLElement): void
  onHoverEnd?(): void
  /** 连接树搜索词：仅高亮当前行展示的名称与元信息。 */
  highlight?: string
}

const nameButton: React.CSSProperties = {
  ...button,
  flex: 1,
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: 0,
  border: 0,
  background: 'transparent',
  textAlign: 'left',
  overflow: 'hidden',
  color: colors.text,
  fontSize: 13,
  cursor: 'default',
}

const actionStyle: React.CSSProperties = {
  ...button,
  width: 20,
  height: 20,
  flex: 'none',
  padding: 0,
  border: 0,
  borderRadius: 5,
  background: 'transparent',
  display: 'grid',
  placeItems: 'center',
  color: colors.muted,
  cursor: 'pointer',
}

/** 行容器：连接行 38px 两行、文件夹行 30px 单行。 */
function rowStyleFor(p: ConnectionTreeRowProps): React.CSSProperties {
  return {
    position: 'relative',
    display: 'flex',
    // 两行式下槽位与图标只和第一行对齐，因此从内容顶部起排。
    alignItems: p.folder ? 'center' : 'flex-start',
    gap: ROW_GAP_X,
    height: p.folder ? ROW_HEIGHT : CONNECTION_ROW_HEIGHT,
    boxSizing: 'border-box',
    padding: p.folder ? `0 ${ROW_PADDING_END}px 0 ${rowIndent(p.depth)}px` : `3px ${ROW_PADDING_END}px 3px ${rowIndent(p.depth)}px`,
    borderRadius: ROW_RADIUS,
    marginBottom: ROW_GAP,
    // 整行是拖拽手柄，原生文本选择会让拖拽出现蓝色选区。
    userSelect: 'none',
    border: `1px solid ${p.dropKey === p.rowKey ? colors.accent : 'transparent'}`,
    // 选中底用不透明混合：半透明底会让文字失去亚像素抗锯齿。
    background: p.active ? TREE_ROW_ACTIVE_BG : undefined,
  }
}

/** 连接行文字块：第一行名称，第二行「类型 · 元信息」；第二行至少保留类型词，永不整体省略。 */
function connectionLabelBlock(p: ConnectionTreeRowProps): React.ReactElement {
  if (p.row) return h(TerminalIdentity, { ...p.row, compact: true, note: p.known ? undefined : '未保存', highlight: p.highlight })
  return h('span', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 } },
    h('span', { style: treeNameLine }, p.name),
    h('span', { style: treeMetaLine }, '来源暂不可用'))
}

/** 树行：文件夹 30px 单行；连接 38px 两行，14px 层级缩进与行首固定槽位不变。 */
export function ConnectionTreeRow(p: ConnectionTreeRowProps): React.ReactElement {
  const status = p.row?.status
  const selectable = !p.folder && p.known && !!p.row
  const rowStyle = rowStyleFor(p)
  const slot = p.folder
    ? treeChevronButton({ label: p.name, open: !!p.open, onActivate: p.onActivate })
    : h('span', { style: { width: SLOT_WIDTH, height: 16, flex: 'none', display: 'grid', placeItems: 'center' } },
        h('input', {
          type: 'checkbox',
          className: 'tree-check',
          checked: !!p.checked,
          disabled: !selectable,
          // 勾选全部由 onClick 统一处理，才能读到 Ctrl/Shift；readOnly 只用来消除受控告警。
          readOnly: true,
          title: 'Ctrl/Cmd+单击多选，Shift+单击连续选择',
          'aria-label': `选择 ${p.name}`,
          style: { margin: 0, width: 13, height: 13, accentColor: colors.accent, cursor: 'pointer' },
          onClick: (event: React.MouseEvent<HTMLInputElement>) => {
            event.preventDefault()
            event.stopPropagation()
            p.onCheck(event)
          },
        }))
  const label = p.folder
    ? h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, fontWeight: 500 } }, h(SearchHighlight, { text: p.name, query: p.highlight }))
    : connectionLabelBlock(p)
  return h('div', {
    'data-tree-row': p.rowKey,
    'data-parent': p.parentKey,
    'data-checked': p.checked ? 'true' : undefined,
    'data-active': p.active ? 'true' : undefined,
    style: rowStyle,
    // 右键只打开操作菜单，不参与拖拽；主键以外的指针按下也不启动拖拽。
    onContextMenu: p.onContextMenu ? (event: React.MouseEvent) => { event.preventDefault(); event.stopPropagation(); p.onContextMenu?.(event) } : undefined,
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
      event.preventDefault(); event.stopPropagation()
      p.onMenuKey?.(event.currentTarget as HTMLElement)
    },
    onPointerDown: p.canDrag ? (event: React.PointerEvent) => { if (event.button !== 0) return; p.onPointerDown(event) } : undefined,
  },
    slot,
    // 行首前缀：文件夹行保持原槽位；连接行改为 16×24 纵向前缀槽（类型图标在上、无背景操作方标识在下），不改行高、缩进与拖拽。
    p.folder
      ? h('span', { style: { position: 'relative', ...TREE_ICON_SLOT_STYLE, color: treeColors.rowIcon } }, h(IconFolder))
      : h('span', { 'data-row-prefix': 'operator-slot', 'data-row-operator': p.row ? (p.row.mode === 'human' ? 'human' : 'ai') : undefined, style: { width: 16, height: 24, marginTop: 2, flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1 } },
        h('span', { style: { position: 'relative', width: 15, height: 15, flex: 'none', display: 'grid', placeItems: 'center', color: p.row ? statusColor(status) : treeColors.rowIcon } },
          h(ConnectionTypeIcon, { type: p.row?.type, size: 15 }),
          h('span', {
            'aria-hidden': true,
            title: p.row ? connectionLabel(p.row.status) : '来源暂不可用',
            style: { position: 'absolute', right: -2, bottom: -1, width: 6, height: 6, boxSizing: 'border-box', borderRadius: '50%', border: `1.5px solid ${colors.panel}`, background: p.row ? statusColor(status) : colors.muted },
          })),
        h(OperatorMark, { kind: p.row ? operatorKind(p.row) : 'unknown' })),
    h('button', {
      type: 'button',
      'data-terminal-choice': p.folder ? undefined : true,
      title: p.fullPath,
      style: nameButton,
      onPointerEnter: p.onHoverStart ? (event: React.PointerEvent<HTMLButtonElement>) => { p.onHoverStart?.(event.currentTarget) } : undefined,
      onPointerLeave: p.onHoverEnd ? () => { p.onHoverEnd?.() } : undefined,
      onClick: (event: React.MouseEvent) => {
        // Ctrl/Cmd 切换勾选、Shift 连续勾选；都不触发切换终端，避免批量选择时误换视图。
        if (!p.folder && (event?.ctrlKey || event?.metaKey || event?.shiftKey)) {
          event.preventDefault(); event.stopPropagation()
          if (selectable) p.onCheck(event)
          return
        }
        p.onActivate()
      },
      // 双击才是首次连接入口：单击只切换视图，避免误触建会话。
      onDoubleClick: p.folder || !p.onOpen ? undefined : (event: React.MouseEvent) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) return
        event.preventDefault(); event.stopPropagation()
        p.onOpen?.()
      },
    }, label),
    // 文件夹行尾的直接子级计数：放行级而非名称按钮内，不参与点击/双击目标。
    p.folder && typeof p.count === 'number'
      ? h('span', {
        title: `下一级 ${p.count} 项（不含更深层级）`,
        style: { flex: 'none', fontSize: 10, lineHeight: '14px', color: colors.muted, fontVariantNumeric: 'tabular-nums' },
      }, String(p.count))
      : null,
    // 文件夹行保留垃圾桶；连接行操作组脱离布局流，默认不占宽，悬停/聚焦时浮在名称右侧上方。
    p.folder ? (p.onDelete ? h('button', {
      type: 'button',
      className: 'tree-row-delete',
      'data-row-action': 'delete',
      'aria-label': `删除文件夹 ${p.name}`,
      title: '删除文件夹',
      style: actionStyle,
      onPointerDown: (event: React.PointerEvent) => { event.stopPropagation() },
      onClick: (event: React.MouseEvent) => { event.stopPropagation(); p.onDelete?.() },
    }, h(IconTrash)) : null) : h('span', {
      className: 'tree-row-actions',
      'data-row-actions': 'true',
      style: { position: 'absolute', top: 3, right: ROW_PADDING_END, zIndex: 2, width: 76, boxSizing: 'border-box', paddingLeft: 12, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 2, height: 20 },
    },
      // 触屏没有 hover：这些图标在触屏上不可见，是已知限制；不要改成条件渲染，也不要加长按菜单。
      h('button', {
        type: 'button',
        className: 'tree-row-action',
        'data-row-action': 'edit',
        'aria-label': `编辑连接 ${p.name}`,
        title: p.canEdit === false ? '该连接不支持编辑' : '编辑连接',
        disabled: p.canEdit === false,
        style: actionStyle,
        onPointerDown: (event: React.PointerEvent) => { event.stopPropagation() },
        onClick: (event: React.MouseEvent) => { event.stopPropagation(); p.onEdit?.() },
      }, h(IconPencil)),
      h('button', {
        type: 'button',
        className: 'tree-row-action',
        'data-row-action': 'disconnect',
        'aria-label': `断开连接 ${p.name}`,
        title: p.canDisconnect === false ? '连接未建立' : '断开连接',
        disabled: p.canDisconnect === false,
        style: actionStyle,
        onPointerDown: (event: React.PointerEvent) => { event.stopPropagation() },
        onClick: (event: React.MouseEvent) => { event.stopPropagation(); p.onDisconnect?.() },
      }, h(IconDisconnect)),
      h('button', {
        type: 'button',
        className: 'tree-row-action',
        'data-row-action': 'delete',
        'aria-label': `删除连接 ${p.name}`,
        title: p.canDelete === false ? '当前连接树只读' : '删除连接',
        disabled: p.canDelete === false,
        style: actionStyle,
        onPointerDown: (event: React.PointerEvent) => { event.stopPropagation() },
        onClick: (event: React.MouseEvent) => { event.stopPropagation(); p.onDelete?.() },
      }, h(IconTrash))
    )
  )
}

export interface InlineFolderEditRowProps {
  /** 缩进层级，与相邻行保持一致。 */
  depth: number
  /** 当前输入值。 */
  value: string
  /** 请求进行中，输入框禁用以避免重复提交。 */
  busy: boolean
  /** 输入变化。 */
  onChange(value: string): void
  /** Enter 或失焦提交。 */
  onCommit(): void
  /** Esc 取消，不再触发提交。 */
  onCancel(): void
  /** 输入相关的失败提示，显示在编辑行下方。 */
  error?: string
  /** 编辑对象；连接行使用终端图标与「连接名称」，默认按文件夹处理。 */
  kind?: 'folder' | 'connection'
}

/** 就地编辑行：与原行同高，Enter 确认、Esc 取消、失焦确认。 */
export function InlineFolderEditRow(p: InlineFolderEditRowProps): React.ReactElement {
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const finished = useRef(false)
  const connection = p.kind === 'connection'
  useIsomorphicLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  // 提交失败（重名、revision 冲突）后回到可编辑状态，重新聚焦并全选，方便直接改名重试。
  useEffect(() => {
    if (p.busy) return
    finished.current = false
    input.current?.focus()
    input.current?.select()
  }, [p.busy])
  const finish = (commit: boolean): void => {
    if (finished.current) return
    finished.current = true
    if (commit) p.onCommit()
    else p.onCancel()
  }
  return h('div', {},
    h('div', {
      'data-inline-edit': 'true',
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: ROW_GAP_X,
        height: connection ? CONNECTION_ROW_HEIGHT : ROW_HEIGHT,
        boxSizing: 'border-box',
        padding: `0 ${ROW_PADDING_END}px 0 ${rowIndent(p.depth)}px`,
        borderRadius: ROW_RADIUS,
        marginBottom: ROW_GAP,
        background: `color-mix(in srgb, ${colors.accent} 8%, ${colors.bg})`,
        boxShadow: `inset 0 0 0 1px ${colors.accent}`,
      },
    },
    // 空出折叠箭头槽位，让图标与同级文件夹对齐。
    h('span', { style: { width: SLOT_WIDTH, height: 20, flex: 'none' } }),
    h('span', { style: { ...TREE_ICON_SLOT_STYLE, color: treeColors.rowIcon } }, connection ? h(IconTerminal) : h(IconFolder)),
    h('input', {
      ref: input,
      value: p.value,
      disabled: p.busy,
      'aria-label': connection ? '连接名称' : '文件夹名称',
      'aria-invalid': p.error ? true : undefined,
      placeholder: connection ? undefined : DEFAULT_FOLDER_NAME,
      style: { flex: 1, minWidth: 0, height: 22, padding: '0 2px', border: 0, outline: 'none', borderRadius: 3, background: 'transparent', color: colors.text, fontFamily: 'inherit', fontSize: 13 },
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => p.onChange(event.target.value),
      onCompositionStart: () => { composing.current = true },
      onCompositionEnd: () => { composing.current = false },
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
        const decision = editDecision({
          key: event.key,
          value: p.value,
          composing: composing.current || event.nativeEvent.isComposing || event.keyCode === 229,
          submitting: p.busy,
          cancelled: finished.current,
        })
        if (decision === 'ignore') return
        event.preventDefault(); event.stopPropagation()
        finish(decision === 'submit')
      },
      onBlur: () => {
        if (shouldCommitOnBlur({ cancelled: finished.current, submitting: p.busy })) finish(true)
      },
    }),
    h('span', { style: { flex: 'none', fontSize: 11, color: colors.muted } }, p.busy ? '保存中…' : '↵ 确认 · Esc 取消'),
    ),
    p.error ? h('div', {
      'data-inline-edit-error': 'true',
      role: 'status',
      style: { marginBottom: ROW_GAP, padding: `0 ${ROW_PADDING_END}px 0 ${rowIndent(p.depth)}px`, fontSize: 12, color: colors.dangerText },
    }, p.error) : null,
  )
}

/** 行悬停样式：复选框默认不可见且不接收指针，悬停/聚焦/选中后再出现。 */
export function TreeHoverStyle(): React.ReactElement {
  return h('style', {}, `
[data-tree-row]:hover{background:${TREE_ROW_HOVER_BG}}
[data-tree-row] .tree-check{visibility:hidden;pointer-events:none}
[data-tree-row]:hover .tree-check,[data-tree-row]:focus-within .tree-check,[data-tree-row][data-checked="true"] .tree-check{visibility:visible;pointer-events:auto}
[data-tree-row] .tree-row-delete{opacity:.55}
[data-tree-row]:hover .tree-row-delete,[data-tree-row]:focus-within .tree-row-delete{opacity:1;color:var(--re-danger-text)}
[data-tree-row] .tree-row-actions{visibility:hidden;pointer-events:none;background:linear-gradient(90deg,transparent,${colors.panel} 26px)}
[data-tree-row] .tree-row-actions .tree-row-action{pointer-events:auto}
[data-tree-row]:hover .tree-row-actions{visibility:visible;background:linear-gradient(90deg,transparent,${TREE_ROW_HOVER_BG} 26px)}
[data-tree-row]:focus-within .tree-row-actions{visibility:visible}
[data-tree-row][data-active="true"] .tree-row-actions{background:linear-gradient(90deg,transparent,${TREE_ROW_ACTIVE_BG} 26px)}
[data-tree-row] .tree-row-action{opacity:.7}
[data-tree-row] .tree-row-action:hover:not(:disabled){opacity:1;background:color-mix(in srgb, ${colors.accent} 12%, transparent);color:${colors.text}}
[data-tree-row] .tree-row-action[data-row-action="delete"]:hover:not(:disabled){color:var(--re-danger-text)}
.tree-fold-all:hover:not(:disabled){background:color-mix(in srgb, ${colors.accent} 12%, transparent);color:${colors.text}}
.tree-fold-all:disabled{opacity:.45}
`)
}
