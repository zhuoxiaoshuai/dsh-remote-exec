import React, { useEffect, useState } from 'react'
import type { DockerContainer } from '../docker-adapter.ts'
import type { RosterService } from '../protocol.ts'
import type { ClientReply } from './client-requests.ts'
import { ContainerList } from './container-list.ts'
import {
  Checkbox, DIALOG_MAX_HEIGHT, DialogNote, DialogShell, Field, REPAIR_DIALOG_WIDTH,
  SolidButton, TextButton, TextControl, useDialogMaxHeight,
} from './dialog-kit.ts'
import { Feedback } from './ui.ts'
const h = React.createElement
const credentialLabel = (kind?: string) => kind === 'publickey' ? '私钥口令' : kind === 'keyboard-interactive' ? '交互口令' : '密码'
const lead: React.CSSProperties = { margin: 0, fontSize: 12, lineHeight: '17px' }
const fingerprintText: React.CSSProperties = { display: 'block', marginTop: 6, fontFamily: '"Cascadia Mono",Consolas,"SFMono-Regular",monospace', fontSize: 11, lineHeight: 1.6, overflowWrap: 'anywhere' }
const spaced: React.CSSProperties = { marginTop: 10 }
export function connectionRepairCredentials(password: string, jumpCredential: string): Record<string, string> {
  return { ...(password ? { password } : {}), ...(jumpCredential ? { jumpCredential } : {}) }
}

export function ConnectionRepair(p: {row: RosterService; connected: boolean; close(): void; request(type: string, values?: Record<string,unknown>): Promise<ClientReply>}): React.ReactElement {
  const [rememberPassword,setRememberPassword] = useState(false)
  const [password,setPassword] = useState('')
  const [jumpCredential,setJumpCredential] = useState('')
  const [trustConfirmed,setTrustConfirmed] = useState(false)
  const [dockerRows,setDockerRows] = useState<DockerContainer[]>([]), [dockerId,setDockerId] = useState('')
  const [busy,setBusy] = useState(false), [loading,setLoading] = useState(false), [error,setError] = useState(''), [retry,setRetry] = useState(0)
  // 短视窗下按可用高度收缩，避免弹窗超出遮罩、底栏被裁。
  const maxHeight = useDialogMaxHeight(DIALOG_MAX_HEIGHT)
  const pickingContainer = p.row.recovery === 'container' && p.row.type === 'docker'
  const challenge = p.row.trustChallenge
  const disabled = busy || !p.connected
  useEffect(() => {
    if (!p.connected || !pickingContainer) return
    let cancelled = false
    setLoading(true)
    void p.request('docker-containers', { serviceId: p.row.id }).then(reply => {
      if (cancelled) return
      setLoading(false); setError(reply.error || '')
      const rows = reply.containers || []
      setDockerRows(rows)
      if (rows.length === 1) setDockerId(rows[0].id)
    })
    return () => { cancelled = true }
  },[p.row.id,p.connected,retry])
  const submit = async () => {
    if (busy || !p.connected || (challenge ? !trustConfirmed : pickingContainer ? !dockerId : !password && !jumpCredential)) return
    setBusy(true); setError('')
    const docker = dockerRows.find(row => row.id === dockerId)
    const reply = challenge
      ? await p.request('confirm-ssh-host', { serviceId: p.row.id, fingerprint: challenge.fingerprint, challengeId: challenge.challengeId, attempt: challenge.attempt, generation: challenge.generation })
      : await p.request('reconnect',{serviceId:p.row.id,...(pickingContainer ? {containerId:dockerId,containerName:docker?.name} : {...connectionRepairCredentials(password,jumpCredential),rememberPassword})})
    setPassword(''); setJumpCredential(''); setBusy(false)
    if (reply.error) setError(reply.error); else p.close()
  }
  const targetLabel = `${p.row.jump ? '目标服务器' : ''}${credentialLabel(p.row.authKind)}`
  const jumpLabel = p.row.jump ? `跳板 ${p.row.jump.user || 'root'}@${p.row.jump.host}:${p.row.jump.port || 22} ${credentialLabel(p.row.jump.authKind)}` : ''
  const body = challenge
    ? h(React.Fragment, {},
      h('p', { style: lead }, `${challenge.hop === 'jump' ? '跳板机' : '目标服务器'}指纹已变化，请先核实服务器身份。`),
      h('code', { style: fingerprintText }, challenge.fingerprint),
      h('div', { style: spaced },
        h(Checkbox, { label: '已通过可信渠道核实此指纹', checked: trustConfirmed, disabled, onChange: setTrustConfirmed })))
    : pickingContainer
      ? h(React.Fragment, {},
        h(DialogNote, {}, p.row.engine ? '本机 Docker' : `${p.row.user}@${p.row.host}:${p.row.port ?? 22}`),
        h(ContainerList, { containers: dockerRows, value: dockerId, disabled: disabled || loading, onChange: setDockerId }),
        !loading && !error && !dockerRows.length ? h(DialogNote, { style: { marginTop: 6 } }, '这台机器上没有正在运行的容器') : null,
        h('div', { style: { marginTop: 8 } },
          h(TextButton, { onClick: () => setRetry(n => n + 1), disabled: disabled || loading }, loading ? '正在查询…' : '重新查询')))
      : h(React.Fragment, {},
        h(Field, { label: targetLabel },
          h(TextControl, { label: '恢复连接口令', value: password, type: 'password', disabled, onChange: setPassword })),
        p.row.jump
          ? h('div', { style: spaced },
            h(Field, { label: jumpLabel },
              h(TextControl, { label: '跳板恢复连接口令', value: jumpCredential, type: 'password', disabled, onChange: setJumpCredential })),
            h(DialogNote, { style: { marginTop: 4 } }, '只填写需要补充的口令，目标服务器和跳板口令分别使用。'))
          : null,
        h('div', { style: spaced },
          h(Checkbox, { label: '记住密码', checked: rememberPassword, disabled, onChange: setRememberPassword })),
        h(DialogNote, { style: { marginTop: 4 } }, '仅在连接成功后加密保存，下次重启恢复无需再输入。'))
  const footer = h(React.Fragment, {},
    h('div', { className: 're-dialog-foot-left' }),
    h('div', { className: 're-dialog-foot-actions' },
      h(TextButton, { onClick: p.close, disabled: busy }, '取消'),
      h(SolidButton, {
        onClick: () => { void submit() },
        disabled: disabled || (challenge ? !trustConfirmed : pickingContainer ? !dockerId : !password && !jumpCredential),
      }, busy ? '正在连接…' : challenge ? '确认指纹并连接' : '连接')))
  return h(DialogShell, {
    title: '恢复连接',
    meta: p.row.name,
    titleId: 'connection-repair-title',
    width: REPAIR_DIALOG_WIDTH,
    maxHeight,
    busy,
    shell: 'floating',
    onClose: p.close,
    footer,
  }, body, error ? h(Feedback, { message: error }) : null)
}
