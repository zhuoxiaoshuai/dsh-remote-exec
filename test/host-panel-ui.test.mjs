import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const req = createRequire(path.join(ROOT, 'package.json'))
const { chromium } = req('playwright')
const { themeCss } = await import(`file:///${ROOT.replace(/\\/g, '/')}/src/client/theme.ts`)
const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const MODULES = {}
for (const file of [
  'src/client/host-panel.ts', 'src/client/host-overview.ts', 'src/client/operation-view.ts',
  'src/client/workspace-ui.ts', 'src/client/search-highlight.ts', 'src/client/ui.ts', 'src/client/theme.ts',
]) MODULES[`/${file}`] = stripTypeScriptTypes(read(file), { mode: 'transform' })
const VENDOR = {
  '/vendor/react.js': read('node_modules/react/umd/react.development.js'),
  '/vendor/react-dom.js': read('node_modules/react-dom/umd/react-dom.development.js'),
  '/vendor/react-esm.js': "const R=window.React;export default R;export const {createElement,useState,useEffect,useRef,useId,useCallback,useMemo,createContext,useContext,Fragment,Children,cloneElement,forwardRef,memo,useLayoutEffect}=R",
  '/vendor/react-dom-client.js': 'const R=window.ReactDOM;export const createRoot=R.createRoot;export const hydrateRoot=R.hydrateRoot',
}
const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:var(--re-bg)}body{font-family:"Segoe UI",system-ui,sans-serif}
.remote-shell-root{position:fixed;inset:0}
${themeCss}
</style></head><body><div class="remote-shell-root" id="root"></div>
<script src="/vendor/react.js"></script><script src="/vendor/react-dom.js"></script>
<script type="importmap">{"imports":{"react":"/vendor/react-esm.js","react-dom/client":"/vendor/react-dom-client.js"}}</script>
<script type="module" src="/main.js"></script></body></html>`
const MAIN = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { HostPanel } from '/src/client/host-panel.ts'
const services = [
  { id: 'svc_ssh_0123456789', name: '测试', type: 'ssh', host: '127.0.0.1', user: 'ssh', port: 2222, authKind: 'publickey', shellGeneration: 3, status: 'online', control: { mode: 'idle' }, jump: { host: 'bastion.internal', user: 'ops', port: 22, authKind: 'password' }, forwards: [{ localPort: 13306, targetHost: '10.0.0.12', targetPort: 3306 }, { localPort: 18080, targetHost: 'web.internal', targetPort: 8080, error: 'CONNECTION_REFUSED: local port in use' }] },
  { id: 'svc_docker_abcdef', name: 'dshdb-mysql', type: 'docker', engine: true, containerName: 'dshdb-mysql', containerId: 'a1b2c3d4e5f6a7b8c9d0', shellGeneration: 2, status: 'error', error: 'CONNECTION_TIMEOUT: timed out', control: { mode: 'idle' } },
  { id: 'svc_gateway_xyz', name: 'gateway', type: 'ssh', host: '10.0.0.5', user: 'ops', port: 22, shellGeneration: 4, status: 'online', control: { mode: 'human' } },
]
const groups = {
  'svc_ssh_0123456789': ['生产', '核心服务'],
  'svc_docker_abcdef': ['数据库'],
  'svc_gateway_xyz': [],
}
const records = [
  { id: 'op-1', conversationId: 'workspace', actorKey: 'host:agent:run', entrypoint: 'agent', requestKey: 'r1', serviceId: 'svc_ssh_0123456789', generation: 1, targetRevision: 'rev', kind: 'exec', purpose: '检查 MySQL 主从同步状态', commandPreview: 'mysql -h 10.0.0.12 -e "SHOW SLAVE STATUS\\\\G"', parameterDigest: 'd', revision: 1, phase: 'settled', dispatch: 'acknowledged', outcome: 'succeeded', exitCode: 0, createdAt: '2026-12-18T06:22:08.000Z', settledAt: '2026-12-18T06:22:09.000Z', persistence: 'saved' },
  { id: 'op-2', conversationId: 'workspace', actorKey: 'host:agent:run', entrypoint: 'agent', requestKey: 'r2', serviceId: 'svc_ssh_0123456789', generation: 1, targetRevision: 'rev', kind: 'exec', purpose: '查看 Nginx 错误日志', commandPreview: 'tail -n 100 /var/log/nginx/error.log', parameterDigest: 'd', revision: 1, phase: 'settled', dispatch: 'acknowledged', outcome: 'succeeded', exitCode: 0, createdAt: '2026-12-18T06:05:42.000Z', settledAt: '2026-12-18T06:05:43.000Z', persistence: 'saved' },
  { id: 'op-3', conversationId: 'workspace', actorKey: 'user', entrypoint: 'user', requestKey: 'r3', serviceId: 'svc_ssh_0123456789', generation: 1, targetRevision: 'rev', kind: 'exec', purpose: '重启网关服务', commandPreview: 'systemctl restart gateway', parameterDigest: 'd', revision: 1, phase: 'settled', dispatch: 'acknowledged', outcome: 'failed', exitCode: 1, createdAt: '2026-12-18T05:58:10.000Z', settledAt: '2026-12-18T05:58:11.000Z', persistence: 'saved' },
  { id: 'op-4', conversationId: 'workspace', actorKey: 'host:agent:run', entrypoint: 'agent', requestKey: 'r4', serviceId: 'svc_ssh_0123456789', generation: 1, targetRevision: 'rev', kind: 'exec', purpose: '查看磁盘占用', commandPreview: 'df -h', parameterDigest: 'd', revision: 1, phase: 'settled', dispatch: 'acknowledged', outcome: 'cancelled', exitCode: null, createdAt: '2026-12-18T05:20:31.000Z', settledAt: '2026-12-18T05:20:32.000Z', persistence: 'saved' },
  { id: 'op-5', conversationId: 'workspace', actorKey: 'host:agent:run', entrypoint: 'agent', requestKey: 'r5', serviceId: 'svc_ssh_0123456789', generation: 1, targetRevision: 'rev', kind: 'exec', purpose: '更早的记录', commandPreview: 'uptime', parameterDigest: 'd', revision: 1, phase: 'settled', dispatch: 'acknowledged', outcome: 'succeeded', exitCode: 0, createdAt: '2026-12-18T05:00:00.000Z', settledAt: '2026-12-18T05:00:01.000Z', persistence: 'saved' },
  { id: 'op-docker', conversationId: 'workspace', actorKey: 'host:agent:run', entrypoint: 'agent', requestKey: 'r6', serviceId: 'svc_docker_abcdef', generation: 1, targetRevision: 'rev', kind: 'exec', purpose: '查看容器日志', commandPreview: 'docker logs dshdb-mysql', parameterDigest: 'd', revision: 1, phase: 'settled', dispatch: 'acknowledged', outcome: 'failed', exitCode: 1, createdAt: '2026-12-17T11:40:00.000Z', settledAt: '2026-12-17T11:40:01.000Z', persistence: 'saved' },
]
globalThis.__calls = []
globalThis.__copied = []
let setHost, setConnected, setTerminalInput, setPendingReconnect, setError
function App() {
  const [hostId, updateHost] = React.useState('svc_ssh_0123456789')
  const [connected, updateConnected] = React.useState(true)
  const [terminalInput, updateTerminalInput] = React.useState(true)
  const [pendingReconnect, updatePendingReconnect] = React.useState(false)
  const [error, updateError] = React.useState('')
  setHost = updateHost; setConnected = updateConnected; setTerminalInput = updateTerminalInput
  setPendingReconnect = updatePendingReconnect; setError = updateError
  const service = services.find(row => row.id === hostId)
  return React.createElement('div', { style: { height: '100%', padding: 12, boxSizing: 'border-box' } },
    React.createElement(HostPanel, {
      service, groupPath: hostId ? groups[hostId] : [], connected, terminalInput, error: error || undefined, records,
      pendingReconnect,
      onReconnect: () => globalThis.__calls.push(['reconnect', service && service.id]),
      onOpenFiles: id => globalThis.__calls.push(['files', id]),
      onOpenRecords: () => globalThis.__calls.push(['records']),
      onCreate: () => globalThis.__calls.push(['create']),
      close: () => globalThis.__calls.push(['close']),
    }))
}
globalThis.__setHost = id => setHost(id)
globalThis.__setConnected = value => setConnected(value)
globalThis.__setTerminalInput = value => setTerminalInput(value)
globalThis.__setPendingReconnect = value => setPendingReconnect(value)
globalThis.__setError = value => setError(value)
createRoot(document.getElementById('root')).render(React.createElement(App))
`
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end(HTML); return }
  if (url.pathname === '/main.js') { response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); response.end(MAIN); return }
  const body = VENDOR[url.pathname] || MODULES[url.pathname]
  if (!body) { response.writeHead(404); response.end('not found'); return }
  response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); response.end(body)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
} catch {
  browser = await chromium.launch({ headless: true })
}
const page = await browser.newPage({ viewport: { width: 1180, height: 760 } })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
await page.addInitScript(() => {
  window.__copied = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: text => { window.__copied.push(text); return Promise.resolve() } },
  })
})
after(async () => { await browser?.close(); server.close() })

const open = async () => {
  await page.goto(base)
  await page.waitForSelector('[data-host-panel]')
  await page.evaluate(() => { globalThis.__calls.length = 0; globalThis.__copied.length = 0 })
}

test('renders one active host with health summary, asset archive, forwards and activity but no list or search', async () => {
  await open()
  const state = await page.evaluate(() => {
    const root = document.querySelector('[data-host-panel]')
    const kpi = key => document.querySelector(`[data-host-kpi="${key}"]`)?.textContent ?? ''
    const asset = key => document.querySelector(`[data-host-asset="${key}"]`)?.textContent ?? ''
    const activity = [...document.querySelectorAll('[data-host-activity]')].map(el => el.getAttribute('data-host-activity'))
    return {
      detail: root.getAttribute('data-host-detail'),
      overflow: root.scrollWidth - root.clientWidth,
      position: getComputedStyle(root).position,
      inputCount: document.querySelectorAll('input, select').length,
      rows: document.querySelectorAll('[data-host-row]').length,
      group: document.querySelector('[data-host-group]')?.textContent,
      name: document.querySelector('h1')?.textContent,
      connectionKpi: kpi('connection'), controlKpi: kpi('control'), healthKpi: kpi('health'), filesKpi: kpi('files'),
      assets: { target: asset('target'), auth: asset('auth'), jump: asset('jump'), generation: asset('generation'), namespace: asset('namespace') },
      forwards: document.querySelectorAll('[data-host-forward]').length,
      forwardText: document.querySelector('.re-hd-fwd-error')?.textContent,
      activity,
      activityText: [...document.querySelectorAll('.re-hd-act-row')].map(el => el.textContent),
      alert: document.querySelector('[data-host-alert]')?.getAttribute('data-host-alert'),
    }
  })
  assert.equal(state.detail, 'svc_ssh_0123456789')
  assert.equal(state.overflow, 0)
  assert.notEqual(state.position, 'absolute')
  assert.equal(state.inputCount, 0, '主机页不再包含搜索/筛选控件')
  assert.equal(state.rows, 0, '主机页不再渲染列表行')
  assert.equal(state.name, '测试')
  assert.equal(state.group, '生产 / 核心服务')
  assert.match(state.connectionKpi, /在线/)
  assert.match(state.controlKpi, /空闲/)
  assert.match(state.healthKpi, /75%/)
  assert.match(state.healthKpi, /近 4 次/)
  assert.match(state.healthKpi, /3 成功 · 1 失败/)
  assert.match(state.filesKpi, /可用/)
  assert.match(state.assets.target, /ssh@127\.0\.0\.1:2222/)
  assert.match(state.assets.auth, /公钥认证/)
  assert.match(state.assets.jump, /ops@bastion\.internal:22 · 密码认证/)
  assert.match(state.assets.generation, /第 3 代 PTY/)
  assert.match(state.assets.namespace, /未设置/)
  assert.equal(state.forwards, 2)
  assert.match(state.forwardText ?? '', /服务器拒绝连接，请检查地址和端口/)
  assert.deepEqual(state.activity.slice(0, 4), ['ok', 'ok', 'bad', 'other'])
  assert.equal(state.activity.length, 4, '最近活动最多显示 4 条')
  assert.match(state.activityText[0], /检查 MySQL 主从同步状态/)
  assert.match(state.activityText[0], /AI/)
  assert.match(state.activityText[2], /人工/)
  assert.equal(state.alert, undefined)
  assert.equal(await page.locator('[data-host-open-files]').isDisabled(), false)
  assert.equal(await page.locator('[data-host-reconnect]').count(), 0)
  assert.equal(await page.locator('[data-host-open-records]').count(), 1)
  assert.doesNotMatch(await page.locator('[data-host-panel]').innerText(), /搜索主机|按主机状态筛选|按连接类型筛选/)
  assert.deepEqual(pageErrors, [])
})

test('switching active host updates detail; error host disables files and reconnects through existing action', async () => {
  await open()
  await page.evaluate(() => globalThis.__setHost('svc_docker_abcdef'))
  await page.waitForFunction(() => document.querySelector('[data-host-panel]')?.getAttribute('data-host-detail') === 'svc_docker_abcdef')
  const info = await page.evaluate(() => ({
    name: document.querySelector('h1')?.textContent,
    group: document.querySelector('[data-host-group]')?.textContent,
    alert: document.querySelector('[data-host-alert]')?.getAttribute('data-host-alert'),
    alertText: document.querySelector('[data-host-alert]')?.textContent,
    assetContainer: document.querySelector('[data-host-asset="container"]')?.textContent,
    containerId: document.querySelector('[data-host-asset="container-id"]')?.textContent,
    forwarding: document.querySelectorAll('[data-host-forward]').length,
    hasForwardingTitle: [...document.querySelectorAll('.re-hd-card-title')].some(el => el.textContent === '端口转发'),
    fileDisabled: document.querySelector('[data-host-open-files]')?.disabled,
    reconnectVisible: !!document.querySelector('[data-host-reconnect]'),
    activity: [...document.querySelectorAll('[data-host-activity]')].map(el => el.getAttribute('data-host-activity')),
    activityText: document.querySelector('[data-host-activity]')?.textContent,
  }))
  assert.equal(info.name, 'dshdb-mysql')
  assert.equal(info.group, '数据库')
  assert.equal(info.alert, 'error')
  assert.match(info.alertText ?? '', /连接超时，请检查网络和服务器状态/)
  assert.match(info.alertText ?? '', /CONNECTION_TIMEOUT: timed out/)
  assert.match(info.alertText ?? '', /容器可能未运行，或本机 Docker 引擎不可达/)
  assert.match(await page.locator('.re-hd-card-sub').first().innerText(), /离线时仍可查看完整配置/)
  assert.match(info.assetContainer ?? '', /dshdb-mysql/)
  assert.match(info.containerId ?? '', /a1b2c3d4e5f6…/)
  assert.equal(info.forwarding, 0)
  assert.equal(info.hasForwardingTitle, false)
  assert.equal(info.fileDisabled, true)
  assert.equal(info.reconnectVisible, true)
  assert.equal(info.activity[0], 'bad')
  assert.match(info.activityText ?? '', /查看容器日志/)

  await page.click('[data-host-reconnect]')
  assert.deepEqual(await page.evaluate(() => globalThis.__calls), [['reconnect', 'svc_docker_abcdef']])

  await page.evaluate(() => globalThis.__setPendingReconnect(true))
  await page.waitForFunction(() => document.querySelector('[data-host-reconnect]')?.textContent?.includes('重连中'))
  assert.equal(await page.locator('[data-host-reconnect]').isDisabled(), true)
  await page.evaluate(() => globalThis.__setPendingReconnect(false))

  await page.evaluate(() => globalThis.__setHost('svc_gateway_xyz'))
  await page.waitForFunction(() => document.querySelector('[data-host-panel]')?.getAttribute('data-host-detail') === 'svc_gateway_xyz')
  assert.match(await page.locator('[data-host-kpi="control"]').innerText(), /人工接管/)
  assert.match(await page.locator('[data-host-group]').innerText(), /未分组/)
  assert.deepEqual(pageErrors, [])
})

test('copy, files, records, back and empty-state create invoke expected actions', async () => {
  await open()
  await page.click('[data-host-copy]')
  await page.waitForFunction(() => document.querySelector('[data-host-copy]')?.textContent?.includes('已复制'))
  const copied = await page.evaluate(() => globalThis.__copied)
  assert.equal(copied.length, 1)
  assert.match(copied[0], /测试（SSH 终端）/)
  assert.match(copied[0], /目标地址：ssh@127\.0\.0\.1:2222/)
  assert.match(copied[0], /连接 ID：svc_ssh_0123456789/)
  assert.match(copied[0], /跳板机：ops@bastion\.internal:22 · 密码认证/)

  await page.click('[data-host-copy-field="connection"]')
  await page.waitForFunction(() => window.__copied.length === 2)
  assert.equal(await page.evaluate(() => window.__copied[1]), 'svc_ssh_0123456789')

  await page.click('[data-host-open-files]')
  await page.click('[data-host-open-records]')
  await page.click('[data-host-back]')
  assert.deepEqual(await page.evaluate(() => globalThis.__calls), [['files', 'svc_ssh_0123456789'], ['records'], ['close']])

  await page.evaluate(() => globalThis.__setHost(undefined))
  await page.waitForSelector('[data-host-empty="none"]')
  assert.match(await page.locator('[data-host-empty]').innerText(), /还没有主机连接/)
  await page.click('[data-host-create]')
  assert.deepEqual(await page.evaluate(() => globalThis.__calls.at(-1)), ['create'])
  assert.deepEqual(pageErrors, [])
})

test('disconnected and readonly alerts are shown, and narrow/dark layouts stay readable without overflow', async () => {
  await open()
  await page.evaluate(() => globalThis.__setConnected(false))
  await page.waitForSelector('[data-host-alert="disconnected"]')
  assert.equal(await page.locator('[data-host-open-files]').isDisabled(), true)
  assert.match(await page.locator('[data-host-kpi="files"]').innerText(), /不可用/)
  await page.evaluate(() => globalThis.__setConnected(true))
  await page.waitForFunction(() => !document.querySelector('[data-host-alert]'))

  await page.evaluate(() => globalThis.__setTerminalInput(false))
  await page.waitForSelector('[data-host-alert="readonly"]')
  assert.match(await page.locator('[data-host-asset="input"]').innerText(), /只读/)
  await page.evaluate(() => globalThis.__setTerminalInput(true))
  await page.waitForFunction(() => !document.querySelector('[data-host-alert]'))

  await page.evaluate(() => globalThis.__setError('AUTH_FAILED: invalid password'))
  await page.waitForSelector('[data-host-alert="error"]')
  assert.match(await page.locator('[data-host-alert]').innerText(), /认证失败，请检查用户名和密码/)
  await page.evaluate(() => globalThis.__setError(''))
  await page.waitForFunction(() => !document.querySelector('[data-host-alert]'))
  await page.evaluate(() => globalThis.__setHost('svc_docker_abcdef'))
  await page.waitForFunction(() => document.querySelector('[data-host-panel]')?.getAttribute('data-host-detail') === 'svc_docker_abcdef')

  const metrics = async () => page.evaluate(() => {
    const root = document.querySelector('[data-host-panel]')
    const cols = el => getComputedStyle(el).gridTemplateColumns.split(' ').length
    return {
      overflow: root.scrollWidth - root.clientWidth,
      kpiCols: cols(document.querySelector('.re-hd-kpis')),
      assetCols: cols(document.querySelector('.re-hd-assets')),
      actorDisplay: getComputedStyle(document.querySelector('.re-hd-act-actor')).display,
      timeDisplay: getComputedStyle(document.querySelector('.re-hd-act-time')).display,
      cmdDisplay: getComputedStyle(document.querySelector('.re-hd-act-cmd')).display,
    }
  })

  await page.setViewportSize({ width: 700, height: 760 })
  await page.waitForTimeout(80)
  const medium = await metrics()
  assert.equal(medium.overflow, 0, '700px 不应横向溢出')
  assert.equal(medium.kpiCols, 2)
  assert.equal(medium.assetCols, 2)
  assert.equal(medium.actorDisplay, 'none')

  await page.setViewportSize({ width: 390, height: 760 })
  await page.waitForTimeout(80)
  const narrow = await metrics()
  assert.equal(narrow.overflow, 0, '390px 不应横向溢出')
  assert.equal(narrow.kpiCols, 1)
  assert.equal(narrow.assetCols, 1)
  assert.equal(narrow.timeDisplay, 'none')
  assert.equal(narrow.cmdDisplay, 'none')

  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  await page.waitForTimeout(60)
  const darkBg = await page.evaluate(() => getComputedStyle(document.querySelector('[data-host-panel]')).getPropertyValue('--re-bg').trim())
  assert.equal(darkBg, '#11151d')
  await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'))
  await page.setViewportSize({ width: 1180, height: 760 })
  assert.deepEqual(pageErrors, [])
})