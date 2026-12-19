import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 批量结果区工具回归：统计项作为筛选标签、复制全部与导出菜单。
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const req = createRequire(path.join(ROOT, 'package.json'))
const { chromium } = req('playwright')
const { themeCss } = await import(`file:///${ROOT.replace(/\\/g, '/')}/src/client/theme.ts`)

const read = rel => readFileSync(path.join(ROOT, rel), 'utf8')
const VENDOR = {
  '/vendor/react.js': read('node_modules/react/umd/react.development.js'),
  '/vendor/react-dom.js': read('node_modules/react-dom/umd/react-dom.development.js'),
  '/vendor/react-esm.js': "const R=window.React;export default R;export const {createElement,useState,useEffect,useRef,useId,useCallback,useMemo,createContext,useContext,Fragment,Children,cloneElement,forwardRef,memo,useLayoutEffect}=R",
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

const MAIN = `import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BatchPanel } from '/src/client/batch-panel.ts'
const calls = globalThis.__calls = []
const services = [
  { id: 'svc-1', name: 'redis', type: 'ssh', status: 'online', control: { mode: 'idle' }, host: '10.0.0.1', user: 'root', port: 22 },
  { id: 'svc-2', name: 'nacos', type: 'docker', status: 'online', control: { mode: 'idle' }, host: '10.0.0.2', user: 'root', port: 22, containerId: 'nacos' },
  { id: 'svc-3', name: 'offline-box', type: 'ssh', status: 'offline', control: { mode: 'idle' }, host: '10.0.0.3', user: 'root', port: 22 },
  { id: 'svc-4', name: 'loose', type: 'ssh', status: 'online', control: { mode: 'idle' }, host: '10.0.0.4', user: 'root', port: 22 },
  { id: 'svc-5', name: 'taken', type: 'ssh', status: 'online', control: { mode: 'human' }, host: '10.0.0.5', user: 'root', port: 22 },
]
const tree = {
  version: 1, revision: 1,
  tree: { roots: [
    { kind: 'folder', id: 'f-prod', name: '生产', children: [
      { kind: 'folder', id: 'f-core', name: '核心', children: [
        { kind: 'connection', serviceId: 'svc-1' },
        { kind: 'connection', serviceId: 'svc-2' },
      ] },
    ] },
    { kind: 'folder', id: 'f-test', name: '测试', children: [{ kind: 'connection', serviceId: 'svc-3' }] },
  ] },
}
function App() {
  const [snapshot, setSnapshot] = useState(undefined)
  const [history, setHistory] = useState([])
  const [connected, setConnected] = useState(true)
  const request = async (type, values) => { calls.push({ type, values }); return {} }
  useEffect(() => {
    globalThis.__seedHistory = items => { setHistory(items); setSnapshot(undefined) }
    globalThis.__setConnected = value => setConnected(value)
  }, [])
  return React.createElement(BatchPanel, { services, tree, connected, snapshot, history, request, close() {} })
}
createRoot(document.getElementById('root')).render(React.createElement(App))
`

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
  if (url.pathname.startsWith('/src/')) {
    const file = path.join(ROOT, url.pathname.slice(1))
    if (existsSync(file)) {
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
      response.end(stripTypeScriptTypes(read(url.pathname.slice(1)), { mode: 'transform' }))
      return
    }
  }
  const body = VENDOR[url.pathname]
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))

after(async () => {
  await browser?.close()
  server.close()
})

const SEED = [
  {
    id: 'seed-0', command: ':', running: false, startedAt: '2026-12-18T09:00:00.000Z', rows: [],
  },
  {
    id: 'seed-1', command: 'uptime', running: false, startedAt: '2026-12-17T09:00:00.000Z',
    rows: [
      { serviceId: 'svc-1', state: 'completed', exitCode: 0, outputPreview: 'redis ok' },
      { serviceId: 'svc-2', state: 'failed', exitCode: 2, outputPreview: 'nacos bad', error: 'boom' },
      { serviceId: 'svc-3', state: 'unknown', error: '结果未知原因' },
      { serviceId: 'svc-4', state: 'not-run', error: '终端未连接，请先显式重连' },
      { serviceId: 'svc-5', state: 'cancelled', error: '已取消' },
    ],
  },
  {
    id: 'seed-2', command: 'df -h', running: false, startedAt: '2026-12-16T09:00:00.000Z',
    rows: [{ serviceId: 'svc-1', state: 'completed', exitCode: 0, outputPreview: 'disk ok' }],
  },
  {
    id: 'seed-3', command: 'whoami', running: false, startedAt: '2026-12-15T09:00:00.000Z',
    rows: [
      { serviceId: 'svc-1', state: 'unknown', error: '结果未知' },
      { serviceId: 'svc-2', state: 'cancelled', error: '已取消' },
    ],
  },
  {
    id: 'seed-4', command: 'uptime', running: false, startedAt: '2026-12-14T09:00:00.000Z',
    rows: [{ serviceId: 'svc-3', state: 'failed', exitCode: 1, error: 'offline' }],
  },
  {
    id: 'seed-5', command: 'rm -rf /', running: false, startedAt: '2026-12-13T09:00:00.000Z',
    rows: [{ serviceId: 'svc-1', state: 'failed', exitCode: 1, error: 'denied' }],
  },
  {
    id: 'seed-6', command: 'uptime', running: false, startedAt: '2026-12-12T09:00:00.000Z',
    rows: [{ serviceId: 'svc-5', state: 'failed', exitCode: 1, error: 'controlled' }],
  },
]

const fresh = async () => {
  await page.goto(base)
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await page.waitForSelector('[data-batch-target="svc-1"]')
  await page.waitForFunction(() => typeof globalThis.__seedHistory === 'function')
  await page.evaluate(items => globalThis.__seedHistory(items), SEED)
}

const viewHistory = async id => {
  if (!(await page.locator('[data-batch-history-popover]').count())) {
    await page.click('[data-batch-history-toggle]')
    await page.waitForSelector('[data-batch-history-popover]')
  }
  await page.click(`[data-batch-history-view="${id}"]`)
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-popover]'))
  await page.waitForSelector('[data-batch-results]')
}

const recordKeys = () => page.locator('[data-batch-record]').evaluateAll(rows => rows.map(row => row.getAttribute('data-batch-record')))

test('stats act as filters without losing counts and reset when switching batch', async () => {
  await fresh()
  await viewHistory('seed-1')
  await page.waitForSelector('[data-batch-record="seed-1:svc-1"]')
  assert.equal((await recordKeys()).length, 5)

  const chips = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-batch-filter]')].map(el => [el.getAttribute('data-batch-filter'), { text: el.textContent, pressed: el.getAttribute('aria-pressed'), disabled: el.disabled }])))
  assert.equal(chips.completed.text, '成功 1')
  assert.equal(chips.failed.text, '失败 2')
  assert.equal(chips.running.text, '执行中 0')
  assert.equal(chips.running.disabled, true, '计数为 0 的分类不可筛选')
  assert.equal(chips.queued.text, '等待 0')
  assert.equal(chips.other.text, '其他 2')
  assert.equal(chips.completed.pressed, 'false')

  await page.click('[data-batch-filter="failed"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-record]').length === 2)
  assert.deepEqual(await recordKeys(), ['seed-1:svc-3', 'seed-1:svc-2'], '失败筛选包含 failed 与 unknown，与统计同源')
  assert.equal(await page.locator('[data-batch-filter="failed"]').getAttribute('aria-pressed'), 'true')
  assert.match(await page.locator('[data-batch-filter="failed"]').textContent(), /失败 2/, '筛选不改变统计数字')

  await page.click('[data-batch-filter="other"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-record]').length === 2)
  assert.deepEqual(await recordKeys(), ['seed-1:svc-5', 'seed-1:svc-4'])
  assert.equal(await page.locator('[data-batch-filter="failed"]').getAttribute('aria-pressed'), 'false')

  await page.click('[data-batch-filter="other"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-record]').length === 5)

  await page.click('[data-batch-filter="failed"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-record]').length === 2)
  await viewHistory('seed-2')
  await page.waitForSelector('[data-batch-record="seed-2:svc-1"]')
  assert.deepEqual(await recordKeys(), ['seed-2:svc-1'], '切换历史批次后筛选重置为全部')
  assert.equal(await page.locator('[data-batch-filter="failed"]').getAttribute('aria-pressed'), 'false')
  assert.deepEqual(pageErrors, [])
})

test('export menu copies filtered records, downloads summary, closes on Esc/outside and keeps layout', async () => {
  await fresh()
  await viewHistory('seed-1')
  await page.waitForSelector('[data-batch-record="seed-1:svc-1"]')
  assert.equal(await page.locator('[data-batch-export-menu]').count(), 0)

  const measure = () => page.evaluate(() => {
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
    return { workbench: rect(document.querySelector('[data-batch-workbench]')), results: rect(document.querySelector('[data-batch-results]')) }
  })
  const before = await measure()
  await page.click('[data-batch-export-toggle]')
  await page.waitForSelector('[data-batch-export-menu]')
  const after = await measure()
  assert.deepEqual(after, before, '导出菜单打开不挤压工作台与结果区')
  assert.equal(await page.locator('[data-batch-export-menu] [role="menuitem"]').count(), 2)
  assert.match(await page.locator('[data-batch-export-menu]').innerText(), /仅含每行 ≤2000 字符输出预览/)

  await page.click('[data-batch-export-toggle]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-export-menu]'))

  await page.click('[data-batch-filter="failed"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-record]').length === 2)
  await page.evaluate(() => {
    globalThis.__copied = ''
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: text => { globalThis.__copied = text; return Promise.resolve() } } })
  })
  await page.click('[data-batch-export-toggle]')
  await page.waitForSelector('[data-batch-export-menu]')
  await page.click('[data-batch-copy-all]')
  await page.waitForFunction(() => document.querySelector('[data-batch-copy-all]')?.textContent === '已复制')
  const copied = await page.evaluate(() => globalThis.__copied)
  assert.ok(copied.includes('== nacos（失败 · exit 2） ==\nnacos bad'), copied)
  assert.ok(copied.includes('== offline-box（结果未知） ==\n结果未知原因'), copied)
  assert.equal(copied.includes('redis'), false, '复制范围跟随当前筛选')

  await page.evaluate(() => {
    globalThis.__downloads = []
    globalThis.__blobs = []
    const NativeBlob = Blob
    globalThis.Blob = class extends NativeBlob { constructor(parts, options) { super(parts, options); globalThis.__blobs.push(parts.join('')) } }
    URL.createObjectURL = () => 'blob:batch'
    URL.revokeObjectURL = () => {}
    HTMLAnchorElement.prototype.click = function () { globalThis.__downloads.push({ download: this.download, href: this.href }) }
  })
  await page.click('[data-batch-export-download]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-export-menu]'))
  const downloads = await page.evaluate(() => globalThis.__downloads)
  assert.equal(downloads.length, 1)
  assert.match(downloads[0].download, /^batch-\d{8}-\d{4}\.txt$/)
  assert.equal(downloads[0].href, 'blob:batch')
  assert.ok((await page.evaluate(() => globalThis.__blobs[0])).includes('== nacos（失败 · exit 2） =='))

  await page.click('[data-batch-export-toggle]')
  await page.waitForSelector('[data-batch-export-menu]')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-export-menu]'))
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-export-toggle]')), true, 'Esc 关闭后焦点回到导出按钮')

  await page.click('[data-batch-export-toggle]')
  await page.waitForSelector('[data-batch-export-menu]')
  await page.mouse.click(700, 16)
  await page.waitForFunction(() => !document.querySelector('[data-batch-export-menu]'))
  assert.deepEqual(pageErrors, [])
})

test('rerun button targets only failed and not-run rows with the batch command', async () => {
  await fresh()
  await viewHistory('seed-1')
  await page.waitForSelector('[data-batch-record="seed-1:svc-1"]')
  const rerun = page.locator('[data-batch-rerun]')
  assert.equal(await rerun.textContent(), '重跑失败/未执行 (2)')
  assert.equal(await rerun.isDisabled(), false)
  assert.equal(await page.locator('textarea[aria-label="批量命令"]').inputValue(), '')
  await page.evaluate(() => { globalThis.__calls.length = 0 })
  await rerun.click()
  await page.waitForFunction(() => globalThis.__calls.length === 1)
  assert.deepEqual(await page.evaluate(() => globalThis.__calls[0]), {
    type: 'batch-start', values: { serviceIds: ['svc-2', 'svc-4'], command: 'uptime' },
  })
  assert.equal(await page.locator('textarea[aria-label="批量命令"]').inputValue(), '', '重跑不改写编辑器')

  await viewHistory('seed-2')
  await page.waitForSelector('[data-batch-record="seed-2:svc-1"]')
  assert.equal(await page.locator('[data-batch-rerun]').count(), 0, '全成功批次不显示重跑')

  await viewHistory('seed-3')
  await page.waitForSelector('[data-batch-record="seed-3:svc-1"]')
  assert.equal(await page.locator('[data-batch-rerun]').count(), 0, 'unknown 与 cancelled 不算可重跑项')

  await viewHistory('seed-4')
  await page.waitForSelector('[data-batch-record="seed-4:svc-3"]')
  assert.equal(await page.locator('[data-batch-rerun]').isDisabled(), true, '离线终端不可重跑')
  assert.match(await page.locator('[data-batch-rerun]').getAttribute('title'), /当前不可执行/)

  await viewHistory('seed-5')
  await page.waitForSelector('[data-batch-record="seed-5:svc-1"]')
  assert.equal(await page.locator('[data-batch-rerun]').isDisabled(), true, '危险命令不可重跑')
  assert.match(await page.locator('[data-batch-rerun]').getAttribute('title'), /危险命令策略/)

  await viewHistory('seed-6')
  await page.waitForSelector('[data-batch-record="seed-6:svc-5"]')
  assert.equal(await page.locator('[data-batch-rerun]').isDisabled(), true, '人工控制中的终端不可重跑')

  await viewHistory('seed-1')
  await page.waitForSelector('[data-batch-record="seed-1:svc-1"]')
  await page.evaluate(() => globalThis.__setConnected(false))
  await page.waitForFunction(() => document.querySelector('[data-batch-rerun]')?.disabled === true)
  assert.match(await page.locator('[data-batch-rerun]').getAttribute('title'), /连接已断开/)
  await page.evaluate(() => globalThis.__setConnected(true))
  await page.waitForFunction(() => document.querySelector('[data-batch-rerun]')?.disabled === false)
  assert.deepEqual(pageErrors, [])
})

test('snippet popover saves, applies, deletes across reloads without shifting layout', async () => {
  await fresh()
  const textarea = page.locator('textarea[aria-label="批量命令"]')
  assert.equal(await page.locator('[data-batch-snippets-toggle]').textContent(), '片段')

  const measure = () => page.evaluate(() => {
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
    return { workbench: rect(document.querySelector('[data-batch-workbench]')), zone: rect(document.querySelector('[data-batch-command-zone]')) }
  })
  const before = await measure()
  await page.click('[data-batch-snippets-toggle]')
  await page.waitForSelector('[data-batch-snippets-popover]')
  assert.match(await page.locator('[data-batch-snippets-popover]').innerText(), /还没有保存的片段/)
  assert.equal(await page.locator('[data-batch-snippet-save]').isDisabled(), true, '编辑器为空时不可保存')
  assert.deepEqual(await measure(), before, '片段浮层打开不挤压布局')

  await textarea.fill('df -h\ndf -i')
  await page.waitForFunction(() => document.querySelector('[data-batch-snippet-save]')?.disabled === false)
  await page.click('[data-batch-snippet-save]')
  await page.waitForSelector('[data-batch-snippet-apply]')
  assert.equal(await page.locator('[data-batch-snippet-apply]').getAttribute('data-batch-snippet-apply'), 'df -h\ndf -i')
  assert.equal(await page.locator('.re-bs-snippet-name').textContent(), 'df -h')
  assert.match(await page.locator('[data-batch-snippets-popover]').innerText(), /1 \/ 50/)

  await textarea.fill('uptime')
  await page.waitForFunction(() => document.querySelector('[data-batch-snippet-save]')?.disabled === false)
  await page.click('[data-batch-snippet-save]')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-snippet-apply]').length === 2)
  assert.equal(await page.locator('[data-batch-snippet-apply]').first().getAttribute('data-batch-snippet-apply'), 'uptime', '新片段置顶')

  await page.locator('[data-batch-snippet-apply]').first().click()
  await page.waitForFunction(() => !document.querySelector('[data-batch-snippets-popover]'))
  assert.equal(await textarea.inputValue(), 'uptime', '应用片段替换编辑器内容')

  await page.reload()
  await page.waitForSelector('[data-batch-snippets-toggle]')
  await page.click('[data-batch-snippets-toggle]')
  await page.waitForSelector('[data-batch-snippets-popover]')
  assert.equal(await page.locator('[data-batch-snippet-apply]').count(), 2, '刷新后片段仍在')

  await page.click('[data-batch-snippet-delete="uptime"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-snippet-apply]').length === 1)
  assert.equal(await page.locator('[data-batch-snippet-apply]').getAttribute('data-batch-snippet-apply'), 'df -h\ndf -i')

  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-snippets-popover]'))
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-snippets-toggle]')), true, 'Esc 关闭后焦点回到片段按钮')

  await page.click('[data-batch-snippets-toggle]')
  await page.waitForSelector('[data-batch-snippets-popover]')
  await page.mouse.click(700, 16)
  await page.waitForFunction(() => !document.querySelector('[data-batch-snippets-popover]'))
  await page.evaluate(() => localStorage.clear())
  assert.deepEqual(pageErrors, [])
})

test('target sets save current selection, apply with filtering, delete and keep header width', async () => {
  await fresh()
  await page.click('[data-batch-target="svc-1"]')
  await page.click('[data-batch-target="svc-2"]')
  await page.waitForFunction(() => /已选\s*2\s*\/\s*5/.test(document.querySelector('.re-bs-t-head')?.textContent ?? ''))

  const measure = () => page.evaluate(() => {
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
    return { left: rect(document.querySelector('.re-bs-targets')), workbench: rect(document.querySelector('[data-batch-workbench]')) }
  })
  const before = await measure()
  await page.click('[data-batch-sets-toggle]')
  await page.waitForSelector('[data-batch-sets-popover]')
  assert.match(await page.locator('[data-batch-sets-popover]').innerText(), /还没有保存的集合/)
  assert.deepEqual(await measure(), before, '集合浮层打开不挤压布局')
  await page.click('[data-batch-set-save]')
  await page.waitForSelector('[data-batch-set-apply="集合 1"]')
  assert.match(await page.locator('[data-batch-set-apply="集合 1"]').innerText(), /2 个终端/)

  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-sets-popover]'))
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-sets-toggle]')), true, 'Esc 关闭后焦点回到集合按钮')

  await page.click('[data-batch-clear]')
  await page.waitForFunction(() => /已选\s*0\s*\/\s*5/.test(document.querySelector('.re-bs-t-head')?.textContent ?? ''))
  await page.click('[data-batch-sets-toggle]')
  await page.waitForSelector('[data-batch-sets-popover]')
  await page.click('[data-batch-set-apply="集合 1"]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-sets-popover]'))
  await page.waitForFunction(() => /已选\s*2\s*\/\s*5/.test(document.querySelector('.re-bs-t-head')?.textContent ?? ''), null, { timeout: 3000 })

  await page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key))
    data.items.unshift({ name: '旧集合', ids: ['svc-1', 'ghost', 'svc-3'] })
    localStorage.setItem(key, JSON.stringify(data))
  }, 'dsh-remote-exec:batch-target-sets')
  await page.reload()
  await page.waitForSelector('[data-batch-target="svc-1"]')
  await page.click('[data-batch-sets-toggle]')
  await page.waitForSelector('[data-batch-sets-popover]')
  assert.match(await page.locator('[data-batch-set-apply="旧集合"]').innerText(), /3 个终端 · 2 个当前不可用/)
  await page.click('[data-batch-set-apply="旧集合"]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-sets-popover]'))
  await page.waitForFunction(() => /已选\s*1\s*\/\s*5/.test(document.querySelector('.re-bs-t-head')?.textContent ?? ''), null, { timeout: 3000 })

  await page.click('[data-batch-sets-toggle]')
  await page.waitForSelector('[data-batch-sets-popover]')
  await page.click('[data-batch-set-delete="旧集合"]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-set-delete="旧集合"]'))
  assert.equal(await page.locator('[data-batch-set-apply="集合 1"]').count(), 1)
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-sets-popover]'))

  const headerMetrics = () => page.evaluate(() => {
    const head = document.querySelector('.re-bs-t-head')
    const left = document.querySelector('.re-bs-targets').getBoundingClientRect()
    return { scrollWidth: head.scrollWidth, clientWidth: head.clientWidth, height: head.getBoundingClientRect().height, leftWidth: left.width }
  })
  await page.click('[data-batch-target="svc-2"]')
  await page.waitForFunction(() => /已选\s*2\s*\/\s*5/.test(document.querySelector('.re-bs-t-head')?.textContent ?? ''))
  const wide = await headerMetrics()
  assert.ok(wide.scrollWidth <= wide.clientWidth + 1, `1440 视口头栏不横向溢出: ${JSON.stringify(wide)}`)
  assert.equal(wide.height, 40, '1440 视口头栏保持单行 40px')

  await page.setViewportSize({ width: 1180, height: 900 })
  await page.waitForFunction(() => window.innerWidth === 1180)
  const narrow = await headerMetrics()
  assert.ok(narrow.scrollWidth <= narrow.clientWidth + 1, `1180 视口头栏不横向溢出: ${JSON.stringify(narrow)}`)
  assert.ok(narrow.height >= 40 && narrow.height <= 64, `1180 视口允许换行但不异常增高: ${JSON.stringify(narrow)}`)
  assert.ok(narrow.leftWidth >= 257 && narrow.leftWidth <= 285, `左列宽度保持窄屏规格: ${JSON.stringify(narrow)}`)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
  assert.deepEqual(pageErrors, [])
})