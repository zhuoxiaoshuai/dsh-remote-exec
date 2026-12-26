import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 真实渲染断言：无头浏览器里跑 V3 FilesPanel，量双栏布局、顶部页签、资源管理器式本地窗格、
 * 远程路径 Linux 式 Tab 补全、右键菜单、双击/拖拽发送、冲突确认与窄栏/暗色主题。
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const req = createRequire(path.join(ROOT, 'package.json'))
const { chromium } = req('playwright')
const { themeCss } = await import(`file:///${ROOT.replace(/\\/g, '/')}/src/client/theme.ts`)

const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const ts = p => stripTypeScriptTypes(read(p))
const FILES = {}
for (const file of [
  'src/client/files-workspace.ts',
  'src/client/files-panel.ts', 'src/client/file-row.ts', 'src/client/file-kind.ts', 'src/client/file-sort.ts',
  'src/client/tree-row-kit.ts', 'src/client/connection-tree-model.ts', 'src/client/connection-tree-menu.ts',
  'src/client/connection-tree-popover.ts', 'src/client/connection-tree-icons.ts', 'src/client/dialog-kit.ts',
  'src/client/dialog-metrics.ts', 'src/client/use-dismiss.ts', 'src/client/icons/contract.ts', 'src/client/icons/tree.ts',
  'src/client/icons/file-kinds.ts', 'src/client/icons/generated.ts', 'src/client/icons/index.ts', 'src/client/path-input.ts',
  'src/client/path-complete.ts', 'src/client/ui.ts', 'src/client/theme.ts', 'src/client/file-transfer.ts',
  'src/client/file-zip.ts', 'src/client/socket-url.ts', 'src/client/files-icons.ts', 'src/client/file-format.ts',
  'src/client/file-errors.ts', 'src/client/file-context-menu.ts', 'src/client/file-conflict-dialog.ts',
  'src/client/file-transfer-list.ts', 'src/client/local-files.ts', 'src/client/local-files-pane.ts',
  'src/client/body-drag.ts', 'src/files/local-contracts.ts',
]) FILES[`/${file}`] = ts(file)
const VENDOR = {
  '/vendor/react.js': read('node_modules/react/umd/react.development.js'),
  '/vendor/react-dom.js': read('node_modules/react-dom/umd/react-dom.development.js'),
  '/vendor/react-esm.js': "const R=window.React;export default R;export const {createElement,useState,useEffect,useRef,useImperativeHandle,useId,useCallback,useMemo,createContext,useContext,Fragment,Children,cloneElement,forwardRef,memo,useLayoutEffect}=R",
  '/vendor/react-dom-client.js': 'const R=window.ReactDOM;export const createRoot=R.createRoot;export const hydrateRoot=R.hydrateRoot',
}

const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#fff}body{font-family:"Segoe UI",system-ui,sans-serif}
.remote-shell-root{position:fixed;inset:0}
${themeCss}
</style></head><body><div class="remote-shell-root" id="root"></div>
<script src="/vendor/react.js"></script><script src="/vendor/react-dom.js"></script>
<script type="importmap">{"imports":{"react":"/vendor/react-esm.js","react-dom/client":"/vendor/react-dom-client.js"}}</script>
<script type="module" src="/main.js"></script></body></html>`

const MAIN = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { FilesWorkspace } from '/src/client/files-workspace.ts'

const params = new URLSearchParams(location.search)
const caps = params.get('caps') === 'readonly'
  ? { supported: true, read: true, write: false, mkdir: false, rename: false, remove: false }
  : { supported: true, read: true, write: true, mkdir: true, rename: true, remove: true }
const calls = globalThis.__calls = []
const localHandlers = globalThis.__localHandlers = {}
const remoteHandlers = globalThis.__remoteHandlers = {}
const terminalPaths = globalThis.__terminalPaths = []
const tasks = globalThis.__tasks = {}
let seq = 0
const t0 = 1700000000000
const fileEntry = (path, size = 3, ext = 'txt') => ({
  name: path.split('/').pop(), path, type: 'file', size, mtimeMs: t0,
  typeLabel: ext === 'txt' ? '文本文档' : ext === 'md' ? 'Markdown 文件' : '日志文件', ext,
})
const dirEntry = path => ({ name: path.split('/').pop(), path, type: 'directory', size: 0, mtimeMs: t0, typeLabel: '文件夹' })
const localEntries = {
  '/home/user': [
    dirEntry('/home/user/docs'), dirEntry('/home/user/sub'),
    fileEntry('/home/user/demo.txt', 3), fileEntry('/home/user/local-only.txt', 5),
    fileEntry('/home/user/drag-in.txt', 6),
  ],
  '/home/user/docs': [fileEntry('/home/user/docs/readme.md', 4, 'md')],
  '/home/user/sub': [fileEntry('/home/user/sub/nested.txt', 2)],
  '/home': [dirEntry('/home/user')],
  '/': [dirEntry('/home')],
}
const localParents = {
  'computer://': null, '/home/user': '/home', '/home': '/', '/': null,
  '/home/user/docs': '/home/user', '/home/user/sub': '/home/user', 'C:\\\\': null,
}
const localName = path => path === '/' ? '/' : path === 'computer://' ? '此电脑' : path.split('/').filter(Boolean).pop()
const localListing = raw => {
  const target = raw === 'computer://' ? raw : (String(raw).replace(/\\/+$/, '') || '/')
  if (target === 'computer://') {
    return { path: 'computer://', name: '此电脑', parent: null, writable: false, entries: [{ name: 'C:', path: 'C:\\\\', type: 'drive', size: 0, mtimeMs: 0, typeLabel: '本地磁盘' }] }
  }
  if (target === 'C:\\\\') return { path: 'C:\\\\', name: 'C:', parent: null, writable: true, entries: [] }
  const entries = localEntries[target]
  if (!entries) throw new Error('FILE_NOT_FOUND: 目录不存在')
  return { path: target, name: localName(target), parent: localParents[target] ?? null, writable: true, entries }
}
const remoteEntries = raw => {
  const target = String(raw || '/').replace(/\\/+$/, '') || '/'
  if (target === '/') return [dirEntry('/demo-dir'), dirEntry('/docs'), fileEntry('/demo.txt', 12), fileEntry('/old.log', 9, 'log')]
  if (target === '/demo-dir') return [fileEntry('/demo-dir/child.txt', 2)]
  if (target === '/docs') return [fileEntry('/docs/guide.md', 4, 'md')]
  return []
}
const upstreamSource = values => {
  const first = values.paths && values.paths[0]
  if (!first) return '/'
  const head = first.slice(0, first.lastIndexOf('/'))
  return head || '/'
}
const preparedTask = (values, id) => {
  const upload = values.action === 'upload'
  const items = (upload ? values.paths : values.paths).map(p => ({
    path: upload ? (values.targetDir.replace(/\\/+$/, '') + '/' + p.split('/').filter(Boolean).pop()) : p,
    type: 'file', status: 'running', bytes: 0, total: 3,
  }))
  const task = {
    id, serviceId: values.serviceId, phase: 'running', bytes: 0, total: items.length * 3, totalItems: items.length,
    request: upload ? { action: 'prepareUpload', path: values.targetDir } : { action: 'prepareDownloadSet', paths: values.paths },
    items,
  }
  tasks[id] = task
  return { result: { task, meta: { direction: upload ? 'upload' : 'download', target: values.targetDir, source: upload ? '/home/user' : upstreamSource(values) } } }
}
const defaultLocal = async values => {
  const action = values.action
  if (action === 'roots') return { result: { home: '/home/user', computerPath: 'computer://', shellSupported: true } }
  if (action === 'list') return { result: localListing(values.path) }
  if (action === 'icons') return { result: { icons: {} } }
  if (action === 'open' || action === 'reveal' || action === 'properties') return { result: { success: true } }
  if (action === 'pickDirectory') return { result: { path: null } }
  if (action === 'upload' || action === 'download') return preparedTask(values, action + '-' + (++seq))
  if (action === 'retry') return preparedTask(values, action + '-' + (++seq))
  throw new Error('unexpected local action ' + action)
}
const defaultRemote = async values => {
  const action = values.action
  if (action === 'capabilities') return { result: { capabilities: caps } }
  if (action === 'list') return { result: { entries: remoteEntries(values.path), capabilities: caps } }
  if (action === 'task') return { result: { task: tasks[values.taskId] } }
  if (action === 'cancel') {
    const current = tasks[values.taskId]
    if (!current) return { result: { success: true } }
    const next = { ...current, phase: 'settled', outcome: 'cancelled', items: current.items.map(item => ({ ...item, status: 'cancelled' })) }
    tasks[values.taskId] = next
    return { result: { task: next } }
  }
  if (action === 'readText') return { result: { text: 'demo', version: 'v1', generation: 1, targetRevision: 'r1' } }
  return { result: {} }
}
globalThis.__defaultLocal = defaultLocal
globalThis.__defaultRemote = defaultRemote
if (params.get('localShell') === '0') localHandlers.roots = async () => ({ result: { home: '/home/user', computerPath: 'computer://', shellSupported: false } })
if (params.get('failRoots') === '1') {
  let failed = false
  localHandlers.roots = () => {
    if (!failed) { failed = true; return Promise.reject(new Error('与 DSH 的连接已断开，正在恢复')) }
    return defaultLocal({ action: 'roots' })
  }
}
const request = async (type, values) => {
  const action = values && values.action
  calls.push([type, values])
  if (type === 'local-files-request') {
    if (Object.hasOwn(localHandlers, action)) return localHandlers[action](values)
    return defaultLocal(values)
  }
  if (type === 'files-request') {
    if (Object.hasOwn(remoteHandlers, action)) return remoteHandlers[action](values)
    return defaultRemote(values)
  }
  return { result: {} }
}
globalThis.__deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
globalThis.__copyText = ''
try {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { globalThis.__copyText = text } } })
} catch {}
const root = createRoot(document.getElementById('root'))
let activeServiceId = 's'
let connected = params.get('connected') !== '0'
const services = [{ id: 's' }, { id: 's2' }]
const panel = () => React.createElement(FilesWorkspace, {
  services, activeServiceId, visible: true,
  connected, request,
  onGoToTerminal: (_serviceId, target) => terminalPaths.push(target),
})
globalThis.__setConnected = value => { connected = value; root.render(panel()) }
globalThis.__switchService = value => { activeServiceId = value; root.render(panel()) }
globalThis.__unmount = () => root.render(null)
root.render(panel())
`

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return }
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
  if (!body) { response.writeHead(404); response.end('not found'); return }
  response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
  response.end(body)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
} catch {
  browser = await chromium.launch({ headless: true })
}
const page = await browser.newPage({ viewport: { width: 1260, height: 800 } })
page.setDefaultTimeout(12000)
page.on('pageerror', error => console.error('[files-toolbar pageerror]', error.message))
page.on('console', message => { if (message.type() === 'error') console.error('[files-toolbar console]', message.text()) })
page.on('response', response => { if (response.status() >= 400) console.error('[files-toolbar http]', response.status(), response.url()) })

const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const open = async ({ caps = 'all', dark = false, connected = true, localShell = true } = {}) => {
  await page.setViewportSize({ width: 1260, height: 800 })
  await page.goto('about:blank')
  await page.goto(`${base}/?caps=${caps}&connected=${connected ? '1' : '0'}&localShell=${localShell ? '1' : '0'}`)
  await page.waitForSelector('section[aria-label="文件传输"]')
  if (connected) {
    await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="远程文件"] [data-loaded="true"]'))
    await page.waitForFunction(() => document.querySelector('section[aria-label="本地文件"] [data-loaded="true"]'))
  } else {
    await page.waitForFunction(() => document.querySelector('section[aria-label="本地文件"] [data-loaded="true"]'))
  }
  if (dark) await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  await settle()
}
const shot = async name => {
  const dir = process.env.FILES_TOOLBAR_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await page.locator('section[aria-label="文件传输"]').screenshot({ path: path.join(dir, `${name}.png`) })
}
const localRow = name => page.locator('section[aria-label="本地文件"] .re-file-row').filter({ hasText: name })
const remoteRow = name => page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-file-row').filter({ hasText: name })
const callsFor = (type, action) => page.evaluate(([type, action]) => globalThis.__calls.filter(call => call[0] === type && call[1]?.action === action).map(call => call[1]), [type, action])
const remoteInput = () => page.getByRole('textbox', { name: '远程路径' })
const openMenu = async locator => {
  await locator.click({ button: 'right' })
  await page.waitForSelector('[role="menu"]')
}
const menuLabels = () => page.evaluate(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map(item => item.getAttribute('aria-label')))

after(async () => {
  await browser?.close()
  server.close()
})

test('renders V3 panes with top tabs, compact 26/30/21/27 metrics, ../ first rows and empty 32px transfer bar', async () => {
  await open()
  const layout = await page.evaluate(() => {
    const root = document.querySelector('section[aria-label="文件传输"]')
    const local = root.querySelector('section[aria-label="本地文件"]')
    const remote = root.querySelector('[data-files-active="true"] section[aria-label="远程文件"]')
    const rect = element => element.getBoundingClientRect()
    const round = value => Math.round(value * 100) / 100
    const firstRow = pane => pane.querySelector('.re-list-scroll').firstElementChild
    const localHead = local.querySelector('.re-pane-head')
    const remoteHead = remote.querySelector('.re-pane-head')
    const transfer = root.querySelector('[data-files-active="true"] section[aria-label="传输列表"]')
    return {
      tabs: [...root.querySelectorAll('.re-pane-tab')].filter(tab => tab.offsetParent !== null).map(tab => tab.textContent.trim()),
      localHead: round(rect(localHead).height), remoteHead: round(rect(remoteHead).height),
      localTabs: round(rect(localHead.querySelector('.re-pane-tabs')).height),
      localToolbar: round(rect(localHead.querySelector('.re-pane-toolbar')).height),
      remoteTabs: round(rect(remoteHead.querySelector('.re-pane-tabs')).height),
      remoteToolbar: round(rect(remoteHead.querySelector('.re-pane-toolbar')).height),
      localHeader: round(rect(local.querySelector('.re-table-head')).height),
      remoteHeader: round(rect(remote.querySelector('.re-table-head')).height),
      localRow: round(rect(local.querySelector('.re-list-scroll .re-file-row')).height),
      remoteRow: round(rect(remote.querySelector('.re-list-scroll .re-file-row')).height),
      localUp: firstRow(local).getAttribute('data-path'),
      remoteUp: firstRow(remote).getAttribute('data-path'),
      localUpText: firstRow(local).textContent.trim(),
      remoteUpText: firstRow(remote).textContent.trim(),
      remoteUpDisabled: firstRow(remote).getAttribute('aria-disabled'),
      localUpDisabled: firstRow(local).getAttribute('aria-disabled'),
      localWidth: round(rect(local).width), remoteWidth: round(rect(remote).width),
      localLeft: round(rect(local).left), remoteLeft: round(rect(remote).left),
      transferHeight: round(rect(transfer).height),
      transferText: transfer.textContent,
      localHeaders: [...local.querySelectorAll('.re-table-head .re-th')].map(node => node.textContent.replace(/[↑↓]/g, '')),
      remoteHeaders: [...remote.querySelectorAll('.re-table-head .re-th')].map(node => node.textContent.replace(/[↑↓]/g, '')),
      localNames: [...local.querySelectorAll('.re-file-row .re-file-name')].map(node => node.textContent),
      remoteNames: [...remote.querySelectorAll('.re-file-row .re-file-name')].map(node => node.textContent),
      checkboxes: root.querySelectorAll('input[type="checkbox"]').length,
      rootText: root.textContent,
      overflow: root.scrollWidth - root.clientWidth,
      remoteButtons: [...remote.querySelectorAll('.re-pane-toolbar button')].map(button => button.textContent.trim() || button.getAttribute('aria-label')),
      inputHeight: round(rect(root.querySelector('input[aria-label="远程路径"]')).height),
    }
  })
  assert.deepEqual(layout.tabs, ['本地', '远程'])
  assert.equal(layout.localHead, 56)
  assert.equal(layout.remoteHead, 56)
  assert.equal(layout.localTabs, 26)
  assert.equal(layout.remoteTabs, 26)
  assert.equal(layout.localToolbar, 30)
  assert.equal(layout.remoteToolbar, 30)
  assert.equal(layout.localHeader, 21)
  assert.equal(layout.remoteHeader, 21)
  assert.equal(layout.localRow, 27)
  assert.equal(layout.remoteRow, 27)
  assert.equal(layout.localUp, '../')
  assert.equal(layout.remoteUp, '../')
  assert.match(layout.localUpText, /^\.\.\/$/)
  assert.match(layout.remoteUpText, /^\.\.\/$/)
  assert.equal(layout.localUpDisabled, null, '主目录仍有上一级，本地 ../ 应可用')
  assert.equal(layout.remoteUpDisabled, 'true', '根目录无上一级，远程 ../ 应禁用')
  assert.ok(layout.localLeft < layout.remoteLeft, '本地窗格应在左，远程窗格应在右')
  assert.ok(Math.abs(layout.localWidth - layout.remoteWidth) <= 1, '两栏应等宽')
  assert.equal(layout.transferHeight, 32)
  assert.match(layout.transferText, /传输列表暂无传输任务/)
  assert.deepEqual(layout.localHeaders, ['名称', '大小', '类型', '修改时间'])
  assert.deepEqual(layout.remoteHeaders, ['名称', '大小', '修改时间', '权限'])
  assert.deepEqual(layout.localNames, ['../', 'docs', 'sub', 'demo.txt', 'drag-in.txt', 'local-only.txt'])
  assert.deepEqual(layout.remoteNames, ['../', 'demo-dir', 'docs', 'demo.txt', 'old.log'])
  assert.equal(layout.checkboxes, 0, '资源管理器式窗格不再使用勾选框')
  assert.doesNotMatch(layout.rootText, /选择文件夹|上传目录|上传文件到|远程·|还没有选择本地文件/)
  assert.equal(layout.overflow, 0)
  assert.equal(layout.inputHeight, 24)
  assert.deepEqual(layout.remoteButtons, ['前往', '刷新', '新建目录'])
  await shot('v3-main-light')
})

test('browses both panes and implements Linux-style remote Tab completion that fills without navigating', async () => {
  await open()
  await localRow('docs').dblclick()
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-name')].some(node => node.textContent === 'readme.md'))
  assert.match(await page.locator('section[aria-label="本地文件"] .re-crumbs').innerText(), /user/)
  assert.equal(await page.locator('section[aria-label="本地文件"] .re-row-up').getAttribute('aria-disabled'), null)
  await page.locator('section[aria-label="本地文件"] .re-row-up').click()
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-name')].some(node => node.textContent === 'local-only.txt'))
  assert.equal(await page.getByRole('button', { name: '后退' }).isEnabled(), true)

  const listPaths = () => callsFor('files-request', 'list').then(calls => calls.map(call => call.path.replace(/\/+$/, '') || '/'))
  const input = remoteInput()
  await input.focus()
  await input.fill('/d')
  await input.press('Tab')
  await page.waitForFunction(() => document.querySelector('input[aria-label="远程路径"]')?.value === '/demo-dir/')
  await page.waitForSelector('[role="listbox"][aria-label="路径补全"]')
  assert.equal(await page.locator('[role="option"]').count(), 2)
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[role="option"]')].map(node => node.getAttribute('title'))), ['/demo-dir/', '/docs/'])
  assert.equal((await listPaths()).includes('/demo-dir'), false, 'Tab 填入候选不应跳转目录')
  assert.equal((await listPaths()).includes('/docs'), false)
  await input.press('Tab')
  await page.waitForFunction(() => document.querySelector('input[aria-label="远程路径"]')?.value === '/docs/')
  await input.press('Shift+Tab')
  await page.waitForFunction(() => document.querySelector('input[aria-label="远程路径"]')?.value === '/demo-dir/')
  assert.equal(await page.locator('[role="listbox"][aria-label="路径补全"]').count(), 1, 'Tab 循环后候选浮层应保持')
  assert.equal((await listPaths()).filter(p => p === '/demo-dir' || p === '/docs').length, 0)
  await input.press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-files-active="true"] section[aria-label="远程文件"] .re-file-name')].some(node => node.textContent === 'child.txt'))
  assert.equal(await remoteInput().inputValue(), '/demo-dir')
  assert.equal((await listPaths()).includes('/demo-dir'), true)
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="远程文件"] .re-row-up')?.getAttribute('aria-disabled') === null)
  await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-row-up').click()
  await page.waitForFunction(() => [...document.querySelectorAll('[data-files-active="true"] section[aria-label="远程文件"] .re-file-name')].some(node => node.textContent === 'old.log'))

  await remoteInput().fill('/d')
  await page.waitForSelector('[role="listbox"][aria-label="路径补全"]')
  const navBefore = (await listPaths()).filter(p => p === '/docs').length
  await page.getByRole('option', { name: '/docs/' }).click()
  assert.equal(await remoteInput().inputValue(), '/docs/')
  assert.equal(await page.locator('[role="listbox"][aria-label="路径补全"]').count(), 0)
  assert.equal((await listPaths()).filter(p => p === '/docs').length, navBefore, '点击候选只填值不跳转')
  await page.getByRole('button', { name: '前往' }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('[data-files-active="true"] section[aria-label="远程文件"] .re-file-name')].some(node => node.textContent === 'guide.md'))
  assert.equal(await remoteInput().inputValue(), '/docs')

  await remoteInput().fill('/d')
  await page.waitForSelector('[role="listbox"][aria-label="路径补全"]')
  await remoteInput().press('ArrowDown')
  assert.equal(await page.locator('[role="option"][aria-selected="true"]').getAttribute('title'), '/demo-dir/')
  await remoteInput().press('Enter')
  await page.waitForFunction(() => document.querySelector('input[aria-label="远程路径"]')?.value === '/demo-dir/')
  assert.equal(await page.locator('[role="listbox"][aria-label="路径补全"]').count(), 0)
  assert.equal((await listPaths()).filter(p => p === '/demo-dir').length, 1, '高亮候选 Enter 只填值')
  await remoteInput().press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-files-active="true"] section[aria-label="远程文件"] .re-file-name')].some(node => node.textContent === 'child.txt'))
  assert.equal((await listPaths()).filter(p => p === '/demo-dir').length, 2)
})

test('edits the local path from breadcrumbs and restores the previous directory on Esc after a failed jump', async () => {
  await open()
  const crumbs = page.locator('section[aria-label="本地文件"] .re-crumbs')
  await crumbs.click({ position: { x: 160, y: 10 } })
  const input = page.getByRole('textbox', { name: '本地路径' })
  await input.waitFor()
  assert.equal(await input.inputValue(), '/home/user')
  await input.fill('/home/user/docs')
  await input.press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-name')].some(node => node.textContent === 'readme.md'))
  assert.equal(await page.locator('input[aria-label="本地路径"]').count(), 0)

  await crumbs.click({ position: { x: 160, y: 10 } })
  await input.waitFor()
  await input.fill('/missing-dir')
  await input.press('Enter')
  await page.waitForSelector('section[aria-label="本地文件"] .re-list-error')
  assert.match(await page.locator('section[aria-label="本地文件"] .re-list-error').innerText(), /目录不存在|不存在/)
  assert.equal(await input.inputValue(), '/missing-dir')
  assert.equal(await input.getAttribute('data-invalid'), 'true')
  await input.press('Escape')
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-name')].some(node => node.textContent === 'readme.md'))
  assert.equal(await page.locator('input[aria-label="本地路径"]').count(), 0)
  assert.equal(await page.locator('section[aria-label="本地文件"] .re-list-error').count(), 0)
})

test('exposes V3 context menus with expected ordering, shell actions and capability gating', async () => {
  await open()
  await openMenu(remoteRow('demo.txt'))
  const remoteMenu = await page.evaluate(() => {
    const element = document.querySelector('[role="menu"]')
    const items = [...element.querySelectorAll('[role="menuitem"]')].map(button => ({
      label: button.getAttribute('aria-label'), height: Math.round(button.getBoundingClientRect().height), color: getComputedStyle(button).color,
    }))
    return { items, separators: element.querySelectorAll('[role="separator"]').length }
  })
  assert.deepEqual(remoteMenu.items.map(item => item.label), ['发送到左侧（1 项）', '编辑', '重命名', '删除', '转到命令行'])
  assert.equal(remoteMenu.separators, 2)
  for (const item of remoteMenu.items) assert.equal(item.height, 26)
  assert.notEqual(remoteMenu.items[3].color, remoteMenu.items[0].color, '删除项应使用危险色')
  await shot('v3-remote-menu')
  await page.getByRole('menuitem', { name: '转到命令行' }).click()
  assert.deepEqual(await page.evaluate(() => globalThis.__terminalPaths), ['/'])
  await remoteRow('demo-dir').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '转到命令行' }).click()
  assert.deepEqual(await page.evaluate(() => globalThis.__terminalPaths), ['/', '/demo-dir'])

  await openMenu(localRow('local-only.txt'))
  const localMenu = await page.evaluate(() => {
    const element = document.querySelector('[role="menu"]')
    const items = [...element.querySelectorAll('[role="menuitem"]')].map(button => ({ label: button.getAttribute('aria-label'), height: Math.round(button.getBoundingClientRect().height) }))
    return { items, separators: element.querySelectorAll('[role="separator"]').length }
  })
  assert.deepEqual(localMenu.items.map(item => item.label), ['发送到右侧（1 项）', '打开', '在资源管理器中打开', '复制路径', '属性', '全选', '刷新'])
  assert.equal(localMenu.separators, 2)
  for (const item of localMenu.items) assert.equal(item.height, 26)
  await page.getByRole('menuitem', { name: '在资源管理器中打开' }).click()
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'local-files-request' && call[1]?.action === 'reveal'))
  assert.equal((await callsFor('local-files-request', 'reveal'))[0].path, '/home/user/local-only.txt')
  await openMenu(localRow('local-only.txt'))
  await page.getByRole('menuitem', { name: '复制路径' }).click()
  assert.equal(await page.evaluate(() => globalThis.__copyText), '/home/user/local-only.txt')

  await openMenu(localRow('demo.txt'))
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('[role="menu"]').count(), 0)
  assert.equal(await localRow('demo.txt').getAttribute('aria-selected'), 'true')

  await open({ caps: 'readonly' })
  assert.equal(await page.getByRole('button', { name: '新建目录' }).isDisabled(), true)
  await openMenu(remoteRow('demo.txt'))
  assert.equal(await page.getByRole('menuitem', { name: '发送到左侧（1 项）' }).isEnabled(), true, '只读连接仍可下载到本地')
  assert.equal(await page.getByRole('menuitem', { name: '重命名' }).isDisabled(), true)
  assert.equal(await page.getByRole('menuitem', { name: '重命名' }).getAttribute('title'), '当前连接不支持重命名')
  assert.equal(await page.getByRole('menuitem', { name: '删除' }).isDisabled(), true)
  assert.equal(await page.getByRole('menuitem', { name: '删除' }).getAttribute('title'), '当前连接不支持删除')
  await page.keyboard.press('Escape')
  await localRow('local-only.txt').dblclick()
  await page.waitForSelector('[data-files-active="true"] section[aria-label="远程文件"] .re-pane-error')
  assert.match(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-pane-error').innerText(), /只读/)
  assert.equal((await callsFor('local-files-request', 'upload')).length, 0)
})

test('double-click sends both ways, confirms name conflicts once and cancels late prepared uploads', async () => {
  await open()
  await localRow('demo.txt').dblclick()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /目标目录已有同名文件/)
  assert.match(await dialog.innerText(), /\/\s*中已存在 1 个与所选同名的条目/)
  assert.match(await dialog.innerText(), /demo\.txt/)
  assert.match(await dialog.innerText(), /远端 12 B · 本地 3 B/)
  assert.match(await dialog.innerText(), /跳过会保留远端原内容，只上传其余文件；覆盖会用本地内容替换同名项。/)
  await page.waitForFunction(() => document.activeElement?.textContent === '跳过同名项继续')
  await shot('v3-conflict-upload')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.waitForSelector('[role="dialog"]', { state: 'detached' })
  assert.equal((await callsFor('local-files-request', 'upload')).length, 0)
  assert.equal(await localRow('demo.txt').getAttribute('aria-selected'), 'true', '取消后保留本地选择')

  await page.evaluate(() => {
    globalThis.__gate = globalThis.__deferred()
    globalThis.__localHandlers.upload = values => globalThis.__gate.promise
  })
  await openMenu(localRow('demo.txt'))
  await page.getByRole('menuitem', { name: '发送到右侧（1 项）' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '覆盖并上传', exact: true }).click()
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'local-files-request' && call[1]?.action === 'upload'))
  const uploadCall = (await callsFor('local-files-request', 'upload'))[0]
  assert.deepEqual({ action: uploadCall.action, serviceId: uploadCall.serviceId, paths: uploadCall.paths, targetDir: uploadCall.targetDir, overwrite: uploadCall.overwrite }, {
    action: 'upload', serviceId: 's', paths: ['/home/user/demo.txt'], targetDir: '/', overwrite: 'replace',
  })
  const transfer = page.locator('[data-files-active="true"] section[aria-label="传输列表"]')
  assert.match(await transfer.innerText(), /上传到\s*\//)
  assert.match(await transfer.innerText(), /准备中/)
  await transfer.getByRole('button', { name: '取消', exact: true }).click()
  assert.match(await transfer.innerText(), /暂无传输任务/)
  await page.evaluate(() => {
    globalThis.__gate.resolve({ result: { task: { id: 'late-upload', serviceId: 's', phase: 'running', bytes: 0, total: 3, request: { action: 'prepareUpload', path: '/' }, items: [] }, meta: { direction: 'upload', target: '/', source: '/home/user' } } })
  })
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'files-request' && call[1]?.action === 'cancel' && call[1]?.taskId === 'late-upload'))
  assert.match(await transfer.innerText(), /暂无传输任务/)
  await page.evaluate(() => { delete globalThis.__localHandlers.upload })

  await remoteRow('demo.txt').dblclick()
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /本地目录已有同名文件/)
  assert.match(await dialog.innerText(), /本地 3 B · 远端 12 B/)
  assert.match(await dialog.innerText(), /跳过会保留本地原内容，只下载其余文件；覆盖会用远端内容替换同名项。/)
  await dialog.getByRole('button', { name: '跳过同名项继续' }).click()
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'local-files-request' && call[1]?.action === 'download'))
  const downloadCall = (await callsFor('local-files-request', 'download'))[0]
  assert.deepEqual({ paths: downloadCall.paths, targetDir: downloadCall.targetDir, overwrite: downloadCall.overwrite }, { paths: ['/demo.txt'], targetDir: '/home/user', overwrite: 'skip' })
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="传输列表"]')?.textContent.includes('下载到 /home/user'))
  assert.match(await transfer.innerText(), /demo\.txt/)
  await transfer.getByRole('button', { name: '取消', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="传输列表"]')?.textContent.includes('已取消'))
  await transfer.getByRole('button', { name: '关闭', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="传输列表"]')?.textContent.includes('暂无传输任务'))

  await remoteRow('old.log').dblclick()
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'local-files-request' && call[1]?.action === 'download' && call[1]?.paths?.[0] === '/old.log'))
  assert.equal(await page.getByRole('dialog').count(), 0, '无同名冲突时直接发送，不弹确认')
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="传输列表"]')?.textContent.includes('old.log'))
  await shot('v3-task-list')
})

test('drags local to remote, remote to local folder and blank area, and handles system file drops', async () => {
  await open()
  const dragStart = async (selector, text) => {
    await page.evaluate(({ selector, text }) => {
      const row = [...document.querySelectorAll(selector)].find(node => node.textContent.includes(text))
      const dt = new DataTransfer()
      globalThis.__dragDT = dt
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    }, { selector, text })
    await settle()
  }
  const dragOver = async selector => {
    await page.evaluate(selector => {
      const target = document.querySelector(selector)
      target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: globalThis.__dragDT }))
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: globalThis.__dragDT }))
    }, selector)
    await settle()
  }
  const drop = async selector => {
    await page.evaluate(selector => {
      const target = document.querySelector(selector)
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: globalThis.__dragDT }))
    }, selector)
    await settle()
  }

  await dragStart('section[aria-label="本地文件"] .re-file-row', 'local-only.txt')
  const payload = await page.evaluate(() => JSON.parse(globalThis.__dragDT.getData('application/x-dsh-file-paths')))
  assert.deepEqual({ source: payload.source, paths: payload.paths }, { source: 'local', paths: ['/home/user/local-only.txt'] })
  await dragOver('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll')
  assert.equal(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll').evaluate(node => node.classList.contains('is-drop-blank')), true)
  await drop('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll')
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'local-files-request' && call[1]?.action === 'upload'))
  const upload = (await callsFor('local-files-request', 'upload'))[0]
  assert.deepEqual({ paths: upload.paths, targetDir: upload.targetDir, overwrite: upload.overwrite }, { paths: ['/home/user/local-only.txt'], targetDir: '/', overwrite: 'skip' })
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="传输列表"]')?.textContent.includes('上传到 /'))

  await dragStart('[data-files-active="true"] section[aria-label="远程文件"] .re-file-row', 'old.log')
  const remotePayload = await page.evaluate(() => JSON.parse(globalThis.__dragDT.getData('application/x-dsh-file-paths')))
  assert.deepEqual({ source: remotePayload.source, paths: remotePayload.paths }, { source: 'remote', paths: ['/old.log'] })
  await dragOver('section[aria-label="本地文件"] .re-file-row[data-path="/home/user/docs"]')
  assert.equal(await localRow('docs').evaluate(node => node.classList.contains('is-drop-target')), true, '本地目录行应高亮为放置目标')
  await drop('section[aria-label="本地文件"] .re-file-row[data-path="/home/user/docs"]')
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'local-files-request' && call[1]?.action === 'download'))
  const folderDownload = (await callsFor('local-files-request', 'download'))[0]
  assert.deepEqual({ paths: folderDownload.paths, targetDir: folderDownload.targetDir }, { paths: ['/old.log'], targetDir: '/home/user/docs' })
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="传输列表"]')?.textContent.includes('下载到 /home/user/docs'))
  assert.equal(await localRow('docs').evaluate(node => node.classList.contains('is-drop-target')), false)

  await dragStart('[data-files-active="true"] section[aria-label="远程文件"] .re-file-row', 'demo-dir')
  await dragOver('section[aria-label="本地文件"] .re-list-scroll')
  await drop('section[aria-label="本地文件"] .re-list-scroll')
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'local-files-request' && call[1]?.action === 'download' && call[1]?.paths?.[0] === '/demo-dir'))
  const blankDownload = (await callsFor('local-files-request', 'download')).find(call => call.paths?.[0] === '/demo-dir')
  assert.equal(blankDownload.targetDir, '/home/user')

  const uploadsBefore = (await callsFor('local-files-request', 'upload')).length
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['abc'], 'system.txt'))
    globalThis.__dragDT = dt
    const target = document.querySelector('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll')
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
  await page.waitForSelector('[data-files-active="true"] section[aria-label="远程文件"] .re-pane-error')
  assert.match(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-pane-error').innerText(), /无法读取拖入文件的本地路径/)
  assert.equal((await callsFor('local-files-request', 'upload')).length, uploadsBefore)

  await page.evaluate(() => {
    const dt = new DataTransfer()
    const file = new File(['abc'], 'drag-in.txt')
    Object.defineProperty(file, 'path', { value: '/home/user/drag-in.txt' })
    dt.items.add(file)
    globalThis.__dragDT = dt
    const target = document.querySelector('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll')
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
  await page.waitForFunction(count => globalThis.__calls.filter(call => call[0] === 'local-files-request' && call[1]?.action === 'upload').length > count, uploadsBefore)
  const systemUpload = (await callsFor('local-files-request', 'upload')).at(-1)
  assert.deepEqual({ paths: systemUpload.paths, targetDir: systemUpload.targetDir }, { paths: ['/home/user/drag-in.txt'], targetDir: '/' })
})

test('keeps the remote list on refresh/navigation errors with stale marker, raw details and retry', async () => {
  await open()
  await page.evaluate(() => {
    let failing = true
    globalThis.__remoteHandlers.list = values => {
      if (failing) { failing = false; return Promise.reject(new Error('FILE_PERMISSION_DENIED: 没有权限读取目录')) }
      return globalThis.__defaultRemote(values)
    }
  })
  const remotePane = page.locator('[data-files-active="true"] section[aria-label="远程文件"]')
  await remotePane.getByRole('button', { name: '刷新' }).click()
  const alert = page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-pane-error')
  await alert.waitFor()
  assert.match(await alert.innerText(), /没有权限访问该目录或文件/)
  assert.match(await alert.innerText(), /详情/)
  await alert.locator('summary').click()
  assert.match(await alert.locator('code').innerText(), /FILE_PERMISSION_DENIED: 没有权限读取目录/)
  assert.match(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll').innerText(), /demo\.txt/, '刷新失败不应清空旧列表')
  await alert.getByRole('button', { name: '重试' }).click()
  await page.waitForFunction(() => !document.querySelector('[data-files-active="true"] section[aria-label="远程文件"] .re-pane-error'))

  await page.evaluate(() => {
    let emptyMissing = false
    globalThis.__remoteHandlers.list = values => {
      const target = String(values.path).replace(/\/+$/, '') || '/'
      if (target === '/missing') {
        if (!emptyMissing) { emptyMissing = true; return Promise.reject(new Error('FILE_NOT_FOUND: 目录不存在')) }
        return Promise.resolve({ result: { entries: [], capabilities: { supported: true, read: true, write: true, mkdir: true, rename: true, remove: true } } })
      }
      return globalThis.__defaultRemote(values)
    }
  })
  await remoteInput().fill('/missing')
  await remoteInput().press('Enter')
  await alert.waitFor()
  assert.match(await alert.innerText(), /远端文件或目录不存在/)
  assert.equal(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll').getAttribute('data-stale'), 'true')
  assert.equal(await remoteInput().getAttribute('data-invalid'), 'true')
  assert.match(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll').innerText(), /demo\.txt/, '跳转失败保留当前列表并标过期')
  await alert.getByRole('button', { name: '重试' }).click()
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll')?.getAttribute('data-stale') !== 'true')
  assert.equal(await remoteInput().inputValue(), '/missing')
  assert.match(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll').innerText(), /此目录为空/)
})

test('handles disconnected state and stale local edits without breaking the panes', async () => {
  await open({ connected: false })
  const remote = page.locator('[data-files-active="true"] section[aria-label="远程文件"]')
  assert.match(await remote.innerText(), /连接已断开/)
  assert.equal(await page.getByRole('button', { name: '前往' }).isDisabled(), true)
  assert.equal(await remote.getByRole('button', { name: '刷新' }).isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: '新建目录' }).isDisabled(), true)
  assert.equal(await remoteInput().isDisabled(), true)
  assert.equal(await page.locator('section[aria-label="本地文件"] [data-loaded="true"]').count(), 1, '断开连接时本地目录仍可用')
  await openMenu(localRow('local-only.txt'))
  assert.equal(await page.getByRole('menuitem', { name: '发送到右侧（1 项）' }).isDisabled(), true)
  assert.equal(await page.getByRole('menuitem', { name: '发送到右侧（1 项）' }).getAttribute('title'), '连接已断开，恢复后可继续')
  await page.keyboard.press('Escape')

  await open()
  await page.evaluate(() => {
    let calls = 0
    globalThis.__remoteHandlers.list = values => {
      calls += 1
      if (calls === 2) return Promise.reject(new Error('FILE_PROTOCOL: 远端返回了异常数据帧，请重试'))
      return globalThis.__defaultRemote(values)
    }
  })
  await remoteInput().fill('/docs')
  await remoteInput().press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-files-active="true"] section[aria-label="远程文件"] .re-file-name')].some(node => node.textContent === 'guide.md'))
  await page.locator('[data-files-active="true"] section[aria-label="远程文件"]').getByRole('button', { name: '刷新' }).click()
  await page.waitForSelector('[data-files-active="true"] section[aria-label="远程文件"] .re-pane-error')
  assert.match(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-pane-error').innerText(), /远端返回了异常数据帧/)
  assert.match(await page.locator('[data-files-active="true"] section[aria-label="远程文件"] .re-list-scroll').innerText(), /guide\.md/)
})

test('supports draggable split divider, clamps widths, resets via double-click and keyboard, and only shrinks horizontally', async () => {
  await open()
  const measure = () => page.evaluate(() => {
    const root = document.querySelector('section[aria-label="文件传输"]')
    const panes = root.querySelector('.re-files-panes')
    const local = root.querySelector('section[aria-label="本地文件"]')
    const remote = root.querySelector('[data-files-active="true"] section[aria-label="远程文件"]')
    const resizer = root.querySelector('.re-files-resizer')
    const rect = element => element.getBoundingClientRect()
    const rowCells = pane => {
      const row = pane.querySelector('.re-file-row')
      return {
        tracks: getComputedStyle(row).gridTemplateColumns.trim().split(/\s+/).length,
        visible: [...row.querySelectorAll('.re-cell')].filter(node => getComputedStyle(node).display !== 'none').length,
      }
    }
    return {
      direction: getComputedStyle(panes).flexDirection,
      localWidth: rect(local).width, remoteWidth: rect(remote).width,
      localLeft: rect(local).left, localRight: rect(local).right, remoteLeft: rect(remote).left, remoteRight: rect(remote).right,
      localHeight: rect(local).height, remoteHeight: rect(remote).height,
      resizerDisplay: getComputedStyle(resizer).display, resizerWidth: rect(resizer).width,
      resizing: resizer.getAttribute('data-resizing'),
      aria: resizer.getAttribute('aria-valuenow'),
      bodyCursor: document.body.style.cursor, bodySelect: document.body.style.userSelect,
      localHeaders: [...local.querySelectorAll('.re-table-head .re-th')].map(node => node.textContent.replace(/[↑↓]/g, '')),
      remoteHeaders: [...remote.querySelectorAll('.re-table-head .re-th')].map(node => node.textContent.replace(/[↑↓]/g, '')),
      local: rowCells(local), remote: rowCells(remote),
      localCrumbs: getComputedStyle(local.querySelector('.re-crumbs-full')).display,
      overflow: root.scrollWidth - root.clientWidth,
    }
  })
  const divider = page.locator('.re-files-resizer')
  const initial = await measure()
  assert.equal(initial.direction, 'row')
  assert.equal(initial.resizerWidth, 7)
  assert.ok(Math.abs(initial.localWidth - initial.remoteWidth) <= 1, '初始两栏应均分')
  assert.equal(initial.local.tracks, 4)
  assert.equal(initial.remote.tracks, 4)
  assert.equal(initial.local.visible, 4)
  assert.equal(initial.remote.visible, 4)

  let box = await divider.boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 140, y, { steps: 6 })
  const during = await measure()
  assert.equal(during.resizing, 'true')
  assert.equal(during.bodyCursor, 'col-resize')
  assert.equal(during.bodySelect, 'none')
  assert.ok(Math.abs((during.localWidth - initial.localWidth) - 140) <= 2, `右拖应增宽本地窗格，实际变化 ${during.localWidth - initial.localWidth}`)
  assert.ok(Math.abs((initial.remoteWidth - during.remoteWidth) - 140) <= 2, `右拖应等量收窄远程窗格，实际变化 ${initial.remoteWidth - during.remoteWidth}`)
  await page.mouse.up()
  await settle()
  const dragged = await measure()
  assert.equal(dragged.resizing, null)
  assert.equal(dragged.bodyCursor, '')
  assert.equal(dragged.bodySelect, '')
  assert.ok(Math.abs(dragged.localWidth - during.localWidth) <= 1)
  const usable = initial.localWidth + initial.remoteWidth
  assert.ok(Math.abs(Number(dragged.aria) - Math.round((initial.localWidth + 140) / usable * 100)) <= 1)
  assert.equal(dragged.localHeight, initial.localHeight, '拖拽只改左右宽度，不改窗格高度')
  assert.equal(dragged.remoteHeight, initial.remoteHeight)
  assert.deepEqual(dragged.localHeaders, initial.localHeaders)
  assert.deepEqual(dragged.remoteHeaders, initial.remoteHeaders)
  assert.equal(dragged.local.tracks, 4)
  assert.equal(dragged.remote.tracks, 4)
  assert.equal(dragged.local.visible, 4)
  assert.equal(dragged.remote.visible, 4)
  assert.notEqual(dragged.localCrumbs, 'none')

  box = await divider.boundingBox()
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(1200, y, { steps: 6 })
  await page.mouse.up()
  await settle()
  const max = await measure()
  assert.ok(Math.abs(max.remoteWidth - 412) <= 1, `右侧最小宽度应为 412px，实际 ${max.remoteWidth}`)
  assert.ok(max.localWidth >= dragged.localWidth)

  box = await divider.boundingBox()
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(10, y, { steps: 6 })
  await page.mouse.up()
  await settle()
  const min = await measure()
  assert.ok(Math.abs(min.localWidth - 412) <= 1, `左侧最小宽度应为 412px，实际 ${min.localWidth}`)
  assert.equal(min.local.tracks, 4, '拖到最窄仍保留本地四列')

  await divider.dblclick()
  await settle()
  const reset = await measure()
  assert.ok(Math.abs(reset.localWidth - initial.localWidth) <= 1, '双击分隔条应恢复均分')
  assert.ok(Math.abs(reset.remoteWidth - initial.remoteWidth) <= 1)
  assert.equal(reset.aria, '50')

  await divider.focus()
  const beforeKey = await measure()
  await page.keyboard.press('ArrowRight')
  await settle()
  const keyRight = await measure()
  assert.ok(Math.abs((keyRight.localWidth - beforeKey.localWidth) - usable * 0.02) <= 1.5, '方向键右移 2%')
  assert.equal(keyRight.aria, '52')
  await page.keyboard.press('Shift+ArrowLeft')
  await settle()
  const keyLeft = await measure()
  assert.ok(Math.abs((keyLeft.localWidth - keyRight.localWidth) + usable * 0.05) <= 1.5, 'Shift+左移 5%')
  assert.equal(keyLeft.aria, '47')
  await page.keyboard.press('Home')
  await settle()
  const keyHome = await measure()
  assert.ok(Math.abs(keyHome.localWidth - initial.localWidth) <= 1, 'Home 恢复均分')
  await page.keyboard.press('ArrowLeft')
  await settle()
  await page.keyboard.press('Enter')
  await settle()
  const keyEnter = await measure()
  assert.ok(Math.abs(keyEnter.localWidth - initial.localWidth) <= 1, 'Enter 恢复均分')
  assert.equal(keyEnter.aria, '50')

  await page.setViewportSize({ width: 900, height: 800 })
  await settle()
  const medium = await measure()
  assert.equal(medium.direction, 'row')
  assert.ok(medium.localWidth >= 412 && medium.remoteWidth >= 412, '900px 宽仍为左右双栏且两栏均不小于 412px')
  assert.equal(medium.local.tracks, 4)
  assert.equal(medium.remote.visible, 4)
  await page.setViewportSize({ width: 840, height: 800 })
  await settle()
  const compact = await measure()
  assert.equal(compact.direction, 'row', '容器缩到阈值以下仍保持左右双栏，不改为上下堆叠')
  assert.ok(compact.localRight <= compact.remoteLeft, '窄容器下本地仍在左、远程仍在右')
  assert.notEqual(compact.resizerDisplay, 'none', '窄容器仍显示左右拖拽分隔条')
  assert.ok(Math.abs((compact.localRight - compact.localLeft) - (compact.remoteRight - compact.remoteLeft)) <= 1)
  assert.ok(compact.localWidth >= 300 && compact.remoteWidth >= 300, '紧凑列宽下两栏均不小于 300px')
  assert.equal(compact.local.tracks, 4)
  assert.equal(compact.remote.tracks, 4)
  assert.equal(compact.local.visible, 4)
  assert.equal(compact.remote.visible, 4)
  assert.notEqual(compact.localCrumbs, 'none')
  assert.ok(compact.overflow <= 1, `紧凑双栏不应横向溢出，实际溢出 ${compact.overflow}px`)
  const compactBox = await divider.boundingBox()
  await page.mouse.move(compactBox.x + compactBox.width / 2, compactBox.y + compactBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(compactBox.x + compactBox.width / 2 + 70, compactBox.y + compactBox.height / 2, { steps: 5 })
  await page.mouse.up()
  await settle()
  const compactDragged = await measure()
  assert.ok(compactDragged.localWidth > compact.localWidth + 60, '紧凑双栏下仍可拖拽调整左右宽度')
  assert.equal(compactDragged.local.tracks, 4)
  assert.equal(compactDragged.remote.visible, 4)
  assert.ok(compactDragged.localRight <= compactDragged.remoteLeft)
})

test('local toolbar exposes pick-directory between path and refresh and runs async selection, cancel and failure retry', async () => {
  await open()
  const toolbar = await page.evaluate(() => {
    const bar = document.querySelector('section[aria-label="本地文件"] .re-local-toolbar')
    const pick = bar.querySelector('.re-pick-dir-btn')
    const refresh = bar.querySelector('button[aria-label="刷新"]')
    const rect = element => element.getBoundingClientRect()
    return {
      order: [...bar.children].map(node => node.classList.contains('re-pick-dir-btn') ? 'pick' : node.classList.contains('re-crumbs') ? 'path' : node.getAttribute('aria-label') || node.className),
      label: pick?.getAttribute('aria-label'), title: pick?.getAttribute('title'), disabled: pick?.disabled,
      width: Math.round(rect(pick).width), height: Math.round(rect(pick).height),
      refreshWidth: Math.round(rect(refresh).width), refreshHeight: Math.round(rect(refresh).height),
      toolbarHeight: Math.round(rect(bar).height), icon: !!pick?.querySelector('svg'), spinner: !!pick?.querySelector('.re-spin-dot'),
    }
  })
  assert.deepEqual(toolbar.order, ['后退', '前进', '上一级', 'path', 'pick', '刷新'])
  assert.equal(toolbar.label, '选择目录')
  assert.equal(toolbar.title, '选择目录')
  assert.equal(toolbar.disabled, false)
  assert.equal(toolbar.width, toolbar.refreshWidth, '选择目录按钮与现有刷新按钮同规格')
  assert.equal(toolbar.height, toolbar.refreshHeight)
  assert.equal(toolbar.toolbarHeight, 30)
  assert.equal(toolbar.icon, true)
  assert.equal(toolbar.spinner, false)

  await page.evaluate(() => {
    const pending = globalThis.__deferred()
    globalThis.__pickDeferred = pending
    globalThis.__localHandlers.pickDirectory = () => pending.promise
  })
  await page.locator('.re-pick-dir-btn').click()
  await page.waitForFunction(() => document.querySelector('.re-pick-dir-btn')?.getAttribute('aria-busy') === 'true')
  const firstCall = (await callsFor('local-files-request', 'pickDirectory'))[0]
  assert.deepEqual(firstCall, { action: 'pickDirectory', path: '/home/user' })
  const busy = await page.evaluate(() => {
    const button = document.querySelector('.re-pick-dir-btn')
    return { disabled: button.disabled, title: button.getAttribute('title'), label: button.getAttribute('aria-label'), picking: button.getAttribute('data-picking'), spinner: !!button.querySelector('.re-spin-dot'), icon: !!button.querySelector('svg') }
  })
  assert.equal(busy.disabled, true)
  assert.equal(busy.title, '正在选择目录…')
  assert.equal(busy.label, '正在选择目录…')
  assert.equal(busy.picking, 'true')
  assert.equal(busy.spinner, true)
  assert.equal(busy.icon, false)
  await page.evaluate(() => document.querySelector('.re-pick-dir-btn').click())
  assert.equal((await callsFor('local-files-request', 'pickDirectory')).length, 1, '选择窗口打开期间不重复发起请求')

  await page.evaluate(() => globalThis.__pickDeferred.resolve({ result: { path: '/home/user/docs' } }))
  await page.waitForFunction(() => document.querySelector('section[aria-label="本地文件"] .re-crumb-current')?.textContent.trim() === 'docs')
  await page.waitForFunction(() => !document.querySelector('.re-pick-dir-btn').disabled)
  const navigated = await page.evaluate(() => ({
    names: [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-row .re-file-name')].map(node => node.textContent),
    backDisabled: document.querySelector('section[aria-label="本地文件"] button[aria-label="后退"]').disabled,
    spinner: !!document.querySelector('.re-pick-dir-btn .re-spin-dot'),
  }))
  assert.deepEqual(navigated.names, ['../', 'readme.md'])
  assert.equal(navigated.backDisabled, false)
  assert.equal(navigated.spinner, false)

  await page.evaluate(() => { globalThis.__localHandlers.pickDirectory = async () => ({ result: { path: null } }) })
  const listBeforeCancel = (await callsFor('local-files-request', 'list')).length
  await page.locator('.re-pick-dir-btn').click()
  await page.waitForFunction(count => globalThis.__calls.filter(call => call[0] === 'local-files-request' && call[1]?.action === 'pickDirectory').length > count, 1)
  await page.waitForFunction(() => !document.querySelector('.re-pick-dir-btn').disabled)
  assert.equal((await callsFor('local-files-request', 'pickDirectory')).at(-1).path, '/home/user/docs')
  assert.equal((await callsFor('local-files-request', 'list')).length, listBeforeCancel, '取消选择不重新加载目录')
  assert.equal(await page.locator('section[aria-label="本地文件"] .re-crumb-current').textContent(), 'docs')
  assert.equal(await page.locator('section[aria-label="本地文件"] .re-pane-error').count(), 0)

  await page.evaluate(() => {
    let attempts = 0
    globalThis.__localHandlers.pickDirectory = async () => {
      attempts++
      if (attempts === 1) throw new Error('FILE_LOCAL_PICK_FAILED: 打开系统目录选择窗口失败')
      return { result: { path: '/home/user/sub' } }
    }
  })
  const picksBeforeFailure = (await callsFor('local-files-request', 'pickDirectory')).length
  await page.locator('.re-pick-dir-btn').click()
  await page.waitForSelector('section[aria-label="本地文件"] .re-pane-error')
  const failure = await page.evaluate(() => ({
    text: document.querySelector('section[aria-label="本地文件"] .re-pane-error-text')?.textContent,
    title: document.querySelector('section[aria-label="本地文件"] .re-pane-error-text')?.getAttribute('title'),
    retry: document.querySelector('section[aria-label="本地文件"] .re-pane-error .re-mini-btn')?.textContent,
    disabled: document.querySelector('.re-pick-dir-btn').disabled,
  }))
  assert.equal(failure.text, '无法打开系统目录选择窗口')
  assert.match(failure.title, /FILE_LOCAL_PICK_FAILED: 打开系统目录选择窗口失败/)
  assert.equal(failure.retry, '重试')
  assert.equal(failure.disabled, false)
  await page.locator('section[aria-label="本地文件"] .re-pane-error .re-mini-btn').click()
  await page.waitForFunction(() => document.querySelector('section[aria-label="本地文件"] .re-crumb-current')?.textContent.trim() === 'sub')
  await page.waitForFunction(() => !document.querySelector('.re-pick-dir-btn').disabled)
  assert.equal((await callsFor('local-files-request', 'pickDirectory')).length, picksBeforeFailure + 2)
  assert.equal(await page.locator('section[aria-label="本地文件"] .re-pane-error').count(), 0)
})

test('picking the current local folder clears selection and scrolls back to top', async () => {
  await open()
  await page.setViewportSize({ width: 1260, height: 240 })
  await settle()
  await localRow('demo.txt').click()
  await settle()
  const scroll = page.locator('section[aria-label="本地文件"] .re-list-scroll')
  await scroll.evaluate(element => { element.scrollTop = 60 })
  assert.ok(await scroll.evaluate(element => element.scrollTop) > 0, '小高度下本地列表可滚动')
  assert.equal(await page.locator('section[aria-label="本地文件"] .re-file-row[aria-selected="true"]').count(), 1)
  await page.evaluate(() => { globalThis.__localHandlers.pickDirectory = async () => ({ result: { path: '/home/user' } }) })
  const listCalls = (await callsFor('local-files-request', 'list')).length
  await page.locator('.re-pick-dir-btn').click()
  await page.waitForFunction(count => globalThis.__calls.filter(call => call[0] === 'local-files-request' && call[1]?.action === 'list').length > count, listCalls)
  await page.waitForFunction(() => !document.querySelector('.re-pick-dir-btn').disabled)
  const after = await page.evaluate(() => ({
    selected: document.querySelectorAll('section[aria-label="本地文件"] .re-file-row[aria-selected="true"]').length,
    scrollTop: document.querySelector('section[aria-label="本地文件"] .re-list-scroll').scrollTop,
    crumb: document.querySelector('section[aria-label="本地文件"] .re-crumb-current')?.textContent.trim(),
  }))
  assert.equal(after.selected, 0)
  assert.equal(after.scrollTop, 0)
  assert.equal(after.crumb, 'user')
})

test('hides the pick-directory button when the host shell is unavailable', async () => {
  await open({ localShell: false })
  assert.equal(await page.locator('.re-pick-dir-btn').count(), 0)
  assert.equal(await page.locator('section[aria-label="本地文件"] button[aria-label="刷新"]').count(), 1)
  const labels = await page.evaluate(() => [...document.querySelectorAll('section[aria-label="本地文件"] .re-local-toolbar > button')].map(button => button.getAttribute('aria-label')))
  assert.deepEqual(labels, ['后退', '前进', '上一级', '刷新'])
})

test('keeps panes side by side below 831px with compact columns and adapts to dark theme', async () => {
  await open()
  const light = await page.evaluate(() => ({
    rootBg: getComputedStyle(document.querySelector('section[aria-label="文件传输"]')).backgroundColor,
    primaryBg: getComputedStyle(document.querySelector('.re-pane-btn.primary')).backgroundColor,
    text: getComputedStyle(document.querySelector('.re-file-name')).color,
    localTracks: getComputedStyle(document.querySelector('section[aria-label="本地文件"] .re-file-row')).gridTemplateColumns.trim().split(/\s+/).length,
    remoteTracks: getComputedStyle(document.querySelector('[data-files-active="true"] section[aria-label="远程文件"] .re-file-row')).gridTemplateColumns.trim().split(/\s+/).length,
  }))
  await page.setViewportSize({ width: 690, height: 800 })
  await settle()
  const narrow = await page.evaluate(() => {
    const root = document.querySelector('section[aria-label="文件传输"]')
    const local = root.querySelector('section[aria-label="本地文件"]')
    const remote = root.querySelector('[data-files-active="true"] section[aria-label="远程文件"]')
    const rect = element => element.getBoundingClientRect()
    return {
      direction: getComputedStyle(root.querySelector('.re-files-panes')).flexDirection,
      localTop: Math.round(rect(local).top), remoteTop: Math.round(rect(remote).top),
      localBottom: Math.round(rect(local).bottom), remoteBottom: Math.round(rect(remote).bottom),
      localRight: Math.round(rect(local).right), remoteLeft: Math.round(rect(remote).left),
      localWidth: Math.round(rect(local).width), remoteWidth: Math.round(rect(remote).width),
      overflow: root.scrollWidth - root.clientWidth,
      resizer: getComputedStyle(root.querySelector('.re-files-resizer')).display,
      localHeaders: [...local.querySelectorAll('.re-table-head .re-th')].map(node => node.textContent.replace(/[↑↓]/g, '')),
      remoteHeaders: [...remote.querySelectorAll('.re-table-head .re-th')].map(node => node.textContent.replace(/[↑↓]/g, '')),
      localType: getComputedStyle(local.querySelector('.re-file-row .re-local-type')).display,
      localTime: getComputedStyle(local.querySelector('.re-file-row .re-local-time')).display,
      remoteTime: getComputedStyle(remote.querySelector('.re-file-row .re-remote-time')).display,
      remotePerm: getComputedStyle(remote.querySelector('.re-file-row .re-remote-perm')).display,
      crumbsFull: getComputedStyle(local.querySelector('.re-crumbs-full')).display,
      crumbsCompact: getComputedStyle(local.querySelector('.re-crumbs-compact')).display,
      localTracks: getComputedStyle(local.querySelector('.re-file-row')).gridTemplateColumns.trim().split(/\s+/).length,
      remoteTracks: getComputedStyle(remote.querySelector('.re-file-row')).gridTemplateColumns.trim().split(/\s+/).length,
      localCells: [...local.querySelector('.re-file-row').querySelectorAll('.re-cell')].filter(node => getComputedStyle(node).display !== 'none').length,
      remoteCells: [...remote.querySelector('.re-file-row').querySelectorAll('.re-cell')].filter(node => getComputedStyle(node).display !== 'none').length,
    }
  })
  assert.equal(narrow.direction, 'row')
  assert.ok(narrow.localRight <= narrow.remoteLeft, '窄容器时本地窗格仍在左、远程窗格仍在右，不上下堆叠')
  assert.equal(narrow.localTop, narrow.remoteTop, '窄容器时两栏顶部仍对齐')
  assert.equal(narrow.localBottom, narrow.remoteBottom, '窄容器时两栏仍并排铺满高度')
  assert.equal(narrow.localWidth, narrow.remoteWidth)
  assert.ok(narrow.overflow <= 1, `窄容器不应横向溢出，实际溢出 ${narrow.overflow}px`)
  assert.notEqual(narrow.resizer, 'none', '窄容器仍显示左右拖拽分隔条')
  assert.deepEqual(narrow.localHeaders, ['名称', '大小', '类型', '修改时间'], '窄容器仍保留完整四列表头')
  assert.deepEqual(narrow.remoteHeaders, ['名称', '大小', '修改时间', '权限'], '窄容器仍保留完整四列表头')
  assert.notEqual(narrow.localType, 'none')
  assert.notEqual(narrow.localTime, 'none')
  assert.notEqual(narrow.remoteTime, 'none')
  assert.notEqual(narrow.remotePerm, 'none')
  assert.notEqual(narrow.crumbsFull, 'none', '窄容器仍显示完整面包屑')
  assert.equal(narrow.crumbsCompact, 'none')
  assert.equal(narrow.localTracks, 4)
  assert.equal(narrow.remoteTracks, 4)
  assert.equal(narrow.localTracks, light.localTracks, '窄容器仍保留本地四列布局')
  assert.equal(narrow.remoteTracks, light.remoteTracks, '窄容器仍保留远程四列布局')
  assert.equal(narrow.localCells, 4, '窄容器下本地行仍渲染完整四列')
  assert.equal(narrow.remoteCells, 4, '堆叠后远程行仍渲染完整四列')
  await shot('v3-narrow-light')

  await open({ dark: true })
  const dark = await page.evaluate(() => ({
    rootBg: getComputedStyle(document.querySelector('section[aria-label="文件传输"]')).backgroundColor,
    primaryBg: getComputedStyle(document.querySelector('.re-pane-btn.primary')).backgroundColor,
    text: getComputedStyle(document.querySelector('.re-file-name')).color,
  }))
  assert.notEqual(dark.rootBg, light.rootBg)
  assert.notEqual(dark.primaryBg, light.primaryBg)
  assert.notEqual(dark.text, light.text)
  await shot('v3-main-dark')
})

test('keeps one local pane with its path, history, selection, sort and scroll while switching connections', async () => {
  await open()
  const localReads = async () => ({
    roots: (await callsFor('local-files-request', 'roots')).length,
    list: (await callsFor('local-files-request', 'list')).length,
  })
  await localRow('docs').dblclick()
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-name')].some(node => node.textContent === 'readme.md'))
  await page.getByRole('button', { name: '后退' }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-name')].some(node => node.textContent === 'local-only.txt'))
  await page.setViewportSize({ width: 1260, height: 240 })
  await settle()
  await localRow('demo.txt').click()
  await page.locator('section[aria-label="本地文件"]').getByRole('button', { name: '按大小排序' }).click()
  await settle()
  await page.locator('section[aria-label="本地文件"] .re-list-scroll').evaluate(element => { element.scrollTop = 40 })
  const before = await page.evaluate(() => {
    const root = document.querySelector('section[aria-label="文件传输"]')
    const local = root.querySelector('section[aria-label="本地文件"]')
    const list = local.querySelector('.re-list-scroll')
    window.__localPaneBefore = local
    window.__localRowBefore = local.querySelector('.re-file-row.is-selected')
    return {
      localPanes: root.querySelectorAll('section[aria-label="本地文件"]').length,
      crumb: local.querySelector('.re-crumb-current')?.textContent.trim(),
      selected: local.querySelector('.re-file-row.is-selected')?.getAttribute('data-path'),
      scrollTop: list.scrollTop,
      sort: local.querySelector('.re-th-btn[data-active="true"]')?.getAttribute('aria-label'),
      backDisabled: local.querySelector('button[aria-label="后退"]').disabled,
      forwardDisabled: local.querySelector('button[aria-label="前进"]').disabled,
    }
  })
  assert.equal(before.localPanes, 1, '多个连接也只挂一个本地窗格')
  assert.equal(before.crumb, 'user')
  assert.equal(before.selected, '/home/user/demo.txt')
  assert.equal(before.sort, '按大小排序')
  assert.ok(before.scrollTop > 0, '小高度下本地列表应可滚动')
  assert.equal(before.backDisabled, true)
  assert.equal(before.forwardDisabled, false)
  const readsBeforeSwitch = await localReads()

  await remoteInput().fill('/docs')
  await remoteInput().press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-files-active="true"] section[aria-label="远程文件"] .re-file-name')].some(node => node.textContent === 'guide.md'))
  await page.evaluate(() => {
    const caps = { supported: true, read: true, write: true, mkdir: true, rename: true, remove: true }
    const originalList = globalThis.__remoteHandlers.list
    globalThis.__remoteHandlers.list = values => values.serviceId === 's2'
      ? { result: { entries: values.path === '/' ? [{ name: 's2-dir', path: '/s2-dir', type: 'directory', size: 0, mtimeMs: 0, typeLabel: '文件夹' }] : [], capabilities: caps } }
      : (originalList ? originalList(values) : globalThis.__defaultRemote(values))
  })

  await page.evaluate(() => globalThis.__switchService('s2'))
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"]')?.getAttribute('data-files-session') === 's2'
    && [...document.querySelectorAll('[data-files-active="true"] section[aria-label="远程文件"] .re-file-name')].some(node => node.textContent === 's2-dir'))
  await settle()
  const switched = await page.evaluate(() => {
    const root = document.querySelector('section[aria-label="文件传输"]')
    const local = root.querySelector('section[aria-label="本地文件"]')
    const list = local.querySelector('.re-list-scroll')
    const active = root.querySelector('[data-files-active="true"]')
    return {
      samePane: window.__localPaneBefore === local,
      sameRow: window.__localRowBefore === local.querySelector('.re-file-row.is-selected'),
      localPanes: root.querySelectorAll('section[aria-label="本地文件"]').length,
      crumb: local.querySelector('.re-crumb-current')?.textContent.trim(),
      selected: local.querySelector('.re-file-row.is-selected')?.getAttribute('data-path'),
      scrollTop: list.scrollTop,
      sort: local.querySelector('.re-th-btn[data-active="true"]')?.getAttribute('aria-label'),
      backDisabled: local.querySelector('button[aria-label="后退"]').disabled,
      forwardDisabled: local.querySelector('button[aria-label="前进"]').disabled,
      activeRemoteInput: active.querySelector('input[aria-label="远程路径"]')?.value,
      activeRemoteNames: [...active.querySelectorAll('.re-file-row .re-file-name')].map(node => node.textContent),
    }
  })
  assert.equal(switched.samePane, true, '切换连接时本地窗格不重新挂载')
  assert.equal(switched.sameRow, true, '本地选中行 DOM 保持不变')
  assert.equal(switched.localPanes, 1)
  assert.equal(switched.crumb, 'user', '本地路径不因切换连接改变')
  assert.equal(switched.selected, '/home/user/demo.txt', '本地选择不因切换连接丢失')
  assert.equal(switched.scrollTop, before.scrollTop, '本地滚动位置不因切换连接重置')
  assert.equal(switched.sort, '按大小排序', '本地排序不因切换连接重置')
  assert.equal(switched.backDisabled, true)
  assert.equal(switched.forwardDisabled, false)
  assert.equal(switched.activeRemoteInput, '/')
  assert.deepEqual(switched.activeRemoteNames, ['../', 's2-dir'])
  assert.deepEqual(await localReads(), readsBeforeSwitch, '切换连接不应重新读取本地 roots/list')
  const s2Lists = (await callsFor('files-request', 'list')).filter(call => call.serviceId === 's2')
  assert.equal(s2Lists.length, 1)

  await page.evaluate(() => globalThis.__switchService('s'))
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"]')?.getAttribute('data-files-session') === 's')
  await settle()
  const back = await page.evaluate(() => {
    const root = document.querySelector('section[aria-label="文件传输"]')
    const active = root.querySelector('[data-files-active="true"]')
    return {
      samePane: window.__localPaneBefore === root.querySelector('section[aria-label="本地文件"]'),
      activeRemoteInput: active.querySelector('input[aria-label="远程路径"]')?.value,
      activeRemoteNames: [...active.querySelectorAll('.re-file-row .re-file-name')].map(node => node.textContent),
    }
  })
  assert.equal(back.samePane, true)
  assert.equal(back.activeRemoteInput, '/docs', '切回原连接应恢复其远程路径输入')
  assert.ok(back.activeRemoteNames.includes('guide.md'), '切回原连接应保留其远程目录内容')

  await page.evaluate(() => globalThis.__switchService('s2'))
  await page.waitForFunction(() => document.querySelector('[data-files-active="true"]')?.getAttribute('data-files-session') === 's2')
  await settle()
  await openMenu(localRow('demo.txt'))
  await page.getByRole('menuitem', { name: '发送到右侧（1 项）' }).click()
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'local-files-request' && call[1]?.action === 'upload' && call[1]?.serviceId === 's2'))
  const upload = (await callsFor('local-files-request', 'upload')).at(-1)
  assert.deepEqual({ serviceId: upload.serviceId, paths: upload.paths, targetDir: upload.targetDir }, { serviceId: 's2', paths: ['/home/user/demo.txt'], targetDir: '/' })
  assert.deepEqual(await localReads(), readsBeforeSwitch, '跨连接发送仍复用唯一本地窗格缓存')
  await page.locator('section[aria-label="本地文件"]').getByRole('button', { name: '前进' }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-name')].some(node => node.textContent === 'readme.md'))
  assert.equal(await page.locator('section[aria-label="本地文件"] .re-crumb-current').textContent(), 'docs', '切换连接后本地前进历史仍可用')
})

test('retries local directory automatically after the control link recovers', async () => {
  await page.setViewportSize({ width: 1260, height: 800 })
  await page.goto('about:blank')
  await page.goto(`${base}/?connected=0&failRoots=1`)
  await page.waitForSelector('section[aria-label="本地文件"] .re-list-error')
  assert.match(await page.locator('section[aria-label="本地文件"] .re-list-error').innerText(), /与 DSH 的连接已断开/)
  await page.evaluate(() => { window.__localPaneBefore = document.querySelector('section[aria-label="本地文件"]') })

  await page.evaluate(() => globalThis.__setConnected(true))
  await page.waitForFunction(() => document.querySelector('section[aria-label="本地文件"] [data-loaded="true"]'))
  await settle()
  const recovered = await page.evaluate(() => ({
    samePane: window.__localPaneBefore === document.querySelector('section[aria-label="本地文件"]'),
    error: document.querySelector('section[aria-label="本地文件"] .re-list-error')?.textContent ?? '',
    roots: globalThis.__calls.filter(call => call[0] === 'local-files-request' && call[1]?.action === 'roots').length,
    list: globalThis.__calls.filter(call => call[0] === 'local-files-request' && call[1]?.action === 'list').length,
    names: [...document.querySelectorAll('section[aria-label="本地文件"] .re-file-name')].map(node => node.textContent),
  }))
  assert.equal(recovered.samePane, true, '重连恢复复用同一本地窗格实例')
  assert.equal(recovered.error, '')
  assert.equal(recovered.roots, 2, '首次失败后在控制通道恢复时自动重试一次 roots')
  assert.equal(recovered.list, 1)
  assert.ok(recovered.names.includes('demo.txt'))
})