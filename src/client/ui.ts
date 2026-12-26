import React, { useEffect, useRef, useState } from 'react'
import { colors } from './theme.ts'
const h = React.createElement
export { colors }
export const button: React.CSSProperties = { border: `1px solid ${colors.border}`, borderRadius: 4, minHeight: 26, padding: '2px 8px', background: colors.button, color: colors.text, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, flexShrink: 0 }
export const compactButton: React.CSSProperties = { ...button, minHeight: 24, padding: '1px 6px', fontSize: 11 }
export const inputStyle: React.CSSProperties = { width: '100%', minWidth: 0, boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: 4, background: colors.input, color: colors.text, minHeight: 28, padding: '3px 8px', fontFamily: 'inherit', fontSize: 12 }
export type FormResult = { kind: 'idle' | 'success' | 'error'; message?: string; hostKey?: import('../protocol.ts').SshHostKeyChange }
export function errorSummary(message: string, extra?: Record<string, string>): string {
  if (message.includes('等待响应超时')) return '等待响应超时，请先检查终端列表'
  const hop = message.includes('Jump') ? '跳板' : message.includes('Target') ? '目标' : ''
  if (message.startsWith('AUTH_FAILED:')) {
    if (/public key/i.test(message)) return `${hop}私钥认证被服务器拒绝`.trim()
    if (/keyboard-interactive/i.test(message)) return `${hop}键盘交互认证失败`.trim()
    if (hop === '跳板') return '跳板密码认证失败'
    return '认证失败，请检查用户名和密码'
  }
  if (message.startsWith('HOST_KEY_CHANGED:') || message.startsWith('HOST_KEY_UNTRUSTED:')) return hop ? `${hop}指纹已变化，连接已停止` : '服务器指纹已变化，连接已停止'
  if (message.startsWith('KEY_PASSPHRASE:')) return hop ? `${hop}私钥口令不正确` : '私钥口令不正确'
  if (message.startsWith('KEY_UNREADABLE:')) return hop ? `${hop}私钥文件无法读取` : '私钥文件无法读取'
  if (message.startsWith('KEY_PARSE:')) return hop ? `${hop}私钥格式无法解析` : '私钥格式无法解析'
  if (message.startsWith('KBDINT_FAILED:')) return hop ? `${hop}键盘交互认证失败` : '键盘交互认证失败'
  const names: Record<string, string> = { HOST_CHALLENGE_STALE: '指纹确认已失效，请重新测试连接', AUTH_FAILED: '认证失败，请检查用户名和密码', NO_PRIVATE_KEY: '未找到默认 SSH 私钥，请填写密码', CONNECTION_REFUSED: '服务器拒绝连接，请检查地址和端口', CONNECTION_TIMEOUT: '连接超时，请检查网络和服务器状态', HOST_UNREACHABLE: '无法访问服务器，请检查主机地址', HOST_KEY_CHANGED: '服务器指纹已变化，连接已停止', HOST_KEY_STORE_FAILED: '无法保存服务器指纹，请检查文件权限', CONNECTION_LOST: '远程连接已断开', DOCKER_UNAVAILABLE: '这台机器上没有可用的 docker，或当前用户无权访问', CONTAINER_NOT_RUNNING: '容器不存在或未运行，请重新选择',
    FILE_CONFLICT: '远端文件已变化，请刷新后重试', FILE_LOCKED: '文件存储正被其它进程占用，请稍后重试', FILE_LOCK_CHANGED: '文件存储的锁已易主，本次写入未执行，请重试', FILE_NOT_FOUND: '远端文件或目录不存在', FILE_NOT_DIRECTORY: '目标不是目录', FILE_ACCESS_DENIED: '无权访问该文件任务', FILE_UNSUPPORTED: '远端不支持该文件操作', FILE_PERMISSION_DENIED: '没有权限访问该目录或文件', FILE_SFTP_UNAVAILABLE: '该 SSH 服务器未启用 SFTP，文件功能不可用；可继续使用终端', FILE_RENAME_BLOCKED: '无法重命名：目标可能是只读挂载点、正在使用或权限不足', FILE_TEXT_LIMIT: '文件过大，无法在线编辑', FILE_NOT_TEXT: '文件不是 UTF-8 文本', FILE_ENTRY_LIMIT: '条目过多，超出单次操作上限', FILE_DEPTH_LIMIT: '目录层级过深', FILE_INVALID_ENTRY: '远端返回了异常条目', FILE_INVALID_MANIFEST: '上传清单无效', FILE_INVALID_DIRECTORY: '目标目录无效', FILE_DUPLICATE_PATH: '上传清单包含重复路径', FILE_SYMLINK_PARENT: '目标目录包含符号链接', FILE_TRANSFER_SIZE: '传输数据大小不符', FILE_QUEUE_FULL: '文件传输队列已满，请稍后再试', FILE_TICKET_EXPIRED: '传输票据已过期，请重新发起', FILE_TICKET_LIMIT: '传输票据过多，请先完成或取消现有传输', FILE_TRANSFER_ALREADY_CLAIMED: '该传输已被占用', FILE_TRANSFER_ALREADY_SETTLED: '该传输已结束', FILE_LOCAL_IO_FAILED: '本地文件写入失败', FILE_LOCAL_PICK_FAILED: '无法打开系统目录选择窗口', FILE_LOCAL_PICK_INVALID: '所选目录不可用', FILE_LOCAL_BUSY: '已有目录选择窗口正在打开', FILE_TASK_NOT_FOUND: '文件任务不存在或已过期', FILE_TASK_RESTORED: '任务已恢复，请查看执行回执', FILE_INVALID_ENTRY_COMPLETION: '目录完成状态无效', FILE_INVALID_PAGE: '分页参数无效', FILE_INVALID_REQUEST: '文件请求参数无效', FILE_INVALID_ACTION: '不支持的文件操作', FILE_PLAN_EXPIRED: '删除计划已过期，请重新确认', FILE_CONFIRMATION_EXPIRED: '目录确认已超时', FILE_CLEANUP_FAILED: '远端临时文件清理失败', FILE_COMMITTED_WARNING: '文件已保存，但保存后的目标校验未通过，请刷新确认', FILE_CANCELLED: '操作已取消', FILE_TARGET_CHANGED: '连接目标已变化，请重新打开', FILE_RETRY_UNSAFE: '结果未知，不能直接重试', FILE_NO_FAILED_ITEMS: '没有可重试的失败项', FILE_RETRY_REQUIRES_NEW_CONFIRMATION: '该操作需要重新确认后才能重试', FILE_INVALID_PATH: '文件路径无效', FILE_ROOT_PROTECTED: '不能对根目录执行该操作', FILE_LOCAL_DIRECTORY_FAILED: '本地目录处理失败', FILE_LIMIT: '目录条目过多或元数据过大', FILE_IO: '远端文件读写失败', FILE_UNKNOWN: '远端结果未知，请先核验', FILE_FINISH_FAILED: '任务收尾失败，结果未知', FILE_PROTOCOL: '远端返回了异常数据帧，请重试', FILE_SCOPE_MISMATCH: '文件传输范围与当前连接不一致', FILE_STAGE_CLOSED: '文件写入通道已关闭，请重新发起', FILE_WRITE_DISABLED: '当前配置禁止人工修改文件', FILE_APPROVAL_REQUIRED: '该文件操作需要宿主授权', FILE_APPROVAL_REJECTED: '文件传输未获批准', FILE_APPROVAL_CANCELLED: '文件传输审批已取消', FILE_APPROVAL_UNAVAILABLE: '人工审批暂不可用，文件传输未执行', FILE_PLAN_LIMIT: '删除计划过多或元数据过大，请缩小范围', FILE_SERVICE_CLOSED: '文件服务已关闭，请重新打开', FILE_HOST_ACCESS_DISABLED: '未启用宿主文件传输', FILE_HOST_PATH_DENIED: '宿主路径不在允许范围内或不可写', FILE_HOST_NOT_FOUND: '宿主文件或目录不存在', FILE_REPLACE_FAILED: '无法恢复宿主原文件，请查看保留路径', FILE_HOST_NOT_FILE: '宿主路径不是文件', FILE_TRANSFER_LIMIT: '文件过大或传输任务过多', FILE_TRANSFER_INCOMPLETE: '文件传输未完成，字节数不一致', FILE_TRANSFER_NOT_FOUND: '文件传输任务不存在或已过期', FILES_UNAVAILABLE: '文件能力暂未接入', LOCAL_FILE_FAILED: '本地保存文件失败', FILE_SYMLINK_UNSUPPORTED: '不支持符号链接或目录重解析点', FILE_LOCAL_CONFLICT: '本地目标路径类型冲突', FILE_INVALID_RESPONSE: '文件服务返回了异常响应，请重试', FILE_WRITE_FAILED: '远端文件写入失败', TRANSFER_INTERRUPTED: '文件传输已断开', TRANSFER_PROTOCOL: '文件传输数据异常', TRANSFER_TIMEOUT: '等待文件传输响应超时', TRANSFER_CLOSED: '文件传输已关闭', CONVERSATION_CHANGED: '对话已切换，文件传输已取消', OPERATION_STORE_LOCKED: '操作存储被占用，请稍后重试', OPERATION_STORE_NOT_LOADED: '操作存储尚未就绪', OPERATION_NOT_FOUND: '操作回执不存在或已过期', OPERATION_ALREADY_SETTLED: '操作已结束', REQUEST_CONFLICT: '请求与已存在的操作冲突，请刷新后重试', RESOURCE_LIMIT: '操作回执存储已满，暂时无法开始新操作', METHOD_UNAVAILABLE: '宿主不支持此操作：插件升级未完全生效，请彻底退出并重启 DSH 后重试', PROTOCOL_INVALID: '请求不符合控制协议：请升级 DSH 插件后重试', PROTOCOL_VERSION: '控制协议版本不匹配：请升级 DSH 插件后重试', ...extra }
  return names[message.split(':')[0]] || (message.includes('DSH') ? '与 DSH 的连接已断开，正在恢复' : '连接失败，请检查连接信息后重试')
}
/** 提示只保留文字与颜色：不加底色、不加描边，字号沿用弹窗的 10px 文案档。 */
export function Feedback(p: { message: string; summary?: string; success?: boolean; extra?: Record<string, string>; style?: React.CSSProperties }): React.ReactElement {
  const summary = p.summary || errorSummary(p.message, p.extra)
  return h('div', { role: p.success ? 'status' : 'alert', style: { marginTop: 6, color: p.success ? colors.ok : `color-mix(in srgb, ${colors.dangerText} 82%, ${colors.text})`, fontSize: 10, lineHeight: '15px', overflowWrap: 'anywhere', minWidth: 0, ...p.style } },
    p.success ? p.message : h(React.Fragment, {}, h('div', {}, summary), p.message !== summary && h('details', { style: { marginTop: 4 } }, h('summary', { style: { cursor: 'pointer' } }, '技术详情'), h('div', { style: { whiteSpace: 'pre-wrap', marginTop: 4 } }, p.message))))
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
