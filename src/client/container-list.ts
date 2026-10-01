import React, { useId } from 'react'
import type { DockerContainer } from '../docker-adapter.ts'
import { pickerStyles as css } from './picker-styles.ts'
const h = React.createElement

/** Visible cards for a short running-container list. */
export function ContainerList(p: {
  containers: DockerContainer[]
  value: string
  disabled: boolean
  onChange(id: string): void
}): React.ReactElement {
  const labelId = useId()
  return h('div', { style: { display: 'grid', gap: 5, minWidth: 0 } },
    h('div', { id: labelId }, '容器'),
    h('div', { role: 'listbox', 'aria-labelledby': labelId, style: css.list },
      p.containers.map(row => {
        const selected = row.id === p.value
        return h('button', {
          key: row.id,
          type: 'button',
          role: 'option',
          'data-value': row.id,
          'aria-selected': selected,
          disabled: p.disabled,
          onClick: () => { if (row.id !== p.value) p.onChange(row.id) },
          style: { ...(selected ? css.selected : css.row), ...(p.disabled ? { opacity: 0.65, cursor: 'default' } : null) },
        },
          h('div', { style: css.rowTitle }, h('span', { style: css.dot, 'aria-hidden': true }), h('span', {}, row.name)),
          h('div', { style: css.badge }, row.status),
          h('div', { style: css.image }, row.image))
      })))
}
