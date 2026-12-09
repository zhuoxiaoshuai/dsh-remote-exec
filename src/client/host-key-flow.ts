/** 主机指纹变化的人工确认：面板与底栏状态机放在独立模块，弹窗外壳不再承载信任流程。 */
import React, { useEffect, useId, useRef, useState } from 'react'
import type { SshHostKeyChange } from '../protocol.ts'
import { Checkbox, SolidButton, TextButton } from './dialog-kit.ts'

const h = React.createElement

export interface HostKeyConfirmation {
  change: SshHostKeyChange
  busy: boolean
  error?: string
  onConfirm(): void
  onCancel(): void
}

/**
 * 指纹变化的确认面板：新旧指纹必须完整可见，风险写清楚，勾选后才能确认。
 * 不提供「忽略」或「以后不再询问」——信任决定只能对当前这台主机做一次。
 */
export function HostKeyPanel(p: HostKeyConfirmation): React.ReactElement {
  const [checked, setChecked] = useState(false)
  const box = useRef<HTMLDivElement | null>(null)
  const titleId = useId()
  // 新一次握手换了指纹就要求重新勾选，避免沿用上一次的确认。
  useEffect(() => { setChecked(false) }, [p.change.received])
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' })
    box.current?.focus({ preventScroll: true })
  }, [])
  return h('div', { className: 're-hostkey', role: 'group', 'aria-labelledby': titleId, tabIndex: -1, ref: box },
    h('div', { className: 're-hostkey-head' },
      h('span', { className: 're-hostkey-title', id: titleId }, '确认新的主机指纹'),
      p.change.hop === 'jump' ? h('span', { className: 're-hostkey-hop' }, '跳板机') : null),
    h('div', { className: 're-hostkey-who' }, `${p.change.user}@${p.change.host}:${p.change.port}`),
    h('p', { className: 're-hostkey-why' }, '服务器重装系统、更换机器，或经跳板机 / 端口转发连到了另一台机器时，主机指纹会变化。'),
    h('div', { className: 're-hostkey-row' },
      h('span', { className: 're-hostkey-label' }, '旧指纹'),
      h('code', { className: 're-hostkey-fp', 'data-kind': 'known' }, p.change.known || '未记录')),
    h('div', { className: 're-hostkey-row' },
      h('span', { className: 're-hostkey-label' }, '新指纹'),
      h('code', { className: 're-hostkey-fp', 'data-kind': 'received' }, p.change.received || '未获取')),
    h('p', { className: 're-hostkey-risk' }, '只有确认这台服务器确实被重装、替换或改过连接路径时才继续。否则可能是中间人攻击；连接已停止，已有终端不受影响。'),
    h(Checkbox, { label: '我已核对新指纹与服务器实际指纹一致', checked, onChange: setChecked, compact: true }),
    p.error ? h('div', { className: 're-hostkey-error', role: 'alert' }, p.error) : null,
    h('div', { className: 're-hostkey-actions' },
      h(TextButton, { onClick: p.onCancel, disabled: p.busy }, '取消'),
      h(SolidButton, { onClick: p.onConfirm, disabled: !checked || p.busy || !p.change.received }, p.busy ? '确认中…' : '确认并重试')))
}

/**
 * 底栏「查看并确认」的状态机：确认只在当前 pending 指纹上有效，
 * 成功后自动重跑测试；失败保留面板并在原位显示原因。
 */
export function useHostKeyConfirmation(p: {
  change: SshHostKeyChange | undefined
  request(type: string, values: Record<string, unknown>): Promise<{ error?: string }>
  retest(): void
  summarize(error: string): string
}): { open: boolean; toggle(): void; close(): void; busy: boolean; error: string; confirm(): Promise<void> } {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const received = p.change?.received
  useEffect(() => { setOpen(false); setBusy(false); setError('') }, [received])
  const confirm = async () => {
    const change = p.change
    if (!change?.received || busy) return
    setBusy(true); setError('')
    try {
      const reply = await p.request('trust-ssh-host', { host: change.host, port: change.port, user: change.user, fingerprint: change.received })
      if (reply.error) { setError(p.summarize(reply.error)); return }
      setOpen(false)
      p.retest()
    } catch (failure) {
      setError(p.summarize(failure instanceof Error ? failure.message : '确认失败'))
    } finally { setBusy(false) }
  }
  return { open, toggle: () => setOpen(value => !value), close: () => setOpen(false), busy, error, confirm }
}
