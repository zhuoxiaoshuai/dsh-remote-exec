import React from 'react'
import { ICON_VIEWBOX, iconPaths, iconShell } from './contract.ts'

const h = React.createElement

/** 符号链接：两段链环。 */
export function IconSymlink(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, iconPaths([
    'M6.6 9.4 9.4 6.6',
    'M6.9 4.4 8.2 3.1a2.1 2.1 0 0 1 3 3L9.9 7.4',
    'M9.1 11.6 7.8 12.9a2.1 2.1 0 0 1-3-3L6.1 8.6',
  ]))
}

/** 可执行文件：文件轮廓 + 终端提示符。 */
export function IconExecutable(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, [
    ...iconPaths([
      'M4.1 2.4h5.6l3.1 3.1v7.1c0 .5-.4.9-.9.9H4.1c-.5 0-.9-.4-.9-.9V3.3c0-.5.4-.9.9-.9z',
      'M9.4 2.5v3.2h3.2',
      'M5.4 9.2l1.3 1.2-1.3 1.2',
      'M8.5 11.6h2.2',
    ]),
  ])
}

/** 压缩包：带拉链的箱子。 */
export function IconArchive(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, [
    ...iconPaths([
      'M2.6 4.5h10.8v8c0 .6-.5 1.1-1.1 1.1H3.7c-.6 0-1.1-.5-1.1-1.1v-8z',
      'M2.6 4.5V3.4c0-.4.3-.7.7-.7h9.4c.4 0 .7.3.7.7v1.1',
      'M7.3 4.7h1.4M7.3 6.6h1.4M7.3 8.5h1.4M7.3 10.4h1.4M7.3 12.3h1.4',
    ]),
  ])
}

/** 图片：相框、太阳与山。 */
export function IconImage(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, [
    h('rect', { key: 'frame', x: 2.4, y: 3.6, width: 11.2, height: 8.8, rx: 1.4 }),
    h('circle', { key: 'sun', cx: 5.7, cy: 6.3, r: 0.9 }),
    ...iconPaths(['M2.9 11.3 6.2 8.2l2.1 1.9 2.2-2.3 2.6 2.7']),
  ])
}

/** 视频：播放框与三角。 */
export function IconVideo(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, [
    h('rect', { key: 'frame', x: 2.4, y: 3.6, width: 11.2, height: 8.8, rx: 1.4 }),
    ...iconPaths(['M6.7 6v4l3.6-2z']),
  ])
}

/** 音频：双音符。 */
export function IconAudio(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, [
    ...iconPaths(['M6.2 11.4V5.2l4.4-1.1v5.9']),
    h('circle', { key: 'note-a', cx: 5, cy: 11.8, r: 1.2 }),
    h('circle', { key: 'note-b', cx: 9.4, cy: 10.7, r: 1.2 }),
  ])
}

/** 配置文件：花括号。 */
export function IconConfig(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, iconPaths([
    'M6.4 3.8c-1.1 0-1.6.6-1.6 1.5V6.8c0 .7-.4 1.1-1.1 1.2.7.1 1.1.5 1.1 1.2v1.5c0 .9.5 1.5 1.6 1.5',
    'M9.6 3.8c1.1 0 1.6.6 1.6 1.5V6.8c0 .7.4 1.1 1.1 1.2-.7.1-1.1.5-1.1 1.2v1.5c0 .9-.5 1.5-1.6 1.5',
  ]))
}

/** 其他类型：文件轮廓 + 感叹号。 */
export function IconOther(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, iconPaths([
    'M4.1 2.4h5.6l3.1 3.1v7.1c0 .5-.4.9-.9.9H4.1c-.5 0-.9-.4-.9-.9V3.3c0-.5.4-.9.9-.9z',
    'M9.4 2.5v3.2h3.2',
    'M8 7.4v3.1',
    'M8 12.2h.01',
  ]))
}

/** 普通文件：折角文件轮廓。 */
export function IconFile(): React.ReactElement {
  return iconShell(ICON_VIEWBOX, iconPaths([
    'M4.1 2.4h5.6l3.1 3.1v7.1c0 .5-.4.9-.9.9H4.1c-.5 0-.9-.4-.9-.9V3.3c0-.5.4-.9.9-.9z',
    'M9.4 2.5v3.2h3.2',
  ]))
}
