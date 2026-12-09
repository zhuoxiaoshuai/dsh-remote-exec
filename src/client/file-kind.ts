import type { FileType } from '../files/contracts.ts'
import { colors } from './ui.ts'
import { treeColors } from './theme.ts'

/** 文件列表图标与配色的统一分类；判定顺序与旧 nameColor 保持一致。 */
export type FileKind = 'directory' | 'symlink' | 'executable' | 'archive' | 'image' | 'video' | 'audio' | 'config' | 'other' | 'file'

export interface FileKindInput {
  name: string
  type: FileType
  mode?: number
  path?: string
}

const ARCHIVE = /\.(?:zip|tar|gz|tgz|bz2|xz|zst|7z|rar|jar)$/i
const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|ico)$/i
const VIDEO = /\.(?:mp4|mkv|mov|avi)$/i
const AUDIO = /\.(?:mp3|wav|flac)$/i
const CONFIG = /\.(?:conf|cfg|ini|ya?ml|json|toml|xml|properties|env|sh|service)$/i
/** 低饱和类型色：和主题文字色中和，避免红绿蓝紫在列表里过亮。 */
const MEDIA_BASE = '#7d7292'
const CONFIG_BASE = '#5f8580'
const OTHER_BASE = '#927474'
const mutedTone = (base: string): string => `color-mix(in srgb, ${base} 58%, ${colors.text})`

export function fileKind(entry: FileKindInput): FileKind {
  if (entry.type === 'directory') return 'directory'
  if (entry.type === 'symlink') return 'symlink'
  if (entry.type === 'file' && typeof entry.mode === 'number' && (entry.mode & 0o111) !== 0) return 'executable'
  if (ARCHIVE.test(entry.name)) return 'archive'
  if (IMAGE.test(entry.name)) return 'image'
  if (VIDEO.test(entry.name)) return 'video'
  if (AUDIO.test(entry.name)) return 'audio'
  if (CONFIG.test(entry.name)) return 'config'
  // /etc 下大量无扩展名配置（hostname、services、protocols…）也按配置处理。
  if (entry.type === 'file' && entry.path?.startsWith('/etc/')) return 'config'
  if (entry.type === 'other') return 'other'
  return 'file'
}

/** 名称颜色：统一跟随主题文字色，目录不再用蓝色，类型只靠图标区分。 */
export function fileKindTextColor(_kind: FileKind): string {
  return colors.text
}

/** 图标颜色：低饱和类型色，文件夹保留柔和琥珀，其余接近中性。 */
export function fileKindIconColor(kind: FileKind): string {
  switch (kind) {
    case 'directory':
      return mutedTone(treeColors.folderStroke)
    case 'symlink':
      return mutedTone(colors.accent)
    case 'executable':
      return mutedTone(colors.ok)
    case 'archive':
      return mutedTone(colors.dangerText)
    case 'image':
    case 'video':
    case 'audio':
      return mutedTone(MEDIA_BASE)
    case 'config':
      return mutedTone(CONFIG_BASE)
    case 'other':
      return mutedTone(OTHER_BASE)
    default:
      return treeColors.rowIcon
  }
}
