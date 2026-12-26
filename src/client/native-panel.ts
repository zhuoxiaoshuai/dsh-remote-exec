import React, { useLayoutEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { PanelController, type PanelSnapshot } from './panel-controller.ts'
import { ShellSurface } from './shell-surface.ts'
import { ChromeStyle } from './terminal-chrome.ts'
import { UserGuide } from './user-guide.ts'
import { TerminalErrorBoundary } from './error-boundary.ts'
const h = React.createElement

export interface PanelBodyProps {
  viewportKey?: string
  visible: boolean
  conversationId?: string
  target?: PanelSnapshot['target']
  onDialogChange(open: boolean): void
  /** Opens the usage guide, which the overlay host renders over the panel body. */
  onOpenGuide?: () => void
  /** 宿主经 standardProps 下发给该 tab 的会话 id（会话解析兜底来源）。 */
  sessionId?: string
}

/**
 * Permanent overlay host: one React tree per claimed viewport so xterm survives
 * tab switches. Unclaimed placeholders (the unused default/mainBody seats) stay
 * empty — mounting them would duplicate directory sockets and UI state.
 */
export function OverlayPortal({ controller, surface, Body }: {
  controller: PanelController; surface: ShellSurface; Body: React.ComponentType<PanelBodyProps>
}): React.ReactElement {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const views = useSyncExternalStore(surface.subscribeViews, surface.getViewsSnapshot)
  useLayoutEffect(surface.restoreFocus, [surface, state.surface, state.tabVisible, state.nativeVisible])
  const bodyProps = { target: state.target, onDialogChange: controller.setDialogOpen, onOpenGuide: () => controller.setGuideOpen(true) }
  const attached = views.filter(view => view.attached)
  const active = attached.find(view => view.visible)?.body ?? attached[0]?.body ?? surface.betterBody
  return h(React.Fragment, {},
    h(ChromeStyle),
    state.mounted ? attached.map(view => createPortal(
      h(TerminalErrorBoundary, { label: '终端视图', resetKey: `${view.key}:${state.target?.revision ?? ''}` },
        h(Body, {
        ...bodyProps,
        visible: view.visible,
        viewportKey: view.key,
        sessionId: view.sessionId,
      })), view.body, view.key)) : null,
    state.mounted && state.guideOpen ? createPortal(h(TerminalErrorBoundary, { label: '终端说明' },
      h(UserGuide, { close: () => controller.setGuideOpen(false) })), active) : null)
}
