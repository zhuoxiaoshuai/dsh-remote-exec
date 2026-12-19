import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HostPanel } from '../src/client/host-panel.ts'
import { buildHostDetail, executionHealth, recentActivity } from '../src/client/host-overview.ts'
import { timeText } from '../src/client/operation-view.ts'

const sshService = {
  id: 'svc_ssh_0123456789', name: '测试', type: 'ssh', host: '127.0.0.1', user: 'ssh', port: 2222,
  authKind: 'publickey', shellGeneration: 3, status: 'online', control: { mode: 'idle' },
  jump: { host: 'bastion.internal', user: 'ops', port: 22, authKind: 'password' },
  forwards: [
    { localPort: 13306, targetHost: '10.0.0.12', targetPort: 3306 },
    { localPort: 18080, targetHost: 'web.internal', targetPort: 8080, error: 'CONNECTION_REFUSED: local port in use' },
  ],
}

const dockerService = {
  id: 'svc_docker_abcdef', name: 'dshdb-mysql', type: 'docker', engine: true,
  containerName: 'dshdb-mysql', containerId: 'a1b2c3d4e5f6a7b8c9d0', shellGeneration: 2,
  status: 'online', control: { mode: 'agent' },
}

function makeRecord(overrides = {}) {
  return {
    id: 'op-' + Math.random().toString(36).slice(2),
    conversationId: 'workspace',
    actorKey: 'host:agent:run',
    entrypoint: 'agent',
    requestKey: 'req-' + Math.random().toString(36).slice(2),
    serviceId: 'svc_ssh_0123456789',
    generation: 1,
    targetRevision: 'rev-1',
    kind: 'exec',
    purpose: '查看磁盘占用',
    commandPreview: 'df -h',
    parameterDigest: 'digest',
    revision: 1,
    phase: 'settled',
    dispatch: 'acknowledged',
    outcome: 'succeeded',
    exitCode: 0,
    createdAt: '2026-12-18T06:20:31.000Z',
    settledAt: '2026-12-18T06:20:32.000Z',
    persistence: 'saved',
    ...overrides,
  }
}

test('buildHostDetail renders SSH asset fields, group path, jump host and forward errors', () => {
  const detail = buildHostDetail(sshService, {
    groupPath: ['生产', '核心服务'], connected: true, terminalInput: true, records: [], traces: [],
  })
  assert.equal(detail.identity.name, '测试')
  assert.equal(detail.identity.kind, 'ssh')
  assert.equal(detail.identity.typeLabel, 'SSH 终端')
  assert.equal(detail.identity.endpoint, 'ssh@127.0.0.1:2222')
  assert.equal(detail.identity.group, '生产 / 核心服务')
  assert.equal(detail.identity.status, 'online')
  assert.equal(detail.identity.control, 'idle')
  const fields = Object.fromEntries(detail.fields.map(field => [field.key, field]))
  assert.deepEqual(detail.fields.map(field => field.key), ['type', 'target', 'group', 'auth', 'jump', 'input', 'generation', 'connection', 'namespace'])
  assert.equal(fields.type.value, 'SSH 终端')
  assert.equal(fields.target.value, 'ssh@127.0.0.1:2222')
  assert.equal(fields.group.value, '生产 / 核心服务')
  assert.equal(fields.auth.value, '公钥认证')
  assert.equal(fields.jump.value, 'ops@bastion.internal:22 · 密码认证')
  assert.equal(fields.input.value, '可输入')
  assert.equal(fields.input.tone, 'ok')
  assert.equal(fields.generation.value, '第 3 代 PTY · 重连后递增')
  assert.equal(fields.connection.copyValue, sshService.id)
  assert.equal(fields.namespace.value, '未设置')
  assert.equal(fields.namespace.tone, 'muted')

  assert.equal(detail.forwards.length, 2)
  assert.equal(detail.forwards[0].local, '127.0.0.1:13306')
  assert.equal(detail.forwards[0].target, '10.0.0.12:3306')
  assert.equal(detail.forwards[0].error, undefined)
  assert.match(detail.forwards[1].error ?? '', /服务器拒绝连接/)
  assert.equal(detail.alert, undefined)
})

test('buildHostDetail renders Docker container fields without SSH forwarding', () => {
  const detail = buildHostDetail({ ...dockerService, namespace: 'blue' }, {
    connected: true, terminalInput: false, records: [], traces: [],
  })
  assert.equal(detail.identity.kind, 'docker')
  assert.equal(detail.identity.endpoint, '本机 · dshdb-mysql')
  assert.equal(detail.identity.group, '未分组')
  assert.equal(detail.identity.control, 'agent')
  assert.deepEqual(detail.forwards, [])
  const fields = Object.fromEntries(detail.fields.map(field => [field.key, field]))
  assert.equal(fields.type.value, 'Docker 容器')
  assert.equal(fields.location.value, '本机 Docker 引擎')
  assert.equal(fields.container.value, 'dshdb-mysql')
  assert.equal(fields['container-id'].value, 'a1b2c3d4e5f6…')
  assert.equal(fields['container-id'].copyValue, dockerService.containerId)
  assert.equal(fields.input.value, '只读')
  assert.equal(fields.input.tone, 'warn')
  assert.equal(fields.generation.value, '第 2 代 PTY · 重连后递增')
  assert.equal(fields.namespace.value, 'blue')
  assert.equal(detail.alert?.key, 'readonly')
})

test('executionHealth counts only settled success/failure within the latest 20 samples', () => {
  const records = [
    makeRecord({ createdAt: '2026-12-18T06:25:00.000Z', outcome: 'succeeded', phase: 'settled' }),
    makeRecord({ createdAt: '2026-12-18T06:24:00.000Z', outcome: 'failed', phase: 'settled', exitCode: 1 }),
    makeRecord({ createdAt: '2026-12-18T06:23:00.000Z', outcome: 'cancelled', phase: 'settled' }),
    makeRecord({ createdAt: '2026-12-18T06:22:00.000Z', outcome: 'unknown', phase: 'settled' }),
    makeRecord({ createdAt: '2026-12-18T06:21:00.000Z', phase: 'running', outcome: undefined, settledAt: undefined }),
    makeRecord({ createdAt: '2026-12-18T06:30:00.000Z', serviceId: 'other-service' }),
  ]
  const health = executionHealth(records, sshService.id)
  assert.equal(health.total, 5)
  assert.equal(health.sample, 2)
  assert.equal(health.ok, 1)
  assert.equal(health.bad, 1)
  assert.equal(health.rate, 50)
  assert.equal(health.running, 1)
  assert.equal(health.recentAt, '2026-12-18T06:25:00.000Z')

  const many = Array.from({ length: 25 }, (_, index) => makeRecord({
    createdAt: new Date(Date.parse('2026-12-18T06:00:00.000Z') + index * 1000).toISOString(),
    outcome: index < 10 ? 'failed' : 'succeeded',
    exitCode: index < 10 ? 1 : 0,
  }))
  const capped = executionHealth(many, sshService.id)
  assert.equal(capped.total, 25)
  assert.equal(capped.sample, 20)
  assert.equal(capped.ok, 15)
  assert.equal(capped.bad, 5)
  assert.equal(capped.rate, 75)

  const empty = executionHealth([], sshService.id)
  assert.deepEqual({ total: empty.total, sample: empty.sample, rate: empty.rate, recentAt: empty.recentAt }, { total: 0, sample: 0, rate: null, recentAt: undefined })
})

test('recentActivity lists newest four operations and falls back to agent traces', () => {
  const records = [
    makeRecord({ id: 'op-1', createdAt: '2026-12-18T06:25:00.000Z', actorKey: 'host:agent:run', purpose: '检查主从状态', commandPreview: 'mysql -e status' }),
    makeRecord({ id: 'op-2', createdAt: '2026-12-18T06:24:00.000Z', actorKey: 'user', purpose: '重启网关', commandPreview: 'systemctl restart gateway', outcome: 'failed', exitCode: 1 }),
    makeRecord({ id: 'op-3', createdAt: '2026-12-18T06:23:00.000Z', purpose: '查看日志' }),
    makeRecord({ id: 'op-4', createdAt: '2026-12-18T06:22:00.000Z', purpose: '查看磁盘' }),
    makeRecord({ id: 'op-5', createdAt: '2026-12-18T06:21:00.000Z', purpose: '较早记录' }),
    makeRecord({ id: 'op-x', serviceId: 'other-service', createdAt: '2026-12-18T06:26:00.000Z', purpose: '其他主机' }),
  ]
  const activity = recentActivity(records, [], sshService.id)
  assert.equal(activity.source, 'operations')
  assert.equal(activity.total, 5)
  assert.equal(activity.ok, 4)
  assert.equal(activity.bad, 1)
  assert.deepEqual(activity.items.map(item => item.id), ['op-1', 'op-2', 'op-3', 'op-4'])
  assert.equal(activity.items[0].purpose, '检查主从状态')
  assert.equal(activity.items[0].command, 'mysql -e status')
  assert.equal(activity.items[0].operator, 'ai')
  assert.equal(activity.items[0].time, timeText('2026-12-18T06:25:00.000Z'))
  assert.equal(activity.items[1].operator, 'human')
  assert.equal(activity.items[1].state, 'bad')
  assert.equal(activity.items[1].statusLabel, '失败')
  assert.equal(activity.items[1].exitCode, 1)

  const traces = [
    { runId: 'run-1', purpose: '查看容器状态', command: 'docker ps', status: 'completed', time: '2026-12-18T06:20:00.000Z', exitCode: 0 },
    { runId: 'run-2', purpose: '进入容器', command: 'docker exec -it db sh', status: 'failed', time: '2026-12-18T06:18:00.000Z', exitCode: 1 },
    { runId: 'run-3', purpose: '等待输出', command: 'tail -f app.log', status: 'running', time: '2026-12-18T06:17:00.000Z' },
  ]
  const fallback = recentActivity([], traces, sshService.id)
  assert.equal(fallback.source, 'traces')
  assert.equal(fallback.total, 3)
  assert.equal(fallback.ok, 1)
  assert.equal(fallback.bad, 1)
  assert.deepEqual(fallback.items.map(item => item.state), ['ok', 'bad', 'run'])
  assert.equal(fallback.items[0].operator, 'ai')
  assert.equal(fallback.items[0].time, timeText('2026-12-18T06:20:00.000Z'))

  assert.deepEqual(recentActivity([], [], sshService.id), { source: 'none', total: 0, ok: 0, bad: 0, items: [] })
})

test('host detail alert precedence covers disconnected, trust, error, notice, recovery, risk and readonly', () => {
  const base = { connected: true, terminalInput: true, records: [], traces: [] }
  const all = {
    ...sshService, status: 'error', error: 'CONNECTION_TIMEOUT: timed out', recovery: 'container',
    trustChallenge: { challengeId: 'c1', serviceId: sshService.id, attempt: 1, generation: 1, fingerprint: 'SHA256:abc', hop: 'target', expiresAt: 1 },
    commandRisk: { command: 'rm -rf /tmp/x', state: 'pending' },
  }
  assert.equal(buildHostDetail(all, { ...base, connected: false }).alert?.key, 'disconnected')
  assert.equal(buildHostDetail(all, base).alert?.key, 'trust')
  assert.match(buildHostDetail(all, base).alert?.detail ?? '', /SHA256:abc/)
  const errorDetail = buildHostDetail({ ...all, trustChallenge: undefined }, base).alert
  assert.equal(errorDetail?.key, 'error')
  assert.equal(errorDetail?.title, '连接超时，请检查网络和服务器状态')
  assert.equal(errorDetail?.detail, 'CONNECTION_TIMEOUT: timed out')
  assert.equal(errorDetail?.hint, '容器不存在或未运行，请检查容器状态后重连。')
  assert.equal(buildHostDetail(all, { ...base, message: '已建立新 Shell' }).alert?.key, 'trust')
  const notice = buildHostDetail({ ...sshService, trustChallenge: undefined, error: undefined, commandRisk: all.commandRisk }, { ...base, message: '已建立新 Shell' }).alert
  assert.equal(notice?.key, 'notice')
  assert.equal(notice?.title, '已建立新 Shell')
  const recovery = buildHostDetail({ ...sshService, recovery: 'password' }, base).alert
  assert.equal(recovery?.key, 'recovery')
  assert.equal(recovery?.title, '需要重新输入登录密码')
  const risk = buildHostDetail({ ...sshService, commandRisk: all.commandRisk }, base).alert
  assert.equal(risk?.key, 'risk')
  assert.match(risk?.title ?? '', /等待审批/)
  assert.equal(risk?.detail, 'rm -rf /tmp/x')
  assert.equal(buildHostDetail(sshService, { ...base, terminalInput: false }).alert?.key, 'readonly')
  assert.equal(buildHostDetail(sshService, base).alert, undefined)
})

test('HostPanel renders single-host detail dashboard and actions in normal flow', () => {
  const records = [
    makeRecord({ id: 'op-1', createdAt: '2026-12-18T06:25:00.000Z', actorKey: 'host:agent:run', purpose: '检查主从状态', commandPreview: 'mysql -e status' }),
    makeRecord({ id: 'op-2', createdAt: '2026-12-18T06:24:00.000Z', actorKey: 'user', purpose: '重启网关', commandPreview: 'systemctl restart gateway', outcome: 'failed', exitCode: 1 }),
  ]
  const html = renderToStaticMarkup(React.createElement(HostPanel, {
    service: sshService, groupPath: ['生产', '核心服务'], connected: true, terminalInput: true, records, traces: [],
    onOpenFiles() {}, onOpenRecords() {}, onCreate() {}, close() {},
  }))
  const root = html.match(/<section[^>]*class="[^"]*re-hd-root[^"]*"/)?.[0] ?? ''
  const rootCss = html.match(/\.re-hd-root\{[^}]*\}/)?.[0] ?? ''
  assert.match(html, /data-host-panel="true"/)
  assert.match(html, /data-host-detail="svc_ssh_0123456789"/)
  assert.match(html, /data-workspace-view="hosts"/)
  assert.match(root, /re-hd-root/)
  assert.match(rootCss, /height:100%/)
  assert.doesNotMatch(rootCss, /position:absolute|inset:0|z-index/)
  assert.match(html, /data-host-group=""/)
  assert.match(html, /生产 \/ 核心服务/)
  for (const kpi of ['connection', 'control', 'health', 'files']) assert.match(html, new RegExp(`data-host-kpi="${kpi}"`))
  assert.match(html, /50%/)
  assert.match(html, /近 2 次/)
  assert.match(html, /1 成功 · 1 失败/)
  for (const key of ['type', 'target', 'group', 'auth', 'jump', 'input', 'generation', 'connection', 'namespace']) assert.match(html, new RegExp(`data-host-asset="${key}"`))
  assert.match(html, /公钥认证/)
  assert.match(html, /ops@bastion\.internal:22 · 密码认证/)
  assert.match(html, /第 3 代 PTY/)
  assert.match(html, /data-host-forward="0"/)
  assert.match(html, /data-host-forward="1"/)
  assert.match(html, /127\.0\.0\.1:13306/)
  assert.match(html, /服务器拒绝连接，请检查地址和端口/)
  assert.match(html, /data-host-activity="ok"/)
  assert.match(html, /data-host-activity="bad"/)
  assert.match(html, /检查主从状态/)
  assert.match(html, /重启网关/)
  assert.match(html, /data-host-open-records=""/)
  assert.match(html, /data-host-copy=""/)
  assert.match(html, /data-host-back=""/)
  assert.match(html, /data-host-open-files=""/)
  assert.doesNotMatch(html, /data-host-open-files=""[^>]*disabled=""/, '在线主机可浏览文件')
  assert.doesNotMatch(html, /data-host-reconnect=""/, '在线主机不显示重连')
  assert.doesNotMatch(html, /搜索主机|data-host-row=|按主机状态筛选/)
  assert.doesNotMatch(html, /data-host-alert=/)
})

test('HostPanel error Docker state keeps asset archive, disables files and shows alert/reconnect without forwarding card', () => {
  const brokenDocker = {
    ...dockerService, status: 'error', control: { mode: 'idle' }, error: 'CONTAINER_NOT_RUNNING: not running', shellGeneration: 2,
  }
  const html = renderToStaticMarkup(React.createElement(HostPanel, {
    service: brokenDocker, groupPath: ['数据库'], connected: true, terminalInput: true, records: [], traces: [],
    onOpenFiles() {}, onReconnect() {}, close() {},
  }))
  assert.match(html, /data-host-alert="error"/)
  assert.match(html, /容器不存在或未运行，请重新选择/)
  assert.match(html, /CONTAINER_NOT_RUNNING: not running/)
  assert.match(html, /data-host-reconnect=""/)
  assert.match(html, /data-host-asset="container"/)
  assert.match(html, /data-host-asset="container-id"/)
  assert.match(html, /data-host-open-files=""[^>]*disabled=""|disabled=""[^>]*data-host-open-files=""/)
  assert.match(html, /暂无执行记录/)
  assert.doesNotMatch(html, /端口转发/)
  assert.doesNotMatch(html, /当前占用[^]*?AI 执行中/)
})

test('HostPanel shows empty state when no host is active', () => {
  const empty = renderToStaticMarkup(React.createElement(HostPanel, { connected: true, terminalInput: true, onCreate() {}, close() {} }))
  assert.match(empty, /data-host-empty="none"/)
  assert.match(empty, /还没有主机连接/)
  assert.match(empty, /data-host-create=""/)
})