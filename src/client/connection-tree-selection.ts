import React from 'react'
import { IconClose, IconTerminal, IconTrash } from './connection-tree-icons.ts'
import { button, colors } from './ui.ts'

const h = React.createElement

/** 四向箭头：表示把选中项移动到其他分组。 */
function IconMove(): React.ReactElement {
  return h('svg', {
    className: 'ic', width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
    h('path', { d: 'M8 2.2v11.6' }),
    h('path', { d: 'M2.2 8h11.6' }),
    h('path', { d: 'M5.8 4.6 8 2.4l2.2 2.2' }),
    h('path', { d: 'M5.8 11.4 8 13.6l2.2-2.2' }),
    h('path', { d: 'M4.6 5.8 2.4 8l2.2 2.2' }),
    h('path', { d: 'M11.4 5.8 13.6 8l-2.2 2.2' }))
}

const labelStyle: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

/** 工具条按钮：图标 + 文字，等分第一行宽度，文字超长时省略。 */
function Action(props: {
  id: string
  label: string
  title?: string
  icon: React.ReactNode
  disabled?: boolean
  tone?: 'default' | 'danger' | 'quiet'
  grow?: boolean
  onClick(): void
}): React.ReactElement {
  const quiet = props.tone === 'quiet'
  return h('button', {
    type: 'button',
    className: props.tone === 'danger' ? 'tree-selection-delete' : undefined,
    'data-selection-action': props.id,
    'aria-label': props.title ?? props.label,
    title: props.title ?? props.label,
    disabled: !!props.disabled,
    onClick: props.onClick,
    style: {
      ...button,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      flex: props.grow ? '1 1 100%' : '1 1 0',
      minWidth: 0,
      height: 26,
      padding: '0 6px',
      fontSize: 12,
      borderRadius: 6,
      border: `1px solid ${quiet ? 'transparent' : colors.border}`,
      background: quiet ? 'transparent' : colors.panel,
      color: quiet ? colors.muted : colors.text,
      overflow: 'hidden',
    },
  }, props.icon, h('span', { style: labelStyle }, props.label))
}

/**
 * 多选工具条：第一行动作均分宽度，移动单独占第二行，整体不超出树面板。
 * 删除只在悬停/聚焦时出现危险色，取消保持最低视觉权重。
 */
export function SelectionToolbar(props: {
  count: number
  canOpen: boolean
  canClose: boolean
  canDelete: boolean
  canMove: boolean
  onOpen(): void
  onClose(): void
  onDelete(): void
  onMove(): void
  onCancel(): void
}): React.ReactElement {
  const moveLabel = `移动选中 · ${props.count}`
  return h('div', {
    'data-selection-toolbar': true,
    style: { display: 'flex', flexDirection: 'column', gap: 4, width: '100%', minWidth: 0, boxSizing: 'border-box' },
  },
    h('style', {}, `.tree-selection-delete{transition:color .12s ease,background .12s ease}
.tree-selection-delete:hover:not(:disabled),.tree-selection-delete:focus-visible{color:${colors.dangerText};background:color-mix(in srgb,${colors.dangerText} 10%,${colors.panel});border-color:color-mix(in srgb,${colors.dangerText} 35%,transparent)}`),
    h('div', { 'data-selection-row': 'actions', style: { display: 'flex', gap: 4, width: '100%', minWidth: 0 } },
      h(Action, { id: 'open', label: '打开', icon: h(IconTerminal), disabled: !props.canOpen, onClick: props.onOpen }),
      h(Action, { id: 'close', label: '关闭', icon: h(IconClose), disabled: !props.canClose, onClick: props.onClose }),
      h(Action, { id: 'delete', label: '删除', title: `删除选中的 ${props.count} 条连接`, icon: h(IconTrash), tone: 'danger', disabled: !props.canDelete, onClick: props.onDelete }),
      h(Action, { id: 'cancel', label: '取消', icon: h(IconClose), tone: 'quiet', onClick: props.onCancel })),
    h('div', { 'data-selection-row': 'move', style: { display: 'flex', width: '100%', minWidth: 0 } },
      h(Action, { id: 'move', label: moveLabel, title: `移动选中的 ${props.count} 个连接到分组`, icon: h(IconMove), grow: true, disabled: !props.canMove, onClick: props.onMove })))
}
