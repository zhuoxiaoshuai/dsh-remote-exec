import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 真实渲染断言：用无头浏览器打开 FinOS / SSH / Docker 弹窗，量 getBoundingClientRect
 * 与 scrollHeight，而不是从源码常量反推数值。
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const req = createRequire(path.join(ROOT, 'package.json'))
const { chromium } = req('playwright')
const { themeCss } = await import(`file:///${ROOT.replace(/\\/g, '/')}/src/client/theme.ts`)
const { dialogCss } = await import(`file:///${ROOT.replace(/\\/g, '/')}/src/client/dialog-kit.ts`)

const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const ts = p => stripTypeScriptTypes(read(p))
// 公开树不含 private/：缺少私有选择器时页面退回 SSH，FinOS 用例登记跳过，
// 否则 import 指向不存在的模块会让整张浏览器模块图 404、SSH 用例一起超时。
const PRIVATE_UI = existsSync(path.join(ROOT, 'private', 'client', 'finos-picker.ts'))
/**
 * 浏览器侧模块按目录遍历，不再手写清单：清单漏一个被值导入的模块，浏览器就 404，
 * 整张模块图失败、所有弹窗用例一起超时（connection-frame.ts 就是这么漏掉的）。
 */
const walk = (dir, prefix) => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const relative = `${prefix}/${entry.name}`
  if (entry.isDirectory()) return walk(path.join(dir, entry.name), relative)
  return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [relative] : []
})
const FILES = {}
for (const root of ['src', 'private']) {
  if (!existsSync(path.join(ROOT, root))) continue
  for (const file of walk(path.join(ROOT, root), root)) {
    try { FILES[`/${file}`] = ts(file) } catch { /* 公开包可能不含 private/，或模块含无法擦除的语法 */ }
  }
}
const VENDOR = {
  '/vendor/react.js': read('node_modules/react/umd/react.development.js'),
  '/vendor/react-dom.js': read('node_modules/react-dom/umd/react-dom.development.js'),
  '/vendor/react-esm.js': "const R=window.React;export default R;export const {createElement,useState,useEffect,useRef,useId,useCallback,useMemo,createContext,useContext,Fragment,Children,cloneElement,forwardRef,memo,useLayoutEffect}=R",
  // connection-dialog / native-panel 从 'react-dom' 取 createPortal；UMD 只挂全局，必须补一个 ESM 出口。
  '/vendor/react-dom-esm.js': "const R=window.ReactDOM; export const createPortal=R.createPortal; export default R",
  '/vendor/react-dom-client.js': 'const R=window.ReactDOM;export const createRoot=R.createRoot;export const hydrateRoot=R.hydrateRoot',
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

const KNOWN_FP = 'SHA256:' + 'A'.repeat(43)
const RECEIVED_FP = 'SHA256:' + 'B'.repeat(43)
const MAIN = `import React from 'react'
import { createRoot } from 'react-dom/client'
${PRIVATE_UI ? "import { FinosSessionPicker } from '/private/client/finos-picker.ts'" : 'const FinosSessionPicker = SshSessionPicker'}
import { SshSessionPicker } from '/src/client/session-picker.ts'
import { DockerSessionPicker } from '/src/client/docker-picker.ts'
const params = new URLSearchParams(location.search)
const page = params.get('page') || '${PRIVATE_UI ? 'finos' : 'ssh'}'
const state = params.get('state') || 'ok'
const navigation = [
  { id: 'dc1', name: '华东 1', clusters: [{ id: 'c1', name: 'prod', projects: [{ id: 'p1', name: 'default', namespaces: ['demo'] }] }] },
  { id: 'dc2', name: '华东 2', clusters: [{ id: 'c2', name: 'test', projects: [{ id: 'p2', name: 'other', namespaces: ['sandbox'] }] }] },
]
const editing = params.get('edit') === '1'
const folderPath = params.get('folder') ? params.get('folder').split(',').filter(Boolean) : undefined
const request = async (type, extra) => {
  if (type === 'trust-ssh-host') {
    window.__trustRequests = (window.__trustRequests || []).concat([extra])
    if (params.get('trust') === 'fail') return { error: 'HOST_CHALLENGE_STALE: SSH host confirmation has expired' }
    window.__trusted = true
    return { success: true }
  }
  if (type === 'ssh-history') return { sshProfiles: [
    { id: 'p1', name: '测试机', host: '127.0.0.1', port: 2222, user: 'ssh', authKind: 'password', hasPassword: true },
    { id: 'p2', host: '10.0.0.2', port: 22, user: 'root', authKind: 'publickey' },
  ] }
  if (type === 'finos-resources') {
    if (extra && extra.level === 'navigation') return { navigation }
    if (extra && extra.level === 'workloads') return { workloads: [{ uid: 'w1', name: 'api', kind: 'Deployment', state: 'Running' }] }
    if (extra && extra.level === 'pods') return { pods: [{ uid: 'pod-1', name: 'api-7f9-abcde', state: 'Running', containers: ['api'] }] }
  }
  // 最近连接历史由宿主提供，不再走 localStorage；seeded 时从这里返回一条记录。
  if (type === 'finos-history-list') return { rows: window.__seedHistory ? [window.__seedHistory] : [] }
  if (type === 'workspace-tree-updateConnection') { window.__editRequest = extra; return { type: 'workspace-tree-result' } }
  return {}
}
const shared = { busy: false, connected: true, result: { kind: 'idle' }, onClose() {}, onTest() {}, onCreate() {}, onEdit() {}, request }
const finos = {
  platformScope: 'fit', connected: true, cancelling: false, error: '',
  folderPath,
  loginState: state === 'ok' ? 'ok' : 'missing',
  waiting: state === 'pending', canCancel: state === 'pending',
  edit: editing ? {
    id: 'cloud', name: '订单服务',
    target: { cluster: 'c1', namespace: 'demo', kind: 'Deployment', workload: 'api', pod: 'api-7f9-abcde', podUid: 'pod-1', container: 'api' },
  } : undefined,
  onSaved(message) { window.__saved = message },
  onLogin() {}, onCancel() {}, onClose() {}, onAuthRequired() {}, onCreated() {}, request,
}
const component = page === 'finos' ? FinosSessionPicker : page === 'ssh' ? SshSessionPicker : DockerSessionPicker
const props = page === 'finos' ? finos : shared
const outcome = params.get('result') || 'ok'
const LONG_ERROR = 'HOST_KEY_CHANGED: 服务器指纹与本地记录不一致，连接已停止。expected SHA256:8f3c1d2e4b5a69788796a5b4c3d2e1f0 actual SHA256:91ab27cd34ef56ab78cd90ef12ab34cd。' + 'detail '.repeat(24)
const HOST_KEY = {
  hop: params.get('hop') === 'jump' ? 'jump' : 'target',
  host: params.get('hop') === 'jump' ? 'jump.example.com' : '10.0.0.2',
  port: params.get('hop') === 'jump' ? 2222 : 22,
  user: params.get('hop') === 'jump' ? 'jumper' : 'ops',
  known: '${KNOWN_FP}',
  received: '${RECEIVED_FP}',
}
const HOST_KEY_MESSAGE = \`HOST_KEY_CHANGED: \${HOST_KEY.hop === 'jump' ? 'Jump' : 'Target'} SSH server fingerprint changed。不要另开终端\`
function Harness() {
  const [busy, setBusy] = React.useState(false)
  const [result, setResult] = React.useState({ kind: 'idle' })
  const calls = React.useRef(0)
  const test = () => {
    calls.current += 1
    window.__testCalls = calls.current
    setBusy(true)
    setTimeout(() => {
      setBusy(false)
      if (outcome === 'hostkey') {
        setResult(window.__trusted ? { kind: 'success' } : { kind: 'error', message: HOST_KEY_MESSAGE, hostKey: HOST_KEY })
      } else {
        setResult(outcome === 'error' ? { kind: 'error', message: LONG_ERROR } : { kind: 'success' })
      }
    }, outcome === 'slow' ? 900 : 150)
  }
  const merged = page === 'finos' ? props : { ...props, busy, result, onTest: test }
  return React.createElement(component, merged)
}
createRoot(document.getElementById('root')).render(React.createElement(Harness))
`

/** 页面侧失败只表现为 .re-dialog 超时，必须把缺失模块与脚本错误带出来，否则无法定位。 */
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
  const body = VENDOR[url.pathname] || FILES[url.pathname]
  if (!body) {
    broken.push(`404 ${url.pathname}`)
    response.writeHead(404); response.end('not found'); return
  }
  response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
  response.end(body)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

// 若本机没有 Edge，退回 Playwright 自带 Chromium。
let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
} catch {
  browser = await chromium.launch({ headless: true })
}
const page = await browser.newPage({ viewport: { width: 640, height: 700 } })
// DSH_DIALOG_DEBUG=1：把浏览器侧 404 / 模块异常 / 未捕获错误打出来。弹窗不出现时先看这里。
if (process.env.DSH_DIALOG_DEBUG) {
  page.on('console', message => console.log('[page]', message.type(), message.text()))
  page.on('pageerror', error => console.log('[pageerror]', error.message))
  page.on('requestfailed', request => console.log('[reqfail]', request.url(), request.failure()?.errorText))
  page.on('response', response => { if (response.status() >= 400) console.log('[http]', response.status(), response.url()) })
}
page.on('pageerror', error => broken.push(`pageerror ${error.message}`))
page.on('console', message => { if (message.type() === 'error') broken.push(`console ${message.text()}`) })

const SAVED = { dc: 'dc1', cluster: 'c1', project: 'p1', namespace: 'demo', workload: 'Deployment/api', pod: 'pod-1', podName: 'api-7f9-abcde', container: 'api', name: '订单服务' }
const KEY = `remote-exec:finos-selection:v2:${encodeURIComponent('fit')}`

const open = async ({ kind = 'finos', state = 'ok', seeded = false, dark = false, height = 700, result = 'ok', trust = 'ok', hop = 'target', edit = false, folder } = {}) => {
  await page.setViewportSize({ width: 640, height })
  await page.goto('about:blank')
  await page.addInitScript(({ key, saved }) => {
    // 最近连接已由宿主统一保存，页面通过 finos-history-list 拉取；
    // localStorage 只剩草稿，历史记录改由 __seedHistory 模拟宿主回包。
    window.__seedHistory = saved || null
    try {
      if (saved) {
        localStorage.setItem(`${key}:draft:legacy`, JSON.stringify(saved))
      } else {
        localStorage.clear()
      }
    } catch {}
  }, { key: KEY, saved: seeded ? SAVED : null })
  await page.goto(`${base}/?page=${kind}&state=${state}&result=${result}&trust=${trust}&hop=${hop}${edit ? '&edit=1' : ''}${folder ? `&folder=${encodeURIComponent(folder)}` : ''}`)
  try { await page.waitForSelector('.re-dialog', { timeout: 8_000 }) }
  catch { throw new Error(`弹窗未挂载（page=${kind} state=${state}）。页面侧失败：${broken.slice(-8).join(' | ') || '无'}`) }
  if (dark) await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  await page.waitForTimeout(state === 'ok' ? 900 : 350)
}

// 先手动把触发器滚到目标位置再按坐标点击，避免 Playwright 点击时自动滚动触发「滚动即关闭」。
const clickTrigger = async (label, block = 'center') => {
  const trigger = page.locator(`.re-select-trigger[aria-label="${label}"]`)
  await trigger.evaluate((element, where) => element.scrollIntoView({ block: where }), block)
  await page.waitForTimeout(120)
  const box = await trigger.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

const expandAdvanced = async () => {
  const toggle = page.locator('.re-group-toggle')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  await page.locator('.re-select-trigger[aria-label="通过跳板机"]').waitFor()
}

const measure = () => page.evaluate(() => {
  const dialog = document.querySelector('.re-dialog')
  const body = document.querySelector('.re-dialog-body')
  const fade = document.querySelector('.re-dialog-fade[data-edge=bottom]')
  const rect = dialog.getBoundingClientRect()
  return {
    dialogHeight: Math.round(rect.height * 10) / 10,
    dialogMaxHeight: getComputedStyle(dialog).maxHeight,
    contentHeight: body.scrollHeight,
    clientHeight: body.clientHeight,
    scrollAmount: Math.max(0, body.scrollHeight - body.clientHeight),
    fadeHeight: fade ? Math.round(fade.getBoundingClientRect().height) : 0,
  }
})

const hideAux = () => page.evaluate(async () => {
  // 除历史提示与详情外，固定状态槽 / 验证区也属于辅助行；隐藏后只量表单本体高度。
  for (const node of document.querySelectorAll('.re-dialog-note, .re-dialog-body details, .re-finos-status, .re-verify')) node.style.display = 'none'
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
})

after(async () => {
  await browser?.close()
  server.close()
})

test('should not scroll in any FinOS state when the viewport has room', { skip: !PRIVATE_UI }, async () => {
  for (const state of ['idle', 'pending', 'ok']) {
    await open({ state, seeded: state === 'ok' })
    const m = await measure()
    assert.equal(m.scrollAmount, 0, `${state} 态不应滚动（scrollHeight ${m.contentHeight} / clientHeight ${m.clientHeight}）`)
    assert.equal(Math.round(m.dialogHeight), m.contentHeight + 92, `${state} 态弹窗高应为内容 + 头尾`)
  }
})

test('should keep the FinOS status and verification in their own fixed slots', { skip: !PRIVATE_UI }, async () => {
  await open({ kind: 'finos', state: 'idle' })
  const idle = await page.evaluate(() => {
    const status = document.querySelector('.re-finos-status')
    const verify = document.querySelector('.re-verify')
    const pre = document.querySelector('.re-verify-pre')
    const copy = [...document.querySelectorAll('.re-verify button')].find(node => node.textContent === '复制验证结果')
    return {
      status: !!status,
      statusHeight: status ? Math.round(status.getBoundingClientRect().height) : -1,
      verify: !!verify,
      details: document.querySelectorAll('.re-dialog-body details').length,
      empty: verify?.dataset.empty,
      text: pre?.textContent,
      copyDisabled: copy?.disabled,
    }
  })
  assert.equal(idle.status, true, '状态区应常驻占位')
  assert.equal(idle.statusHeight, 22, '状态区固定 22px，不随提示增减')
  assert.equal(idle.verify, true, '未登录时验证详情也要常驻')
  assert.equal(idle.details, 0, '详情不再使用可折叠 details')
  assert.equal(idle.empty, 'true')
  assert.match(idle.text, /暂无验证详情/)
  assert.equal(idle.copyDisabled, true, '没有报告时复制禁用')

  await open({ kind: 'finos', state: 'ok', seeded: true })
  const before = await page.locator('.re-verify').boundingBox()
  await page.evaluate(() => {
    const status = document.querySelector('.re-finos-status-text')
    if (status) status.textContent = '正在获取资源…'.repeat(12)
  })
  const after = await page.locator('.re-verify').boundingBox()
  assert.equal(Math.round(after.y), Math.round(before.y), '状态文案变化不推动验证详情')
  assert.equal(Math.round(after.height), Math.round(before.height), '验证详情高度固定')
})

test('should float the FinOS resource options without growing the dialog', { skip: !PRIVATE_UI }, async () => {
  await open({ kind: 'finos', seeded: true })
  const before = await measure()
  await page.getByLabel('数据中心', { exact: true }).click()
  const list = page.locator('[role=listbox][aria-label="数据中心候选"]')
  await list.waitFor()
  const after = await measure()
  assert.equal(Math.round(after.dialogHeight), Math.round(before.dialogHeight), '展开资源下拉不得撑高弹窗')
  assert.equal(after.contentHeight, before.contentHeight, '浮层不参与内容区高度')
  const floating = await list.evaluate(node => ({
    position: getComputedStyle(node).position,
    top: node.getBoundingClientRect().top,
    viewport: window.innerHeight,
  }))
  assert.equal(floating.position, 'fixed', '候选列表应为固定定位浮层')
  assert.ok(floating.top >= 0 && floating.top < floating.viewport, '浮层应落在视口内')
  await list.locator('[role=option]').first().click()
  await page.waitForFunction(() => !document.querySelector('[aria-label="数据中心候选"]'))
})

test('should keep the bottom-anchored resource options inside the viewport and clickable', { skip: !PRIVATE_UI }, async () => {
  await open({ kind: 'finos', seeded: true })
  await page.getByLabel('容器', { exact: true }).click()
  const list = page.locator('[role=listbox][aria-label="容器候选"]')
  await list.waitFor()
  const rect = await list.evaluate(node => {
    const box = node.getBoundingClientRect()
    return { position: getComputedStyle(node).position, left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: innerWidth, height: innerHeight }
  })
  assert.equal(rect.position, 'fixed')
  assert.ok(rect.left >= 0 && rect.right <= rect.width + 0.5, `浮层左右越界：${rect.left}/${rect.right}`)
  assert.ok(rect.top >= 0 && rect.bottom <= rect.height + 0.5, `浮层上下越界：${rect.top}/${rect.bottom}`)
  await list.locator('[role=option][data-value="api"]').click()
  await page.waitForFunction(() => !document.querySelector('[aria-label="容器候选"]'))
})

test('should keep a resource list open when focusing a scrolled field', { skip: !PRIVATE_UI }, async () => {
  await open({ kind: 'finos', seeded: true, height: 480 })
  // 原生 focus 会先把字段滚进可视区；这一滚动不得把刚展开的候选列表误关。
  await page.evaluate(() => document.querySelector('input[aria-label="Pod"]').focus())
  await page.waitForTimeout(400)
  assert.equal(await page.locator('[role=listbox][aria-label="Pod候选"]').count(), 1, '聚焦滚入后候选列表应保持展开')
})

test('should restore and save an edited FinOS target without recent history', { skip: !PRIVATE_UI }, async () => {
  await open({ kind: 'finos', edit: true })
  assert.equal((await page.locator('.re-dialog-title').textContent()).trim(), '编辑云平台连接')
  await page.waitForFunction(() => document.querySelector('input[aria-label="容器"]')?.value === 'api')
  // 编辑目标没有 dc/project 字段，必须按 cluster/namespace 反查到正确层级。
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 1')
  assert.equal(await page.getByLabel('集群').inputValue(), 'prod')
  assert.equal(await page.getByLabel('项目').inputValue(), 'default')
  assert.equal(await page.getByLabel('命名空间').inputValue(), 'demo')
  assert.equal(await page.getByLabel('工作负载').inputValue(), 'Deployment · api')
  assert.equal(await page.getByLabel('Pod').inputValue(), 'api-7f9-abcde · Running')
  assert.equal(await page.getByLabel('显示名称').inputValue(), '订单服务')
  assert.equal(await page.getByText('最近连接的容器', { exact: true }).count(), 0)

  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.waitForFunction(() => window.__saved)
  const saved = await page.evaluate(() => window.__editRequest)
  assert.equal(saved.id, 'cloud')
  assert.equal(saved.name, '订单服务')
  assert.deepEqual(saved.target, { cluster: 'c1', namespace: 'demo', kind: 'Deployment', workload: 'api', pod: 'api-7f9-abcde', podUid: 'pod-1', container: 'api', dc: 'dc1', dcName: '华东 1', clusterName: 'prod', project: 'p1', projectName: 'default' })
})

test('should prefill folder cluster and namespace over draft and history when mounted with folderPath', { skip: !PRIVATE_UI }, async () => {
  // 页面同时带草稿与最近历史（c1/demo），folderPath 必须优先于两者。
  await open({ kind: 'finos', seeded: true, folder: 'c2,sandbox' })
  await page.waitForFunction(() => document.querySelector('input[aria-label="命名空间"]')?.value === 'sandbox')
  assert.equal(await page.getByLabel('数据中心').inputValue(), '华东 2')
  assert.equal(await page.getByLabel('集群').inputValue(), 'test')
  assert.equal(await page.getByLabel('项目').inputValue(), 'other')
  assert.equal(await page.getByLabel('命名空间').inputValue(), 'sandbox')
})

test('should size the logged-in FinOS dialog to 580 when aux rows are hidden', { skip: !PRIVATE_UI }, async () => {
  await open({ state: 'ok', seeded: true })
  await hideAux()
  const m = await measure()
  assert.equal(m.contentHeight, 488)
  assert.equal(Math.round(m.dialogHeight), 580)
  assert.equal(m.scrollAmount, 0)
})

test('should clamp to the viewport and keep scrolling plus the bottom fade at 480', { skip: !PRIVATE_UI }, async () => {
  await open({ state: 'ok', seeded: true, height: 480 })
  const m = await measure()
  assert.equal(m.dialogHeight, 456, '480 高视口下弹窗应为 480 - 24')
  assert.equal(m.dialogMaxHeight, 'min(456px, 100%)')
  assert.equal(m.scrollAmount, 216)
  assert.equal(m.fadeHeight, 16)
})

test('should apply content-driven height to FinOS only', { skip: !PRIVATE_UI }, async () => {
  await open({ state: 'ok', seeded: true })
  assert.equal((await measure()).dialogMaxHeight, 'min(676px, 100%)')
  await open({ kind: 'ssh' })
  assert.equal((await measure()).dialogMaxHeight, 'min(560px, 100%)')
  await open({ kind: 'docker' })
  assert.equal((await measure()).dialogMaxHeight, 'min(560px, 100%)')
})

test('should show the accent focus ring on the fill select and choice inputs in both themes', async () => {
  for (const [dark, accent] of [[false, 'rgb(37, 99, 235)'], [true, 'rgb(107, 170, 255)']]) {
    await open({ kind: 'ssh', dark })
    const fill = await page.evaluate(() => {
      const trigger = document.querySelector('.re-fill .re-select-trigger')
      trigger.focus()
      const container = document.querySelector('.re-fill')
      return { visible: trigger.matches(':focus-visible'), ring: getComputedStyle(container).borderColor }
    })
    assert.equal(fill.visible, true, '下拉触发器应匹配 :focus-visible')
    assert.equal(fill.ring, accent, `下拉焦点框应使用 accent（实际 ${fill.ring}）`)

    const choice = await page.evaluate(() => {
      const input = document.querySelector('.re-choice input')
      input.focus()
      const style = getComputedStyle(input)
      return {
        visible: input.matches(':focus-visible'), width: style.outlineWidth,
        color: style.outlineColor, offset: style.outlineOffset,
      }
    })
    assert.equal(choice.visible, true, '单选/复选应匹配 :focus-visible')
    assert.equal(choice.width, '2px')
    assert.equal(choice.color, accent)
    assert.equal(choice.offset, '2px')
  }
})

test('should replace every native select with the themed listbox', async () => {
  for (const kind of PRIVATE_UI ? ['ssh', 'docker', 'finos'] : ['ssh', 'docker']) {
    await open({ kind, seeded: kind === 'finos' })
    const counts = await page.evaluate(() => ({
      selects: document.querySelectorAll('.re-dialog select').length,
      triggers: document.querySelectorAll('.re-dialog .re-select-trigger').length,
      menus: document.querySelectorAll('.re-select-menu').length,
    }))
    assert.equal(counts.selects, 0, `${kind} 弹窗不应再有原生 select`)
    assert.ok(counts.triggers >= 1, `${kind} 弹窗应有自绘下拉`)
    assert.equal(counts.menus, 0, '未展开时不应渲染浮层')
  }
})

test('should drive the select with arrows, Enter, Escape and Tab', async () => {
  await open({ kind: 'ssh' })
  await page.waitForFunction(() => document.body.textContent.includes('2 条记录'))
  const trigger = page.locator('.re-select-trigger[aria-label="历史连接"]')
  const menu = page.locator('.re-select-menu')
  await trigger.click()
  await menu.waitFor()
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
  assert.equal(await menu.getAttribute('role'), 'listbox')
  const options = menu.locator('[role=option]')
  assert.equal(await options.count(), 3, '应有「新连接」+ 2 条历史')
  assert.equal(await options.nth(0).getAttribute('data-active'), 'true', '打开时高亮落在当前选中项')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  assert.equal(await options.nth(2).getAttribute('data-active'), 'true', '↓↓ 应把高亮移到第三项')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('[aria-label="历史连接"] .re-select-value')?.textContent?.includes('10.0.0.2'))
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '历史连接', '选中后焦点应回到触发器')

  // Esc 只关浮层、把焦点还给触发器，不关整个弹窗。
  await trigger.click()
  await menu.waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.re-select-menu'))
  assert.ok(await page.locator('.re-dialog').isVisible(), 'Esc 不得关闭弹窗')
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false')

  // Tab 离开时关闭，并放行默认焦点移动。
  await trigger.click()
  await menu.waitFor()
  await page.keyboard.press('Tab')
  await page.waitForFunction(() => !document.querySelector('.re-select-menu'))
  assert.notEqual(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '历史连接')
})

test('should close the select on outside click and on scroll', async () => {
  await open({ kind: 'ssh' })
  await expandAdvanced()
  await clickTrigger('通过跳板机')
  await page.locator('.re-select-menu').waitFor()
  await page.mouse.click(4, 4)
  await page.waitForFunction(() => !document.querySelector('.re-select-menu'))

  await clickTrigger('通过跳板机')
  await page.locator('.re-select-menu').waitFor()
  // Playwright 可能已把内容区滚到底，往回滚 40 才保证 scrollTop 真的变化并触发 scroll。
  await page.evaluate(() => {
    const body = document.querySelector('.re-dialog-body')
    body.scrollTop = body.scrollTop > 0 ? body.scrollTop - 40 : body.scrollTop + 40
  })
  await page.waitForFunction(() => !document.querySelector('.re-select-menu'))
})

test('should flip the select upward when the lower edge is too close', async () => {
  await open({ kind: 'ssh', height: 480 })
  await expandAdvanced()
  const trigger = page.locator('.re-select-trigger[aria-label="通过跳板机"]')
  await trigger.evaluate(element => element.scrollIntoView({ block: 'end' }))
  await page.waitForTimeout(120)
  const before = await trigger.boundingBox()
  await clickTrigger('通过跳板机', 'end')
  const menu = page.locator('.re-select-menu')
  await menu.waitFor()
  const after = await menu.boundingBox()
  assert.equal(await menu.getAttribute('data-flipped'), 'true', '下方空间不足时浮层应向上翻转')
  assert.ok(after.y + after.height <= before.y + 1, `翻转后浮层底边应在触发器上方（${after.y + after.height} vs ${before.y}）`)
})

test('should theme the select menu with the dark tokens', async () => {
  await open({ kind: 'ssh', dark: true })
  await page.locator('.re-select-trigger[aria-label="历史连接"]').click()
  const menu = page.locator('.re-select-menu')
  await menu.waitFor()
  const colors = await menu.evaluate(node => {
    const selected = node.querySelector('[aria-selected=true]')
    return {
      menu: getComputedStyle(node).backgroundColor,
      selected: selected ? getComputedStyle(selected).backgroundColor : '',
      radius: getComputedStyle(node).borderRadius,
    }
  })
  assert.notEqual(colors.menu, 'rgb(255, 255, 255)', '深色主题下浮层应为面板底色')
  assert.notEqual(colors.selected, colors.menu, '选中项应与浮层底色区分')
  assert.equal(colors.radius, '8px', '浮层圆角向浮动壳看齐')
})

test('should keep advanced options collapsed by default and remember the state while editing', async () => {
  await open({ kind: 'ssh' })
  const toggle = page.locator('.re-group-toggle')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', '高级选项默认收起')
  assert.equal(await page.locator('.re-select-trigger[aria-label="通过跳板机"]').count(), 0, '收起时不渲染跳板机选择')
  assert.equal(await page.getByLabel('跳板地址').count(), 0, '收起时不渲染跳板字段')
  // 收起态组：上内边距 12 + 组头 18 + 上边框 1（不再有卡片内边距）。
  const collapsed = await page.locator('.re-group[data-collapsed=true]').evaluate(node => node.getBoundingClientRect().height)
  assert.equal(collapsed, 31, '收起后的高级选项组高 31px')
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  await page.locator('.re-select-trigger[aria-label="通过跳板机"]').waitFor()
  // 同一次打开弹窗内切换认证方式，折叠状态不能被重置。
  await page.locator('input[type=radio]').nth(1).check()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true', '切换字段后应保持展开')
})

test('should summarise a configured jump host on the collapsed header', async () => {
  await open({ kind: 'ssh' })
  await expandAdvanced()
  await clickTrigger('通过跳板机')
  await page.getByRole('option', { name: '使用', exact: true }).click()
  await page.getByLabel('跳板地址').fill('bastion.example.com')
  await page.locator('.re-group-toggle').click()
  assert.equal(await page.locator('.re-group-toggle').getAttribute('aria-expanded'), 'false')
  const summary = await page.locator('.re-group-summary').textContent()
  assert.match(summary, /已配置跳板机/)
  assert.match(summary, /bastion\.example\.com/)
  assert.equal(await page.getByLabel('跳板地址').count(), 0, '收起后跳板字段再次隐藏')
})

test('should place the test result inline after the test button and keep the footer height', async () => {
  await open({ kind: 'ssh', result: 'error' })
  await page.getByLabel('主机地址').fill('127.0.0.1')
  const before = await page.locator('.re-dialog-foot').evaluate(node => node.getBoundingClientRect().height)
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.waitForSelector('.re-test-result[data-tone=error]')
  const info = await page.evaluate(() => {
    const result = document.querySelector('.re-test-result')
    const button = [...document.querySelectorAll('.re-dialog-foot button')].find(node => node.textContent === '测试连接')
    const text = result.querySelector('.re-test-text')
    return {
      next: button.nextElementSibling === result,
      inFoot: !!result.closest('.re-dialog-foot'),
      inBody: !!result.closest('.re-dialog-body'),
      tone: result.dataset.tone,
      title: result.getAttribute('title'),
      height: document.querySelector('.re-dialog-foot').getBoundingClientRect().height,
      text: text.textContent,
      overflow: getComputedStyle(text).textOverflow,
      nowrap: getComputedStyle(text).whiteSpace,
    }
  })
  assert.equal(info.next, true, '结果应紧跟测试按钮，成为同级节点')
  assert.equal(info.inFoot, true)
  assert.equal(info.inBody, false, '结果不能再放在内容区')
  assert.equal(info.tone, 'error')
  assert.equal(info.text, '服务器指纹已变化，连接已停止')
  assert.equal(info.title, null, '不再使用原生 title，详情由自绘浮层承担')
  assert.equal(info.height, before, '结果出现不应改变底栏高度')
  assert.equal(info.overflow, 'ellipsis')
  assert.equal(info.nowrap, 'nowrap')
  // 详情浮层：贴在底栏上方展开，四个边都不允许越出弹窗（曾因锚在文字入口上被左缘裁掉）。
  await page.locator('.re-test-result').hover()
  await page.waitForSelector('.re-test-detail')
  const popover = await page.evaluate(() => {
    const detail = document.querySelector('.re-test-detail').getBoundingClientRect()
    const dialog = document.querySelector('.re-dialog').getBoundingClientRect()
    const foot = document.querySelector('.re-dialog-foot').getBoundingClientRect()
    return {
      insideLeft: detail.left >= dialog.left, insideRight: detail.right <= dialog.right,
      aboveFoot: detail.bottom <= foot.top, footHeight: foot.height,
    }
  })
  assert.equal(popover.insideLeft, true, '详情浮层不能超出弹窗左缘')
  assert.equal(popover.insideRight, true, '详情浮层不能超出弹窗右缘')
  assert.equal(popover.aboveFoot, true, '详情浮层应在底栏上方')
  assert.equal(popover.footHeight, before, '展开详情不得改变底栏高度')
  await page.locator('.re-dialog-title').hover()
  await page.waitForTimeout(80)
  assert.equal(await page.locator('.re-test-detail').count(), 0, '移开后详情收起')
  // 指纹错误属于连接状态，不能留在「高级选项」或内容区里。
  const bodyText = await page.locator('.re-dialog-body').innerText()
  assert.doesNotMatch(bodyText, /指纹已变化/)
  // 注入超长文本后仍是单行省略，底栏高度不变。
  const long = await page.evaluate(() => {
    const text = document.querySelector('.re-test-text')
    text.textContent = '目标指纹已变化，连接已停止'.repeat(20)
    return {
      clipped: text.scrollWidth > text.clientWidth,
      height: document.querySelector('.re-dialog-foot').getBoundingClientRect().height,
    }
  })
  assert.equal(long.clipped, true, '超长结果应被截断')
  assert.equal(long.height, before, '长错误不得撑高底栏')
})

test('should show a neutral pending state then a lightweight success result', async () => {
  await open({ kind: 'ssh', result: 'slow' })
  await page.getByLabel('主机地址').fill('127.0.0.1')
  await page.getByRole('button', { name: '测试连接' }).click()
  const pending = page.locator('.re-test-result[data-tone=pending]')
  await pending.waitFor()
  assert.equal(await pending.locator('.re-test-text').textContent(), '测试中')
  await page.waitForFunction(() => document.querySelector('.re-test-result')?.dataset.tone === 'success', null, { timeout: 4000 })
  const success = await page.locator('.re-test-result').evaluate(node => ({
    text: node.querySelector('.re-test-text').textContent,
    popover: node.querySelectorAll('.re-test-detail').length,
    focusable: node.hasAttribute('tabindex'),
    color: getComputedStyle(node).color,
  }))
  assert.match(success.text, /^连接正常 · \d+(?:ms|s)$/, '成功态只给耗时')
  assert.equal(success.popover, 0, '成功态没有技术信息，不挂浮层')
  assert.equal(success.focusable, false, '没有详情时不进入 Tab 顺序')
  assert.equal(success.color, 'rgb(31, 122, 69)', '成功态用语义绿')
})

test('should reveal details on hover, focus or tap without a clickable entry', async () => {
  await open({ kind: 'ssh', result: 'error' })
  await page.getByLabel('主机地址').fill('127.0.0.1')
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.waitForSelector('.re-test-result[data-tone=error]')
  assert.equal(await page.getByText('技术详情').count(), 0, '不再保留可点的「技术详情」文字入口')
  // 悬停 200ms 后才弹出：先确认延迟窗口内不弹，再等浮层出现。
  await page.locator('.re-test-result').hover()
  await page.waitForTimeout(80)
  assert.equal(await page.locator('.re-test-detail').count(), 0, '悬停延迟内不应弹出')
  await page.waitForSelector('.re-test-detail')
  const detail = await page.locator('.re-test-detail').evaluate(node => ({
    full: node.textContent.includes('HOST_KEY_CHANGED'),
    maxHeight: getComputedStyle(node).maxHeight,
    overflowY: getComputedStyle(node).overflowY,
  }))
  assert.equal(detail.full, true, '浮层应展示完整报文')
  assert.equal(detail.maxHeight, '180px', '浮层限高')
  assert.equal(detail.overflowY, 'auto', '超出限高在浮层内部滚动')
  // 注入更长的报文验证限高后的内部滚动（当前报文本身还在 180px 以内）。
  const scrolled = await page.locator('.re-test-detail').evaluate(node => {
    node.textContent = '长报文 '.repeat(400)
    return node.scrollHeight > node.clientHeight
  })
  assert.equal(scrolled, true, '长报文应触发内部滚动')
  // 移开即收起。
  await page.locator('.re-dialog-title').hover()
  await page.waitForTimeout(80)
  assert.equal(await page.locator('.re-test-detail').count(), 0, '移开后详情收起')
  // 键盘：焦点进入即显示，Esc 只关浮层并保留焦点。
  await page.locator('.re-test-result').focus()
  await page.waitForSelector('.re-test-detail')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.re-test-detail').count(), 0, 'Esc 应关闭浮层')
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('re-test-result')), true, 'Esc 后焦点仍在结果上')
  assert.equal(await page.locator('.re-dialog').count(), 1, 'Esc 不应把弹窗一起关掉')
  // 触屏没有 hover：点按同样能弹出。
  await page.locator('.re-test-result').click()
  await page.waitForSelector('.re-test-detail')
})

test('should confirm a fingerprint change explicitly and retest only after the checkbox', async () => {
  await open({ kind: 'ssh', result: 'hostkey', height: 900 })
  await page.getByLabel('主机地址').fill('10.0.0.2')
  const before = await page.locator('.re-dialog-foot').evaluate(node => node.getBoundingClientRect().height)
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.waitForSelector('.re-test-result[data-tone=error]')
  const footer = await page.locator('.re-dialog-foot').evaluate(node => node.getBoundingClientRect().height)
  assert.equal(footer, before, '指纹变化的红字仍留在底栏，高度不跳')
  const adjacent = await page.evaluate(() => document.querySelector('.re-test-result')?.nextElementSibling?.textContent)
  assert.equal(adjacent, '查看并确认', '确认入口紧跟结果，不另起一行')

  await page.getByRole('button', { name: '查看并确认' }).click()
  await page.waitForSelector('.re-hostkey')
  const panel = await page.evaluate(() => {
    const root = document.querySelector('.re-hostkey')
    const fingerprints = [...root.querySelectorAll('.re-hostkey-fp')]
    const confirm = [...root.querySelectorAll('button')].find(node => node.textContent.startsWith('确认并重试'))
    const fpStyle = getComputedStyle(fingerprints[0])
    return {
      text: root.textContent,
      known: fingerprints[0].getAttribute('data-kind'),
      received: fingerprints[1].getAttribute('data-kind'),
      fpText: fingerprints.map(node => node.textContent),
      title: fingerprints.map(node => node.getAttribute('title')),
      font: fpStyle.fontFamily,
      whiteSpace: fpStyle.whiteSpace,
      wordBreak: fpStyle.wordBreak,
      textOverflow: fpStyle.textOverflow,
      disabled: confirm.disabled,
      forms: root.querySelectorAll('form').length,
    }
  })
  assert.ok(panel.text.includes(KNOWN_FP), '旧指纹完整展示')
  assert.ok(panel.text.includes(RECEIVED_FP), '新指纹完整展示')
  assert.deepEqual(panel.fpText, [KNOWN_FP, RECEIVED_FP])
  assert.deepEqual(panel.title, [null, null], '指纹不靠原生 title 补全')
  assert.equal(panel.known, 'known')
  assert.equal(panel.received, 'received')
  assert.ok(panel.font.includes('monospace'), '指纹使用等宽字体')
  assert.equal(panel.whiteSpace, 'pre-wrap')
  assert.equal(panel.wordBreak, 'break-all')
  assert.notEqual(panel.textOverflow, 'ellipsis', '指纹不被省略号截断')
  assert.equal(panel.disabled, true, '未勾选时确认按钮禁用')
  assert.equal(panel.forms, 0, '没有可绕过的表单提交')
  assert.ok(!panel.text.includes('忽略') && !panel.text.includes('不再询问'), '不提供忽略或全局免问')
  assert.equal(await page.evaluate(() => window.__trustRequests), undefined, '只展示不信任')
  await page.locator('.re-hostkey button', { hasText: '确认并重试' }).click({ force: true })
  assert.equal(await page.evaluate(() => window.__trustRequests), undefined, '未勾选时强制点击也不能提交')

  await page.locator('.re-hostkey input[type=checkbox]').check()
  assert.equal(await page.locator('.re-hostkey button', { hasText: '确认并重试' }).isDisabled(), false)
  await page.locator('.re-hostkey button', { hasText: '确认并重试' }).click()
  await page.waitForSelector('.re-test-result[data-tone=success]')
  const done = await page.evaluate(() => ({ requests: window.__trustRequests, tests: window.__testCalls, panel: !!document.querySelector('.re-hostkey') }))
  assert.deepEqual(done.requests, [{ host: '10.0.0.2', port: 22, user: 'ops', fingerprint: RECEIVED_FP }])
  assert.equal(done.tests, 2, '确认成功后自动重跑测试')
  assert.equal(done.panel, false, '成功后收起面板')
})

test('should keep the confirmation panel open when the host rejects a stale fingerprint', async () => {
  await open({ kind: 'ssh', result: 'hostkey', trust: 'fail', height: 900 })
  await page.getByLabel('主机地址').fill('10.0.0.2')
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.waitForSelector('.re-test-result[data-tone=error]')
  await page.getByRole('button', { name: '查看并确认' }).click()
  await page.locator('.re-hostkey input[type=checkbox]').check()
  await page.locator('.re-hostkey button', { hasText: '确认并重试' }).click()
  await page.waitForSelector('.re-hostkey-error')
  const info = await page.evaluate(() => ({ error: document.querySelector('.re-hostkey-error').textContent, tests: window.__testCalls, trusted: !!window.__trusted }))
  assert.equal(info.error, '指纹确认已失效，请重新测试连接')
  assert.equal(info.tests, 1, '被拒绝时不重跑测试')
  assert.equal(info.trusted, false, '伪造/过期指纹没有写入信任')
})

test('should mark a changed jump host in the confirmation panel', async () => {
  await open({ kind: 'ssh', result: 'hostkey', hop: 'jump', height: 900 })
  await page.getByLabel('主机地址').fill('10.0.0.2')
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.waitForSelector('.re-test-result[data-tone=error]')
  await page.getByRole('button', { name: '查看并确认' }).click()
  await page.waitForSelector('.re-hostkey')
  const text = await page.locator('.re-hostkey').textContent()
  assert.ok(text.includes('跳板机'), '明确标出变化的是跳板机')
  assert.ok(text.includes('jumper@jump.example.com:2222'), '展示跳板机的真实身份')
})

test('should offer the same fingerprint confirmation in the docker dialog', async () => {
  await open({ kind: 'docker', result: 'hostkey', height: 900 })
  await page.getByLabel('主机地址').fill('10.0.0.2')
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.waitForSelector('.re-test-result[data-tone=error]')
  assert.equal(await page.getByRole('button', { name: '查看并确认' }).count(), 1)
  await page.getByRole('button', { name: '查看并确认' }).click()
  await page.waitForSelector('.re-hostkey')
  assert.ok((await page.locator('.re-hostkey').textContent()).includes(RECEIVED_FP))
})

test('should inline the docker test result beside the same footer button', async () => {
  await open({ kind: 'docker', result: 'error' })
  await page.getByLabel('主机地址').fill('127.0.0.1')
  const before = await page.locator('.re-dialog-foot').evaluate(node => node.getBoundingClientRect().height)
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.waitForSelector('.re-test-result[data-tone=error]')
  const info = await page.evaluate(() => {
    const result = document.querySelector('.re-test-result')
    const button = [...document.querySelectorAll('.re-dialog-foot button')].find(node => node.textContent === '测试连接')
    const text = result.querySelector('.re-test-text')
    return {
      next: button.nextElementSibling === result,
      inBody: !!result.closest('.re-dialog-body'),
      text: text.textContent,
      title: result.getAttribute('title'),
      overflow: getComputedStyle(text).textOverflow,
      height: document.querySelector('.re-dialog-foot').getBoundingClientRect().height,
    }
  })
  assert.equal(info.next, true, 'Docker 结果也应紧跟测试按钮')
  assert.equal(info.inBody, false, 'Docker 结果不再留在内容区')
  assert.equal(info.text, '服务器指纹已变化，连接已停止')
  assert.equal(info.title, null, 'Docker 也不使用原生 title')
  assert.equal(info.overflow, 'ellipsis')
  assert.equal(info.height, before, 'Docker 底栏高度不随结果变化')
  // 同一套悬停交互。
  await page.locator('.re-test-result').hover()
  await page.waitForSelector('.re-test-detail')
  assert.ok((await page.locator('.re-test-detail').textContent()).includes('HOST_KEY_CHANGED'))
})

test('should keep both connector lines when the host strips the theme variables', async () => {
  await open({ kind: 'ssh' })
  // 模拟宿主丢掉 <style> 注入、内联令牌也不生效：线仍必须由 var() 的字面量兜底画出来。
  const lines = await page.evaluate(() => {
    const root = document.getElementById('root')
    for (const token of ['--re-line', '--re-group-line', '--re-field-line', '--re-border-soft']) root.style.removeProperty(token)
    const ctl = document.querySelector('.re-ctl')
    const groups = document.querySelectorAll('.re-group')
    const ctlStyle = getComputedStyle(ctl), groupStyle = getComputedStyle(groups[1])
    return {
      field: [ctlStyle.borderBottomWidth, ctlStyle.borderBottomStyle, ctlStyle.borderBottomColor].join(' '),
      rule: [groupStyle.borderTopWidth, groupStyle.borderTopStyle, groupStyle.borderTopColor].join(' '),
    }
  })
  assert.equal(lines.field, '1px solid rgb(223, 229, 236)', '字段底线应有字面量兜底')
  assert.equal(lines.rule, '1px solid rgb(211, 218, 227)', '模块分界线应有字面量兜底')
})
