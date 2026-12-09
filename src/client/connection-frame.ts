import React, { useId, useRef, useState } from 'react'
import { DIALOG_MAX_HEIGHT, DIALOG_WIDTH, DialogShell, useDialogMaxHeight } from './dialog-kit.ts'

const h = React.createElement
/** 服务端渲染测试里没有布局，改用 useEffect 避免 useLayoutEffect 的告警。 */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect

/**
 * 统一「新建 / 编辑连接」外框暴露给内页的槽位：
 * SSH / Docker / FinOS 的表单与底栏投进同一个外框，标题、遮罩和高度上限只渲染一份。
 */
export interface ConnectionFrameSlots {
  /** 表单槽；外框首次挂载前为 null。 */
  body: HTMLElement | null
  /** 底栏槽；外框首次挂载前为 null。 */
  footer: HTMLElement | null
  /** 内页报告忙碌状态，外框据此锁定关闭按钮、Esc 与取消。 */
  setBusy(busy: boolean): void
  /** 内页登记关闭动作（含创建中的守卫），外框的关闭按钮与 Esc 走它。 */
  setClose(close?: () => void): void
  /** 内页登记回车提交等键盘处理；同一时刻只有一个内页生效。 */
  setKeyDown(handler?: (event: React.KeyboardEvent) => void): void
}

// 覆盖层面板（FinOS）与统一外框是兄弟节点，React context 传不过去，用模块级槽位登记。
let frameSlots: ConnectionFrameSlots | null = null
const frameListeners = new Set<() => void>()

function publishFrame(slots: ConnectionFrameSlots | null): void {
  if (frameSlots === slots) return
  frameSlots = slots
  for (const listener of frameListeners) listener()
}

function subscribeFrame(listener: () => void): () => void {
  frameListeners.add(listener)
  return () => { frameListeners.delete(listener) }
}

/** 内页读取当前外框槽位；独立弹窗（编辑流）没有外框时返回 null。 */
export function useConnectionFrame(): ConnectionFrameSlots | null {
  return React.useSyncExternalStore(subscribeFrame, () => frameSlots, () => null)
}

export interface ConnectionFrameProps {
  /** 固定标题：新建流「新建连接」，编辑流「编辑连接」；不再随类型变化。 */
  title: string
  /** 内容驱动高度：FinOS 用 true；SSH / Docker 沿用 560 / 80% 上限。 */
  fitContent?: boolean
  /** 新建流顶部锚定：切类型时上边缘不动，高度只向下变化；编辑流保持居中。 */
  align?: 'center' | 'top'
  onClose(): void
  /** 固定头部（类型单选行），切换类型时不随内页卸载。 */
  header?: React.ReactNode
  /** 当前类型的内页；它通过 useConnectionFrame 把表单和底栏投进来。 */
  children?: React.ReactNode
}

/** 外壳唯一实现：标题、宽度、高度策略、遮罩与键盘入口只在这里配置一次。 */
export function ConnectionShell(p: {
  title: string
  titleId?: string
  fitContent?: boolean
  align?: 'center' | 'top'
  busy?: boolean
  onClose(): void
  onKeyDown?(event: React.KeyboardEvent): void
  footer?: React.ReactNode
  children?: React.ReactNode
}): React.ReactElement {
  const maxHeight = useDialogMaxHeight(DIALOG_MAX_HEIGHT, p.fitContent)
  const generated = useId()
  return h(DialogShell, {
    title: p.title, titleId: p.titleId ?? generated, width: DIALOG_WIDTH, maxHeight,
    busy: p.busy, shell: 'floating', onClose: p.onClose, onKeyDown: p.onKeyDown, footer: p.footer, align: p.align,
  }, p.children)
}

/** 唯一外壳：标题、边框、遮罩、高度上限和底栏只在这里渲染一次。 */
export function ConnectionFrame(p: ConnectionFrameProps): React.ReactElement {
  const titleId = useId()
  const [body, setBody] = useState<HTMLElement | null>(null)
  const [footer, setFooter] = useState<HTMLElement | null>(null)
  const [busy, setBusy] = useState(false)
  const close = useRef<(() => void) | undefined>(undefined)
  const keyDown = useRef<((event: React.KeyboardEvent) => void) | undefined>(undefined)
  const slots = React.useMemo<ConnectionFrameSlots>(() => ({
    body, footer, setBusy,
    setClose(handler) { close.current = handler },
    setKeyDown(handler) { keyDown.current = handler },
  }), [body, footer])
  useIsomorphicLayoutEffect(() => {
    publishFrame(slots)
    return () => publishFrame(null)
  }, [slots])
  return h(ConnectionShell, {
    title: p.title, titleId, fitContent: p.fitContent, busy, align: p.align,
    onClose: () => { (close.current ?? p.onClose)() },
    onKeyDown: event => { keyDown.current?.(event) },
    footer: h('div', { ref: setFooter, className: 're-frame-slot' }),
  },
    p.header ?? null,
    h('div', { ref: setBody, className: 're-frame-slot' }),
    p.children ?? null)
}
