#!/usr/bin/env node
'use strict'

/**
 * 扫描 src/client/icons/svg 下的 SVG，生成 src/client/icons/generated.ts。
 * 替换图标只需覆盖同名 .svg，不需要改任何 TypeScript 配置。
 */
const { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const SVG_DIR = path.join(ROOT, 'src/client/icons/svg')
const OUT_FILE = path.join(ROOT, 'src/client/icons/generated.ts')
const KINDS = ['directory', 'symlink', 'executable', 'archive', 'image', 'video', 'audio', 'config', 'other', 'file']
const PRESENTATION_ATTRS = [
  'fill', 'fill-rule', 'clip-rule', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'opacity', 'fill-opacity', 'stroke-opacity',
]
const FORBIDDEN = /<\s*(?:script|style|foreignObject|image|use|text|animate|animateTransform|set|iframe|object|embed)\b|on[a-z]+\s*=|(?:xlink:)?href\s*=|url\s*\(|<!ENTITY|javascript:/i

function warn(message) {
  console.warn(`[gen-file-icons] ${message}`)
}

function parseAttributes(text) {
  const map = new Map()
  for (const match of text.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    map.set(match[1], match[2] ?? match[3])
  }
  return map
}

function toDataUri(file) {
  let raw = readFileSync(file, 'utf8')
  raw = raw.replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
  const root = /<svg\b([^>]*)>/i.exec(raw)
  if (!root) throw new Error('缺少 <svg> 根元素')
  const end = raw.lastIndexOf('</svg>')
  if (end < 0) throw new Error('缺少 </svg> 结束标签')
  const attrs = parseAttributes(root[1])
  const inner = raw.slice(root.index + root[0].length, end)
  if (!inner.trim()) throw new Error('图标内容为空')
  if (FORBIDDEN.test(inner)) throw new Error('包含不允许的标签、事件或外部引用')

  let viewBox = attrs.get('viewBox')
  if (!viewBox) {
    const width = Number.parseFloat(attrs.get('width') ?? '')
    const height = Number.parseFloat(attrs.get('height') ?? '')
    viewBox = width > 0 && height > 0 ? `0 0 ${width} ${height}` : '0 0 16 16'
  }
  const box = viewBox.trim().split(/[\s,]+/).map(Number)
  if (box.length !== 4 || box.some(value => !Number.isFinite(value)) || box[2] <= 0 || box[3] <= 0) {
    throw new Error(`viewBox 无效：${viewBox}`)
  }
  if (box[2] !== box[3]) warn(`${path.basename(file)} 的 viewBox 不是正方形，已按正方形缩放`)
  if (box[2] > 32 || box[3] > 32) warn(`${path.basename(file)} 的 viewBox 超过 32，建议缩小画布`)

  const preserved = PRESENTATION_ATTRS
    .filter(name => attrs.has(name))
    .map(name => ` ${name}="${attrs.get(name).replace(/"/g, '&quot;')}"`)
    .join('')
  const defaults = { 'stroke-width': '1.35', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }
  const groupAttrs = Object.entries(defaults)
    .filter(([name]) => !attrs.has(name))
    .map(([name, value]) => ` ${name}="${value}"`)
    .join('')
  const normalized = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(' ')}"${preserved}>`
    + `<g vector-effect="non-scaling-stroke"${groupAttrs}>${inner}</g></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`
}

function main() {
  if (!existsSync(SVG_DIR)) {
    warn(`未找到 ${path.relative(ROOT, SVG_DIR)}，将全部使用内置图标`)
  }
  const masks = []
  for (const kind of KINDS) {
    const file = path.join(SVG_DIR, `${kind}.svg`)
    if (!existsSync(file)) continue
    try {
      masks.push([kind, toDataUri(file)])
    } catch (failure) {
      warn(`${path.basename(file)} 已跳过：${failure.message}`)
    }
  }
  let defaultMask
  const defaultFile = path.join(SVG_DIR, 'default.svg')
  if (existsSync(defaultFile)) {
    try {
      defaultMask = toDataUri(defaultFile)
    } catch (failure) {
      warn(`default.svg 已跳过：${failure.message}`)
    }
  }

  const body = masks.map(([kind, mask]) => `  ${kind}: ${JSON.stringify(mask)},`).join('\n')
  const content = `// 此文件由 scripts/gen-file-icons.cjs 自动生成，请勿手改。\n`
    + `// 替换 src/client/icons/svg/*.svg 后运行 pnpm build 即可生效；缺失的类型会回退到 default.svg 或内置图标。\n`
    + `import type { FileKind } from '../file-kind.ts'\n\n`
    + `export const ICON_MASKS: Partial<Record<FileKind, string>> = {\n${body}${body ? '\n' : ''}}\n\n`
    + `export const ICON_DEFAULT_MASK: string | undefined = ${defaultMask === undefined ? 'undefined' : JSON.stringify(defaultMask)}\n`

  mkdirSync(path.dirname(OUT_FILE), { recursive: true })
  const previous = existsSync(OUT_FILE) ? readFileSync(OUT_FILE, 'utf8') : ''
  if (previous !== content) writeFileSync(OUT_FILE, content)
  console.log(`[gen-file-icons] ${masks.length}/${KINDS.length} 个类型图标${defaultMask ? ' + default' : ''}${previous === content ? '（无变化）' : ''}`)
}

main()
