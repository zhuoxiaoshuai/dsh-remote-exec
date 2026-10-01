import React, { useEffect, useRef, useState } from 'react'
import { colors } from './theme.ts'
const h = React.createElement
export { colors }
export const button: React.CSSProperties = { border: `1px solid ${colors.border}`, borderRadius: 4, minHeight: 26, padding: '2px 8px', background: colors.button, color: colors.text, cursor: 'pointer', font: 'inherit', fontSize: 12, flexShrink: 0 }
export const inputStyle: React.CSSProperties = { width: '100%', minWidth: 0, boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: 4, background: colors.input, color: colors.text, minHeight: 28, padding: '3px 8px', font: 'inherit', fontSize: 12 }
export type FormResult = { kind: 'idle' | 'success' | 'error'; message?: string }
export function errorSummary(message: string, extra?: Record<string, string>): string {
  if (message.includes('等待响应超时')) return '等待响应超时，请先检查终端列表'
  const names: Record<string, string> = { AUTH_FAILED: '认证失败，请检查用户名和密码', NO_PRIVATE_KEY: '未找到默认 SSH 私钥，请填写密码', CONNECTION_REFUSED: '服务器拒绝连接，请检查地址和端口', CONNECTION_TIMEOUT: '连接超时，请检查网络和服务器状态', HOST_UNREACHABLE: '无法访问服务器，请检查主机地址', HOST_KEY_CHANGED: '服务器指纹已变化，连接已停止', HOST_KEY_STORE_FAILED: '无法保存服务器指纹，请检查文件权限', CONNECTION_LOST: '远程连接已断开', DOCKER_UNAVAILABLE: '这台机器上没有可用的 docker，或当前用户无权访问', CONTAINER_NOT_RUNNING: '容器不存在或未运行，请重新选择', ...extra }
  return names[message.split(':')[0]] || (message.includes('DSH') ? '与 DSH 的连接已断开，正在恢复' : '连接失败，请检查连接信息后重试')
}
export function Feedback(p: { message: string; summary?: string; success?: boolean; extra?: Record<string, string> }): React.ReactElement {
  const summary = p.summary || errorSummary(p.message, p.extra)
  return h('div', { role: p.success ? 'status' : 'alert', style: { background: p.success ? colors.panel : colors.dangerBg, color: p.success ? colors.ok : colors.dangerText, borderRadius: 8, padding: 10, fontSize: 12, overflowWrap: 'anywhere', minWidth: 0 } },
    p.success ? p.message : h(React.Fragment, {}, h('div', {}, summary), p.message !== summary && h('details', { style: { marginTop: 6 } }, h('summary', { style: { cursor: 'pointer' } }, '技术详情'), h('div', { style: { whiteSpace: 'pre-wrap', marginTop: 6 } }, p.message))))
}
/** 单行状态条：错误/提示紧凑显示在终端顶部，可展开技术详情。 */
export function StatusLine(p: { tone: 'error' | 'info'; message: string; detail?: string }): React.ReactElement {
  const [open, setOpen] = useState(false)
  const error = p.tone === 'error'
  return h('div', { role: error ? 'alert' : 'status', style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 6, height: 22, flexShrink: 0, padding: '0 8px', boxSizing: 'border-box', fontSize: 12, background: error ? colors.dangerBg : 'transparent', color: error ? colors.dangerText : colors.muted, borderBottom: `1px solid ${colors.border}` } },
    error ? h('span', { 'aria-hidden': true }, '✕') : null,
    h('span', { style: { flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, title: p.message }, p.message),
    p.detail ? h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(v => !v), style: { ...button, minHeight: 18, height: 18, padding: '0 6px', fontSize: 11, border: 0, background: 'transparent', color: 'inherit', textDecoration: 'underline' } }, open ? '收起' : '详情') : null,
    open && p.detail ? h('pre', { style: { position: 'absolute', top: 22, left: 0, right: 0, zIndex: 20, maxHeight: 160, overflow: 'auto', margin: 0, padding: '8px 10px', background: colors.panel, border: `1px solid ${colors.border}`, color: colors.dangerText, fontSize: 11, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', boxShadow: '0 4px 12px #0008' } }, p.detail) : null)
}

/** Keyboard navigation is local to the panel; never pull focus away from DSH chat. */
export function useDialogFocus(close: () => void, busy = false) {
  const root = useRef<HTMLDivElement>(null)
  const state = useRef({ close, busy }); state.current = { close, busy }
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    ;(root.current?.querySelector<HTMLElement>('input:not(:disabled),select:not(:disabled),button:not(:disabled)') || root.current)?.focus()
    return () => { if (previous?.isConnected && (root.current?.contains(document.activeElement) || document.activeElement === document.body)) previous.focus() }
  }, [])
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!state.current.busy) state.current.close() }
    if (event.key === 'Tab') {
      const items = Array.from(root.current?.querySelectorAll<HTMLElement>('input:not(:disabled),select:not(:disabled),button:not(:disabled),summary,[tabindex="0"]') || []).filter(item => item.getClientRects().length > 0)
      const first = items[0], last = items.at(-1)
      if (!first) { event.preventDefault(); return }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
  }
  return { ref: root, onKeyDown, tabIndex: -1 }
}
