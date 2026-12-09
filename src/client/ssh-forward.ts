import React, { useState } from 'react'
import type { RosterService } from '../protocol.ts'
import type { ClientReply } from './client-requests.ts'
import { button, colors, inputStyle } from './ui.ts'
const h = React.createElement

/** Local forward on the current SSH session. It does not open another terminal. */
export function SshForwardPanel(props: { service: RosterService; connected: boolean; request(type: string, values?: Record<string, unknown>): Promise<ClientReply> }): React.ReactElement | null {
  const [localPort, setLocalPort] = useState('8080')
  const [targetHost, setTargetHost] = useState('')
  const [targetPort, setTargetPort] = useState('80')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  if (props.service.type !== 'ssh') return null
  const online = props.service.status === 'online'
  const rows = props.service.forwards || []
  const run = async (type: 'start-ssh-forward' | 'stop-ssh-forward', extra: Record<string, unknown>): Promise<boolean> => {
    if (busy || !props.connected) return false
    setBusy(true); setError('')
    const reply = await props.request(type, { serviceId: props.service.id, ...extra })
    setBusy(false)
    if (reply.error) { setError(reply.error); return false }
    return true
  }
  const start = async () => {
    const started = await run('start-ssh-forward', { localPort: Number(localPort), targetHost: targetHost.trim(), targetPort: Number(targetPort) })
    if (started) setAdding(false)
  }
  const addButton = h('button', { type: 'button', style: button, disabled: busy || !props.connected, onClick: () => setAdding(value => !value) }, adding ? '取消' : '新增转发')
  if (!rows.length && !adding) {
    return h('div', { style: { fontSize: 12 } }, addButton)
  }
  return h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, width: '100%', fontSize: 12 } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } }, h('strong', {}, '端口转发'), rows.length > 1 ? h('span', { style: { color: colors.muted, fontSize: 11 } }, `${rows.length} 个`) : null, addButton),
    adding ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
      h('input', { 'aria-label': '本地端口', value: localPort, disabled: busy, style: { ...inputStyle, width: 72 }, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setLocalPort(e.target.value) }),
      h('span', { style: { color: colors.muted } }, '→'),
      h('input', { 'aria-label': '远端主机', placeholder: '远端主机', value: targetHost, disabled: busy, style: { ...inputStyle, width: 140 }, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTargetHost(e.target.value) }),
      h('input', { 'aria-label': '远端端口', value: targetPort, disabled: busy, style: { ...inputStyle, width: 72 }, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTargetPort(e.target.value) }),
      h('button', { type: 'button', style: button, disabled: busy || !props.connected || !online || !targetHost.trim(), onClick: () => void start() }, busy ? '处理中…' : '转发')) : null,
    rows.map(row => h('div', { key: row.localPort, style: { display: 'flex', gap: 8, alignItems: 'center', width: '100%' } },
      h('span', { style: { flex: 1, minWidth: 0 } }, `127.0.0.1:${row.localPort} → ${row.targetHost}:${row.targetPort}${row.error ? ` · ${row.error}` : ''}`),
      h('button', { type: 'button', style: button, disabled: busy || !props.connected, onClick: () => void run('stop-ssh-forward', { localPort: row.localPort }) }, '停止'))),
    error ? h('div', { role: 'alert', style: { color: colors.dangerText } }, error) : null,
    adding ? h('small', { style: { color: colors.muted } }, '只监听 127.0.0.1；断线后关闭。') : null)
}