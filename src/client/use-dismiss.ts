/** 浮层“点外部/滚外部即收起”的唯一实现；各处只声明自己的关闭条件。 */
import { useEffect, useRef, type RefObject } from 'react'

export interface DismissOptions {
  /** 监听的事件名，默认 pointerdown；老组件用 mousedown 时显式传入。 */
  pointer?: 'pointerdown' | 'mousedown'
  /** 捕获阶段监听；对话框类浮层需要它先于内部控件收到事件。 */
  capture?: boolean
  /** 是否在窗口 resize 时收起；默认 true。 */
  resize?: boolean
  /**
   * 滚动收起策略：
   * - `'outside'`：只收起发生在本浮层外的滚动（配合 `scrollInside` 指定内容区）
   * - `'any'`：任何滚动都收起
   * - `false`：不监听滚动
   */
  scroll?: 'outside' | 'any' | false
  scrollInside?: RefObject<HTMLElement | null>
}

export function useDismissOnOutside(
  root: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
  options: DismissOptions = {},
): void {
  const closeRef = useRef(close)
  closeRef.current = close
  const { pointer = 'pointerdown', capture = false, resize = true, scroll = false, scrollInside } = options
  useEffect(() => {
    if (!open) return
    const leave = () => closeRef.current()
    const pointerDown = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) leave()
    }
    const scrollHandler = (event: Event) => {
      if (scroll === 'any' || !scrollInside?.current?.contains(event.target as Node)) leave()
    }
    document.addEventListener(pointer, pointerDown, capture)
    if (scroll) document.addEventListener('scroll', scrollHandler, true)
    if (resize) window.addEventListener('resize', leave)
    return () => {
      document.removeEventListener(pointer, pointerDown, capture)
      if (scroll) document.removeEventListener('scroll', scrollHandler, true)
      if (resize) window.removeEventListener('resize', leave)
    }
  }, [open, pointer, capture, resize, scroll, root, scrollInside])
}
