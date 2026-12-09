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
const DISABLED_OPACITY = 0.5
/* 悬停底与底色混合成不透明色：半透明底会让按钮文字失去亚像素抗锯齿。 */
const HOVER_BG = `color-mix(in srgb, ${colors.text} 5%, ${colors.bg})`
const TONAL_BG = `color-mix(in srgb, ${colors.accent} 8%, ${colors.panel})`
const TONAL_HOVER_BG = `color-mix(in srgb, ${colors.accent} 13%, ${colors.panel})`
const DANGER = `color-mix(in srgb, ${colors.dangerText} 82%, ${colors.text})`

/** 文字组内部间距 6；纯图标组 2；两组之间由行容器留 8。 */
export const toolbarRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: TOOLBAR_GROUP_GAP }
export const toolbarTextGroupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: TOOLBAR_ICON_GAP }
export const toolbarIconGroupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: TOOLBAR_ICON_GROUP_GAP }

/** 工具条线性图标统一 14px，描边与连接树保持一致。 */
export function toolbarGlyph(...paths: string[]): React.ReactElement {
  return h('svg', { width: TOOLBAR_ICON_SIZE, height: TOOLBAR_ICON_SIZE, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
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

/**
 * 新建类按钮的统一图标：显式加号在前，类型图标可选在后。
 * data-add-icon 同时作为验收断言标记，避免只靠文字判断「新增」语义。
 */
export function AddGlyph(props: { icon?: React.ReactElement }): React.ReactElement {
  return h('span', { 'data-add-icon': true, style: { display: 'inline-flex', alignItems: 'center', gap: 2, flex: 'none' } },
    IconPlus, props.icon ?? null)
}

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
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void
}

/** 顶栏与树头共用的按钮：同一高度、圆角、字号、图标尺寸与间距。 */
export function ToolbarButton(props: ToolbarButtonProps): React.ReactElement {
  const [hovered, setHovered] = useState(false)
  const [focusRing, setFocusRing] = useState(false)
  const disabled = props.disabled === true
  const active = !disabled && (hovered || focusRing)
  const iconOnly = !props.label
  const background = props.primary ? (active ? TONAL_HOVER_BG : TONAL_BG) : active || props.pressed ? HOVER_BG : 'transparent'
  const tone = props.danger && active ? DANGER : props.primary ? colors.accent : active || props.pressed ? colors.text : colors.muted
  return h('button', {
    type: 'button',
    disabled,
    'aria-label': props.ariaLabel ?? props.label,
    'aria-pressed': props.pressed === undefined ? undefined : props.pressed,
    'aria-expanded': props.expanded,
    'data-view': props.dataView,
    'data-toolbar-action': props.dataAction,
    title: props.title ?? (iconOnly ? props.ariaLabel : undefined),
    onClick: props.onClick,
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onFocus: (event: React.FocusEvent<HTMLButtonElement>) => setFocusRing(event.currentTarget.matches(':focus-visible')),
    onBlur: () => setFocusRing(false),
    style: {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: TOOLBAR_ICON_GAP,
      height: TOOLBAR_HEIGHT, width: iconOnly ? TOOLBAR_HEIGHT : undefined, padding: iconOnly ? 0 : '0 8px',
      boxSizing: 'border-box', border: 0, borderRadius: TOOLBAR_RADIUS, background, color: tone,
      fontFamily: 'inherit', fontSize: TOOLBAR_FONT_SIZE, lineHeight: `${TOOLBAR_FONT_SIZE}px`, whiteSpace: 'nowrap',
      cursor: disabled ? 'default' : 'pointer', flexShrink: 0, opacity: disabled ? DISABLED_OPACITY : 1,
      outline: focusRing ? `2px solid ${colors.accent}` : 'none', outlineOffset: 1,
    },
  }, props.icon ?? null, props.label ? h('span', null, props.label) : null)
}
