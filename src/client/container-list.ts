import React, { useId } from 'react'
import type { DockerContainer } from '../docker-adapter.ts'
const h = React.createElement

/** 弹窗内的容器列表：沿用底线/浅填充体系，选中态只加一条 ink 左标。 */
export function ContainerList(p: {
  containers: DockerContainer[]
  value: string
  disabled: boolean
  onChange(id: string): void
}): React.ReactElement {
  const labelId = useId()
  return h('div', { className: 're-field', style: { marginTop: 7 } },
    h('div', { id: labelId, className: 're-field-label' }, '容器'),
    h('div', { role: 'listbox', 'aria-labelledby': labelId, style: { display: 'grid', gap: 2, maxHeight: 150, overflowY: 'auto', marginTop: 2 } },
      p.containers.map(row => h('button', {
        key: row.id,
        type: 'button',
        role: 'option',
        className: 're-opt',
        'data-value': row.id,
        'aria-selected': row.id === p.value,
        disabled: p.disabled,
        onClick: () => { if (row.id !== p.value) p.onChange(row.id) },
      },
        h('span', { className: 're-opt-name' }, h('span', { className: 're-dot', 'data-on': true, 'aria-hidden': true }), h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, row.name)),
        h('span', { className: 're-opt-tag' }, row.status),
        h('span', { className: 're-opt-meta' }, row.image)))))
}
