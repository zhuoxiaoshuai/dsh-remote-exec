import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ClientReply } from './client-requests.ts'
import { dialogCss } from './dialog-metrics.ts'
import { beginBodyDrag, type BodyDragHandle } from './body-drag.ts'
import {
  FilesPanel, SPLIT_COMPACT_BREAKPOINT, SPLIT_COMPACT_PANE_WIDTH, SPLIT_DEFAULT, SPLIT_MIN_PANE_WIDTH,
  SPLIT_RESIZER_WIDTH, clampSplitRatio, filesCss, type FilesPanelHandle,
} from './files-panel.ts'
import { LocalFilesPane, type FileDragPayload, type LocalFilesPaneHandle } from './local-files-pane.ts'

export interface FilesWorkspaceService {
  id: string
}

interface Props {
  /** 当前会话里的连接；切连接只切换激活的远程会话，本地窗格始终唯一。 */
  services: readonly FilesWorkspaceService[]
  activeServiceId?: string
  /** 文件视图是否当前可见；隐藏时保持树结构，只切换 display，不卸载本地与远程窗格。 */
  visible: boolean
  connected: boolean
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
  receive?(listener: (reply: ClientReply) => void): () => void
  onDirty?(serviceId: string, dirty: boolean): void
  onGoToTerminal?(serviceId: string, path: string): void
}

const h = React.createElement

/**
 * 文件工作台：整个会话只有一个本地窗格和一个双栏布局壳层。
 * 远程窗格与传输列表按 serviceId 常驻隔离，只有当前连接的会话显示为布局子项；切连接不触碰本地窗格。
 */
export function FilesWorkspace(props: Props): React.ReactElement {
  const activeServiceId = useMemo(
    () => props.services.some(row => row.id === props.activeServiceId) ? props.activeServiceId : props.services[0]?.id,
    [props.services, props.activeServiceId],
  )
  const [dragging, setDragging] = useState<FileDragPayload>()
  const [blockedReasons, setBlockedReasons] = useState<Record<string, string | undefined>>({})
  const [splitRatio, setSplitRatio] = useState(SPLIT_DEFAULT)
  const [resizingPanes, setResizingPanes] = useState(false)
  const localPaneRef = useRef<LocalFilesPaneHandle>(null)
  const panelRefs = useRef(new Map<string, { current: FilesPanelHandle | null }>())
  const panesRef = useRef<HTMLDivElement>(null)
  const splitRatioRef = useRef(SPLIT_DEFAULT)
  const splitDragRef = useRef<{ pointerId: number; startX: number; startRatio: number; usable: number; minPane: number }>()
  const splitGuardRef = useRef<BodyDragHandle>()
  const splitCleanupRef = useRef<() => void>()
  const activeServiceIdRef = useRef(activeServiceId)
  activeServiceIdRef.current = activeServiceId

  const panelRefFor = (serviceId: string): { current: FilesPanelHandle | null } => {
    let ref = panelRefs.current.get(serviceId)
    if (!ref) { ref = { current: null }; panelRefs.current.set(serviceId, ref) }
    return ref
  }

  const handleDragStart = useCallback((payload: FileDragPayload) => { setDragging(payload) }, [])
  const handleDragEnd = useCallback(() => { setDragging(undefined) }, [])
  const handleUploadBlocked = useCallback((serviceId: string, reason: string | undefined) => {
    setBlockedReasons(current => current[serviceId] === reason ? current : { ...current, [serviceId]: reason })
  }, [])

  useEffect(() => { setDragging(undefined) }, [activeServiceId])

  const paintSplit = (next: number): void => {
    splitRatioRef.current = next
    const panes = panesRef.current
    if (!panes) return
    panes.style.setProperty('--re-split-local', `${next}fr`)
    panes.style.setProperty('--re-split-remote', `${1 - next}fr`)
  }
  const splitUsable = (): number => {
    const panes = panesRef.current
    if (!panes) return 0
    return panes.getBoundingClientRect().width - SPLIT_RESIZER_WIDTH
  }
  const splitMinPaneWidth = (): number => {
    const panes = panesRef.current
    return panes && panes.getBoundingClientRect().width <= SPLIT_COMPACT_BREAKPOINT ? SPLIT_COMPACT_PANE_WIDTH : SPLIT_MIN_PANE_WIDTH
  }
  const currentSplit = (usable: number): number => {
    const local = panesRef.current?.querySelector<HTMLElement>('.re-pane.re-local')
    const minPane = splitMinPaneWidth()
    return local ? clampSplitRatio(local.getBoundingClientRect().width / usable, usable, minPane) : clampSplitRatio(splitRatioRef.current, usable, minPane)
  }
  const commitSplit = (next: number, usable = splitUsable()): void => {
    const clamped = usable > 0 ? clampSplitRatio(next, usable, splitMinPaneWidth()) : SPLIT_DEFAULT
    paintSplit(clamped)
    setSplitRatio(clamped)
  }
  const resetSplit = (): void => { commitSplit(SPLIT_DEFAULT) }
  const beginSplitResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const usable = splitUsable()
    if (!(usable > 0)) return
    event.stopPropagation()
    // 同一指针事件内同步挂上 window 监听，避免首段拖动或快速松手落在 React 提交与 effect 之间。
    splitDragRef.current = undefined
    splitCleanupRef.current?.()
    splitCleanupRef.current = undefined
    splitGuardRef.current?.release()
    splitGuardRef.current = undefined
    const minPane = splitMinPaneWidth()
    const drag = { pointerId: event.pointerId, startX: event.clientX, startRatio: currentSplit(usable), usable, minPane }
    const guard = beginBodyDrag('col-resize')
    splitDragRef.current = drag
    splitGuardRef.current = guard
    function move(moveEvent: PointerEvent): void {
      if (splitDragRef.current !== drag || moveEvent.pointerId !== drag.pointerId) return
      paintSplit(clampSplitRatio(drag.startRatio + (moveEvent.clientX - drag.startX) / drag.usable, drag.usable, drag.minPane))
    }
    const teardown = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      guard.release()
      if (splitGuardRef.current === guard) splitGuardRef.current = undefined
    }
    function end(endEvent: PointerEvent): void {
      if (splitDragRef.current !== drag || endEvent.pointerId !== drag.pointerId) return
      splitDragRef.current = undefined
      if (splitCleanupRef.current === teardown) splitCleanupRef.current = undefined
      teardown()
      setResizingPanes(false)
      setSplitRatio(splitRatioRef.current)
    }
    splitCleanupRef.current = teardown
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    setResizingPanes(true)
  }
  const splitResizeKeys = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const usable = splitUsable()
    if (!(usable > 0)) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault(); event.stopPropagation()
      const step = event.shiftKey ? 0.05 : 0.02
      commitSplit(currentSplit(usable) + (event.key === 'ArrowRight' ? step : -step), usable)
    } else if (event.key === 'Home' || event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation()
      commitSplit(SPLIT_DEFAULT, usable)
    }
  }

  useEffect(() => () => {
    splitDragRef.current = undefined
    splitCleanupRef.current?.()
    splitCleanupRef.current = undefined
    splitGuardRef.current?.release()
    splitGuardRef.current = undefined
  }, [])

  const sendToActive = (direction: 'sendLocal' | 'sendRemote', paths: string[], targetDir?: string): void => {
    const activeId = activeServiceIdRef.current
    if (!activeId) return
    void panelRefs.current.get(activeId)?.current?.[direction](paths, targetDir)
  }

  const localPane = h(LocalFilesPane, {
    ref: localPaneRef,
    request: props.request,
    connected: props.connected,
    uploadBlockedReason: activeServiceId ? blockedReasons[activeServiceId] : '没有可用的远程连接',
    dragging,
    onDragStart: handleDragStart,
    onDragEnd: handleDragEnd,
    onSend: paths => sendToActive('sendLocal', paths),
    onDropRemote: (paths, targetDir) => { handleDragEnd(); sendToActive('sendRemote', paths, targetDir) },
  })

  const resizer = h('div', {
    className: 're-files-resizer',
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-label': '调整本地与远程窗格宽度',
    'aria-valuenow': Math.round(splitRatio * 100),
    'aria-valuetext': `本地 ${Math.round(splitRatio * 100)}%，远程 ${100 - Math.round(splitRatio * 100)}%`,
    'data-resizing': resizingPanes ? 'true' : undefined,
    tabIndex: 0,
    title: '拖动调整左右窗格宽度，双击恢复均分',
    onPointerDown: beginSplitResize,
    onDoubleClick: resetSplit,
    onKeyDown: splitResizeKeys,
  })

  return h('section', {
    className: 're-files-root',
    'aria-label': '文件传输',
    style: { display: props.visible ? 'flex' : 'none' },
  },
    h('style', null, `${dialogCss}\n${filesCss}`),
    h('div', {
      ref: panesRef,
      className: 're-files-panes',
      style: { '--re-split-local': `${splitRatio}fr`, '--re-split-remote': `${1 - splitRatio}fr` } as React.CSSProperties,
    },
      localPane,
      resizer,
      props.services.map(service => h('div', {
        key: service.id,
        'data-files-session': service.id,
        'data-files-active': service.id === activeServiceId ? 'true' : 'false',
        style: { display: service.id === activeServiceId ? 'contents' : 'none' },
      }, h(FilesPanel, {
        ref: panelRefFor(service.id),
        serviceId: service.id,
        active: props.visible && service.id === activeServiceId,
        connected: props.connected,
        request: props.request,
        receive: props.receive,
        onDirty: props.onDirty,
        localPaneRef,
        dragging,
        onDragStart: handleDragStart,
        onDragEnd: handleDragEnd,
        onUploadBlockedReason: handleUploadBlocked,
        onGoToTerminal: props.onGoToTerminal ? path => props.onGoToTerminal!(service.id, path) : undefined,
      }))),
    ),
  )
}