import React, { useState } from 'react'
import type { DockerContainer } from '../docker-adapter.ts'
import type { SshProfileInput } from '../ssh-profiles.ts'
import type { ClientReply } from './client-requests.ts'
import { ContainerList } from './container-list.ts'
import { pickerStyles as css } from './picker-styles.ts'
import { SshCredentialFields } from './session-picker.ts'
import { Feedback, useDialogFocus, type FormResult } from './ui.ts'
const h = React.createElement

type CreateValues = (SshProfileInput & { containerId: string; containerName?: string }) | { engine: true; containerId: string; containerName?: string }

export function DockerSessionPicker(props: {
  busy: boolean
  connected: boolean
  result: FormResult
  onClose(): void
  onTest(values: SshProfileInput): void
  onCreate(values: CreateValues): void
  onEdit(): void
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
}): React.ReactElement {
  const [mode, setMode] = useState<'remote' | 'local'>('remote')
  const [draft, setDraft] = useState<{ values: SshProfileInput; valid: boolean }>({ values: { host: '', port: 22, user: 'root' }, valid: false })
  const [listedKey, setListedKey] = useState('')
  const [containers, setContainers] = useState<DockerContainer[]>([])
  const [containerId, setContainerId] = useState('')
  const [listing, setListing] = useState(false)
  const [listError, setListError] = useState('')
  const [localTest, setLocalTest] = useState('')
  const [operation, setOperation] = useState<'test' | 'list' | 'connect'>('connect')
  const modal = useDialogFocus(props.onClose, props.busy || listing)
  const local = mode === 'local'
  const keyOf = (values: SshProfileInput) => local ? 'local' : `${values.host}\u0000${values.port}\u0000${values.user}`
  const clearList = () => { setListedKey(''); setContainers([]); setContainerId(''); setListError(''); setLocalTest('') }
  const switchMode = (next: 'remote' | 'local') => {
    if (next === mode || props.busy || listing) return
    setMode(next)
    clearList()
    props.onEdit()
  }
  const change = (state: { values: SshProfileInput; valid: boolean }) => {
    const next = `${state.values.host}\u0000${state.values.port}\u0000${state.values.user}`
    if (listedKey && listedKey !== 'local' && next !== listedKey) clearList()
    setDraft(state)
  }
  const list = async () => {
    if (props.busy || listing || !props.connected || (!local && !draft.valid)) return
    setOperation('list'); setListing(true); setListError(''); setLocalTest(''); setContainers([]); setContainerId('')
    const reply = await props.request('docker-containers', local ? { engine: true } : { ...draft.values })
    setListing(false)
    if (reply.error) { setListError(reply.error); return }
    const rows = reply.containers || []
    setListedKey(local ? 'local' : keyOf(draft.values)); setContainers(rows)
    if (rows.length === 1) setContainerId(rows[0].id)
  }
  const testLocal = async () => {
    if (props.busy || listing || !props.connected) return
    setOperation('test'); setListing(true); setLocalTest(''); setListError('')
    const reply = await props.request('test-docker-engine')
    setListing(false)
    if (reply.error) setListError(reply.error)
    else setLocalTest('本机 Docker 可用')
  }
  const connect = () => {
    if (props.busy || listing || !props.connected || !containerId) return
    if (!local && (!draft.valid || keyOf(draft.values) !== listedKey)) return
    if (local && listedKey !== 'local') return
    const row = containers.find(item => item.id === containerId)
    setOperation('connect')
    props.onCreate(local ? { engine: true, containerId, containerName: row?.name } : { ...draft.values, containerId, containerName: row?.name })
  }
  const selected = !!containerId && listedKey === (local ? 'local' : keyOf(draft.values))
  const modeButton = (id: 'remote' | 'local', label: string) => h('button', { type: 'button', 'aria-pressed': mode === id, disabled: props.busy || listing, onClick: () => switchMode(id), style: mode === id ? css.primary : css.secondary }, label)
  return h('div', { style: css.overlay }, h('div', { ...modal, className: 'remote-chrome', role: 'dialog', 'aria-modal': false, 'aria-labelledby': 'docker-session-title', style: css.panel, onKeyDown: (e: React.KeyboardEvent) => { modal.onKeyDown(e); if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && selected) { e.preventDefault(); connect() } } },
    h('header', { style: css.header }, h('div', {}, h('strong', { id: 'docker-session-title', style: css.title }, 'Docker 容器'), h('div', { style: css.subtitle }, '默认连接远程主机。本机 Docker 请切换到「本机」，不要填 127.0.0.1。'))),
    h('div', { style: css.body },
      h('div', { style: css.actions }, modeButton('remote', '远程主机'), modeButton('local', '本机')),
      local ? null : h(SshCredentialFields, { busy: props.busy || listing, connected: props.connected, request: props.request, onEdit: props.onEdit, onChange: change }),
      h('button', { type: 'button', style: css.secondary, disabled: props.busy || listing || !props.connected || (!local && !draft.valid), onClick: () => void list() }, listing && operation === 'list' ? '正在获取容器…' : '获取容器'),
      containers.length ? h(ContainerList, { containers, value: containerId, disabled: props.busy || listing || !props.connected, onChange: setContainerId }) : null,
      listedKey && !containers.length && !listError ? h('div', { style: css.subtitle }, '这台机器上没有正在运行的容器') : null,
      listError ? h(Feedback, { message: listError }) : null,
      localTest ? h(Feedback, { message: localTest, success: true }) : null,
      props.busy ? h('div', { role: 'status', style: css.selection }, operation === 'test' ? '正在测试连接…' : '正在连接…' ) : !local && props.result.kind !== 'idle' ? h(Feedback, { message: props.result.kind === 'success' ? '连接正常，尚未创建终端' : props.result.message || '连接失败', success: props.result.kind === 'success' }) : null),
    h('footer', { style: css.footer }, h('div', { style: { ...css.selection, marginBottom: 8 } }, '未选择容器时不能进入。关闭终端只结束这次 exec，容器继续运行。'), h('div', { style: css.actions },
      h('button', { type: 'button', style: css.secondary, disabled: props.busy || listing, onClick: props.onClose }, '取消'),
      h('button', { type: 'button', style: css.secondary, disabled: props.busy || listing || !props.connected || (!local && !draft.valid), onClick: () => { if (local) void testLocal(); else { setOperation('test'); props.onTest(draft.values) } } }, (props.busy || listing) && operation === 'test' ? '正在测试…' : '测试连接'),
      h('button', { type: 'button', style: css.primary, disabled: props.busy || listing || !selected || !props.connected, onClick: connect }, props.busy && operation === 'connect' ? '正在连接…' : '连接并打开')))))
}
