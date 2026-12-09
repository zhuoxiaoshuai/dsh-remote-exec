import React, { useEffect, useRef, useState } from 'react'
import type { SshAuthKind } from '../ssh-config.ts'
import type { SshProfile, SshProfileInput } from '../ssh-profiles.ts'
import type { ClientReply } from './client-requests.ts'
import { Checkbox, Choices, Field, FieldGroup, FieldRow, FillSelect, IconEye, PortSuffix, Radio, TestResult, TextButton, TextControl, TonalButton, formatElapsed, submitOnEnter } from './dialog-kit.ts'
import { HostKeyPanel, useHostKeyConfirmation } from './host-key-flow.ts'
import { ConnectionDialog } from './connection-dialog.ts'
import { Feedback, errorSummary, type FormResult } from './ui.ts'
const h = React.createElement
/** 内容区上下内边距：滚动定位时留出与被遮挡边缘的呼吸距离。 */
const SCROLL_PADDING_TOP = 10
const SCROLL_PADDING_BOTTOM = 11

type Values = SshProfileInput
interface Props {
  busy: boolean
  connected: boolean
  result: FormResult
  /** 编辑态复用同一套表单：只改标题、主按钮与提交去向。 */
  mode?: 'create' | 'edit'
  /** 编辑态预填的已保存配置；密码类字段始终留空。 */
  initial?: Partial<Values>
  /** 统一新建弹窗的类型单选行；编辑流不传。 */
  leading?: React.ReactNode
  /** 由统一外框承载：表单与底栏投进外框槽位，不再渲染自己的标题与外壳。 */
  framed?: boolean
  onClose(): void
  onTest(values: Values): void
  onCreate(values: Values): void
  onEdit(): void
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
}

/** Host credentials shared by SSH and Docker. Callers must not copy the password fields. */
export function SshCredentialFields(props: {
  busy: boolean
  connected: boolean
  /** 已点过提交的次数：>0 才展示字段错误，每次+1 都会把视图滚到第一个出错字段。 */
  attempts: number
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
  onEdit(): void
  onChange(state: { values: Values; valid: boolean }): void
  /** Docker 把「连接方式」与容器列表插进目标组，SSH 不传。 */
  slots?: { targetLeading?: React.ReactNode; targetTrailing?: React.ReactNode }
  /** 编辑态预填；口令字段不预填，留空表示沿用已保存凭据。 */
  initial?: Partial<Values>
}): React.ReactElement {
  const [host, setHost] = useState(props.initial?.host ?? '')
  const [port, setPort] = useState(String(props.initial?.port ?? 22))
  const [user, setUser] = useState(props.initial?.user ?? 'root')
  const [password, setPassword] = useState('')
  const [name, setName] = useState(props.initial?.name ?? '')
  const [showPassword, setShowPassword] = useState(false)
  const [authKind, setAuthKind] = useState<SshAuthKind>(props.initial?.authKind ?? 'password')
  const [identityFile, setIdentityFile] = useState(props.initial?.identityFile ?? '')
  const [passphrase, setPassphrase] = useState('')
  const [interactive, setInteractive] = useState('')
  const [jumpOn, setJumpOn] = useState(!!props.initial?.jump)
  const [jumpHost, setJumpHost] = useState(props.initial?.jump?.host ?? '')
  const [jumpPort, setJumpPort] = useState(String(props.initial?.jump?.port ?? 22))
  const [jumpUser, setJumpUser] = useState(props.initial?.jump?.user ?? 'root')
  const [jumpAuth, setJumpAuth] = useState<SshAuthKind>(props.initial?.jump?.authKind ?? 'password')
  const [jumpPassword, setJumpPassword] = useState('')
  const [jumpIdentity, setJumpIdentity] = useState(props.initial?.jump?.identityFile ?? '')
  const [jumpPassphrase, setJumpPassphrase] = useState('')
  const [jumpInteractive, setJumpInteractive] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [history, setHistory] = useState<SshProfile[]>([]), [profileId, setProfileId] = useState('')
  const [passwordStorage, setPasswordStorage] = useState(false), [rememberPassword, setRememberPassword] = useState(false)
  const [historyBusy, setHistoryBusy] = useState(false), [historyError, setHistoryError] = useState('')
  const historyEpoch = useRef(0), requestRef = useRef(props.request), onChangeRef = useRef(props.onChange)
  const rootRef = useRef<HTMLDivElement>(null)
  const attempted = props.attempts > 0
  requestRef.current = props.request
  onChangeRef.current = props.onChange
  const selected = history.find(row => row.id === profileId)
  const jumpPortNumber = Number(jumpPort)
  const jumpMatches = !jumpOn && !selected?.jump || !!selected?.jump && jumpOn && selected.jump.host === jumpHost.trim().toLowerCase().replace(/^\[|\]$/g, '') && selected.jump.port === jumpPortNumber && selected.jump.user === jumpUser.trim()
  const savedPassword = !!selected?.hasPassword && jumpMatches && selected.host === host.trim().toLowerCase().replace(/^\[|\]$/g, '') && selected.port === Number(port) && selected.user === user.trim()
  const load = async (type = 'ssh-history') => {
    const current = ++historyEpoch.current
    setHistoryBusy(true); setHistoryError('')
    const reply = await requestRef.current(type, {profileId})
    if (current !== historyEpoch.current) return
    setHistoryBusy(false); setHistoryError(reply.error || reply.warning || '')
    if (!reply.error) {
      setHistory(reply.sshProfiles || []); setPasswordStorage(reply.passwordStorage === true)
      if (type === 'ssh-history-delete') setProfileId('')
      if (type === 'ssh-password-forget') setRememberPassword(false)
    }
  }
  useEffect(() => { if (props.connected) void load(); return () => { historyEpoch.current++ } }, [props.connected])
  const choose = (id: string) => {
    setProfileId(id); setPassword(''); setShowPassword(false); props.onEdit()
    const row = history.find(row => row.id === id)
    setHost(row?.host || ''); setPort(String(row?.port || 22)); setUser(row?.user || 'root'); setName(row?.name || '')
    setAuthKind(row?.authKind || 'password'); setIdentityFile(row?.identityFile || ''); setPassphrase(''); setInteractive('')
    setJumpOn(!!row?.jump); setJumpHost(row?.jump?.host || ''); setJumpPort(String(row?.jump?.port || 22)); setJumpUser(row?.jump?.user || 'root')
    setJumpAuth(row?.jump?.authKind || 'password'); setJumpPassword(''); setJumpIdentity(row?.jump?.identityFile || ''); setJumpPassphrase(''); setJumpInteractive('')
    setRememberPassword(row?.hasPassword === true)
  }
  const validPort = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535
  const validHost = !!host.trim() && !/[\s/@?#]/.test(host.trim())
  const validJumpPort = Number.isInteger(jumpPortNumber) && jumpPortNumber >= 1 && jumpPortNumber <= 65535
  const validJumpHost = !!jumpHost.trim() && !/[\s/@?#]/.test(jumpHost.trim())
  const valid = validHost && validPort && !!user.trim() && (authKind !== 'publickey' || !!identityFile.trim())
    && (!jumpOn || (validJumpHost && validJumpPort && !!jumpUser.trim() && (jumpAuth !== 'publickey' || !!jumpIdentity.trim())))
  const jumpInvalid = jumpOn && !(validJumpHost && validJumpPort && !!jumpUser.trim() && (jumpAuth !== 'publickey' || !!jumpIdentity.trim()))
  // 提交时跳板字段不合法且仍折叠：自动展开，避免错误藏在收起区里看不见。
  useEffect(() => { if (props.attempts && jumpInvalid) setAdvancedOpen(true) }, [props.attempts])
  const jumpSummary = jumpOn ? (jumpHost.trim() ? `已配置跳板机 · ${jumpHost.trim()}` : '已配置跳板机') : undefined
  const typedSecret = authKind === 'password' ? password : authKind === 'publickey' ? passphrase : interactive
  const typedJumpSecret = !jumpOn ? '' : jumpAuth === 'password' ? jumpPassword : jumpAuth === 'publickey' ? jumpPassphrase : jumpInteractive
  const values = (): Values => ({ host: host.trim(), port: Number(port), user: user.trim(), name: name.trim() || undefined, authKind,
    password: authKind === 'password' ? password || undefined : undefined,
    identityFile: authKind === 'publickey' ? identityFile.trim() || undefined : undefined,
    passphrase: authKind === 'publickey' ? passphrase || undefined : undefined,
    keyboardInteractive: authKind === 'keyboard-interactive' ? interactive || undefined : undefined,
    jump: jumpOn ? { host: jumpHost.trim(), port: jumpPortNumber, user: jumpUser.trim(), authKind: jumpAuth,
      password: jumpAuth === 'password' ? jumpPassword || undefined : undefined,
      identityFile: jumpAuth === 'publickey' ? jumpIdentity.trim() || undefined : undefined,
      passphrase: jumpAuth === 'publickey' ? jumpPassphrase || undefined : undefined,
      keyboardInteractive: jumpAuth === 'keyboard-interactive' ? jumpInteractive || undefined : undefined } : undefined,
    profileId, useSavedPassword: savedPassword && !typedSecret && !typedJumpSecret, rememberPassword })
  const snapshot = JSON.stringify({ ...values(), valid })
  const sent = useRef('')
  useEffect(() => {
    if (sent.current === snapshot) return
    sent.current = snapshot
    const parsed = JSON.parse(snapshot) as Values & { valid: boolean }
    const { valid: nextValid, ...next } = parsed
    onChangeRef.current({ values: next, valid: nextValid })
  }, [snapshot])
  // 提交校验失败时，把内容区滚到第一个出错字段并把焦点放过去；每次点提交都会重新定位。
  useEffect(() => {
    if (!props.attempts) return
    const root = rootRef.current
    const body = root?.closest('.re-dialog-body') as HTMLElement | null
    if (!root || !body) return
    const field = Array.from(root.querySelectorAll<HTMLElement>('.re-field')).find(item => item.querySelector('[data-invalid]'))
    if (!field) return
    field.querySelector<HTMLElement>('input,select')?.focus({ preventScroll: true })
    const box = body.getBoundingClientRect(), rect = field.getBoundingClientRect()
    const top = box.top + SCROLL_PADDING_TOP, bottom = box.bottom - SCROLL_PADDING_BOTTOM
    if (rect.top < top) body.scrollTop -= top - rect.top
    else if (rect.bottom > bottom) body.scrollTop += rect.bottom - bottom
  }, [props.attempts])
  const historyField = h(Field, { label: '历史连接', meta: history.length ? `${history.length} 条记录` : undefined },
    h(FillSelect, { label: '历史连接', value: profileId, disabled: props.busy || historyBusy, onChange: choose },
      h('option', { value: '' }, historyBusy ? '正在加载…' : '新连接'),
      ...history.map(row => h('option', { key: row.id, value: row.id }, `${row.name ? row.name + ' · ' : ''}${row.user}@${row.host}:${row.port}${row.hasPassword ? ' · 已保存密码' : ''}`))))
  const historyActions = selected ? h('div', { style: { display: 'flex', gap: 8, marginTop: 6 } },
    h(TextButton, { onClick: () => void load('ssh-history-delete'), disabled: props.busy || historyBusy }, '删除记录'),
    selected.hasPassword ? h(TextButton, { onClick: () => void load('ssh-password-forget'), disabled: props.busy || historyBusy }, '忘记密码') : null) : null
  const shown = (message?: string) => attempted ? message : undefined
  const hostError = !host.trim() ? '请填写主机地址' : !validHost ? '请填写主机名或 IP，不包含协议和路径' : !validPort ? '请输入 1–65535 的整数' : undefined
  const nameField = h(Field, { label: '显示名称', optional: '可选' },
    h(TextControl, { label: '显示名称', value: name, placeholder: '例如：测试服务器', disabled: props.busy, onChange: setName }))
  const hostField = h(Field, { label: '主机地址', error: shown(hostError) },
    h(TextControl, {
      label: '主机地址', value: host, placeholder: '例如：192.168.1.10', invalid: attempted && !!hostError, disabled: props.busy,
      onChange: (text: string) => { setHost(text); props.onEdit() },
      suffix: h(PortSuffix, { value: port, disabled: props.busy, onChange: (text: string) => { setPort(text); props.onEdit() } }),
    }))
  const authField = h(Field, { label: '认证方式' },
    h(Choices, {},
      h(Radio, { name: 'ssh-auth', label: '密码', checked: authKind === 'password', disabled: props.busy, onChange: () => { setAuthKind('password'); props.onEdit() } }),
      h(Radio, { name: 'ssh-auth', label: '私钥', checked: authKind === 'publickey', disabled: props.busy, onChange: () => { setAuthKind('publickey'); props.onEdit() } }),
      h(Radio, { name: 'ssh-auth', label: '键盘交互', checked: authKind === 'keyboard-interactive', disabled: props.busy, onChange: () => { setAuthKind('keyboard-interactive'); props.onEdit() } })))
  const userField = h(Field, { label: '用户名', error: shown(!user.trim() ? '请填写用户名' : undefined) },
    h(TextControl, { label: '用户名', value: user, invalid: attempted && !user.trim(), disabled: props.busy, onChange: (text: string) => { setUser(text); props.onEdit() } }))
  // V3 注释收敛：说明留在 tooltip / placeholder，行内不再常驻第二行文字。
  const passwordField = h(Field, { label: '密码', optional: savedPassword ? '已保存' : '可选' },
    h(TextControl, {
      label: '密码', value: password, type: showPassword ? 'text' : 'password', autoComplete: 'new-password', id: 'remote-ssh-password', disabled: props.busy,
      placeholder: savedPassword ? '已保存，留空即可使用' : '留空使用默认私钥',
      onChange: (text: string) => { setPassword(text); props.onEdit() },
      trailing: h('button', {
        type: 'button',
        className: 're-icon-input',
        'aria-label': showPassword ? '隐藏密码' : '显示密码',
        'aria-pressed': showPassword,
        disabled: props.busy,
        onClick: () => setShowPassword(value => !value),
      }, h(IconEye, { open: showPassword })),
    }))
  // 与设计稿一致：口令独占整行，勾选块放在口令下方，不再挤进右半格。
  const rememberField = h('div', { style: { display: 'flex', alignItems: 'center', height: 20, marginTop: 10 } },
    h(Checkbox, {
      label: authKind === 'publickey' ? '记住私钥口令' : authKind === 'keyboard-interactive' ? '记住交互口令' : '记住密码',
      checked: rememberPassword,
      disabled: props.busy || !passwordStorage,
      compact: true,
      title: passwordStorage
        ? '仅存本机密钥库：密码由当前 Windows 账户加密保护；取消勾选并成功连接后忘记旧密码。'
        : '暂不支持保存：当前环境不支持保存密码，连接信息仍会保留。',
      onChange: setRememberPassword,
    }))
  const jumpAuthField = h(Field, { label: '跳板认证' },
    h(Choices, {},
      h(Radio, { name: 'ssh-jump-auth', label: '密码', checked: jumpAuth === 'password', disabled: props.busy, onChange: () => { setJumpAuth('password'); props.onEdit() } }),
      h(Radio, { name: 'ssh-jump-auth', label: '私钥', checked: jumpAuth === 'publickey', disabled: props.busy, onChange: () => { setJumpAuth('publickey'); props.onEdit() } }),
      h(Radio, { name: 'ssh-jump-auth', label: '交互', checked: jumpAuth === 'keyboard-interactive', disabled: props.busy, onChange: () => { setJumpAuth('keyboard-interactive'); props.onEdit() } })))
  // 跳板区与身份认证组同构：认证方式整行 → 用户名整行，其余字段一律整行，不新增列宽。
  const jumpFields = jumpOn
    ? h(React.Fragment, {},
      h(Field, { label: '跳板地址', error: shown(!jumpHost.trim() ? '请填写跳板地址' : !validJumpHost ? '请填写主机名或 IP' : undefined) },
        h(TextControl, { label: '跳板地址', value: jumpHost, placeholder: '例如：bastion', invalid: attempted && !validJumpHost, disabled: props.busy, onChange: (text: string) => { setJumpHost(text); props.onEdit() } })),
      h(Field, { label: '跳板端口', error: shown(!validJumpPort ? '端口需为 1–65535' : undefined) },
        h(TextControl, { label: '跳板端口', value: jumpPort, placeholder: '22', inputMode: 'numeric', invalid: attempted && !validJumpPort, disabled: props.busy, onChange: (text: string) => { setJumpPort(text); props.onEdit() } })),
      h(Field, { label: '跳板用户名', error: shown(!jumpUser.trim() ? '请填写跳板用户名' : undefined) },
        h(TextControl, { label: '跳板用户名', value: jumpUser, invalid: attempted && !jumpUser.trim(), disabled: props.busy, onChange: (text: string) => { setJumpUser(text); props.onEdit() } })),
      jumpAuthField,
      jumpAuth === 'password'
        ? h(Field, { label: '跳板密码', optional: '可选' },
          h(TextControl, { label: '跳板密码', value: jumpPassword, type: 'password', placeholder: '留空使用默认私钥', disabled: props.busy, onChange: (text: string) => { setJumpPassword(text); props.onEdit() } }))
        : jumpAuth === 'keyboard-interactive'
          ? h(Field, { label: '跳板交互口令', optional: '可选' },
            h(TextControl, { label: '跳板交互口令', value: jumpInteractive, type: 'password', placeholder: '回答服务器的密码提问', disabled: props.busy, onChange: (text: string) => { setJumpInteractive(text); props.onEdit() } }))
          : h(React.Fragment, {},
            h(Field, { label: '跳板私钥', error: shown(!jumpIdentity.trim() ? '请填写跳板私钥路径' : undefined) },
              h(TextControl, { label: '跳板私钥', value: jumpIdentity, placeholder: 'C:\\keys\\id_ed25519', invalid: attempted && !jumpIdentity.trim(), disabled: props.busy, onChange: (text: string) => { setJumpIdentity(text); props.onEdit() } })),
            h(Field, { label: '跳板私钥口令', optional: '可选' },
              h(TextControl, { label: '跳板私钥口令', value: jumpPassphrase, type: 'password', disabled: props.busy, onChange: (text: string) => { setJumpPassphrase(text); props.onEdit() } })))) : null
  const secretFields = authKind === 'publickey'
    ? h(React.Fragment, {},
      h(Field, { label: '私钥路径', error: shown(!identityFile.trim() ? '请填写私钥文件路径' : undefined) },
        h(TextControl, { label: '私钥路径', value: identityFile, placeholder: 'C:\\keys\\id_ed25519', invalid: attempted && !identityFile.trim(), disabled: props.busy, onChange: (text: string) => { setIdentityFile(text); props.onEdit() } })),
      h(Field, { label: '私钥口令', optional: '可选', help: '密钥口令，不是登录密码' },
        h(TextControl, { label: '私钥口令', value: passphrase, type: 'password', disabled: props.busy, onChange: (text: string) => { setPassphrase(text); props.onEdit() } })))
    : authKind === 'keyboard-interactive'
      ? h(Field, { label: '键盘交互口令', optional: '可选' },
        h(TextControl, { label: '键盘交互口令', value: interactive, type: 'password', placeholder: savedPassword ? '已保存口令，留空即可使用' : '回答服务器的密码提问', disabled: props.busy, onChange: (text: string) => { setInteractive(text); props.onEdit() } }))
      : h(React.Fragment, {}, passwordField, rememberField)
  return h('div', { className: 're-credential-fields', ref: rootRef },
    h(FieldGroup, { name: '目标' },
      props.slots?.targetLeading
        ? h(FieldRow, {}, props.slots.targetLeading, h('div', {}, historyField, historyActions))
        : h(React.Fragment, {}, historyField, historyActions),
      historyError ? h(Feedback, { message: historyError }) : null,
      h(FieldRow, {}, nameField, hostField),
      props.slots?.targetTrailing || null),
    h(FieldGroup, { name: '身份认证' },
      authField,
      userField,
      secretFields),
    // 高级选项默认收起：收起后只用标题行摘要提示是否配过跳板机，展开态才渲染跳板字段。
    h(FieldGroup, {
      name: '高级选项',
      open: advancedOpen,
      onToggle: () => setAdvancedOpen(value => !value),
      summary: advancedOpen ? undefined : jumpSummary,
    },
      h(FieldRow, {},
        h(Field, { label: '通过跳板机' },
          h(FillSelect, { label: '通过跳板机', value: jumpOn ? 'use' : 'off', disabled: props.busy, onChange: (value: string) => { setJumpOn(value === 'use'); props.onEdit() } },
            h('option', { value: 'off' }, '不使用'),
            h('option', { value: 'use' }, '使用')))),
      jumpFields))
}

export function SshSessionPicker(props: Props): React.ReactElement {
  const [operation, setOperation] = useState<'test' | 'connect'>('connect')
  const [attempts, setAttempts] = useState(0)
  const [draft, setDraft] = useState<{ values: Values; valid: boolean }>({ values: { host: '', port: 22, user: 'root' }, valid: false })
  const [testElapsed, setTestElapsed] = useState('')
  const testStartedAt = useRef(0)
  const run = (kind: 'test' | 'connect') => {
    if (props.busy || !props.connected) return
    setAttempts(count => count + 1)
    if (!draft.valid) return
    setOperation(kind)
    if (kind === 'test') {
      testStartedAt.current = Date.now()
      setTestElapsed('')
      props.onTest(draft.values)
    } else props.onCreate(draft.values)
  }
  // 测试结束（busy 回落）时才结算耗时，避免渲染期间时间不断变化。
  useEffect(() => {
    if (props.busy || !testStartedAt.current) return
    const elapsed = Date.now() - testStartedAt.current
    testStartedAt.current = 0
    if (props.result.kind === 'success') setTestElapsed(formatElapsed(elapsed))
  }, [props.busy, props.result.kind])
  const resultSummary = props.result.kind === 'error' ? errorSummary(props.result.message || '连接失败') : ''
  // 指纹变化：底栏给「查看并确认」，由面板承担新旧指纹对比；首次连接仍按 TOFU 静默信任。
  const hostKey = props.result.kind === 'error' ? props.result.hostKey : undefined
  const hostKeyUi = useHostKeyConfirmation({ change: hostKey, request: props.request, retest: () => run('test'), summarize: errorSummary })
  const testResult = props.busy && operation === 'test'
    ? { tone: 'pending' as const, text: '测试中' }
    : props.result.kind === 'success'
      ? { tone: 'success' as const, text: testElapsed ? `连接正常 · ${testElapsed}` : '连接正常' }
      : props.result.kind === 'error'
        ? { tone: 'error' as const, text: resultSummary, detail: hostKey ? undefined : props.result.message && props.result.message !== resultSummary ? props.result.message : undefined }
        : null
  return h(ConnectionDialog, {
    title: props.mode === 'edit' ? '编辑连接' : 'SSH 连接', titleId: 'ssh-session-title', busy: props.busy,
    framed: props.framed,
    // 独立弹窗（编辑流）顶部对齐由外框缺省居中；统一外框切类型时由 ConnectionFrame 负责锚定。
    align: props.leading ? 'top' : undefined,
    onClose: props.onClose,
    onKeyDown: (event: React.KeyboardEvent) => { submitOnEnter(event, (event.target as HTMLElement).tagName === 'INPUT', () => run('connect')) },
    secondary: h(React.Fragment, {},
      h(TonalButton, { onClick: () => run('test'), disabled: props.busy || !props.connected }, props.busy && operation === 'test' ? '正在测试…' : '测试连接'),
      testResult ? h(TestResult, { result: testResult }) : null,
      hostKey ? h(TextButton, { onClick: hostKeyUi.toggle, disabled: props.busy }, hostKeyUi.open ? '收起确认' : '查看并确认') : null),
    primary: { label: props.busy && operation === 'connect' ? (props.mode === 'edit' ? '正在保存…' : '正在连接…') : props.mode === 'edit' ? '保存' : '连接并打开', onClick: () => run('connect'), disabled: props.busy || !props.connected },
  },
    h(React.Fragment, {},
      props.leading ?? null,
      hostKey && hostKeyUi.open
        ? h(HostKeyPanel, { change: hostKey, busy: hostKeyUi.busy, error: hostKeyUi.error, onConfirm: () => void hostKeyUi.confirm(), onCancel: hostKeyUi.close })
        : null,
      h(SshCredentialFields, { busy: props.busy, connected: props.connected, attempts, request: props.request, onEdit: props.onEdit, onChange: setDraft, initial: props.initial })))
}
