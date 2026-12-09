import React, { useEffect, useRef } from 'react'
import { colors } from './theme.ts'
import { DRAG_CARD_HEIGHT, DRAG_CARD_WIDTH, FLY_BACK_MS, GAP_EASING, GAP_MS, LIFT_MS, ROW_RADIUS, SETTLE_MS, RowDragHold } from './connection-tree-model.ts'

/** 行内图标与浮层控件不参与拖拽：否则松手时 click 会回派到原按钮，误触重命名或关闭。 */
export const DRAG_EXCLUDE = 'button[aria-expanded],.tree-action,.tree-row-action,.tree-check,input,select,textarea,a'

export interface RowDragOptions {
  /** 位移达标、真正进入拖拽时触发。 */
  onBegin(): void
}

export interface RowDragHandlers {
  /** 行指针按下；返回 true 表示本次按下可参与拖拽判定。 */
  start(event: React.PointerEvent<Element>): boolean
  /** 指针移动；返回 true 表示已处于拖拽态，由调用方计算落点。 */
  track(event: React.PointerEvent<Element>): boolean
  /** 当前是否正在拖拽。 */
  active(): boolean
  /** 结束本次拖拽。 */
  reset(): void
}

/**
 * 整行拖拽：按住后位移超过 4px 即拿起；未达阈值时仍按点击/展开处理。
 * 命中与松手复核由调用方完成。
 */
export function useRowDrag(options: RowDragOptions): RowDragHandlers {
  const latest = useRef(options)
  latest.current = options
  const hold = useRef<RowDragHold>()
  /** 进入拖拽后临时关闭整页文本选择，避免指针划过其它行时出现原生选区。 */
  const selection = useRef<{ active: boolean; previous: string }>({ active: false, previous: '' })
  /** 按下元素上的指针捕获；指针移出面板或插件容器后仍能收到 pointerup。 */
  const capture = useRef<{ element: Element; pointerId: number }>()
  const machine = (): RowDragHold => {
    // onBegin 走 ref 取最新回调，避免重渲染导致闭包过期。
    hold.current ??= new RowDragHold(() => latest.current.onBegin())
    return hold.current
  }
  const releaseCapture = (): void => {
    const state = capture.current
    capture.current = undefined
    if (!state) return
    try {
      if (state.element.hasPointerCapture?.(state.pointerId)) state.element.releasePointerCapture(state.pointerId)
    } catch {
      // 行已被卸载或浏览器已释放：捕获会随元素移除自动失效，无需额外处理。
    }
  }
  const guardSelection = (): void => {
    if (selection.current.active || typeof document === 'undefined') return
    selection.current = { active: true, previous: document.body.style.userSelect }
    document.body.style.userSelect = 'none'
    document.getSelection()?.removeAllRanges()
  }
  const releaseSelection = (): void => {
    if (!selection.current.active || typeof document === 'undefined') return
    document.body.style.userSelect = selection.current.previous
    selection.current.active = false
  }
  const reset = (): void => { hold.current?.cancel(); releaseCapture(); releaseSelection() }
  useEffect(() => reset, [])
  return {
    start(event) {
      if (event.button !== 0) return false
      const target = event.target as HTMLElement
      if (target.closest?.(DRAG_EXCLUDE)) return false
      reset()
      // 捕获到按下的实际元素（名称按钮或行内文本），而不是整行：
      // pointerup 的 target 与 pointerdown 保持一致，click 仍落在原按钮上；
      // 指针移出面板或插件容器后松手时也仍能收到 pointerup，由 endDrag 复核落点。
      const element = (event.target as Element | null) ?? event.currentTarget
      try {
        element.setPointerCapture?.(event.pointerId)
        if (element.hasPointerCapture?.(event.pointerId)) capture.current = { element, pointerId: event.pointerId }
      } catch {
        // 指针已失效或环境不支持捕获：退回窗口级 pointerup/pointercancel 兜底。
      }
      // 按下只记录原点；真正的拿起由 track 在位移达标时触发。
      machine().press(event.clientX, event.clientY)
      return true
    },
    track: event => {
      const before = !!hold.current?.active
      const active = hold.current?.move(event.clientX, event.clientY) ?? false
      if (!before && active) guardSelection()
      return active
    },
    active: () => !!hold.current?.active,
    reset,
  }
}

const h = React.createElement

export interface DragCardProps {
  /** 首项名称。 */
  name: string
  /** 被拖项数量；大于 1 时显示计数徽标。 */
  count: number
  phase: 'dragging' | 'settling' | 'returning'
  /** 初始位置；拖拽中由抽屉直接写 style 跟随指针。 */
  left: number
  top: number
  /** 取消飞回的位移量，相对当前位置。 */
  flight?: { x: number; y: number }
  /** 供抽屉直接更新位置的节点。 */
  nodeRef?: React.Ref<HTMLDivElement>
}

/** 拖拽卡片：固定定位，内部单独做缩放，避免与位移互相覆盖。 */
export function DragCard(p: DragCardProps): React.ReactElement {
  const outer: React.CSSProperties = {
    position: 'fixed',
    left: p.left,
    top: p.top,
    width: DRAG_CARD_WIDTH,
    height: DRAG_CARD_HEIGHT,
    zIndex: 60,
    pointerEvents: 'none',
    transform: p.phase === 'returning' && p.flight ? `translate3d(${p.flight.x}px, ${p.flight.y}px, 0)` : 'translate3d(0, 0, 0)',
    transition: p.phase === 'returning' ? `transform ${FLY_BACK_MS}ms cubic-bezier(.32,.72,0,1)` : undefined,
  }
  const inner: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    height: '100%',
    boxSizing: 'border-box',
    padding: '0 8px',
    background: colors.panel,
    color: colors.text,
    border: `1px solid ${colors.border}`,
    borderRadius: ROW_RADIUS,
    boxShadow: '0 8px 18px rgba(16,24,40,.18), 0 1px 4px rgba(16,24,40,.08)',
    transformOrigin: '50% 100%',
    transform: p.phase === 'dragging' ? 'scale(1.04)' : 'scale(1)',
    opacity: p.phase === 'settling' ? 0 : 1,
    transition: p.phase === 'dragging' ? undefined : `transform ${SETTLE_MS}ms ${GAP_EASING}, opacity ${SETTLE_MS}ms ${GAP_EASING}`,
  }
  return h('div', { ref: p.nodeRef, 'data-drag-card': p.phase, style: outer },
    h('div', { 'data-drag-card-body': true, style: inner },
      h('span', { 'data-drag-card-name': true, style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 } }, p.name),
      p.count > 1 ? h('span', { 'data-drag-card-count': true, style: { minWidth: 14, height: 14, padding: '0 3px', boxSizing: 'border-box', borderRadius: 7, background: `color-mix(in srgb, ${colors.accent} 16%, transparent)`, color: colors.accent, fontSize: 9, fontWeight: 600, display: 'grid', placeItems: 'center' } }, String(p.count)) : null))
}

/** 拖拽相关样式：拿起动画、让位过渡、空隙视觉与落位脉冲。 */
export function DragStyle(): React.ReactElement {
  return h('style', {}, `
@keyframes tree-drag-lift{from{transform:scale(.96)}to{transform:scale(1.04)}}
[data-drag-card="dragging"] [data-drag-card-body]{animation:tree-drag-lift ${LIFT_MS}ms ${GAP_EASING} both}
[data-drag-slot="true"][data-drag-motion="true"]{transition:transform ${GAP_MS}ms ${GAP_EASING}}
[data-tree-gap]{box-sizing:border-box;position:relative;background:color-mix(in srgb, ${colors.accent} 10%, transparent);transition:transform ${GAP_MS}ms ${GAP_EASING}, height ${GAP_MS}ms ${GAP_EASING}}
[data-tree-gap]::after{content:"";position:absolute;left:0;right:0;top:50%;height:2px;margin-top:-1px;border-radius:1px;background:color-mix(in srgb, ${colors.accent} 85%, transparent)}
@keyframes tree-drag-pulse{from{background:color-mix(in srgb, ${colors.accent} 12%, transparent)}to{background:transparent}}
[data-tree-pulse="true"] [data-tree-row]{animation:tree-drag-pulse 600ms ${GAP_EASING}}
`)
}
