import React, { useState } from 'react'
import { colors } from './ui.ts'

const h = React.createElement

/* 顶栏与连接树头共用一份按钮规格：高 28、圆角 6、字号 12、图标 14。
   颜色只取既有令牌，tonal 与 hover 由 color-mix 派生，不新增色值。 */
export const TOOLBAR_HEIGHT = 28
export const TOOLBAR_RADIUS = 6
export const TOOLBAR_FONT_SIZE = 12
export const TOOLBAR_ICON_SIZE = 14
export const TOOLBAR_ICON_GAP = 6
export const TOOLBAR_ICON_GROUP_GAP = 2
export const TOOLBAR_GROUP_GAP = 8
/** 顶栏容器高度与各分组几何：44px 单行，内部 30px 控件 + 24px 工具胶囊。 */
export const TOOLBAR_TOP_HEIGHT = 44
export const TOOLBAR_TOP_PADDING_X = 12
export const TOOLBAR_CTA_HEIGHT = 30
export const TOOLBAR_NAV_HEIGHT = 26
export const TOOLBAR_UTILITY_SIZE = 24
const DISABLED_OPACITY = 0.5
/* 悬停底与底色混合成不透明色：半透明底会让按钮文字失去亚像素抗锯齿。 */
const HOVER_BG = `color-mix(in srgb, ${colors.text} 5%, ${colors.bg})`
const TONAL_BG = `color-mix(in srgb, ${colors.accent} 8%, ${colors.panel})`
const TONAL_HOVER_BG = `color-mix(in srgb, ${colors.accent} 13%, ${colors.panel})`
const CTA_BG = `linear-gradient(180deg, color-mix(in srgb, ${colors.accent} 7%, ${colors.panel}), color-mix(in srgb, ${colors.accent} 12%, ${colors.panel}))`
const CTA_HOVER_BG = `linear-gradient(180deg, color-mix(in srgb, ${colors.accent} 10%, ${colors.panel}), color-mix(in srgb, ${colors.accent} 16%, ${colors.panel}))`
const CTA_BORDER = `color-mix(in srgb, ${colors.accent} 23%, transparent)`
const CTA_TEXT = `color-mix(in srgb, ${colors.accent} 92%, ${colors.text})`
const DANGER = `color-mix(in srgb, ${colors.dangerText} 82%, ${colors.text})`
const NAV_IDLE_TEXT = `color-mix(in srgb, ${colors.text} 68%, ${colors.muted})`
const NAV_IDLE_ICON = `color-mix(in srgb, ${colors.text} 34%, ${colors.muted})`

/** 文字组内部间距 6；纯图标组 2；两组之间由行容器留 8。 */
export const toolbarRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: TOOLBAR_GROUP_GAP }
export const toolbarTextGroupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: TOOLBAR_ICON_GAP }
export const toolbarIconGroupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: TOOLBAR_ICON_GROUP_GAP }
/** 顶栏四视图分段导航：整体一枚浅灰胶囊，激活项白底紫字。 */
export const toolbarNavGroupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, padding: 2, borderRadius: 9, background: `color-mix(in srgb, ${colors.text} 4.5%, ${colors.bg})`, border: `1px solid color-mix(in srgb, ${colors.text} 5.5%, transparent)`, boxSizing: 'border-box', flex: '0 1 auto', minWidth: 0, maxWidth: '100%' }
/** 顶栏右侧工具胶囊：窗口 / 字号 / 帮助同组，贴右对齐。 */
export const toolbarUtilityGroupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 1, height: 30, padding: 2, borderRadius: 8, border: `1px solid ${colors.border}`, background: `color-mix(in srgb, ${colors.panel} 94%, ${colors.bg})`, boxSizing: 'border-box', marginLeft: 'auto', flex: 'none' }
/** 顶栏容器：44px 单行，保留 flexWrap 以便窄宽度自动换行。 */
export const toolbarTopStyle: React.CSSProperties = { ...toolbarRowStyle, minHeight: TOOLBAR_TOP_HEIGHT, padding: `0 ${TOOLBAR_TOP_PADDING_X}px`, gap: 7, background: `color-mix(in srgb, ${colors.panel} 94%, ${colors.bg})`, boxSizing: 'border-box' }
export const toolbarSeparatorStyle: React.CSSProperties = { width: 1, height: 14, background: colors.border, margin: '0 2px', flex: 'none' }

/** 工具条线性图标统一 14px，描边与连接树保持一致。 */
export function toolbarGlyph(...paths: string[]): React.ReactElement {
  return toolbarGlyphAt(TOOLBAR_ICON_SIZE, 1.35, ...paths)
}
function toolbarGlyphAt(size: number, strokeWidth: number, ...paths: string[]): React.ReactElement {
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
    ...paths.map((d, index) => h('path', { key: index, d })))
}

/* 字号按钮沿用终端既有 10–24px 区间：A 为主体，右下角接减号或加号。 */
const FONT_A_PATHS = ['M1.8 12.6 5 4.2 8.2 12.6', 'M3 9.4h4']
export const IconFontDown = toolbarGlyph(...FONT_A_PATHS, 'M10.4 12h4')
export const IconFontUp = toolbarGlyph(...FONT_A_PATHS, 'M10.4 12h4', 'M12.4 10v4')
export const IconClose = toolbarGlyph('M4.5 4.5l7 7', 'M11.5 4.5l-7 7')
export const IconPlus = toolbarGlyph('M8 3.2v9.6', 'M3.2 8h9.6')
export const IconFolder = toolbarGlyph(
  'M2.4 5.1c0-.6.5-1.1 1.1-1.1h2.2c.3 0 .55.11.75.32l.8.9h4.35c.6 0 1.1.5 1.1 1.1v5.6c0 .6-.5 1.1-1.1 1.1H3.5c-.6 0-1.1-.5-1.1-1.1V5.1z',
)
export const IconTerminal = toolbarGlyph(
  'M2.3 5.4h11.4',
  'M5 7.6 6.7 9.1 5 10.6',
  'M8.5 10.6h2.7',
  'M2.3 4.4c0-.6.5-1 1-1h9.4c.6 0 1 .4 1 1v7.2c0 .6-.4 1-1 1H3.3c-.6 0-1-.4-1-1V4.4z',
)

/* 顶栏四视图线性图标：12px、1.4 描边，只用于顶栏分段导航。 */
const navGlyph = (...paths: string[]): React.ReactElement => toolbarGlyphAt(12, 1.4, ...paths)
export const IconBatch = navGlyph(
  'M4.2 3.2h5.4c1 0 1.9.8 1.9 1.9v4.2c0 1.1-.9 1.9-1.9 1.9H4.2c-1.1 0-1.9-.8-1.9-1.9V5.1c0-1.1.8-1.9 1.9-1.9Z',
  'M5.2 1.8h6.7c1 0 1.8.8 1.8 1.8v6.7',
  'm4.9 6.2 1.7 1.7-1.7 1.7M8.1 9.6h2.1',
)
export const IconRecords = navGlyph('M3 4.4h10M3 8h10M3 11.6h6.2', 'M13.9 11.4a1.3 1.3 0 1 1-2.6 0 1.3 1.3 0 0 1 2.6 0Z')
export const IconTerminalNav = navGlyph(
  'M4.2 3h7.6c1.1 0 2 .9 2 2v6c0 1.1-.9 2-2 2H4.2c-1.1 0-2-.9-2-2V5c0-1.1.9-2 2-2Z',
  'm4.8 6.3 1.7 1.7-1.7 1.7M8.2 9.8h2.6',
)
export const IconFiles = navGlyph(
  'M2.2 4.5c0-.7.5-1.2 1.2-1.2h2.4l1.3 1.5h5.5c.7 0 1.2.5 1.2 1.2v5.9c0 .7-.5 1.2-1.2 1.2H3.4c-.7 0-1.2-.5-1.2-1.2V4.5Z',
)
export const IconHosts = navGlyph(
  'M3.2 3.3h9.6c.6 0 1 .4 1 1v2.1c0 .6-.4 1-1 1H3.2c-.6 0-1-.4-1-1V4.3c0-.6.4-1 1-1Z',
  'M3.2 8.6h9.6c.6 0 1 .4 1 1v2.1c0 .6-.4 1-1 1H3.2c-.6 0-1-.4-1-1V9.6c0-.6.4-1 1-1Z',
  'M4.6 5.35h.01M4.6 10.65h.01',
)
export const IconAssistant = navGlyph(
  'M8 2.6c3.1 0 5.6 2.2 5.6 4.9S11.1 12.4 8 12.4c-.5 0-1-.1-1.5-.2L3.8 13.4l.6-2.6C3.3 10 2.4 8.8 2.4 7.5 2.4 4.8 4.9 2.6 8 2.6Z',
  'M6.2 6.2h3.6M6.2 8.2h2.2',
)

/**
 * 新建类按钮的统一图标：显式加号在前，类型图标可选在后。
 * data-add-icon 同时作为验收断言标记，避免只靠文字判断「新增」语义。
 */
export function AddGlyph(props: { icon?: React.ReactElement }): React.ReactElement {
  return h('span', { 'data-add-icon': true, style: { display: 'inline-flex', alignItems: 'center', gap: 2, flex: 'none' } },
    IconPlus, props.icon ?? null)
}

export type ToolbarButtonVariant = 'default' | 'top-icon' | 'cta' | 'nav' | 'utility'

export interface ToolbarButtonProps {
  /** 可见文字；纯图标按钮省略。 */
  label?: string
  /** 纯图标按钮的无障碍名称，同时作为 title 提示。 */
  ariaLabel?: string
  /** 文字按钮的补充提示。 */
  title?: string
  /** 图标；省略时为纯文字按钮。 */
  icon?: React.ReactElement
  /** 主操作：tonal 浅底 + accent 文字。 */
  primary?: boolean
  /** 危险动作：仅 hover / 聚焦时转红。 */
  danger?: boolean
  /** 视图切换的按下态。 */
  pressed?: boolean
  expanded?: boolean
  dataView?: string
  /** 纯图标按钮的稳定标识，渲染为 data-toolbar-action，便于验收断言。 */
  dataAction?: string
  disabled?: boolean
  /** 顶栏样式变体；默认保持抽屉树头使用的紧凑按钮规格。 */
  variant?: ToolbarButtonVariant
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void
}

/** 顶栏与树头共用的按钮：同一高度、圆角、字号、图标尺寸与间距。 */
export function ToolbarButton(props: ToolbarButtonProps): React.ReactElement {
  const [hovered, setHovered] = useState(false)
  const [focusRing, setFocusRing] = useState(false)
  const disabled = props.disabled === true
  const active = !disabled && (hovered || focusRing)
  const variant = props.variant ?? 'default'
  const iconOnly = !props.label
  const nav = variant === 'nav'
  const utility = variant === 'utility'
  const topIcon = variant === 'top-icon'
  const cta = variant === 'cta'
  const background = cta
    ? (active ? CTA_HOVER_BG : CTA_BG)
    : props.primary
      ? (active ? TONAL_HOVER_BG : TONAL_BG)
      : nav
        ? (props.pressed ? colors.panel : active ? `color-mix(in srgb, ${colors.panel} 65%, ${colors.bg})` : 'transparent')
        : active || props.pressed ? HOVER_BG : 'transparent'
  const tone = props.danger && active ? DANGER
    : cta ? CTA_TEXT
      : props.primary ? colors.accent
        : nav ? (props.pressed ? colors.accent : active ? colors.text : NAV_IDLE_TEXT)
          : active || props.pressed ? colors.text : colors.muted
  const height = cta ? TOOLBAR_CTA_HEIGHT : nav ? TOOLBAR_NAV_HEIGHT : utility ? TOOLBAR_UTILITY_SIZE : TOOLBAR_HEIGHT
  const width = utility ? TOOLBAR_UTILITY_SIZE : iconOnly ? TOOLBAR_HEIGHT : undefined
  const padding = utility ? 0 : cta ? '0 11px 0 9px' : nav ? '0 9px 0 8px' : iconOnly ? 0 : '0 8px'
  const radius = cta ? 8 : nav ? 7 : utility ? 6 : TOOLBAR_RADIUS
  const fontSize = utility ? 11.5 : TOOLBAR_FONT_SIZE
  const gap = utility ? 3 : cta ? 5 : nav ? 5 : TOOLBAR_ICON_GAP
  const fontWeight = cta ? 600 : nav ? (props.pressed ? 600 : 500) : undefined
  const border = cta ? `1px solid ${CTA_BORDER}` : nav && props.pressed ? '1px solid color-mix(in srgb, var(--re-accent) 17%, transparent)' : 0
  const boxShadow = cta
    ? `0 1px 1px color-mix(in srgb, ${colors.accent} 7%, transparent)`
    : nav && props.pressed
      ? '0 1px 2px rgba(16,24,40,.09)'
      : undefined
  const iconNode = nav
    ? h('span', { 'data-nav-icon': true, style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none', color: props.pressed ? colors.accent : NAV_IDLE_ICON } }, props.icon ?? null)
    : props.icon ?? null
  return h('button', {
    type: 'button',
    disabled,
    'aria-label': props.ariaLabel ?? props.label,
    'aria-pressed': props.pressed === undefined ? undefined : props.pressed,
    'aria-expanded': props.expanded,
    'data-view': props.dataView,
    'data-toolbar-action': props.dataAction,
    'data-toolbar-variant': variant,
    title: props.title ?? (iconOnly ? props.ariaLabel : undefined),
    onClick: props.onClick,
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onFocus: (event: React.FocusEvent<HTMLButtonElement>) => setFocusRing(event.currentTarget.matches(':focus-visible')),
    onBlur: () => setFocusRing(false),
    style: {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap,
      height, width, padding,
      boxSizing: 'border-box', border, borderRadius: radius, background, color: tone,
      fontFamily: 'inherit', fontSize, fontWeight, lineHeight: `${fontSize}px`, whiteSpace: 'nowrap',
      boxShadow,
      cursor: disabled ? 'default' : 'pointer', flexShrink: 0, opacity: disabled ? DISABLED_OPACITY : 1,
      outline: focusRing ? `2px solid ${colors.accent}` : 'none', outlineOffset: 1,
      ...(topIcon ? { borderRadius: 7 } : {}),
    },
  }, iconNode, props.label ? h('span', null, props.label) : null)
}