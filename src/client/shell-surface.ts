import type { PanelController } from './panel-controller.ts'

/**
 * Owns a persistent DOM container per viewport — the native right-pane seat and
 * any future dock — so the same terminal stream can be shown in several places
 * at once. Moving a container never remounts its React portal or xterm; the
 * resting place while the seat is absent is a hidden vault under document.body,
 * so terminals keep streaming while deselected.
 */
/** A live viewport snapshot consumed by the React overlay. */
export interface SurfaceViewport {
  key: string
  body: HTMLElement
  visible: boolean
  /** True after a seat has claimed this viewport; OverlayPortal only mounts claimed trees. */
  attached: boolean
  /** 宿主经 standardProps 下发给该 tab 的会话 id（作为会话解析兜底来源）。 */
  sessionId?: string
}
/** 活着的 vault 元素：热重载或 StrictMode 双调用留下的旧节点，在建新实例时清掉。 */
const liveVaults = new Set<HTMLElement>()

export class ShellSurface {
  readonly mainBody: HTMLElement
  readonly betterBody: HTMLElement
  private vault: HTMLElement
  private native?: HTMLElement
  private seats = new Map<HTMLElement, { visible: boolean; key: string }>()
  /** One body per viewport key; 'default' reuses betterBody for compatibility. */
  private views = new Map<string, { body: HTMLElement; visible: boolean; attached: boolean; sessionId?: string }>()
  private viewsCache: SurfaceViewport[] = []
  private viewListeners = new Set<() => void>()
  private stopPanel: () => void
  private syncing = false
  private disposed = false
  private pendingFocus?: HTMLElement
  private panel: PanelController
  constructor(panel: PanelController, mainBody: HTMLElement, betterBody: HTMLElement) {
    this.panel = panel
    this.mainBody = mainBody
    this.betterBody = betterBody
    const fit = (body: HTMLElement): void => { body.style.cssText = 'height:100%;width:100%;min-width:0;min-height:0;position:relative;' }
    fit(this.mainBody); fit(this.betterBody)
    const document = this.mainBody.ownerDocument
    // 上一个实例可能是热重载留下的；先清掉没有主人的 vault，避免 body 下越堆越多。
    if (typeof document.querySelectorAll === 'function') {
      for (const stale of document.querySelectorAll('[data-remote-shell-vault]')) {
        if (!liveVaults.has(stale as HTMLElement)) stale.remove()
      }
    }
    this.vault = document.createElement('div')
    this.vault.style.cssText = 'display:none;'
    this.vault.setAttribute('data-remote-shell-vault', '')
    document.body.appendChild(this.vault)
    liveVaults.add(this.vault)
    this.vault.appendChild(this.mainBody)
    this.views.set('default', { body: this.betterBody, visible: false, attached: false })
    this.viewsCache = [{ key: 'default', body: this.betterBody, visible: false, attached: false }]
    this.vault.appendChild(this.betterBody)
    panel.reveal = () => { this.sync() }
    this.stopPanel = panel.subscribe(() => this.sync())
  }
  nativeSeat = (node: HTMLElement | null): void => { this.native = node ?? undefined; this.sync() }
  /**
   * Register a viewport seat. Each distinct `key` gets its own persistent body
   * container, so two docks can render the terminal at the same time without
   * competing for a single DOM node.
   */
  seat(node: HTMLElement, visible: boolean, key = 'default'): () => void {
    if (this.disposed) return () => {}
    let view = this.views.get(key)
    if (!view) {
      const body = this.vault.ownerDocument.createElement('div')
      body.style.cssText = this.betterBody.style.cssText
      this.vault.appendChild(body)
      view = { body, visible: false, attached: true }
      this.views.set(key, view)
      this.bumpViews()
    }
    const changed = !view.attached || view.visible !== visible
    view.attached = true
    this.seats.set(node, { visible, key })
    if (view.visible !== visible) view.visible = visible
    if (changed) this.bumpViews()
    this.sync()
    return () => {
      this.seats.delete(node)
      if (!this.disposed) {
        const stillVisible = [...this.seats.values()].some(meta => meta.key === key && meta.visible)
        const current = this.views.get(key)
        if (current && !stillVisible && current.visible) {
          current.visible = false
          this.bumpViews()
        }
      }
      this.sync()
    }
  }
  /**
   * 更新 seat 所属会话 id（宿主经 standardProps 下发；会话切换时随之变化）。
   */
  setSeatSession(key: string, sessionId: string | undefined): void {
    const view = this.views.get(key)
    if (!view || view.sessionId === sessionId) return
    view.sessionId = sessionId
    this.bumpViews()
  }
  /**
   * Drop a viewport's body for good — the tab that owned it was closed (its
   * signal aborted), so the React portal unmounts and the container is removed
   * instead of lingering in the vault.
   */
  discard(key: string): void {
    const view = this.views.get(key)
    if (!view || this.disposed) return
    this.views.delete(key)
    view.body.remove()
    this.bumpViews()
    this.sync()
  }
  /** Stable snapshot list for useSyncExternalStore; only rebuilt on changes. */
  getViewsSnapshot = (): SurfaceViewport[] => this.viewsCache
  subscribeViews = (listener: () => void): (() => void) => {
    this.viewListeners.add(listener)
    return () => { this.viewListeners.delete(listener) }
  }
  private bumpViews(): void {
    this.viewsCache = [...this.views].map(([key, view]) => ({ key, body: view.body, visible: view.visible, attached: view.attached, sessionId: view.sessionId }))
    for (const listener of this.viewListeners) listener()
  }
  private sync(): void {
    if (this.syncing || this.disposed) return
    this.syncing = true
    try {
      // Native main panel follows the host layout: the main-panel seat when the
      // host has mounted it, the hidden vault otherwise. Independent from the
      // keyed viewports, so all of them can display at the same time.
      const nativeMounted = !!this.native?.isConnected
      this.settle(this.mainBody, nativeMounted ? this.native : this.vault, !nativeMounted)
      for (const [key, view] of this.views) {
        const seat = [...this.seats].find(([node, meta]) => meta.key === key && meta.visible && node.isConnected)?.[0]
        this.settle(view.body, seat, !seat)
      }
      this.panel.setTabVisible([...this.seats.values()].some(meta => meta.visible))
      this.panel.setNativeVisible(nativeMounted)
    } finally { this.syncing = false }
  }
  /** Append the body to its seat, or park it in the vault while absent. */
  private settle(body: HTMLElement, seat: HTMLElement | undefined, hidden: boolean): void {
    const target = seat ?? this.vault
    if (body.parentElement !== target) {
      const focused = body.ownerDocument.activeElement as HTMLElement | null
      const restore = !!focused && body.contains(focused)
      target.appendChild(body)
      if (restore) { this.pendingFocus = focused!; focused!.focus({ preventScroll: true }) }
    }
    body.hidden = hidden
  }
  restoreFocus = (): void => {
    const target = this.pendingFocus
    this.pendingFocus = undefined
    if (!target?.isConnected) return
    const active = this.mainBody.ownerDocument.activeElement
    if (active === this.mainBody.ownerDocument.body || this.mainBody.contains(active) || this.betterBody.contains(active)) target.focus({ preventScroll: true })
  }
  dispose(): void {
    this.disposed = true; this.stopPanel(); this.panel.reveal = undefined
    for (const view of this.views.values()) if (view.body !== this.betterBody) view.body.remove()
    this.views.clear(); this.bumpViews()
    this.mainBody.remove(); this.betterBody.remove(); this.vault.remove()
    liveVaults.delete(this.vault)
    this.native = undefined; this.pendingFocus = undefined
  }
}
