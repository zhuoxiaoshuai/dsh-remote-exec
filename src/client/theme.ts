import type { CSSProperties } from 'react'
import type { ITheme } from '@xterm/xterm'

/**
 * 面板颜色走 CSS 变量（`.remote-shell-root` 上的 `--re-*`），宿主有 `--dsw-alias-*` 时跟着变。
 * xterm 画布不解析 `var()`，只用下面两套不透明色板。
 *
 * 宿主契约：`html { color-scheme }` 已写上时，只看 `body[data-ds-dark-theme]`（没有就是浅色）。
 * 还没写时才看系统 `prefers-color-scheme`。
 */
const DARK_ATTR = 'data-ds-dark-theme'

interface Chrome {
  bg: string
  panel: string
  input: string
  text: string
  muted: string
  border: string
  accent: string
  button: string
  dangerBg: string
  dangerText: string
  ok: string
}

interface Scheme extends Chrome {
  xterm: ITheme
}

/** 有对应宿主令牌的表面色。强调色、按钮、危险底和成功色按明暗固定，避免玻璃皮肤把它们洗透。 */
const HOST_TOKEN: Partial<Record<keyof Chrome, string>> = {
  bg: '--dsw-alias-bg-base',
  panel: '--dsw-alias-bg-layer-1',
  input: '--dsw-alias-bg-layer-1',
  text: '--dsw-alias-label-primary',
  muted: '--dsw-alias-label-secondary',
  border: '--dsw-alias-border-l2',
  dangerText: '--dsw-alias-state-error-primary',
}

const light: Scheme = {
  bg: '#f6f8fa',
  panel: '#ffffff',
  input: '#f3f6f9',
  text: '#283546',
  muted: '#6b7785',
  border: '#d7dee7',
  accent: '#2563eb',
  button: '#e8eef4',
  dangerBg: '#fdecea',
  dangerText: '#b42318',
  ok: '#1f7a45',
  xterm: {
    background: '#f6f8fa',
    foreground: '#283546',
    cursor: '#283546',
    selectionBackground: '#c9d7ea',
    black: '#283546',
    red: '#c2414d',
    green: '#1f7a45',
    yellow: '#a16207',
    blue: '#1d6fbf',
    magenta: '#8b3fbf',
    cyan: '#0e7490',
    white: '#5c6b7a',
    brightBlack: '#6b7688',
    brightRed: '#e35d6a',
    brightGreen: '#2f9e4f',
    brightYellow: '#c48a1a',
    brightBlue: '#3b82c4',
    brightMagenta: '#a855c7',
    brightCyan: '#14919b',
    brightWhite: '#283546',
  },
}

const dark: Scheme = {
  bg: '#11151d',
  panel: '#1e1e1e',
  input: '#151515',
  text: '#e8e8e8',
  muted: '#9a9a9a',
  border: '#3c3c3c',
  accent: '#6baaff',
  button: '#2d2d2d',
  dangerBg: '#351d24',
  dangerText: '#ffb4a9',
  ok: '#65c466',
  xterm: {
    background: '#0b0e14',
    foreground: '#b9c5d6',
    cursor: '#d7e3f4',
    selectionBackground: '#2b3a52',
    black: '#0b0e14',
    red: '#e35d6a',
    green: '#65c466',
    yellow: '#e5a84b',
    blue: '#5fa8e6',
    magenta: '#c07ae0',
    cyan: '#4fc3c7',
    white: '#b9c5d6',
    brightBlack: '#6b7688',
    brightRed: '#ff7b85',
    brightGreen: '#7ee08a',
    brightYellow: '#f0c06a',
    brightBlue: '#7ab8ef',
    brightMagenta: '#d79ced',
    brightCyan: '#6fd8dc',
    brightWhite: '#e8eef7',
  },
}

const CHROME_KEYS = ['bg', 'panel', 'input', 'text', 'muted', 'border', 'accent', 'button', 'dangerBg', 'dangerText', 'ok'] as const

function cssVar(key: keyof Chrome): string {
  return `--re-${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`
}

function declarationEntries(scheme: Chrome): [string, string][] {
  return CHROME_KEYS.map(key => {
    const token = HOST_TOKEN[key]
    const value = token ? `var(${token}, ${scheme[key]})` : scheme[key]
    return [cssVar(key), value]
  })
}

function declarations(scheme: Chrome): string {
  return declarationEntries(scheme).map(([name, value]) => `${name}:${value}`).join(';')
}

/** 挂到面板根上。深色选择器覆盖同一组变量，组件只引用 `colors`。 */
export const themeCss = `.remote-shell-root{${declarations(light)}}body[${DARK_ATTR}] .remote-shell-root{${declarations(dark)}}`

/**
 * 同一组变量写在根节点的 inline style 上。宿主若丢掉插件的 `<style>`，
 * `var(--re-*)` 会失效，表面变成透明，深色遮罩就会透出来。
 */
export function themeVars(hostDark: boolean): CSSProperties {
  return Object.fromEntries(declarationEntries(hostDark ? dark : light)) as CSSProperties
}

export const colors = Object.fromEntries(CHROME_KEYS.map(key => [key, `var(${cssVar(key)})`])) as { [K in keyof Chrome]: string }

export interface ThemeDoc {
  documentElement?: { style?: { colorScheme?: string } }
  body?: { hasAttribute?(name: string): boolean }
  defaultView?: { matchMedia?(query: string): { matches: boolean } | undefined } | null
}

function hostDocument(doc?: ThemeDoc): ThemeDoc | undefined {
  if (doc) return doc
  return typeof document === 'undefined' ? undefined : document
}

/** 见文件头的宿主契约。无 document 时视为浅色。 */
export function isHostDark(doc?: ThemeDoc): boolean {
  const root = hostDocument(doc)
  if (!root) return false
  if (root.documentElement?.style?.colorScheme) return root.body?.hasAttribute?.(DARK_ATTR) === true
  try {
    return root.defaultView?.matchMedia?.('(prefers-color-scheme: dark)')?.matches === true
  } catch {
    return false
  }
}

/** 主题属性变化后再读 `isHostDark`。只观察 body 的暗色属性和 html 的 style。 */
export function subscribeHostTheme(onChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {}
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: [DARK_ATTR] })
  return () => observer.disconnect()
}

export function xtermTheme(doc?: ThemeDoc): ITheme {
  return (isHostDark(doc) ? dark : light).xterm
}
