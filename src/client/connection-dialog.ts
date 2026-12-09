import React from 'react'
import { createPortal } from 'react-dom'
import {
  SolidButton, TextButton,
} from './dialog-kit.ts'
import { ConnectionShell, useConnectionFrame } from './connection-frame.ts'

const h = React.createElement
/** 服务端渲染测试里没有布局，改用 useEffect 避免 useLayoutEffect 的告警。 */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect

/** 底栏动作：三张弹窗共用的按钮描述，只允许改文案、禁用态与 tooltip。 */
export interface ConnectionDialogAction {
  /** 按钮文案，如「连接并打开」「登录 FinOS」「取消」。 */
  label: string
  onClick(): void
  disabled?: boolean
  /** 不能常驻的说明放这里，例如 Docker 的 exec 生命周期提示。 */
  title?: string
}

export interface ConnectionDialogProps {
  /** 弹窗标题；统一外框里的内页不显示标题，只有独立弹窗（编辑流）用它。 */
  title: string
  /** 标题节点 id，供 aria-labelledby 使用。 */
  titleId: string
  /** 忙碌时锁定关闭与提交。 */
  busy: boolean
  /** 由统一外框承载：表单与底栏投进外框槽位，不再渲染自己的外壳。 */
  framed?: boolean
  onClose(): void
  onKeyDown?(event: React.KeyboardEvent): void
  /** 底栏左侧的低频动作（测试连接 / 退出登录），不传则留空。 */
  secondary?: React.ReactNode
  /** 主按钮；不传则该状态没有实心按钮（如 FinOS 等待授权）。 */
  primary?: ConnectionDialogAction
  /** 次按钮；不传时显示默认的「取消」，传 null 则隐藏。 */
  cancel?: ConnectionDialogAction | null
  /**
   * 内容驱动高度：只受视窗上限 `视窗高 - 24` 约束，内容多高弹窗就多高。
   * FinOS 用 true；SSH / Docker 保持默认的 560 / 80% 策略。
   */
  fitContent?: boolean
  /** 顶部锚定：统一新建弹窗切类型时上边缘固定，高度只向下变化；编辑流缺省居中。 */
  align?: 'center' | 'top'
  /** 表单主体：三个弹窗的差异只在这里。 */
  children?: React.ReactNode
}

/**
 * 底栏内容：左侧低频动作 + 右侧取消 / 主按钮。
 * 统一外框与独立弹窗共用同一份结构，保证挂进底栏槽时布局完全一致。
 */
export function ConnectionDialogFooter(p: Pick<ConnectionDialogProps, 'busy' | 'onClose' | 'secondary' | 'primary' | 'cancel'>): React.ReactElement {
  const cancel = p.cancel === null
    ? null
    : h(TextButton, {
      onClick: p.cancel?.onClick || p.onClose,
      disabled: p.cancel?.disabled ?? p.busy,
    }, p.cancel?.label || '取消')
  const primary = p.primary
    ? h(SolidButton, {
      onClick: p.primary.onClick,
      disabled: p.primary.disabled,
      title: p.primary.title,
    }, p.primary.label)
    : null
  return h(React.Fragment, {},
    h('div', { className: 're-dialog-foot-left' }, p.secondary || null),
    h('div', { className: 're-dialog-foot-actions' }, cancel, primary))
}

/**
 * 三个连接弹窗共用的外壳与底栏：
 * 44px 头、460 宽、悬浮壳、46px 底栏、视窗感知的高度上限。
 * 字段、校验与提交逻辑留在各自组件里，通过 children / 动作 props 注入。
 */
export function ConnectionDialog(p: ConnectionDialogProps): React.ReactElement | null {
  const frame = useConnectionFrame()
  const framed = p.framed === true
  // 内页把忙碌状态、关闭动作与回车提交登记给唯一外框；切换类型时旧内页卸载会自动复位。
  useIsomorphicLayoutEffect(() => {
    if (!framed || !frame) return undefined
    frame.setBusy(p.busy)
    return () => frame.setBusy(false)
  }, [framed, frame, p.busy])
  const onClose = p.onClose
  useIsomorphicLayoutEffect(() => {
    if (!framed || !frame) return undefined
    frame.setClose(onClose)
    return () => frame.setClose(undefined)
  }, [framed, frame, onClose])
  const onKeyDown = p.onKeyDown
  useIsomorphicLayoutEffect(() => {
    if (!framed || !frame || !onKeyDown) return undefined
    frame.setKeyDown(onKeyDown)
    return () => frame.setKeyDown(undefined)
  }, [framed, frame, onKeyDown])
  if (framed) {
    // 外框槽位挂载前不渲染独立外壳，避免切换类型时闪出一层整页弹窗。
    if (!frame?.body || !frame.footer) return null
    return h(React.Fragment, {},
      createPortal(p.children ?? null, frame.body),
      createPortal(h(ConnectionDialogFooter, p), frame.footer))
  }
  return h(ConnectionShell, {
    title: p.title, titleId: p.titleId, fitContent: p.fitContent,
    busy: p.busy, onClose: p.onClose, onKeyDown: p.onKeyDown,
    footer: h(ConnectionDialogFooter, p),
    align: p.align,
  }, p.children)
}
