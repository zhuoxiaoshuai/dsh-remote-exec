/**
 * 模态可见性的唯一推导。面板的 expanded/mounted 等是布局事实，与“当前有没有模态”独立，
 * 不要把它们塞进同一个枚举，否则关闭弹窗时会连带丢失布局状态。
 */
export type ModalSurface = 'none' | 'dialog' | 'overlay' | 'closing' | 'deleting' | 'repair' | 'editing'

export interface ModalVisibility {
  dialog: boolean
  overlayDialog: boolean
  closing?: unknown
  deleting?: unknown
  repair?: unknown
  editing?: unknown
}

export function modalSurface(v: ModalVisibility): ModalSurface {
  if (v.dialog) return 'dialog'
  if (v.overlayDialog) return 'overlay'
  if (v.closing) return 'closing'
  if (v.deleting) return 'deleting'
  if (v.repair) return 'repair'
  if (v.editing) return 'editing'
  return 'none'
}

export function modalOpen(v: ModalVisibility): boolean {
  return modalSurface(v) !== 'none'
}
