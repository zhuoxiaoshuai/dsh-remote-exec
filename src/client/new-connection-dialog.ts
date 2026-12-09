import React from 'react'
import type { NewConnectionType } from './last-connection-type.ts'
import { IconCloud, IconDocker, IconSsh } from './dialog-kit.ts'
const h = React.createElement

/**
 * 统一「新建连接」弹窗首行的连接类型单选行：
 * 沿用 .re-choice 单选外观，图标复用原下拉菜单的 IconSsh/IconDocker/IconCloud。
 * 覆盖层不可用时隐藏对应项，与原菜单「extra 缺失即不显示」的行为一致。
 */
export function NewTypeRadios(p: {
  value: NewConnectionType
  /** 每个类型的展示文案；finos 由调用方传入覆盖层的 menuLabel。 */
  labels: Record<NewConnectionType, string>
  overlayAvailable: boolean
  disabled?: boolean
  onChange(type: NewConnectionType): void
}): React.ReactElement {
  const items: Array<{ id: NewConnectionType; icon: React.ReactElement; label: string }> = [
    { id: 'ssh', icon: h(IconSsh), label: p.labels.ssh },
    { id: 'docker', icon: h(IconDocker), label: p.labels.docker },
  ]
  if (p.overlayAvailable) items.push({ id: 'finos', icon: h(IconCloud), label: p.labels.finos })
  return h('div', { className: 're-type-row', role: 'radiogroup', 'aria-label': '连接类型' },
    items.map(item => h('label', { key: item.id, className: 're-choice' },
      h('input', {
        type: 'radio',
        name: 'new-connection-type',
        checked: p.value === item.id,
        disabled: p.disabled,
        onChange: () => p.onChange(item.id),
      }),
      item.icon,
      h('span', {}, item.label))))
}
