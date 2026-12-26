import React, { useEffect, useRef } from 'react'
import { MENU_ITEM_HEIGHT, menuPlacement } from './dialog-metrics.ts'
import { popoverKeyDown } from './connection-tree-popover.ts'
import { useDismissOnOutside } from './use-dismiss.ts'

const h = React.createElement

export const MENU_WIDTH = 188
const MENU_PADDING = 4
const MENU_BORDER = 1
const MENU_SEPARATOR = 7

export interface FileMenuBounds {
  left: number
  top: number
  width: number
  height: number
}

export interface FileMenuItem {
  id: string
  label: string
  icon?: React.ReactNode
  disabled?: boolean
  /** 禁用原因提示；可用项也可用作操作说明。 */
  title?: string
  tone?: 'default' | 'primary' | 'danger'
  separatorBefore?: boolean
  run(): void
}

export interface FileMenuState {
  /** 右键光标位置（视口坐标）。 */
  x: number
  y: number
  /** 菜单允许出现的窗格范围（视口坐标）。 */
  bounds: FileMenuBounds
  label: string
  items: FileMenuItem[]
  trigger?: HTMLElement | null
}

function contentHeight(items: FileMenuItem[]): number {
  let height = MENU_BORDER * 2 + MENU_PADDING * 2
  for (const item of items) {
    if (item.separatorBefore) height += MENU_SEPARATOR
    height += MENU_ITEM_HEIGHT
  }
  return height
}

/** 文件页两侧共用的右键菜单：按光标弹出，超出所在窗格时自动翻转或收边。 */
export function FileContextMenu(p: { state: FileMenuState; onClose(): void }): React.ReactElement | null {
  const list = useRef<HTMLDivElement>(null)
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const { state, onClose } = p
  const closeWithFocus = (): void => { onClose(); if (state.trigger?.isConnected) state.trigger.focus() }
  useDismissOnOutside(list, true, () => onClose(), { capture: true, scroll: 'any' })
  useEffect(() => {
    const first = state.items.findIndex(item => !item.disabled)
    if (first >= 0) buttons.current[first]?.focus()
  }, [state])
  const placement = menuPlacement({
    anchor: { top: state.y - state.bounds.top, bottom: state.y - state.bounds.top, left: state.x - state.bounds.left },
    container: { width: state.bounds.width, height: state.bounds.height },
    preferredWidth: MENU_WIDTH,
    contentHeight: contentHeight(state.items),
  })
  const viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight
  const position: React.CSSProperties = placement.top !== undefined
    ? { top: state.bounds.top + placement.top }
    : { bottom: Math.max(0, viewportHeight - (state.bounds.top + state.bounds.height) + (placement.bottom ?? 0)) }
  return h('div', {
    ref: list,
    className: 're-menu re-file-menu',
    role: 'menu',
    'aria-label': state.label,
    tabIndex: -1,
    'data-file-menu': state.label,
    onKeyDown: (event: React.KeyboardEvent) => {
      const enabled = state.items.map(item => !item.disabled)
      popoverKeyDown(event, buttons.current.filter((button): button is HTMLButtonElement => !!button), document.activeElement, enabled, closeWithFocus)
    },
    style: {
      position: 'fixed', zIndex: 60, left: state.bounds.left + placement.left, width: placement.width,
      maxHeight: placement.maxHeight, overflowY: 'auto', boxSizing: 'border-box',
      padding: `${MENU_PADDING}px 0`, borderRadius: 8, border: '1px solid var(--re-border)',
      background: 'var(--re-panel)', color: 'var(--re-text)', boxShadow: 'var(--re-dialog-shadow, 0 10px 24px rgba(0,0,0,.28))',
      ...position,
    },
  }, ...state.items.map((item, index) => h(React.Fragment, { key: item.id },
    item.separatorBefore ? h('div', { role: 'separator', className: 're-file-menu-sep' }) : null,
    h('button', {
      ref: (element: HTMLButtonElement | null): void => { buttons.current[index] = element },
      type: 'button',
      role: 'menuitem',
      className: 're-file-menu-item',
      disabled: item.disabled === true,
      title: item.title,
      'data-tone': item.tone ?? 'default',
      'aria-label': item.label,
      onClick: () => { if (item.disabled) return; onClose(); item.run() },
    }, h('span', { className: 're-file-menu-icon' }, item.icon ?? null), h('span', { className: 're-file-menu-label' }, item.label)),
  )))
}