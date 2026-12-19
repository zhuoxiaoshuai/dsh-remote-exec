import React, { useEffect, useRef, useState } from 'react'
import type { DockerContainer } from '../docker-adapter.ts'
import type { SshProfileInput } from '../ssh-profiles.ts'
import type { ClientReply } from './client-requests.ts'
import { ContainerList } from './container-list.ts'
import {
  Choices, DialogNote, Field, FieldGroup, Radio, Spinner, TestResult, TextButton, TextControl, TonalButton, formatElapsed, submitOnEnter, type TestResultView,
} from './dialog-kit.ts'
import { HostKeyPanel, useHostKeyConfirmation } from './host-key-flow.ts'
import { ConnectionDialog } from './connection-dialog.ts'
import { SshCredentialFields } from './session-picker.ts'
import { Feedback, errorSummary, type FormResult } from './ui.ts'
const h = React.createElement

type CreateValues = (SshProfileInput & { containerId: string; containerName?: string }) | { engine: true; name?: string; containerId: string; containerName?: string }
interface InitialValues extends Partial<SshProfileInput> {
  engine?: boolean
  containerId?: string
  containerName?: string
}

export function dockerListKey(values: SshProfileInput, local: boolean): string {
  if (local) return 'local'
  const jump = values.jump
  return [values.host, values.port, values.user, values.identityFile, values.authKind,
    jump?.host, jump?.port, jump?.user, jump?.authKind, jump?.identityFile].map(value => value ?? '').join('\u0000')
}

export function DockerSessionPicker(props: {
  busy: boolean
  connected: boolean
  result: FormResult
  /** 编辑态复用同一套表单：只改标题、主按钮与提交去向。 */
  mode?: 'create' | 'edit'
  initial?: InitialValues
  /** 统一新建弹窗的类型单选行；编辑流不传。 */
  leading?: React.ReactNode
  /** 由统一外框承载：表单与底栏投进外框槽位，不再渲染自己的标题与外壳。 */
  framed?: boolean
  onClose(): void
  onTest(values: SshProfileInput): void
  onCreate(values: CreateValues): void
  onEdit(): void
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
}): React.ReactElement {
  const editing = props.mode === 'edit'
  const [mode, setMode] = useState<'remote' | 'local'>(props.initial?.engine ? 'local' : 'remote')
  const [attempts, setAttempts] = useState(0)
  const [draft, setDraft] = useState<{ values: SshProfileInput; valid: boolean }>({ values: { host: '', port: 22, user: 'root' }, valid: false })
  const [listedKey, setListedKey] = useState('')
  const [containers, setContainers] = useState<DockerContainer[]>([])
  const [containerId, setContainerId] = useState(props.initial?.containerId ?? '')
  const [localName, setLocalName] = useState(props.initial?.name ?? '')
  const [listing, setListing] = useState(false)
  const [listError, setListError] = useState('')
  const [localTest, setLocalTest] = useState<TestResultView | null>(null)
  const [testElapsed, setTestElapsed] = useState('')
  const testStartedAt = useRef(0)
  const [operation, setOperation] = useState<'test' | 'list' | 'connect'>('connect')
  const local = mode === 'local'
  const keyOf = (values: SshProfileInput) => dockerListKey(values, local)
  // 编辑态默认保留原容器；重新获取容器并点选后才切换。
  const initialContainerId = props.initial?.containerId ?? ''
  const clearList = () => { setListedKey(''); setContainers([]); setContainerId(initialContainerId); setListError(''); setLocalTest(null) }
  const switchMode = (next: 'remote' | 'local') => {
    if (editing || next === mode || props.busy || listing) return
    setMode(next)
    clearList()
    props.onEdit()
  }
  const change = (state: { values: SshProfileInput; valid: boolean }) => {
    const next = keyOf(state.values)
    if (listedKey && listedKey !== 'local' && next !== listedKey) clearList()
    setDraft(state)
  }
  const list = async () => {
    if (props.busy || listing || !props.connected) return
    setAttempts(count => count + 1)
    if (!local && !draft.valid) return
    setOperation('list'); setListing(true); setListError(''); setLocalTest(null); setContainers([])
    const reply = await props.request('docker-containers', local ? { engine: true } : { ...draft.values })
    setListing(false)
    if (reply.error) { setListError(reply.error); return }
    const rows = reply.containers || []
    setListedKey(local ? 'local' : keyOf(draft.values)); setContainers(rows)
    if (!containerId && rows.length === 1) setContainerId(rows[0].id)
  }
  const testLocal = async () => {
    if (props.busy || listing || !props.connected) return
    setOperation('test'); setListing(true); setLocalTest(null); setListError('')
    const started = Date.now()
    const reply = await props.request('test-docker-engine')
    setListing(false)
    // 本机引擎探测与远程测试共用同一套结果视图：短句 + 语义色 + 完整报文进浮层。
    if (reply.error) {
      const summary = errorSummary(reply.error)
      setLocalTest({ tone: 'error', text: summary, detail: reply.error !== summary ? reply.error : undefined })
      return
    }
    setLocalTest({ tone: 'success', text: `本机 Docker 可用 · ${formatElapsed(Date.now() - started)}` })
  }
  const testRemote = () => {
    if (props.busy || listing || !props.connected || local || !draft.valid) return
    setAttempts(count => count + 1)
    setOperation('test'); testStartedAt.current = Date.now(); setTestElapsed(''); props.onTest(draft.values)
  }
  const selectedContainer = containers.find(item => item.id === containerId)
  const selectedContainerName = selectedContainer?.name ?? (containerId && containerId === initialContainerId ? props.initial?.containerName : undefined)
  const connect = () => {
    // 编辑态可改名称/目标/容器：容器默认保留原值，重新获取并选择后切换。
    if (editing) {
      if (props.busy || listing || !props.connected || !containerId) return
      if (!local && !draft.valid) return
      setOperation('connect')
      props.onCreate(local
        ? { engine: true, name: localName.trim() || undefined, containerId, containerName: selectedContainerName }
        : { ...draft.values, containerId, containerName: selectedContainerName })
      return
    }
    if (props.busy || listing || !props.connected || !containerId) return
    if (!local && (!draft.valid || keyOf(draft.values) !== listedKey)) return
    if (local && listedKey !== 'local') return
    const row = containers.find(item => item.id === containerId)
    setOperation('connect')
    props.onCreate(local ? { engine: true, name: localName.trim() || undefined, containerId, containerName: row?.name } : { ...draft.values, containerId, containerName: row?.name })
  }
  const selected = !!containerId && listedKey === (local ? 'local' : keyOf(draft.values))
  // 编辑态：有原容器即可提交；目标字段校验仍按远程/本机区分。
  const canSubmit = editing ? (local || draft.valid) && !!containerId : selected
  const modeField = () => h(Field, { label: '连接方式' },
    h(Choices, {},
      h(Radio, { name: 'docker-target', label: '远程主机', checked: !local, disabled: editing || props.busy || listing, onChange: () => switchMode('remote') }),
      h(Radio, { name: 'docker-target', label: '本机', checked: local, disabled: editing || props.busy || listing, onChange: () => switchMode('local') })))
  const testDisabled = props.busy || listing || !props.connected
  // 远程测试的成功耗时与 SSH 同口径：按钮发起时记时，busy 落下后结算。
  useEffect(() => {
    if (props.busy || listing || !testStartedAt.current) return
    const elapsed = Date.now() - testStartedAt.current
    testStartedAt.current = 0
    if (props.result.kind === 'success') setTestElapsed(formatElapsed(elapsed))
  }, [props.busy, listing, props.result.kind])
  const resultSummary = props.result.kind === 'error' ? errorSummary(props.result.message || '连接失败') : ''
  // 远程主机指纹变化与 SSH 共用同一套确认面板；本机引擎测试不涉及主机指纹。
  const hostKey = !local && props.result.kind === 'error' ? props.result.hostKey : undefined
  const hostKeyUi = useHostKeyConfirmation({ change: hostKey, request: props.request, retest: testRemote, summarize: errorSummary })
  const testResult: TestResultView | null =
    operation === 'test' && (props.busy || listing)
      ? { tone: 'pending', text: '测试中' }
      : local
        ? localTest
        : props.result.kind === 'success'
          ? { tone: 'success', text: testElapsed ? `连接正常 · ${testElapsed}` : '连接正常' }
          : props.result.kind === 'error'
            ? {
              tone: 'error', text: resultSummary,
              detail: hostKey ? undefined : props.result.message && props.result.message !== resultSummary ? props.result.message : undefined,
            }
            : null
  const containerNote = `当前容器：${props.initial?.containerName || props.initial?.containerId || '原容器'}${containerId && containerId !== initialContainerId ? `，保存后切换到 ${selectedContainerName || containerId}` : '；可重新获取并选择其他容器'}`
  const containerBlock = h('div', {},
    editing ? h(DialogNote, {}, containerNote) : null,
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: editing ? 6 : 0 } },
      h(TextButton, { onClick: () => void list(), disabled: props.busy || listing || !props.connected }, listing && operation === 'list' ? '正在获取容器…' : '获取容器'),
      listing && operation === 'list' ? h(Spinner) : null),
    containers.length ? h(ContainerList, { containers, value: containerId, disabled: props.busy || listing || !props.connected, onChange: setContainerId }) : null,
    listedKey && !containers.length && !listError ? h(DialogNote, { style: { marginTop: 6 } }, '这台机器上没有正在运行的容器') : null,
    // 获取容器是内容区动作，失败结果留在列表旁边；测试连接是底栏动作，结果走底栏内联位。
    listError ? h(Feedback, { message: listError }) : null)
  return h(ConnectionDialog, {
    title: editing ? '编辑连接' : 'Docker 容器', titleId: 'docker-session-title', busy: props.busy || listing,
    framed: props.framed,
    // 独立弹窗（编辑流）保持居中；统一外框切类型时由 ConnectionFrame 负责顶部锚定。
    align: props.leading ? 'top' : undefined,
    onClose: props.onClose,
    onKeyDown: (event: React.KeyboardEvent) => { submitOnEnter(event, (event.target as HTMLElement).tagName === 'INPUT' && canSubmit, connect) },
    secondary: h(React.Fragment, {},
      h(TonalButton, {
        onClick: () => {
          if (local) { void testLocal(); return }
          testRemote()
        },
        disabled: testDisabled,
      }, (props.busy || listing) && operation === 'test' ? '正在测试…' : '测试连接'),
      testResult ? h(TestResult, { result: testResult }) : null,
      hostKey ? h(TextButton, { onClick: hostKeyUi.toggle, disabled: props.busy || listing }, hostKeyUi.open ? '收起确认' : '查看并确认') : null),
    cancel: { label: '取消', onClick: props.onClose, disabled: props.busy || listing },
    primary: {
      label: props.busy && operation === 'connect' ? (editing ? '正在保存…' : '正在连接…') : editing ? '保存' : '连接并打开',
      onClick: connect,
      disabled: props.busy || listing || !canSubmit || !props.connected,
      // 原本常驻在底栏的 exec 说明收进主按钮 tooltip。
      title: editing ? undefined : '关闭终端只结束这次 exec，容器继续运行。',
    },
  },
    h(React.Fragment, {},
      props.leading ?? null,
      hostKey && hostKeyUi.open
        ? h(HostKeyPanel, { change: hostKey, busy: hostKeyUi.busy, error: hostKeyUi.error, onConfirm: () => void hostKeyUi.confirm(), onCancel: hostKeyUi.close })
        : null,
      local
        ? h(FieldGroup, { name: '目标' },
          modeField(),
          h(Field, { label: '显示名称', optional: '可选' },
            h(TextControl, { label: '显示名称', value: localName, placeholder: '留空使用容器名', disabled: props.busy || listing, onChange: setLocalName })),
          containerBlock)
        : h(SshCredentialFields, {
          busy: props.busy || listing,
          connected: props.connected,
          attempts,
          request: props.request,
          onEdit: props.onEdit,
          onChange: change,
          initial: props.initial,
          slots: { targetLeading: modeField(), targetTrailing: containerBlock },
        })))
}
