import React from 'react'
import { treeColors } from './theme.ts'

const h = React.createElement
const VIEWBOX = '0 0 16 16'

export type FileGlyphName =
  | 'monitor'
  | 'server'
  | 'folder'
  | 'folderPlus'
  | 'plus'
  | 'up'
  | 'arrowUp'
  | 'arrowRight'
  | 'upload'
  | 'download'
  | 'refresh'
  | 'check'
  | 'x'
  | 'rename'
  | 'trash'
  | 'copy'
  | 'folderGo'
  | 'chevronRight'
  | 'chevronDown'
  | 'alert'
  | 'back'
  | 'forward'
  | 'drive'
  | 'info'
  | 'openExternal'

function stroked(key: string, d: string, width = 1.3): React.ReactElement {
  return h('path', { key, d, fill: 'none', stroke: 'currentColor', strokeWidth: width, strokeLinecap: 'round', strokeLinejoin: 'round' })
}

function folderPath(key: string, extra?: React.ReactNode): React.ReactElement {
  return h(React.Fragment, { key }, h('path', {
    d: 'M2.2 4.7c0-.7.5-1.2 1.2-1.2h2.5l1.3 1.4h5.6c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H3.4c-.7 0-1.2-.5-1.2-1.2V4.7Z',
    fill: treeColors.folderFill,
    stroke: treeColors.folderStroke,
    strokeWidth: 1.25,
    strokeLinejoin: 'round',
  }), extra)
}

/** 文件页专用线性图标：与文件传输页设计稿同一套 16 视图盒路径。 */
export function FileGlyph(p: { name: FileGlyphName; size?: number; style?: React.CSSProperties }): React.ReactElement {
  const size = p.size ?? 14
  let children: React.ReactNode
  switch (p.name) {
    case 'folder':
      children = [folderPath('folder')]
      break
    case 'folderPlus':
      children = [folderPath('folder-plus', h('path', { key: 'plus', d: 'M8 7.1v3.8M6.1 9h3.8', fill: 'none', stroke: treeColors.folderStroke, strokeWidth: 1.25, strokeLinecap: 'round' }))]
      break
    case 'folderGo':
      children = [
        h('path', { key: 'folder', d: 'M2.2 4.7c0-.7.5-1.2 1.2-1.2h2.5l1.3 1.4h5.6c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H3.4c-.7 0-1.2-.5-1.2-1.2V4.7Z', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinejoin: 'round' }),
        stroked('arrow', 'M8 11.8V7.4M6.2 9.1 8 7.3l1.8 1.8', 1.2),
      ]
      break
    case 'monitor':
      children = [
        h('rect', { key: 'screen', x: 2.2, y: 2.8, width: 11.6, height: 8, rx: 1.4, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
        stroked('stand', 'M5.4 13.2h5.2M8 10.8v2.4', 1.25),
      ]
      break
    case 'server':
      children = [
        h('rect', { key: 'top', x: 2.4, y: 2.6, width: 11.2, height: 4.4, rx: 1.2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
        h('rect', { key: 'bottom', x: 2.4, y: 9, width: 11.2, height: 4.4, rx: 1.2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
        stroked('dot-top', 'M4.6 4.8h.01', 1.8),
        stroked('dot-bottom', 'M4.6 11.2h.01', 1.8),
      ]
      break
    case 'plus': children = [stroked('plus', 'M8 3.2v9.6M3.2 8h9.6', 1.4)]; break
    case 'up': children = [stroked('up', 'M8 12.8V3.2M4.2 7 8 3.2 11.8 7', 1.4)]; break
    case 'arrowUp': children = [stroked('up', 'M8 12.6V3.4M4.1 7.1 8 3.2l3.9 3.9', 1.4)]; break
    case 'arrowRight': children = [stroked('right', 'M3.2 8h9.4M8.8 4.2 12.6 8l-3.8 3.8', 1.4)]; break
    case 'upload': children = [stroked('upload', 'M8 10.8V2.9M4.6 6.1 8 2.7l3.4 3.4M2.8 10.6v1.7c0 .6.5 1.1 1.1 1.1h8.2c.6 0 1.1-.5 1.1-1.1v-1.7', 1.35)]; break
    case 'download': children = [stroked('download', 'M8 2.9v7.9M4.6 7.5 8 10.9l3.4-3.4M2.8 10.6v1.7c0 .6.5 1.1 1.1 1.1h8.2c.6 0 1.1-.5 1.1-1.1v-1.7', 1.35)]; break
    case 'refresh': children = [stroked('refresh', 'M13.1 8a5.1 5.1 0 1 1-1.5-3.6M13.2 2.9v3.3h-3.3', 1.35)]; break
    case 'check': children = [stroked('check', 'm2.6 8.3 3.2 3.2 7.6-7.6', 1.8)]; break
    case 'x': children = [stroked('x', 'M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8', 1.6)]; break
    case 'rename': children = [stroked('pen', 'M10.7 2.9 13.1 5.3 5.5 12.9l-3.1.6.6-3.1L10.7 2.9Z', 1.25), stroked('line', 'm9.4 4.2 2.4 2.4', 1.25)]; break
    case 'trash': children = [stroked('trash', 'M3.3 4.6h9.4M6.2 4.6V3.3h3.6v1.3M4.6 4.6l.5 8.1h5.8l.5-8.1M6.8 7v3.6M9.2 7v3.6', 1.25)]; break
    case 'copy': children = [
      h('rect', { key: 'front', x: 5.4, y: 5.2, width: 7.4, height: 8, rx: 1.1, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
      stroked('back', 'M3.4 10.7V3.8c0-.7.5-1.2 1.2-1.2h5.6', 1.25),
    ]; break
    case 'chevronRight': children = [stroked('chevron', 'm6 3.6 4.4 4.4L6 12.4', 1.45)]; break
    case 'chevronDown': children = [stroked('chevron', 'm3.6 6 4.4 4.4L12.4 6', 1.45)]; break
    case 'alert': children = [stroked('triangle', 'M8 2.4 14 13H2L8 2.4Z', 1.25), stroked('bang', 'M8 6.2v3.1M8 11.2h.01', 1.4)]; break
    case 'back': children = [stroked('left', 'M12.8 8H3.4M7.2 4.2 3.4 8l3.8 3.8', 1.4)]; break
    case 'forward': children = [stroked('right', 'M3.2 8h9.4M8.8 4.2 12.6 8l-3.8 3.8', 1.4)]; break
    case 'drive': children = [
      h('rect', { key: 'body', x: 2.2, y: 3.4, width: 11.6, height: 9.2, rx: 1.5, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
      stroked('slot', 'M3.1 10.1h9.8', 1.1),
      stroked('led', 'M11.3 11.6h.01', 1.7),
    ]; break
    case 'info': children = [
      h('circle', { key: 'circle', cx: 8, cy: 8, r: 5.5, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
      stroked('stem', 'M8 7.2v4M8 4.9h.01', 1.4),
    ]; break
    case 'openExternal': children = [
      stroked('box', 'M6.2 3.4H3.6c-.6 0-1.1.5-1.1 1.1v7.9c0 .6.5 1.1 1.1 1.1h7.9c.6 0 1.1-.5 1.1-1.1V9.8', 1.25),
      stroked('arrow', 'M8.4 3.2h4.4v4.4M12.6 3.4 7.2 8.8', 1.3),
    ]; break
  }
  return h('svg', {
    width: size, height: size, viewBox: VIEWBOX, fill: 'none', 'aria-hidden': true, focusable: false,
    style: { flex: 'none', display: 'block', ...p.style },
  }, ...(Array.isArray(children) ? children : [children]))
}