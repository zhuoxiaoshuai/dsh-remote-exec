export interface PanelSnapshot {
  expanded: boolean
  mounted: boolean
  dialogOpen: boolean
  guideOpen: boolean
  surface: 'native' | 'better'
  tabVisible: boolean
  /** Whether the native main-panel seat is currently mounted by the host layout. */
  nativeVisible: boolean
  target?: { serviceId: string; revision: number }
}

/**
 * Layout-agnostic panel state. Showing/hiding the native panel is owned by the
 * host layout (main panel selection); hiding never disposes the terminal body.
 */
export class PanelController {
  private state: PanelSnapshot = { expanded: false, mounted: false, dialogOpen: false, guideOpen: false, surface: 'native', tabVisible: false, nativeVisible: false }
  private listeners = new Set<() => void>()
  private disposed = false
  focusEntry?: () => void
  reveal?: () => void
  getSnapshot = (): PanelSnapshot => this.state
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(patch: Partial<PanelSnapshot>): void {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
  open = (serviceId?: string): void => {
    if (this.disposed) return
    this.update({ expanded: true, mounted: true, ...(serviceId ? { target: { serviceId, revision: (this.state.target?.revision ?? 0) + 1 } } : {}) })
    this.reveal?.()
  }
  collapse = (): void => {
    if (this.disposed || this.state.dialogOpen || !this.state.expanded) return
    this.update({ expanded: false })
    this.focusEntry?.()
  }
  setDialogOpen = (dialogOpen: boolean): void => {
    if (dialogOpen !== this.state.dialogOpen) this.update({ dialogOpen })
  }
  setGuideOpen = (guideOpen: boolean): void => {
    if (guideOpen !== this.state.guideOpen) this.update({ guideOpen })
  }
  setSurface(surface: PanelSnapshot['surface']): void {
    if (surface !== this.state.surface) this.update({ surface })
  }
  setTabVisible(tabVisible: boolean): void {
    if (tabVisible !== this.state.tabVisible) this.update({ tabVisible, ...(tabVisible ? { mounted: true } : {}) })
  }
  setNativeVisible(nativeVisible: boolean): void {
    if (nativeVisible !== this.state.nativeVisible) this.update({ nativeVisible, ...(nativeVisible ? { mounted: true } : {}) })
  }
  dispose(): void { this.disposed = true; this.listeners.clear(); this.focusEntry = undefined; this.reveal = undefined }
}
