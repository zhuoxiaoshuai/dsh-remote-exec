import React from 'react'
import { treeColors } from '../theme.ts'
import { ICON_VIEWBOX, filledIconShell, iconPaths, iconShell } from './contract.ts'

const h = React.createElement

/** 文件夹使用浅琥珀填充，与连接图标的线性风格区分层级。 */
export function IconFolder(): React.ReactElement {
  return filledIconShell(ICON_VIEWBOX, h('path', {
    d: 'M2.2 5.05c0-.67.54-1.2 1.2-1.2h2.5c.3 0 .58.13.78.35l.84.95h4.88c.66 0 1.2.53 1.2 1.2v4.1c0 .66-.54 1.2-1.2 1.2H3.4c-.66 0-1.2-.54-1.2-1.2v-5.4z',
    fill: treeColors.folderFill,
    stroke: treeColors.folderStroke,
    strokeWidth: 1.1,
    strokeLinejoin: 'round',
  }))
}

/** 折叠箭头：方向由外层旋转，图标本身只画向右箭头。 */
export function IconChevron(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, iconPaths(['M6.4 4.5 9.9 8l-3.5 3.5']))
}

/** 一键展开/收起：双箭头叠层；尺寸与 database 入口一致（16px、1.2 描边、currentColor 单色）。 */
export function IconFoldAll(): React.ReactElement {
  return h('svg', {
    width: 16, height: 16, viewBox: ICON_VIEWBOX, fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
  },
    h('path', { d: 'M4.6 4.8 8 8.2l3.4-3.4' }),
    h('path', { d: 'M4.6 9 8 12.4 11.4 9' }))
}
