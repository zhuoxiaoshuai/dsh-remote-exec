import React from 'react'

const h = React.createElement

/** 图标显示尺寸：实际像素只由外层槽位决定，图标内部不得写死。 */
export const ICON_SIZE = 16
/** 默认画布；其他图标允许正方形画布，但不超过 32。 */
export const ICON_VIEWBOX = `0 0 ${ICON_SIZE} ${ICON_SIZE}`
/** 16 画布下的视觉描边；换画布由 non-scaling-stroke 保持像素宽度。 */
export const ICON_STROKE = 1.35

/** 统一线性图标外壳：正方形 viewBox 会被等比缩放到外层 16×16 槽位。 */
export function iconShell(viewBox: string, children: React.ReactNode): React.ReactElement {
  return h('svg', {
    viewBox,
    width: '100%',
    height: '100%',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: ICON_STROKE,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    focusable: false,
  }, h('g', { vectorEffect: 'non-scaling-stroke' }, children))
}

/** 实心图标外壳：填充与描边由图标自己提供主题令牌。 */
export function filledIconShell(viewBox: string, children: React.ReactNode): React.ReactElement {
  return h('svg', {
    viewBox,
    width: '100%',
    height: '100%',
    'aria-hidden': true,
    focusable: false,
  }, h('g', { vectorEffect: 'non-scaling-stroke' }, children))
}

/** 连接树既有线性图标外壳：保留固定像素与 .ic 类，避免动作图标跟随新槽位改变。 */
export function glyph(children: React.ReactNode, size = ICON_SIZE): React.ReactElement {
  return h('svg', {
    className: 'ic',
    width: size,
    height: size,
    viewBox: ICON_VIEWBOX,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: ICON_STROKE,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    focusable: false,
  }, h('g', { vectorEffect: 'non-scaling-stroke' }, children))
}

/** 路径数组辅助；key 只用于 React 列表，不进入 DOM。 */
export function iconPaths(list: readonly string[]): React.ReactNode[] {
  return list.map((d, index) => h('path', { key: index, d }))
}
