import type { OperationRecord } from '../foundation/operation-store.ts'
import type { RosterService } from '../protocol.ts'
import type { AgentTraceRow } from './terminal-chrome.ts'
import { recordOperator, recordStatus, recordTitle, serviceInfo, timeText } from './operation-view.ts'
import { errorSummary } from './ui.ts'
import type { Tone } from './workspace-ui.ts'

export type HostStatus = 'online' | 'connecting' | 'error' | 'offline'
export type HostControl = 'idle' | 'agent' | 'human'

export interface HostStatusMeta { label: string; tone: Tone; spin?: boolean }
export const HOST_STATUS_META: Record<HostStatus, HostStatusMeta> = {
  online: { label: '在线', tone: 'ok' },
  connecting: { label: '连接中', tone: 'run', spin: true },
  error: { label: '异常', tone: 'bad' },
  offline: { label: '离线', tone: 'muted' },
}

export interface HostControlMeta { label: string; tone: Tone; spin?: boolean }
export const HOST_CONTROL_META: Record<HostControl, HostControlMeta> = {
  idle: { label: '空闲', tone: 'muted' },
  agent: { label: 'AI 执行中', tone: 'run', spin: true },
  human: { label: '人工接管', tone: 'taken' },
}

export interface HostField {
  key: string
  label: string
  value: string
  mono?: boolean
  tone?: 'ok' | 'muted' | 'warn'
  copyValue?: string
  title?: string
}

export interface HostForward {
  key: string
  local: string
  target: string
  error?: string
}

export interface HostAlert {
  key: 'disconnected' | 'trust' | 'error' | 'notice' | 'recovery' | 'risk' | 'readonly'
  tone: 'bad' | 'warn' | 'info'
  title: string
  detail?: string
  hint?: string
}

export interface HostIdentity {
  id: string
  name: string
  type: string
  kind: 'ssh' | 'docker' | 'other'
  typeLabel: string
  endpoint: string
  group: string
  status: HostStatus
  control: HostControl
}

export interface HostExecutionHealth {
  /** 当前主机的全部操作数。 */
  total: number
  /** 参与成功率计算的最近已结算次数（最多 20）。 */
  sample: number
  ok: number
  bad: number
  rate: number | null
  running: number
  recentAt?: string
}

export type HostActivityState = 'ok' | 'bad' | 'run' | 'other'

export interface HostActivityItem {
  id: string
  state: HostActivityState
  statusLabel: string
  purpose: string
  command?: string
  operator: 'ai' | 'human' | 'unknown'
  time: string
  exitCode?: number | null
}

export interface HostActivity {
  source: 'operations' | 'traces' | 'none'
  total: number
  ok: number
  bad: number
  items: HostActivityItem[]
}

export interface HostDetail {
  identity: HostIdentity
  fields: HostField[]
  forwards: HostForward[]
  alert?: HostAlert
  health: HostExecutionHealth
  activity: HostActivity
}

export interface HostDetailInput {
  groupPath?: readonly string[]
  connected: boolean
  terminalInput: boolean
  error?: string
  message?: string
  records?: readonly OperationRecord[]
  traces?: readonly AgentTraceRow[]
}

const RECENT_ACTIVITY_LIMIT = 4
const HEALTH_SAMPLE_LIMIT = 20

function hostStatus(status: RosterService['status']): HostStatus {
  if (status === 'online') return 'online'
  if (status === 'connecting') return 'connecting'
  if (status === 'error') return 'error'
  return 'offline'
}

function hostControl(mode?: string): HostControl {
  if (mode === 'agent') return 'agent'
  if (mode === 'human') return 'human'
  return 'idle'
}

function authLabel(kind?: string): string {
  if (kind === 'publickey') return '公钥认证'
  if (kind === 'keyboard-interactive') return '键盘交互认证'
  if (kind === 'password') return '密码认证'
  return '未记录'
}

function jumpAddress(jump: NonNullable<RosterService['jump']>): string {
  return `${jump.user ? `${jump.user}@` : ''}${jump.host}:${jump.port ?? 22}`
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 12)}…` : id
}

function buildFields(service: RosterService, input: HostDetailInput, group: string): HostField[] {
  const info = serviceInfo(service.id, [service])
  const typeLabel = info.kind === 'docker' ? 'Docker 容器' : info.kind === 'ssh' ? 'SSH 终端' : (info.typeLabel || '终端')
  const inputField: HostField = {
    key: 'input', label: '终端输入',
    value: input.terminalInput ? '可输入' : '只读',
    tone: input.terminalInput ? 'ok' : 'warn',
  }
  const generation: HostField = {
    key: 'generation', label: '会话代次',
    value: service.shellGeneration !== undefined
      ? `第 ${service.shellGeneration} 代 PTY · ${service.status === 'online' ? '重连后递增' : '上次连接'}`
      : '未建立会话',
    tone: service.shellGeneration !== undefined ? undefined : 'muted',
  }
  const connectionId: HostField = {
    key: 'connection', label: '连接 ID',
    value: shortId(service.id), mono: true, copyValue: service.id, title: service.id,
  }
  const namespace: HostField = {
    key: 'namespace', label: '命名空间',
    value: service.namespace || '未设置',
    tone: service.namespace ? undefined : 'muted',
  }
  const groupField: HostField = { key: 'group', label: '所在分组', value: group }

  if (info.kind === 'docker') {
    const containerId = service.containerId
    const location = service.engine
      ? '本机 Docker 引擎'
      : (service.host ? `远端 ${service.host}${service.port ? `:${service.port}` : ''}` : '远端 Docker 引擎')
    return [
      { key: 'type', label: '连接类型', value: typeLabel },
      { key: 'location', label: '运行位置', value: location },
      { key: 'container', label: '容器名称', value: service.containerName || '未命名容器', tone: service.containerName ? undefined : 'muted' },
      { key: 'container-id', label: '容器 ID', value: containerId ? shortId(containerId) : '未记录', mono: !!containerId, tone: containerId ? undefined : 'muted', copyValue: containerId, title: containerId },
      groupField,
      inputField,
      generation,
      connectionId,
      namespace,
    ]
  }

  if (info.kind === 'ssh') {
    const jump = service.jump?.host
      ? `${jumpAddress(service.jump)} · ${authLabel(service.jump.authKind)}`
      : '未使用'
    return [
      { key: 'type', label: '连接类型', value: typeLabel },
      { key: 'target', label: '目标地址', value: info.meta || '未记录', mono: true, tone: info.meta ? undefined : 'muted' },
      groupField,
      { key: 'auth', label: '认证方式', value: authLabel(service.authKind) },
      { key: 'jump', label: '跳板机', value: jump },
      inputField,
      generation,
      connectionId,
      namespace,
    ]
  }

  return [
    { key: 'type', label: '连接类型', value: typeLabel },
    { key: 'target', label: '目标地址', value: info.meta || '未记录', mono: !!info.meta, tone: info.meta ? undefined : 'muted' },
    groupField,
    inputField,
    generation,
    connectionId,
    namespace,
  ]
}

function buildForwards(service: RosterService): HostForward[] {
  if (service.type !== 'ssh' || !Array.isArray(service.forwards)) return []
  return service.forwards.map((forward, index) => ({
    key: `${forward.localPort}-${forward.targetHost}-${forward.targetPort}-${index}`,
    local: `127.0.0.1:${forward.localPort}`,
    target: `${forward.targetHost}:${forward.targetPort}`,
    error: forward.error ? errorSummary(forward.error) : undefined,
  }))
}

function recoveryHint(kind?: RosterService['recovery']): string | undefined {
  if (kind === 'password') return '需要重新输入登录密码，请返回终端处理。'
  if (kind === 'pod') return '目标 Pod 尚未就绪，请确认容器状态后重试。'
  if (kind === 'login') return '需要重新登录目标主机，请检查登录凭据。'
  if (kind === 'pending') return '目标正在准备中，请稍后重试。'
  if (kind === 'container') return '容器不存在或未运行，请检查容器状态后重连。'
  return undefined
}

const RECOVERY_TITLE: Record<NonNullable<RosterService['recovery']>, string> = {
  password: '需要重新输入登录密码',
  pod: '目标 Pod 尚未就绪',
  login: '需要重新登录目标主机',
  pending: '目标正在准备中',
  container: '容器不存在或未运行',
}

const RISK_LABEL: Record<string, string> = {
  pending: '等待审批',
  approved: '已批准',
  blocked: '已拦截',
  denied: '已拒绝',
  'full-access': '全权限模式',
}

function buildAlert(service: RosterService, input: HostDetailInput): HostAlert | undefined {
  if (!input.connected) {
    return { key: 'disconnected', tone: 'bad', title: '与控制服务的连接已断开', hint: '正在恢复或请稍后重试；恢复后才能重连终端。' }
  }
  if (service.trustChallenge) {
    const hop = service.trustChallenge.hop === 'jump' ? '跳板机' : '目标主机'
    return {
      key: 'trust', tone: 'warn', title: `${hop}指纹待确认`,
      detail: `指纹：${service.trustChallenge.fingerprint}`,
      hint: `请回到终端确认${hop}指纹后再继续连接。`,
    }
  }
  const rawError = input.error || service.error
  if (rawError) {
    const title = errorSummary(rawError)
    const kind = serviceInfo(service.id, [service]).kind
    const dockerHint = service.engine
      ? '容器可能未运行，或本机 Docker 引擎不可达。确认后点击 重连。'
      : '容器可能未运行，或远端 Docker 引擎不可达。确认后点击 重连。'
    const hint = recoveryHint(service.recovery) || (kind === 'docker' ? dockerHint : '请返回终端查看详情，必要时重试连接。')
    return { key: 'error', tone: 'bad', title, detail: rawError !== title ? rawError : undefined, hint }
  }
  if (input.message) {
    return { key: 'notice', tone: 'warn', title: input.message }
  }
  if (service.recovery) {
    return { key: 'recovery', tone: 'warn', title: RECOVERY_TITLE[service.recovery], hint: recoveryHint(service.recovery) }
  }
  if (service.commandRisk) {
    const label = RISK_LABEL[service.commandRisk.state] || service.commandRisk.state
    return { key: 'risk', tone: 'warn', title: `命令风险提示：${label}`, detail: service.commandRisk.command || undefined }
  }
  if (!input.terminalInput) {
    return { key: 'readonly', tone: 'info', title: '只读模式：终端输入已禁用', hint: '仍可查看输出与文件，无法向终端发送键盘输入。' }
  }
  return undefined
}

function sortedServiceRecords(records: readonly OperationRecord[], serviceId: string): OperationRecord[] {
  return records.filter(record => record.serviceId === serviceId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function executionHealth(records: readonly OperationRecord[], serviceId: string): HostExecutionHealth {
  const rows = sortedServiceRecords(records, serviceId)
  const settled = rows.filter(record => {
    const group = recordStatus(record).group
    return group === 'ok' || group === 'bad'
  })
  const sampleRows = settled.slice(0, HEALTH_SAMPLE_LIMIT)
  const ok = sampleRows.filter(record => recordStatus(record).group === 'ok').length
  const bad = sampleRows.length - ok
  const running = rows.filter(record => recordStatus(record).group === 'active').length
  return {
    total: rows.length,
    sample: sampleRows.length,
    ok,
    bad,
    rate: sampleRows.length ? Math.round((ok / sampleRows.length) * 100) : null,
    running,
    recentAt: rows[0]?.createdAt,
  }
}

function operationActivityItem(record: OperationRecord): HostActivityItem {
  const status = recordStatus(record)
  const state: HostActivityState = status.group === 'ok' ? 'ok' : status.group === 'bad' ? 'bad' : status.group === 'active' ? 'run' : 'other'
  return {
    id: record.id,
    state,
    statusLabel: status.label,
    purpose: recordTitle(record),
    command: record.commandPreview || undefined,
    operator: recordOperator(record),
    time: timeText(record.createdAt),
    exitCode: record.exitCode,
  }
}

function traceActivityItem(trace: AgentTraceRow): HostActivityItem {
  const state: HostActivityState = trace.status === 'completed' ? 'ok' : trace.status === 'failed' ? 'bad' : trace.status === 'running' ? 'run' : 'other'
  const statusLabel = trace.status === 'completed' ? '成功' : trace.status === 'failed' ? '失败' : trace.status === 'running' ? '运行中' : trace.status === 'taken-over' ? '被接管' : trace.status
  const formatted = timeText(trace.time)
  return {
    id: trace.runId,
    state,
    statusLabel,
    purpose: trace.purpose,
    command: trace.command || undefined,
    operator: 'ai',
    time: formatted === '—' ? trace.time : formatted,
    exitCode: trace.exitCode,
  }
}

export function recentActivity(records: readonly OperationRecord[], traces: readonly AgentTraceRow[], serviceId: string): HostActivity {
  const rows = sortedServiceRecords(records, serviceId)
  if (rows.length) {
    let ok = 0
    let bad = 0
    for (const record of rows) {
      const group = recordStatus(record).group
      if (group === 'ok') ok++
      else if (group === 'bad') bad++
    }
    return { source: 'operations', total: rows.length, ok, bad, items: rows.slice(0, RECENT_ACTIVITY_LIMIT).map(operationActivityItem) }
  }
  if (traces.length) {
    let ok = 0
    let bad = 0
    for (const trace of traces) {
      if (trace.status === 'completed') ok++
      else if (trace.status === 'failed') bad++
    }
    return { source: 'traces', total: traces.length, ok, bad, items: traces.slice(0, RECENT_ACTIVITY_LIMIT).map(traceActivityItem) }
  }
  return { source: 'none', total: 0, ok: 0, bad: 0, items: [] }
}

export function buildHostDetail(service: RosterService, input: HostDetailInput): HostDetail {
  const info = serviceInfo(service.id, [service])
  const groupPath = input.groupPath ?? []
  const group = groupPath.length ? groupPath.join(' / ') : '未分组'
  const typeLabel = info.kind === 'docker' ? 'Docker 容器' : info.kind === 'ssh' ? 'SSH 终端' : (info.typeLabel || '终端')
  return {
    identity: {
      id: service.id,
      name: info.name,
      type: info.type,
      kind: info.kind,
      typeLabel,
      endpoint: info.meta || '—',
      group,
      status: hostStatus(service.status),
      control: hostControl(service.control?.mode),
    },
    fields: buildFields(service, input, group),
    forwards: buildForwards(service),
    alert: buildAlert(service, input),
    health: executionHealth(input.records ?? [], service.id),
    activity: recentActivity(input.records ?? [], input.traces ?? [], service.id),
  }
}