import React from 'react'
import { menuTarget } from './connection-tree-model.ts'

/**
 * 浮层键盘规则：Tab/Esc 关闭并交还焦点（由抽屉把焦点还给触发按钮），
 * 方向键/Home/End 在条目间移动。行菜单与文件树浮层共用同一套规则。
 */
export function popoverKeyDown(event: Pick<React.KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>, buttons: readonly { focus(): void }[], active: unknown, disabled: readonly boolean[], onClose?: () => void): void {
  if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); onClose?.(); return }
  const target = menuTarget(event.key, active === null || active === undefined ? -1 : buttons.indexOf(active as { focus(): void }), disabled)
  if (target === undefined) return
  event.preventDefault(); event.stopPropagation()
  buttons[target]?.focus()
}
