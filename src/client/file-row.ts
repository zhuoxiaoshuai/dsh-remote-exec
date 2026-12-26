import React from 'react'
import type { FileEntry as Entry } from '../files/contracts.ts'
import { ROW_GAP_X, ROW_RADIUS, rowIndent } from './connection-tree-model.ts'
import { fileKind, fileKindTextColor } from './file-kind.ts'
import type { FileSort, FileSortColumn } from './file-sort.ts'
import { FileKindIcon } from './icons/index.ts'
import { TREE_CHEVRON_SPACER_STYLE, TREE_ROW_ACTIVE_BG, TREE_ROW_HOVER_BG, treeChevronButton } from './tree-row-kit.ts'
import { colors, inputStyle } from './ui.ts'

const h = React.createElement

export interface FileEntryRowProps {
  /** 当前条目。 */
  entry: Entry
  /** 树形缩进层级。 */
  depth: number
  /** 是否为当前选中行。 */
  selected: boolean
  /** 目录是否已展开。 */
  expanded: boolean
  /** 重命名输入值；undefined 表示未在编辑。 */
  editingValue?: string
  /** 请求进行中，输入框禁用。 */
  busy: boolean
  /** 已格式化的大小文本。 */
  sizeText: string
  /** 已格式化的修改时间文本。 */
  timeText: string
  /** 已格式化的权限文本（含只读/无权限后缀）。 */
  permissionText: string
  /** 条目是否不可访问。 */
  denied: boolean
  /** 拖拽悬停在目录行上时作为上传落点。 */
  dragTarget?: boolean
  /** 重命名输入框引用。 */
  renameInputRef: React.RefObject<HTMLInputElement>
  /** 单击选中。 */
  onSelect(): void
  /** 双击或 Enter 打开。 */
  onOpen(): void
  /** 展开/收起目录。 */
  onToggle(): void
  /** 重命名输入变化。 */
  onRenameChange(value: string): void
  /** 提交重命名（失焦）。 */
  onRenameCommit(): void
  /** 重命名输入按键。 */
  onRenameKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void
  /** 右键菜单：由面板负责定位与动作。 */
  onContextMenu(event: React.MouseEvent): void
}

const metaStyle: React.CSSProperties = { padding: '0 8px', color: colors.muted, whiteSpace: 'nowrap', fontSize: 11 }
const monoStyle: React.CSSProperties = { ...metaStyle, fontFamily: '"Cascadia Mono", Consolas, "Microsoft YaHei UI", "PingFang SC", monospace' }

/** 文件列表行：名称列复用连接树的缩进、箭头、图标与悬停/选中样式。 */
export function FileEntryRow(p: FileEntryRowProps): React.ReactElement {
  const kind = fileKind(p.entry)
  return h('tr', {
    'data-file-row': 'true',
    'data-file-path': p.entry.path,
    'data-file-type': p.entry.type,
    'data-drop-target': p.dragTarget ? 'true' : undefined,
    'data-denied': p.denied ? 'true' : undefined,
    'aria-selected': p.selected,
    tabIndex: 0,
    onClick: p.onSelect,
    onFocus: (event: React.FocusEvent<HTMLTableRowElement>) => {
      // 只响应行本身获得焦点；箭头按钮或重命名输入框获得焦点时不改选中。
      if (event.target === event.currentTarget) p.onSelect()
    },
    onDoubleClick: (event: React.MouseEvent) => {
      // 箭头与重命名输入框有自己的双击行为，不能顺带打开目录或文件。
      if ((event.target as HTMLElement).closest('button,input')) return
      p.onOpen()
    },
    onContextMenu: (event: React.MouseEvent) => {
      // 重命名输入框保留浏览器原生文本菜单。
      if ((event.target as Element).closest?.('input,textarea,select')) return
      event.preventDefault()
      event.stopPropagation()
      p.onSelect()
      p.onContextMenu(event)
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      // 只响应行本身；箭头与输入框自己处理键盘。
      if (event.target !== event.currentTarget || event.key !== 'Enter') return
      event.preventDefault()
      // 文件夹回车只展开/收起，双击才进入目录；文件回车保持打开。
      if (p.entry.type === 'directory') p.onToggle()
      else p.onOpen()
    },
  },
    h('td', { className: 're-col-name', style: { padding: `0 6px 0 ${rowIndent(p.depth)}px`, overflow: 'hidden' } },
      h('span', { style: { display: 'flex', alignItems: 'center', gap: ROW_GAP_X, minWidth: 0 } },
        p.entry.type === 'directory'
          ? treeChevronButton({ label: p.entry.name, open: p.expanded, onActivate: p.onToggle, stopPropagation: true })
          : h('span', { style: TREE_CHEVRON_SPACER_STYLE }),
        h(FileKindIcon, { kind, size: 16 }),
        p.editingValue !== undefined
          ? h('input', {
              ref: p.renameInputRef,
              autoFocus: true,
              value: p.editingValue,
              disabled: p.busy,
              'aria-label': `重命名 ${p.entry.name}`,
              onClick: (event: React.MouseEvent) => event.stopPropagation(),
              onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
              onFocus: (event: React.FocusEvent<HTMLInputElement>) => event.currentTarget.select(),
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => p.onRenameChange(event.target.value),
              onKeyDown: p.onRenameKeyDown,
              onBlur: p.onRenameCommit,
              style: { ...inputStyle, flex: 1, width: 'auto', minWidth: 0, height: 24, minHeight: 24, padding: '0 6px', fontSize: 12 },
            })
          : h('span', {
              title: p.entry.path,
              style: {
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontSize: 12,
                fontWeight: 500,
                color: fileKindTextColor(kind),
              },
            }, p.entry.name)
      )
    ),
    h('td', { className: 're-col-size', style: metaStyle }, p.sizeText),
    h('td', { className: 're-col-time', style: metaStyle }, p.timeText),
    h('td', { className: 're-col-perm', style: monoStyle }, p.permissionText)
  )
}

export interface FileColumnHeaderProps {
  /** 列标题。 */
  label: string
  /** 可排序列；不传则渲染普通表头。 */
  column?: FileSortColumn
  /** 当前排序状态。 */
  sort: FileSort
  /** 点击表头切换排序。 */
  onSort(column: FileSortColumn): void
}

const headerTextStyle: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 8px', fontSize: 11, fontWeight: 500, lineHeight: '16px', color: colors.muted }
const headerButtonStyle: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 8px', border: 0, background: 'transparent', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11, fontWeight: 500, lineHeight: '16px', color: 'inherit' }
const sortIndicatorStyle: React.CSSProperties = { width: 10, fontSize: 10, lineHeight: '12px', textAlign: 'center' }

/** 表头：名称/大小/时间可点击排序，权限列保持静态。 */
export function FileColumnHeader(p: FileColumnHeaderProps): React.ReactElement {
  if (!p.column) return h('span', { style: headerTextStyle }, p.label)
  const active = p.sort.column === p.column
  return h('button', {
    type: 'button',
    'data-sort-header': p.column,
    'data-active': active ? 'true' : undefined,
    title: `按${p.label}排序`,
    'aria-label': `按${p.label}排序`,
    onClick: () => p.onSort(p.column!),
    style: headerButtonStyle,
  },
    h('span', null, p.label),
    h('span', { 'aria-hidden': true, style: { ...sortIndicatorStyle, color: active ? colors.accent : 'transparent' } }, active && p.sort.direction === 'desc' ? '↓' : '↑')
  )
}

/** 文件列表的行样式：高度、圆角、hover/选中底色与连接树保持同一套令牌。 */
export function FileTreeStyle(): React.ReactElement {
  return h('style', {}, `
[data-file-list] thead th{position:sticky;top:0;z-index:1;background:${colors.bg}}
[data-sort-header]{color:${colors.muted}}
[data-sort-header]:hover,[data-sort-header][data-active="true"]{color:${colors.text}}
[data-sort-header]:focus-visible{outline:2px solid ${colors.accent};outline-offset:-2px;border-radius:4px}
[data-file-row]{cursor:pointer}
[data-file-row] td{height:28px;padding-top:0;padding-bottom:0;box-sizing:border-box;border:0;background:transparent;vertical-align:middle}
[data-file-row]:hover td{background:${TREE_ROW_HOVER_BG}}
[data-file-row][aria-selected="true"] td{background:${TREE_ROW_ACTIVE_BG}}
[data-file-row] td:first-child{border-radius:${ROW_RADIUS}px 0 0 ${ROW_RADIUS}px}
[data-file-row] td:last-child{border-radius:0 ${ROW_RADIUS}px ${ROW_RADIUS}px 0}
[data-file-row][aria-selected="true"] td:first-child{box-shadow:inset 2px 0 0 ${colors.accent}}
[data-file-row][data-denied="true"]{opacity:.55}
[data-file-row]:focus-visible{outline:2px solid ${colors.accent};outline-offset:-2px}
`)
}
