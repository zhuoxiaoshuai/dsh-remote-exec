import React from 'react'
import { SLOT_WIDTH } from './connection-tree-model.ts'
import { IconChevron } from './icons/tree.ts'
import { button, colors } from './ui.ts'

const h = React.createElement

/** 行悬停底色：连接树与文件列表共用同一比例。 */
export const TREE_ROW_HOVER_BG = `color-mix(in srgb, ${colors.accent} 7%, ${colors.bg})`
/** 行选中底色：连接树当前终端与文件列表选中行共用。 */
export const TREE_ROW_ACTIVE_BG = `color-mix(in srgb, ${colors.accent} 14%, ${colors.bg})`
/** 行首类型图标槽位：16×16，尺寸只在这里定义。 */
export const TREE_ICON_SLOT_STYLE: React.CSSProperties = { width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center' }
/** 非文件夹行的箭头占位：保持名称起点与可展开行一致。 */
export const TREE_CHEVRON_SPACER_STYLE: React.CSSProperties = { width: SLOT_WIDTH, height: 20, flex: 'none' }

export interface TreeChevronButtonProps {
  /** 行名称，用于「展开 / 收起」无障碍标签。 */
  label: string
  /** 当前是否展开。 */
  open: boolean
  /** 切换展开状态。 */
  onActivate(event: React.MouseEvent): void
  /** 文件行需要阻止冒泡；连接树保持原有行为。 */
  stopPropagation?: boolean
}

/** 连接树与文件列表共用的折叠箭头按钮；作为普通函数返回按钮元素，便于现有测试读取属性。 */
export function treeChevronButton(p: TreeChevronButtonProps): React.ReactElement {
  return h('button', {
    type: 'button',
    'aria-label': `${p.open ? '收起' : '展开'} ${p.label}`,
    'aria-expanded': p.open,
    style: {
      ...button,
      width: SLOT_WIDTH,
      height: 20,
      padding: 0,
      border: 0,
      background: 'transparent',
      display: 'grid',
      placeItems: 'center',
      color: colors.muted,
      cursor: 'pointer',
    },
    onClick: (event: React.MouseEvent) => {
      if (p.stopPropagation) event.stopPropagation()
      p.onActivate(event)
    },
  }, h('span', {
    style: { width: 14, height: 14, display: 'grid', placeItems: 'center', transform: p.open ? 'rotate(90deg)' : undefined, transition: 'transform .12s ease' },
  }, h(IconChevron)))
}
