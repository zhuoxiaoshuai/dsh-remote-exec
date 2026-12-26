import React from 'react'
import { fileKindIconColor, type FileKind } from '../file-kind.ts'
import { IconArchive, IconAudio, IconConfig, IconExecutable, IconFile, IconImage, IconOther, IconSymlink, IconVideo } from './file-kinds.ts'
import { ICON_DEFAULT_MASK, ICON_MASKS } from './generated.ts'
import { IconFolder } from './tree.ts'

const h = React.createElement

/** 文件列表类型图标尺寸：比连接树的 16px 图标大一档，行高仍是 30。 */
const TYPE_ICON_SIZE = 20

/** 内置图标：SVG 文件缺失且没有 default.svg 时兜底，正常替换图标不会用到。 */
export const ICON_BY_KIND: Record<FileKind, () => React.ReactElement> = {
  directory: IconFolder,
  symlink: IconSymlink,
  executable: IconExecutable,
  archive: IconArchive,
  image: IconImage,
  video: IconVideo,
  audio: IconAudio,
  config: IconConfig,
  other: IconOther,
  file: IconFile,
}

/** 用 SVG 作为遮罩着色：只保留图形轮廓，颜色由文件类型统一控制。 */
function maskStyle(mask: string, color: string, size: number): React.CSSProperties {
  const image = `url("${mask}")`
  return {
    width: size,
    height: size,
    flex: 'none',
    backgroundColor: color,
    WebkitMaskImage: image,
    maskImage: image,
    WebkitMaskSize: 'contain',
    maskSize: 'contain',
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
    WebkitMaskPosition: 'center',
    maskPosition: 'center',
  }
}

/** 选择遮罩：同名文件优先，缺失时回退 default.svg。 */
export function iconMask(
  kind: FileKind,
  masks: Partial<Record<FileKind, string>> = ICON_MASKS,
  fallbackMask: string | undefined = ICON_DEFAULT_MASK,
): string | undefined {
  return masks[kind] ?? fallbackMask
}

/** 文件类型图标：优先使用 svg 目录中的同名文件，缺失时回退 default.svg，再回退内置图标。 */
export function FileKindIcon(p: { kind: FileKind; size?: number }): React.ReactElement {
  const size = p.size ?? TYPE_ICON_SIZE
  const mask = iconMask(p.kind)
  if (mask) {
    return h('span', {
      'data-file-icon': p.kind,
      'data-file-icon-source': 'svg',
      style: maskStyle(mask, fileKindIconColor(p.kind), size),
    })
  }
  const Icon = ICON_BY_KIND[p.kind]
  return h('span', {
    'data-file-icon': p.kind,
    'data-file-icon-source': 'builtin',
    style: { width: size, height: size, flex: 'none', display: 'grid', placeItems: 'center', color: fileKindIconColor(p.kind) },
  }, h(Icon))
}
