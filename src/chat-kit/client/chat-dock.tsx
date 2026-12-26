import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Sparkles } from 'lucide-react'

export interface PluginChatDockProps {
  /** 左侧常驻业务内容。 */
  children?: ReactNode
  /** 右侧抽屉内的助手面板（通常为 `<xxxChat.PanelHost/>`）。 */
  panel: ReactNode
  /** 图标轨与无障碍名称，默认「AI 助手」。 */
  label?: string
  /** 展开后的默认宽度（px）。 */
  defaultWidth?: number
  minWidth?: number
  maxWidth?: number
  /** 初始是否展开；默认收起，只在右侧边框保留图标轨入口。 */
  defaultOpen?: boolean
  /** 容器窄于该值时助手面板改为贴右覆盖抽屉。 */
  compactWidth?: number
}

const RAIL_WIDTH = 40
const COMPACT_MIN_LEFT = 24

/**
 * 数据库工作台同款「左右分栏 + 右侧图标轨」助手外壳：
 * 左侧始终保留插件业务页面；最右侧 40px 图标轨常驻入口；点击星芒在图标轨左侧展开可拖宽助手面板，
 * 窄容器下退化为贴右覆盖抽屉，不挤压左侧内容。只负责布局，不感知任何插件业务。
 */
export function PluginChatDock({
  children,
  panel,
  label = 'AI 助手',
  defaultWidth = 420,
  minWidth = 320,
  maxWidth = 720,
  defaultOpen = false,
  compactWidth = 760,
}: PluginChatDockProps): React.ReactElement {
  const [open, setOpen] = useState(defaultOpen)
  const [width, setWidth] = useState(defaultWidth)
  const [containerWidth, setContainerWidth] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number; target: HTMLDivElement } | null>(null)

  useEffect(() => {
    const node = rootRef.current
    if (!node) return
    const measure = (): void => setContainerWidth(node.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const compact = containerWidth > 0 && containerWidth < compactWidth
  const maxAllowed = useCallback((): number => {
    const basis = containerWidth > 0 ? containerWidth : 800
    return Math.min(maxWidth, Math.max(minWidth, basis * 0.55))
  }, [containerWidth, maxWidth, minWidth])
  const effectiveWidth = compact
    ? Math.max(minWidth, Math.min(width, (containerWidth || 800) - RAIL_WIDTH - COMPACT_MIN_LEFT))
    : Math.min(width, maxAllowed())

  const startResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const target = event.currentTarget
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: effectiveWidth, target }
    try { target.setPointerCapture(event.pointerId) } catch { /* 指针捕获不可用时退回窗口监听 */ }
    const onMove = (move: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag || move.pointerId !== drag.pointerId) return
      const next = Math.round(Math.min(maxAllowed(), Math.max(minWidth, drag.startWidth + (drag.startX - move.clientX))))
      setWidth(next)
    }
    const stop = (stopEvent: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag || stopEvent.pointerId !== drag.pointerId) return
      dragRef.current = null
      try { drag.target.releasePointerCapture(drag.pointerId) } catch { /* 已自动释放 */ }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }

  const sideClass = `plugin-chat-dock-side${compact ? ' is-compact' : ''}${open ? ' is-open' : ' is-rail'}`
  return (
    <div ref={rootRef} className={`plugin-chat-dock${compact ? ' is-compact' : ''}`}>
      <div className="plugin-chat-dock-main">{children}</div>
      {compact && open && <div className="plugin-chat-dock-backdrop" aria-hidden="true" onClick={() => setOpen(false)}/>}
      <div className={sideClass} style={compact ? { width: open ? effectiveWidth + RAIL_WIDTH : RAIL_WIDTH } : undefined}>
        {open && <>
          {!compact && <div className="plugin-chat-dock-resizer" role="separator" aria-orientation="vertical" aria-label="拖拽调整助手栏宽度" onPointerDown={startResize}/>}
          <div className="plugin-chat-dock-panel" style={{ width: effectiveWidth }}>
            <div className="plugin-chat-dock-body">{panel}</div>
          </div>
        </>}
        <div className="plugin-chat-rail" role="toolbar" aria-label={`${label}图标轨`}>
          <button type="button" className="plugin-chat-rail-btn" aria-label={open ? '收起助手' : '展开助手'} title={open ? '收起助手' : '展开助手'} aria-expanded={open} onClick={() => setOpen(value => !value)}>
            {open ? <ChevronRight size={14} aria-hidden="true"/> : <ChevronLeft size={14} aria-hidden="true"/>}
          </button>
          <span className="plugin-chat-rail-sep" aria-hidden="true"/>
          <button type="button" className={`plugin-chat-rail-btn${open ? ' is-active' : ''}`} aria-label={label} title={label} aria-pressed={open} onClick={() => setOpen(true)}>
            <Sparkles size={14} aria-hidden="true"/>
          </button>
        </div>
      </div>
    </div>
  )
}