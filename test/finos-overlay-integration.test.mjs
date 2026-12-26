import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 真实 OverlayHost 集成回归：用挂起的登录校验、异步资源查询与晚到的 hello（finosScope），
 * 验证编辑回填、分组新建预填和最近连接历史在合并后的弹窗链路里仍然生效。
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const req = createRequire(path.join(ROOT, 'package.json'))
const { chromium } = req('playwright')
const { themeCss } = await import(`file:///${ROOT.replace(/\\/g, '/')}/src/client/theme.ts`)
const { dialogCss } = await import(`file:///${ROOT.replace(/\\/g, '/')}/src/client/dialog-kit.ts`)

const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const typescript = req('typescript')
const ts = p => p.endsWith('.tsx')
  ? typescript.transpileModule(read(p), { compilerOptions: { jsx: typescript.JsxEmit.React, target: typescript.ScriptTarget.ES2022, module: typescript.ModuleKind.ESNext } }).outputText
  : stripTypeScriptTypes(read(p))
const PRIVATE_UI = existsSync(path.join(ROOT, 'private', 'client', 'finos-picker.ts'))
const walk = (dir, prefix) => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const relative = `${prefix}/${entry.name}`
  if (entry.isDirectory()) return walk(path.join(dir, entry.name), relative)
  return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [relative] : []
})
const FILES = {}
for (const root of ['src', 'private']) {
  if (!existsSync(path.join(ROOT, root))) continue
  for (const file of walk(path.join(ROOT, root), root)) {
    try { FILES[`/${file}`] = ts(file) } catch { /* 公开包可能不含 private/ */ }
  }
}
const VENDOR = {
  '/vendor/react.js': read('node_modules/react/umd/react.development.js'),
  '/vendor/react-dom.js': read('node_modules/react-dom/umd/react-dom.development.js'),
  '/vendor/react-esm.js': "const R=window.React;export default R;export const {createElement,useState,useEffect,useRef,useId,useCallback,useMemo,createContext,useContext,Fragment,Children,cloneElement,forwardRef,memo,useLayoutEffect,useSyncExternalStore,useReducer,useImperativeHandle,useDebugValue,useInsertionEffect,Component,PureComponent,Suspense,lazy,isValidElement,StrictMode}=R",
  '/vendor/react-dom-esm.js': "const R=window.ReactDOM; export const createPortal=R.createPortal; export default R",
  '/vendor/react-dom-client.js': 'const R=window.ReactDOM;export const createRoot=R.createRoot;export const hydrateRoot=R.hydrateRoot',
  '/vendor/xterm.js': read('node_modules/@xterm/xterm/lib/xterm.js'),
  '/vendor/addon-fit.js': read('node_modules/@xterm/addon-fit/lib/addon-fit.js'),
  '/vendor/addon-search.js': read('node_modules/@xterm/addon-search/lib/addon-search.js'),
  '/xterm-esm.js': "const X=window.Terminal;export const Terminal=X.Terminal||X",
  '/addon-fit-esm.js': "const X=window.FitAddon;export const FitAddon=X.FitAddon||X",
  '/addon-search-esm.js': 'const X=window.SearchAddon;export const SearchAddon=X.SearchAddon||X',
  '/vendor/lucide-react.js': `import React from 'react'
const icon = () => (props = {}) => React.createElement('svg', { width: props.size ?? 14, height: props.size ?? 14, className: props.className, 'aria-hidden': props['aria-hidden'] ?? true })
export const ArrowRight = icon(), ArrowUp = icon(), BookOpen = icon(), ChevronDown = icon(), ChevronLeft = icon(), ChevronRight = icon(), FileText = icon(), History = icon(), Plus = icon(), Server = icon(), Sparkles = icon(), Square = icon(), Terminal = icon(), Trash2 = icon(), X = icon()`,
}
const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#fff}body{font-family:"Segoe UI",system-ui,sans-serif}
.remote-shell-root{position:fixed;inset:0}
${themeCss}
${dialogCss}
</style></head><body><div class="remote-shell-root" id="root"></div>
<script src="/vendor/react.js"></script><script src="/vendor/react-dom.js"></script>
<script type="importmap">{"imports":{"react":"/vendor/react-esm.js","react-dom":"/vendor/react-dom-esm.js","react-dom/client":"/vendor/react-dom-client.js"}}</script>
<script type="module" src="/main.js"></script></body></html>`

const MAIN = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { OverlayHost } from '/private/client/overlay-panel.ts'
import { ConnectionFrame } from '/src/client/connection-frame.ts'
const navigation = [
  { id: 'dc1', name: '华东 1', clusters: [{ id: 'c1', name: 'prod', projects: [{ id: 'p1', name: 'default', namespaces: ['demo'] }] }] },
  { id: 'dc2', name: '华东 2', clusters: [{ id: 'c2', name: 'test', projects: [{ id: 'p2', name: 'other', namespaces: ['sandbox'] }] }] },
]
const editTarget = { dc: 'dc1', dcName: '华东 1', cluster: 'c1', clusterName: 'prod', project: 'p1', projectName: 'default', namespace: 'demo', kind: 'Deployment', workload: 'api', pod: 'api-7f9-abcde', podUid: 'pod-1', container: 'api' }
const historyRow = { dc: 'dc2', dcName: '华东 2', cluster: 'c2', clusterName: 'test', project: 'p2', projectName: 'other', namespace: 'sandbox', workload: 'Deployment/api', pod: 'pod-1', podName: 'api-7f9-abcde', container: 'api' }
window.__requests = []
window.__dialogCalls = []
window.__loginWaiters = []
window.__resolveLogin = value => { const waiters = window.__loginWaiters; window.__loginWaiters = []; for (const fn of waiters) fn(value) }
window.__editTarget = editTarget
window.__historyRow = historyRow
const request = (type, extra) => {
  window.__requests.push({ type, extra })
  if (type === 'workspace-tree-updateConnection') { window.__editRequest = extra; return Promise.resolve({ type: 'ok' }) }
  if (type === 'finos-login-status') return new Promise(resolve => window.__loginWaiters.push(resolve))
  if (type === 'finos-resources') {
    return new Promise(resolve => setTimeout(() => {
      if (extra?.level === 'navigation') resolve({ navigation })
      else if (extra?.level === 'workloads') resolve({ workloads: [{ uid: 'w1', name: 'api', kind: 'Deployment', state: 'Running' }] })
      else if (extra?.level === 'pods') resolve({ pods: [{ uid: 'pod-1', name: 'api-7f9-abcde', state: 'Running', containers: ['api'] }] })
      else resolve({})
    }, window.__resourceDelay ?? 15))
  }
  if (type === 'finos-history-list') {
    return new Promise(resolve => setTimeout(() => resolve({ rows: window.__historyRows || [] }), window.__historyDelay ?? 10))
  }
  if (type === 'create-finos-session') return Promise.resolve({ type: 'created', service: { id: 'finos-1', name: 'api', type: 'finos', status: 'online' } })
  return Promise.resolve({})
}
function Harness() {
  const [embed, setEmbed] = React.useState(null)
  window.__setEmbed = setEmbed
  const embedCreate = embed
    ? { active: true, folderPath: embed.folderPath, onCancel() { window.__embedCancelled = true }, onCreated(service) { window.__embedCreated = service } }
    : { active: false, onCancel() {}, onCreated() {} }
  return React.createElement(React.Fragment, null,
    embed ? React.createElement(ConnectionFrame, {
      title: '新建连接', fitContent: true, align: 'top',
      onClose() { window.__frameCloseCalls = (window.__frameCloseCalls || 0) + 1 },
      header: React.createElement('div', { 'data-type-row': true }, '类型'),
    }) : null,
    React.createElement(OverlayHost, {
      conversationId: 'conv-1', connected: true, request, hostUp: true,
      onAvailable: value => { window.__available = value },
      onDialog: open => { window.__dialogCalls.push(open) },
      onCreated: service => { window.__created = service },
      onEdited: (id, message) => { window.__edited = [id, message] },
      onBind: api => { window.__api = api },
      embedCreate,
    }))
}
createRoot(document.getElementById('root')).render(React.createElement(Harness))
`

const REMOTE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#fff}body{font-family:"Segoe UI",system-ui,sans-serif}
.remote-shell-root{position:fixed;inset:0}
${themeCss}
${dialogCss}
</style></head><body><div class="remote-shell-root" id="root"></div>
<script src="/vendor/react.js"></script><script src="/vendor/react-dom.js"></script>
<script src="/vendor/xterm.js"></script><script src="/vendor/addon-fit.js"></script><script src="/vendor/addon-search.js"></script>
<script type="importmap">{"imports":{"react":"/vendor/react-esm.js","react-dom":"/vendor/react-dom-esm.js","react-dom/client":"/vendor/react-dom-client.js","lucide-react":"/vendor/lucide-react.js","#overlay/client":"/private/client.ts","@xterm/xterm":"/xterm-esm.js","@xterm/addon-fit":"/addon-fit-esm.js","@xterm/addon-search":"/addon-search-esm.js"}}</script>
<script type="module" src="/remote-main.js"></script></body></html>`

const REMOTE_MAIN = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { RemoteExecBody } from '/src/client/index.ts'
const editCase = new URLSearchParams(location.search).get('case') === 'edit'
const singleCase = new URLSearchParams(location.search).get('case') === 'single'
const allNavigation = [
  { id: 'dc1', name: '华东 1', clusters: [{ id: 'c1', name: 'prod', projects: [{ id: 'p1', name: 'default', namespaces: ['demo'] }] }] },
  { id: 'dc2', name: '华东 2', clusters: [{ id: 'c2', name: 'test', projects: [{ id: 'p2', name: 'other', namespaces: ['sandbox'] }] }] },
]
const navigation = singleCase ? [allNavigation[0]] : allNavigation
const editTarget = { dc: 'dc1', dcName: '华东 1', cluster: 'c1', clusterName: 'prod', project: 'p1', projectName: 'default', namespace: 'demo', kind: 'Deployment', workload: 'api', pod: 'api-7f9-abcde', podUid: 'pod-1', container: 'api' }
const historyRow = { dc: 'dc2', dcName: '华东 2', cluster: 'c2', clusterName: 'test', project: 'p2', projectName: 'other', namespace: 'sandbox', workload: 'Deployment/api', pod: 'pod-1', podName: 'api-7f9-abcde', container: 'api' }
const records = []
window.__requests = []
window.__pendingLogin = []
window.__historyRows = []
const roots = [{ kind: 'folder', id: 'f-auto', name: singleCase ? 'prod / default / demo' : 'prod / sandbox', group: { path: singleCase ? ['c1', 'demo'] : ['c2', 'sandbox'] }, children: [] }]
if (editCase) roots.push({ kind: 'connection', serviceId: 'cloud' })
const tree = { version: 1, revision: 1, roots }
const editable = editCase ? [{ id: 'cloud', name: '订单服务', type: 'finos', status: 'offline', target: editTarget }] : []
let snapshot = {
  services: editCase ? [{ id: 'cloud', name: '订单服务', type: 'finos', status: 'offline', finos: editTarget, baseName: '订单服务' }] : [],
  hostLink: 'up', terminalInput: true, traces: {},
  connectionTree: { tree, writable: true, connections: editable },
  viewState: undefined, batch: undefined, batchHistory: undefined,
  operations: {}, migration: undefined, notice: undefined, failure: undefined,
}
const listeners = new Set()
const controlListeners = new Set()
const receiveListeners = new Set()
const update = next => { snapshot = { ...snapshot, ...next }; listeners.forEach(fn => fn()) }
const deliverControl = frame => { for (const listener of controlListeners) listener(frame) }
const reply = (invocation, data, delay = 10) => setTimeout(() => {
  window.__requests.push({ method: invocation.meta.method, params: invocation.params })
  deliverControl({ meta: invocation.meta, kind: 'response', data })
}, delay)
const channel = {
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  getSnapshot() { return snapshot },
  retain() { return () => {} },
  receive(listener) { receiveListeners.add(listener); for (const message of window.__queuedMessages || []) listener(message); window.__queuedMessages = []; return () => receiveListeners.delete(listener) },
  receiveControl(listener) { controlListeners.add(listener); return () => controlListeners.delete(listener) },
  isReady() { return true },
  onStateChange() { return () => {} },
  sendRequest(invocation) {
    const method = invocation.meta.method
    const params = invocation.params || {}
    if (method === 'provider.finos-login-status') { window.__pendingLogin.push(invocation); return }
    if (method === 'workspace.tree.get') return reply(invocation, { connectionTree: { tree, writable: true, connections: editable } }, 20)
    if (method === 'workspace.tree.move') return reply(invocation, { connectionTree: { tree, writable: true } }, 20)
    if (method === 'workspace.view') return reply(invocation, {}, 5)
    if (method === 'provider.finos-history-list') return reply(invocation, { rows: window.__historyRows }, 10)
    if (method === 'provider.finos-history-remember') return reply(invocation, { rows: [params.target] }, 10)
    if (method === 'provider.finos-resources') return reply(invocation, params.level === 'navigation'
      ? { navigation, diagnostic: {} }
      : params.level === 'workloads'
        ? { workloads: [{ uid: 'w1', name: 'api', kind: 'Deployment', state: 'Running' }], diagnostic: {} }
        : { pods: [{ uid: 'pod-1', name: 'api-7f9-abcde', state: 'Running', containers: ['api'] }], diagnostic: {} }, 20)
    if (method === 'provider.create-finos-session') return reply(invocation, { service: { id: 'finos-1', name: params.name || 'api', type: 'finos', status: 'online' } }, 20)
    if (method === 'workspace.tree.updateConnection') { window.__editRequest = params; return reply(invocation, { connectionTree: { tree, writable: true } }, 20) }
    return reply(invocation, {}, 5)
  },
  socketView: { readyState: 1 },
  upsert(row) { update({ services: [...snapshot.services.filter(item => item.id !== row.id), row] }) },
  retry() {}, setView() {}, removeView() {}, dispose() {},
}
window.__channel = channel
window.__say = message => { if (receiveListeners.size) receiveListeners.forEach(listener => listener(message)); else (window.__queuedMessages = window.__queuedMessages || []).push(message) }
window.__replyLoginStatus = data => {
  const invocation = window.__pendingLogin.shift()
  window.__requests.push({ method: invocation.meta.method, params: invocation.params })
  deliverControl({ meta: invocation.meta, kind: 'response', data })
}
function Harness() {
  return React.createElement(RemoteExecBody, {
    visible: true, viewportKey: 'test', conversationId: 'conv-1', streamPool: { stream() { return {
      attach(viewer) { viewer.replay(''); viewer.status('online') }, detach() {}, reconnect() {}, focus() {}, reassert() {}, requestResize() {}, input() {},
    } } },
    channel, onDialogChange() {}, onOpenGuide() {},
  })
}
createRoot(document.getElementById('root')).render(React.createElement(Harness))
`

const BUNDLE_MAIN = `import React from 'react'
import ReactDOM from 'react-dom'
import { createRoot } from 'react-dom/client'
let bundleClient
window.__ModuleLoader__ = { load: definition => { bundleClient = definition.factory(id => id === 'react' ? React : id === 'react-dom' ? ReactDOM : undefined) } }
await import('/bundle-client.js')
const RemoteExecBody = bundleClient.RemoteExecBody
` + REMOTE_MAIN.split('\n').slice(3).join('\n')

const broken = []
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (url.pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(HTML)
    return
  }
  if (url.pathname === '/main.js') {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(MAIN)
    return
  }
  if (url.pathname === '/remote') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(REMOTE_HTML)
    return
  }
  if (url.pathname === '/remote-main.js') {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(REMOTE_MAIN)
    return
  }
  if (url.pathname === '/remote-bundle') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(REMOTE_HTML.replace('/remote-main.js', '/bundle-main.js'))
    return
  }
  if (url.pathname === '/bundle-main.js') {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(BUNDLE_MAIN)
    return
  }
  if (url.pathname === '/bundle-client.js') {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(read('lib/client.js'))
    return
  }
  if (VENDOR[url.pathname]) {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(VENDOR[url.pathname])
    return
  }
  if (FILES[url.pathname]) {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(FILES[url.pathname])
    return
  }
  response.writeHead(404)
  response.end('missing')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
let browser
try { browser = await chromium.launch({ channel: 'msedge', headless: true }) } catch { browser = await chromium.launch({ headless: true }) }
after(async () => { await browser.close(); await new Promise(resolve => server.close(resolve)) })

async function openPage(t, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', error => broken.push(error.message))
  t.after(async () => { await context.close() })
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.waitForFunction(() => window.__api && window.__setEmbed)
  if (options.scope !== false) await page.evaluate(scope => window.__api.onHello({ type: 'hello', finos: true, finosScope: scope }), options.scope || 'https://platform.test')
  return page
}
async function resolveLogin(page, state = 'ok') {
  await page.waitForFunction(() => window.__loginWaiters.length > 0)
  await page.evaluate(value => window.__resolveLogin(value), { state, identity: state === 'ok' ? '张三' : '' })
}
async function expectEditFields(page) {
  await page.waitForFunction(() => document.querySelector('input[aria-label="容器"]')?.value === 'api')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 1')
  assert.equal(await page.getByLabel('集群').inputValue(), 'prod')
  assert.equal(await page.getByLabel('项目').inputValue(), 'default')
  assert.equal(await page.getByLabel('命名空间').inputValue(), 'demo')
  assert.equal(await page.getByLabel('工作负载').inputValue(), 'Deployment · api')
  assert.equal(await page.getByLabel('Pod').inputValue(), 'api-7f9-abcde · Running')
  assert.equal(await page.getByLabel('显示名称').inputValue(), '订单服务')
}

test('OverlayHost edit restores every field with async login and late scope', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t, { scope: false })
  await page.evaluate(() => window.__api.openEdit({ id: 'cloud', name: '订单服务', target: window.__editTarget, live: false }))
  await page.waitForFunction(() => document.querySelector('.re-dialog-title')?.textContent.trim() === '编辑云平台连接')
  // hello 晚于面板打开，再校验登录，必须完整回填而不是只剩名称。
  await page.evaluate(() => window.__api.onHello({ type: 'hello', finos: true, finosScope: 'https://platform.test' }))
  await resolveLogin(page)
  await expectEditFields(page)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.waitForFunction(() => window.__edited)
  const saved = await page.evaluate(() => window.__editRequest)
  assert.equal(saved.id, 'cloud')
  assert.equal(saved.name, '订单服务')
  assert.deepEqual(broken, [])
})

test('OverlayHost edit restores every field when scope changes after login resolves', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t, { scope: false })
  await page.evaluate(() => window.__api.openEdit({ id: 'cloud', name: '订单服务', target: window.__editTarget, live: false }))
  await resolveLogin(page)
  await page.evaluate(() => window.__api.onHello({ type: 'hello', finos: true, finosScope: 'https://platform.test' }))
  await expectEditFields(page)
  assert.deepEqual(broken, [])
})

test('OverlayHost embed folderPath prefills cluster and namespace without closing the dialog', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t)
  await page.evaluate(() => window.__setEmbed({ folderPath: ['c2', 'sandbox'] }))
  await resolveLogin(page)
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await page.getByLabel('集群').inputValue(), 'test')
  assert.equal(await page.getByLabel('项目').inputValue(), 'other')
  assert.equal(await page.getByLabel('显示名称').inputValue(), '')
  assert.deepEqual(await page.evaluate(() => window.__dialogCalls), [])
  await page.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__embedCancelled), true)
  assert.deepEqual(await page.evaluate(() => window.__dialogCalls), [])
  await page.evaluate(() => window.__setEmbed(null))
  assert.deepEqual(broken, [])
})

test('OverlayHost embed restores the last host history target when no folderPath is given', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t)
  await page.evaluate(() => { window.__historyRows = [window.__historyRow] })
  await page.evaluate(() => window.__setEmbed({}))
  await resolveLogin(page)
  await page.waitForFunction(() => document.querySelector('input[aria-label="容器"]')?.value === 'api')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await page.getByLabel('集群').inputValue(), 'test')
  assert.equal(await page.getByLabel('命名空间').inputValue(), 'sandbox')
  assert.equal(await page.getByLabel('工作负载').inputValue(), 'Deployment · api')
  assert.equal(await page.getByLabel('Pod').inputValue(), 'api-7f9-abcde · Running')
  const scopes = await page.evaluate(() => window.__requests.filter(item => item.type === 'finos-history-list').map(item => item.extra.scope))
  assert.ok(scopes.length > 0 && scopes.every(scope => scope === 'https://platform.test'), `history scope: ${JSON.stringify(scopes)}`)
  assert.deepEqual(broken, [])
})

test('OverlayHost edit after a folder embed restores the edited target rather than stale folder state', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t)
  await page.evaluate(() => window.__setEmbed({ folderPath: ['c2', 'sandbox'] }))
  await resolveLogin(page)
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  await page.evaluate(() => window.__setEmbed(null))
  await page.waitForTimeout(80)
  await page.evaluate(() => window.__api.openEdit({ id: 'cloud', name: '订单服务', target: window.__editTarget, live: false }))
  await resolveLogin(page)
  await expectEditFields(page)
  assert.deepEqual(broken, [])
})

test('OverlayHost edit recovers a legacy target by names and heals the saved ids', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t)
  // 旧记录可能缺少 dc/项目字段，cluster id 也可能已变化：按名称与命名空间反查归属。
  await page.evaluate(() => window.__api.openEdit({
    id: 'cloud', name: '订单服务', live: false,
    target: { cluster: 'old-cluster', clusterName: 'prod', namespace: 'demo', kind: 'Deployment', workload: 'api', pod: 'api-7f9-abcde', container: 'api' },
  }))
  await resolveLogin(page)
  await expectEditFields(page)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.waitForFunction(() => window.__edited)
  const saved = await page.evaluate(() => window.__editRequest)
  assert.equal(saved.id, 'cloud')
  assert.equal(saved.target.dc, 'dc1')
  assert.equal(saved.target.dcName, '华东 1')
  assert.equal(saved.target.cluster, 'c1')
  assert.equal(saved.target.project, 'p1')
  assert.equal(saved.target.projectName, 'default')
  assert.deepEqual(broken, [])
})

test('OverlayHost edit still opens correctly when the embed session is still flagged active', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t)
  await page.evaluate(() => window.__setEmbed({ folderPath: ['c2', 'sandbox'] }))
  await resolveLogin(page)
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  await page.evaluate(() => window.__api.openEdit({ id: 'cloud', name: '订单服务', target: window.__editTarget, live: false }))
  await resolveLogin(page)
  await expectEditFields(page)
  // 嵌入标记随后撤销时不能把独立编辑面板一并收掉。
  await page.evaluate(() => window.__setEmbed(null))
  await page.waitForTimeout(120)
  assert.equal(await page.locator('.re-dialog-title').textContent(), '编辑云平台连接')
  await expectEditFields(page)
  assert.deepEqual(broken, [])
})

test('OverlayHost restores a saved draft immediately even when host history hangs', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t)
  await page.evaluate(() => {
    window.__historyDelay = 60000
    const draft = { dc: 'dc2', dcName: '华东 2', cluster: 'c2', clusterName: 'test', project: 'p2', projectName: 'other', namespace: 'sandbox', workload: 'Deployment/api', pod: 'pod-1', podName: 'api-7f9-abcde', container: 'api' }
    localStorage.setItem(`remote-exec:finos-selection:v2:${encodeURIComponent('https://platform.test')}:draft:conv-1`, JSON.stringify(draft))
    window.__setEmbed({})
  })
  await resolveLogin(page)
  await page.waitForFunction(() => document.querySelector('input[aria-label="容器"]')?.value === 'api')
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await page.getByLabel('集群').inputValue(), 'test')
  assert.equal(await page.getByLabel('工作负载').inputValue(), 'Deployment · api')
  assert.equal(await page.getByLabel('Pod').inputValue(), 'api-7f9-abcde · Running')
  assert.deepEqual(broken, [])
})

test('OverlayHost folder prefill does not wait for host history', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t)
  await page.evaluate(() => { window.__historyDelay = 60000; window.__setEmbed({ folderPath: ['c2', 'sandbox'] }) })
  await resolveLogin(page)
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await page.getByLabel('集群').inputValue(), 'test')
  assert.equal(await page.getByLabel('项目').inputValue(), 'other')
  assert.deepEqual(broken, [])
})

test('remembered draft survives a page origin change and never crosses platform scopes', { skip: !PRIVATE_UI }, async t => {
  const page = await openPage(t, { scope: false })
  await page.evaluate(() => {
    const draft = { dc: 'dc2', dcName: '华东 2', cluster: 'c2', clusterName: 'test', project: 'p2', projectName: 'other', namespace: 'sandbox', workload: 'Deployment/api', pod: 'pod-1', podName: 'api-7f9-abcde', container: 'api' }
    localStorage.setItem('remote-exec:finos-selection:last:conv-1', JSON.stringify({ scope: 'http://127.0.0.1:1', value: draft }))
    window.__setEmbed({})
  })
  await resolveLogin(page)
  await page.waitForFunction(() => document.querySelector('input[aria-label="容器"]')?.value === 'api')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await page.getByLabel('集群').inputValue(), 'test')
  assert.equal(await page.getByLabel('命名空间').inputValue(), 'sandbox')

  const other = await openPage(t, { scope: 'https://platform-b.test' })
  await other.evaluate(() => {
    const draft = { dc: 'dc2', dcName: '华东 2', cluster: 'c2', clusterName: 'test', project: 'p2', projectName: 'other', namespace: 'sandbox', workload: 'Deployment/api', pod: 'pod-1', podName: 'api-7f9-abcde', container: 'api' }
    localStorage.setItem('remote-exec:finos-selection:last:conv-1', JSON.stringify({ scope: 'https://platform-a.test', value: draft }))
    window.__setEmbed({})
  })
  await resolveLogin(other)
  await other.waitForFunction(() => document.querySelectorAll('input[aria-label="数据中心"]').length > 0)
  await other.waitForTimeout(150)
  assert.equal(await other.getByLabel('数据中心').inputValue(), '')
  assert.equal(await other.getByLabel('命名空间').inputValue(), '')
  assert.deepEqual(broken, [])
})

async function openRemote(t, testCase = '', bundle = false) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', error => broken.push(error.message))
  t.after(async () => { await context.close() })
  await page.goto(`http://127.0.0.1:${port}/${bundle ? 'remote-bundle' : 'remote'}${testCase ? `?case=${testCase}` : ''}`)
  await page.waitForFunction(() => window.__channel && document.querySelector('header.remote-toolbar'))
  await page.waitForTimeout(200)
  await page.evaluate(() => window.__say({ type: 'hello', finos: true, finosScope: 'https://platform.test' }))
  await page.waitForTimeout(100)
  return page
}

test('RemoteExecBody folder create with FinOS prefills cluster and namespace from the folder group', { skip: !PRIVATE_UI }, async t => {
  const page = await openRemote(t)
  await page.waitForSelector('[data-tree-row]')
  const folder = page.locator('[data-tree-row]', { hasText: 'prod / sandbox' }).first()
  await folder.click({ button: 'right' })
  await page.locator('[data-tree-menu-item]', { hasText: '新建连接' }).click()
  await page.waitForFunction(() => document.querySelector('.re-dialog-title')?.textContent.trim() === '新建连接')
  assert.deepEqual(await page.locator('.re-type-row label').allTextContents(), ['云平台终端 (FinOS)', 'SSH', 'Docker'])
  await page.locator('.re-type-row label', { hasText: 'FinOS' }).click()
  await page.waitForFunction(() => window.__pendingLogin.length > 0)
  await page.evaluate(() => window.__replyLoginStatus({ state: 'ok', identity: '张三' }))
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await page.getByLabel('集群').inputValue(), 'test')
  assert.equal(await page.getByLabel('项目').inputValue(), 'other')
  assert.deepEqual(broken, [])
})

test('RemoteExecBody FinOS connection edit restores all fields through workspace-tree-get', { skip: !PRIVATE_UI }, async t => {
  const page = await openRemote(t, 'edit')
  await page.waitForSelector('[data-tree-row]')
  const row = page.locator('[data-tree-row]', { hasText: '订单服务' }).first()
  await row.hover()
  await page.getByRole('button', { name: '编辑连接 订单服务' }).click()
  await page.waitForFunction(() => document.querySelector('.re-dialog-title')?.textContent.trim() === '编辑云平台连接')
  await page.waitForFunction(() => window.__pendingLogin.length > 0)
  await page.evaluate(() => window.__replyLoginStatus({ state: 'ok', identity: '张三' }))
  await expectEditFields(page)
  assert.deepEqual(broken, [])
})

test('RemoteExecBody folder create still prefills when the platform exposes a single navigation branch', { skip: !PRIVATE_UI }, async t => {
  const page = await openRemote(t, 'single')
  await page.waitForSelector('[data-tree-row]')
  const folder = page.locator('[data-tree-row]', { hasText: 'prod / default / demo' }).first()
  await folder.click({ button: 'right' })
  await page.locator('[data-tree-menu-item]', { hasText: '新建连接' }).click()
  await page.waitForFunction(() => document.querySelector('.re-dialog-title')?.textContent.trim() === '新建连接')
  await page.locator('.re-type-row label', { hasText: 'FinOS' }).click()
  await page.waitForFunction(() => window.__pendingLogin.length > 0)
  await page.evaluate(() => window.__replyLoginStatus({ state: 'ok', identity: '张三' }))
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'demo')
  await page.waitForTimeout(300)
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 1')
  assert.equal(await page.getByLabel('集群').inputValue(), 'prod')
  assert.equal(await page.getByLabel('项目').inputValue(), 'default')
  assert.equal(await page.getByLabel('命名空间').inputValue(), 'demo')
  assert.deepEqual(broken, [])
})

test('RemoteExecBody folder create keeps its folder prefill after closing an open FinOS edit overlay', { skip: !PRIVATE_UI }, async t => {
  const page = await openRemote(t, 'edit')
  await page.waitForSelector('[data-tree-row]')
  const row = page.locator('[data-tree-row]', { hasText: '订单服务' }).first()
  await row.hover()
  await page.getByRole('button', { name: '编辑连接 订单服务' }).click()
  await page.waitForFunction(() => document.querySelector('.re-dialog-title')?.textContent.trim() === '编辑云平台连接')
  await page.waitForFunction(() => window.__pendingLogin.length > 0)
  await page.evaluate(() => window.__replyLoginStatus({ state: 'ok', identity: '张三' }))
  await expectEditFields(page)
  // 编辑面板仍打开时，从连接树的文件夹菜单触发「新建连接」。
  await page.evaluate(() => {
    const folder = [...document.querySelectorAll('[data-tree-row]')].find(node => node.textContent.includes('prod / sandbox'))
    folder.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40, button: 2 }))
  })
  await page.waitForSelector('[data-tree-menu-item]')
  await page.evaluate(() => { [...document.querySelectorAll('[data-tree-menu-item]')].find(node => node.textContent.includes('新建连接')).click() })
  await page.waitForFunction(() => document.querySelector('.re-dialog-title')?.textContent.trim() === '新建连接')
  await page.evaluate(() => { [...document.querySelectorAll('.re-type-row label')].find(node => node.textContent.includes('FinOS')).click() })
  await page.waitForFunction(() => window.__pendingLogin.length > 0)
  await page.evaluate(() => window.__replyLoginStatus({ state: 'ok', identity: '张三' }))
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await page.getByLabel('集群').inputValue(), 'test')
  assert.equal(await page.getByLabel('项目').inputValue(), 'other')
  assert.deepEqual(broken, [])
})

test('built client bundle prefills a folder create and an edit', { skip: !PRIVATE_UI }, async t => {
  const folderPage = await openRemote(t, '', true)
  await folderPage.waitForSelector('[data-tree-row]')
  const folder = folderPage.locator('[data-tree-row]', { hasText: 'prod / sandbox' }).first()
  await folder.click({ button: 'right' })
  await folderPage.locator('[data-tree-menu-item]', { hasText: '新建连接' }).click()
  await folderPage.waitForFunction(() => document.querySelector('.re-dialog-title')?.textContent.trim() === '新建连接')
  await folderPage.locator('.re-type-row label', { hasText: 'FinOS' }).click()
  await folderPage.waitForFunction(() => window.__pendingLogin.length > 0)
  await folderPage.evaluate(() => window.__replyLoginStatus({ state: 'ok', identity: '张三' }))
  await folderPage.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  assert.equal(await folderPage.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await folderPage.getByLabel('集群').inputValue(), 'test')

  const editPage = await openRemote(t, 'edit', true)
  await editPage.waitForSelector('[data-tree-row]')
  const row = editPage.locator('[data-tree-row]', { hasText: '订单服务' }).first()
  await row.hover()
  await editPage.getByRole('button', { name: '编辑连接 订单服务' }).click()
  await editPage.waitForFunction(() => document.querySelector('.re-dialog-title')?.textContent.trim() === '编辑云平台连接')
  await editPage.waitForFunction(() => window.__pendingLogin.length > 0)
  await editPage.evaluate(() => window.__replyLoginStatus({ state: 'ok', identity: '张三' }))
  await expectEditFields(editPage)
  assert.deepEqual(broken, [])
})