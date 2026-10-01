import React, { useEffect, useRef, useState } from 'react'
import type { SshProfile, SshProfileInput } from '../ssh-profiles.ts'
import type { ClientReply } from './client-requests.ts'
import { pickerStyles as css } from './picker-styles.ts'
import { Feedback, colors, inputStyle, useDialogFocus, type FormResult } from './ui.ts'
const h = React.createElement
type Values = SshProfileInput
interface Props {
  busy: boolean
  connected: boolean
  result: FormResult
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
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
  onEdit(): void
  onChange(state: { values: Values; valid: boolean }): void
}): React.ReactElement {
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [user, setUser] = useState('root')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [history, setHistory] = useState<SshProfile[]>([]), [profileId, setProfileId] = useState('')
  const [passwordStorage, setPasswordStorage] = useState(false), [rememberPassword, setRememberPassword] = useState(false)
  const [historyBusy, setHistoryBusy] = useState(false), [historyError, setHistoryError] = useState('')
  const historyEpoch = useRef(0), requestRef = useRef(props.request), onChangeRef = useRef(props.onChange)
  requestRef.current = props.request
  onChangeRef.current = props.onChange
  const selected = history.find(row => row.id === profileId)
  const savedPassword = !!selected?.hasPassword && selected.host === host.trim().toLowerCase().replace(/^\[|\]$/g, '') && selected.port === Number(port) && selected.user === user.trim()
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
    setRememberPassword(row?.hasPassword === true)
  }
  const validPort = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535
  const validHost = !!host.trim() && !/[\s/@?#]/.test(host.trim())
  const valid = validHost && validPort && !!user.trim()
  const values = (): Values => ({ host: host.trim(), port: Number(port), user: user.trim(), password: password || undefined, name: name.trim() || undefined,
    profileId, useSavedPassword: savedPassword && !password, rememberPassword })
  const snapshot = JSON.stringify({ ...values(), valid })
  const sent = useRef('')
  useEffect(() => {
    if (sent.current === snapshot) return
    sent.current = snapshot
    const parsed = JSON.parse(snapshot) as Values & { valid: boolean }
    const { valid: nextValid, ...next } = parsed
    onChangeRef.current({ values: next, valid: nextValid })
  }, [snapshot])
  const field = (label: string, value: string, set: (text: string) => void, opts: { placeholder?: string; type?: string; help?: string; error?: string; nameOnly?: boolean } = {}) => h('label', { style: { display: 'grid', gap: 6, minWidth: 0, color: colors.text, fontSize: 13 } }, label,
    h('input', { 'aria-label': label, value, type: opts.type || 'text', placeholder: opts.placeholder, autoComplete: 'off', 'aria-invalid': !!opts.error, disabled: props.busy, style: inputStyle, onChange: (e: React.ChangeEvent<HTMLInputElement>) => { set(e.target.value); if (!opts.nameOnly) props.onEdit() } }),
    opts.error || opts.help ? h('small', { style: { color: opts.error ? colors.dangerText : colors.muted, fontSize: 12 } }, opts.error || opts.help) : null)
  return h(React.Fragment, {},
    h('label', {style:{display:'grid',gap:6}}, '历史连接', h('select', {'aria-label':'历史连接',value:profileId,disabled:props.busy || historyBusy,style:inputStyle,onChange:(e:React.ChangeEvent<HTMLSelectElement>)=>choose(e.target.value)},
      h('option',{value:''},historyBusy ? '正在加载…' : '新连接'), ...history.map(row=>h('option',{key:row.id,value:row.id},`${row.name ? row.name + ' · ' : ''}${row.user}@${row.host}:${row.port}${row.hasPassword ? ' · 已保存密码' : ''}`)))),
    selected ? h('div',{style:{display:'flex',gap:8}},
      h('button',{type:'button',style:css.secondary,disabled:props.busy || historyBusy,onClick:()=>void load('ssh-history-delete')},'删除记录'),
      selected.hasPassword ? h('button',{type:'button',style:css.secondary,disabled:props.busy || historyBusy,onClick:()=>void load('ssh-password-forget')},'忘记密码') : null) : null,
    historyError ? h(Feedback,{message:historyError}) : null,
    field('显示名称（可选）', name, setName, { placeholder: '例如：测试服务器', nameOnly: true }),
    h('div', { className: 'remote-address-fields' }, field('主机地址', host, setHost, { placeholder: '例如：192.168.1.10', error: !host.trim() ? '请填写主机地址' : !validHost ? '请填写主机名或 IP，不包含协议和路径' : undefined }), field('端口', port, setPort, { type: 'number', error: !validPort ? '请输入 1–65535 的整数' : undefined })),
    field('用户名', user, setUser, { error: !user.trim() ? '请填写用户名' : undefined }),
    h('div', { style: { display: 'grid', gap: 6 } }, h('label', { htmlFor: 'remote-ssh-password', style: { fontSize: 13 } }, '密码（可选）'),
      h('div', { style: { display: 'flex', gap: 8 } }, h('input', { id: 'remote-ssh-password', value: password, autoComplete: 'new-password', type: showPassword ? 'text' : 'password', disabled: props.busy, style: { ...inputStyle, flex: 1 }, onChange: (e: React.ChangeEvent<HTMLInputElement>) => { setPassword(e.target.value); props.onEdit() } }), h('button', { type: 'button', 'aria-label': showPassword ? '隐藏密码' : '显示密码', 'aria-pressed': showPassword, disabled: props.busy, onClick: () => setShowPassword(v => !v), style: css.secondary }, showPassword ? '隐藏' : '显示')),
      h('small', { style: css.selection }, savedPassword ? '已保存密码，留空即可使用；输入新密码可替换' : '留空时使用默认 SSH 私钥')),
    h('label',{style:{display:'flex',gap:8,alignItems:'center'}},h('input',{type:'checkbox',checked:rememberPassword,disabled:props.busy || !passwordStorage,onChange:(e:React.ChangeEvent<HTMLInputElement>)=>setRememberPassword(e.target.checked)}),'记住密码'),
    h('small',{style:css.selection},passwordStorage ? '密码由当前 Windows 账户加密保护；取消勾选并成功连接后忘记旧密码。' : '当前环境不支持保存密码，连接信息仍会保留。'))
}

export function SshSessionPicker(props: Props): React.ReactElement {
  const [operation, setOperation] = useState<'test' | 'connect'>('connect')
  const [draft, setDraft] = useState<{ values: Values; valid: boolean }>({ values: { host: '', port: 22, user: 'root' }, valid: false })
  const modal = useDialogFocus(props.onClose, props.busy)
  const run = (kind: 'test' | 'connect') => {
    if (props.busy || !props.connected || !draft.valid) return
    setOperation(kind)
    if (kind === 'test') props.onTest(draft.values)
    else props.onCreate(draft.values)
  }
  return h('div', { style: css.overlay }, h('div', { ...modal, className: 'remote-chrome', role: 'dialog', 'aria-modal': false, 'aria-labelledby': 'ssh-session-title', style: css.panel, onKeyDown: (e: React.KeyboardEvent) => { modal.onKeyDown(e); if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); run('connect') } } },
    h('header', { style: css.header }, h('div', {}, h('strong', { id: 'ssh-session-title', style: css.title }, 'SSH 连接'), h('div', { style: css.subtitle }, '每次添加独立终端，可与 AI 共用'))),
    h('div', { style: css.body },
      h(SshCredentialFields, { busy: props.busy, connected: props.connected, request: props.request, onEdit: props.onEdit, onChange: setDraft }),
      props.busy ? h('div', { role: 'status', style: css.selection }, operation === 'test' ? '正在测试连接…' : '正在连接…') : props.result.kind !== 'idle' ? h(Feedback, { message: props.result.kind === 'success' ? '连接正常，尚未创建终端' : props.result.message || '连接失败', success: props.result.kind === 'success' }) : null),
    h('footer', { style: css.footer }, h('div', { style: { ...css.selection, marginBottom: 8 } }, '首次连接自动保存指纹，变化时会拦截。'), h('div', { style: css.actions },
      h('button', { type: 'button', style: css.secondary, disabled: props.busy, onClick: props.onClose }, '取消'),
      h('button', { type: 'button', style: css.secondary, disabled: props.busy || !draft.valid || !props.connected, onClick: () => run('test') }, props.busy && operation === 'test' ? '正在测试…' : '测试连接'),
      h('button', { type: 'button', style: css.primary, disabled: props.busy || !draft.valid || !props.connected, onClick: () => run('connect') }, props.busy && operation === 'connect' ? '正在连接…' : '连接并打开')))))
}
