/**
 * 拖拽期间临时改 body 的 cursor / user-select。宿主页面是共享的，直接改 body
 * 必须能恢复：用引用计数 + 幂等释放，覆盖组件先卸载、指针后抬起（以及反过来）
 * 两种顺序，避免把 col-resize 光标留在页面上。
 */
export interface BodyDragHandle { release(): void }

let active = 0
let saved: { cursor: string; userSelect: string } | undefined

export function beginBodyDrag(cursor: string): BodyDragHandle {
  if (typeof document === 'undefined' || !document.body) return { release() {} }
  const body = document.body
  if (active === 0) saved = { cursor: body.style.cursor, userSelect: body.style.userSelect }
  active++
  body.style.cursor = cursor
  body.style.userSelect = 'none'
  let released = false
  return {
    release() {
      if (released) return
      released = true
      active = Math.max(0, active - 1)
      if (active > 0 || !saved) return
      // 只有最后一个拖拽结束时才恢复原始内联值。
      body.style.cursor = saved.cursor
      body.style.userSelect = saved.userSelect
      saved = undefined
    },
  }
}