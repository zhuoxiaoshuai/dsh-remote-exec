import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 批量面板树结构、父节点全选、回车执行与批量历史（回看/删除/清空）的真实浏览器回归。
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
const oldOlder = {
  id: 'old-2', command: 'echo oldest', running: false, startedAt: '2026-12-16T09:00:00.000Z',
  rows: [{ serviceId: 'svc-4', state: 'completed', exitCode: 0, outputPreview: 'oldest output' }],
}
const oldLatest = {
  id: 'old-1', command: 'echo old', running: false, startedAt: '2026-12-17T09:00:00.000Z',
  rows: [{ serviceId: 'svc-1', state: 'completed', exitCode: 0, outputPreview: 'old output' }],
}
let seq = 0
function App() {
  const [snapshot, setSnapshot] = useState(oldLatest)
  const [history, setHistory] = useState([oldLatest, oldOlder])
  const request = async (type, values) => {
    calls.push({ type, values })
    if (type === 'batch-start') {
      seq++
      const next = {
        id: 'batch-' + seq, command: values.command, running: true, startedAt: '2026-12-17T10:00:00.000Z',
        rows: values.serviceIds.map((serviceId, index) => ({ serviceId, state: index === 0 ? 'running' : 'queued', runId: 'run-' + seq + '-' + serviceId })),
      }
      setSnapshot(next)
      setHistory(current => [next, ...current].slice(0, 100))
    } else if (type === 'batch-delete') {
      const next = history.filter(item => item.id !== values.batchId)
      setHistory(next)
      if (snapshot && snapshot.id === values.batchId) setSnapshot(next[0])
    } else if (type === 'batch-clear') {
      const next = history.filter(item => item.running)
      setHistory(next)
      if (snapshot && !snapshot.running) setSnapshot(next[0])
    }
    return {}
  }
  useEffect(() => {
    globalThis.__complete = () => {
      setHistory(current => current.map(item => item.running ? {
        ...item, running: false,
        rows: item.rows.map(row => ({ ...row, state: 'completed', exitCode: 0, outputPreview: 'done:' + row.serviceId })),
      } : item))
      setSnapshot(current => current && current.running ? {
        ...current, running: false,
        rows: current.rows.map(row => ({ ...row, state: 'completed', exitCode: 0, outputPreview: 'done:' + row.serviceId })),
      } : current)
    }
  }, [])
  return React.createElement(BatchPanel, { services, tree, connected: true, snapshot, history, request, close() {} })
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
const page = await browser.newPage({ viewport: { width: 1180, height: 860 } })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
const ensureHistoryOpen = async () => {
  if (!(await page.locator('[data-batch-history-popover]').count())) {
    await page.click('[data-batch-history-toggle]')
    await page.waitForSelector('[data-batch-history-popover]')
  }
}

after(async () => {
  await browser?.close()
  server.close()
})

test('batch targets keep tree hierarchy, parent checkbox selects selectable descendants and supports Enter/history', async () => {
  await page.goto(base)
  await page.waitForSelector('[data-batch-target="svc-1"]')

  // 层级与顺序：生产 / 核心（redis、nacos）、测试（offline-box）、未分组（loose）
  const structure = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('[data-batch-group]')].map(row => row.getAttribute('data-batch-group')),
    targets: [...document.querySelectorAll('[data-batch-target]')].map(row => row.getAttribute('data-batch-target')),
    nested: !!document.querySelector('[data-batch-group="生产"] ~ [data-batch-group="核心"]'),
  }))
  assert.deepEqual(structure.groups, ['生产', '核心', '测试', '未分组'])
  assert.deepEqual(structure.targets, ['svc-1', 'svc-2', 'svc-3', 'svc-4'])

  // 勾选父文件夹 -> 选中其下全部可执行子节点；半选态；再点全选/取消全选
  const parent = page.locator('input[aria-label="选择分组 生产"]')
  await parent.check()
  let state = await page.evaluate(() => ({
    checked: ['svc-1', 'svc-2'].map(id => document.querySelector('[data-batch-target="' + id + '"] input').checked),
    header: /已选\s*2\s*\/\s*4/.test(document.querySelector('[data-batch-panel]').textContent),
    folderChecked: document.querySelector('input[aria-label="选择分组 生产"]').checked,
  }))
  assert.deepEqual(state.checked, [true, true])
  assert.equal(state.header, true)
  assert.equal(state.folderChecked, true)
  await page.uncheck('[data-batch-target="svc-2"] input[type=checkbox]')
  let ind = await page.evaluate(() => {
    const box = document.querySelector('input[aria-label="选择分组 生产"]')
    return { checked: box.checked, indeterminate: box.indeterminate }
  })
  assert.deepEqual(ind, { checked: false, indeterminate: true }, '部分子节点选中时父节点显示半选')
  await parent.click()
  state = await page.evaluate(() => ({
    checked: [...document.querySelectorAll('[data-batch-target] input')].map(input => input.checked).slice(0, 2),
  }))
  assert.deepEqual(state.checked, [true, true], '父节点半选时点击选中剩余可执行子节点')
  await parent.click()
  state = await page.evaluate(() => ({
    checked: [...document.querySelectorAll('[data-batch-target] input')].map(input => input.checked).slice(0, 2),
  }))
  assert.deepEqual(state.checked, [false, false], '父节点全选时点击取消其下全部子节点')

  // 不可用终端不被父节点选中；测试分组只有离线节点，复选框禁用
  const testFolder = await page.evaluate(() => {
    const box = document.querySelector('input[aria-label="选择分组 测试"]')
    return { disabled: box.disabled, serviceDisabled: document.querySelector('[data-batch-target="svc-3"] input').disabled }
  })
  assert.deepEqual(testFolder, { disabled: true, serviceDisabled: true })

  // 折叠/展开
  const coreRow = page.locator('[data-batch-group="核心"]')
  await coreRow.locator('[data-batch-folder-toggle]').click()
  assert.equal(await page.locator('[data-batch-target="svc-1"]').count(), 0)
  await coreRow.locator('[data-batch-folder-toggle]').click()
  await page.waitForSelector('[data-batch-target="svc-1"]')

  // 搜索默认折叠，点击搜索图标展开并自动聚焦；过滤保留祖先路径，清空恢复全量树
  assert.equal(await page.locator('[data-batch-search-input]').count(), 0, '搜索默认折叠')
  await page.click('[data-batch-search-toggle]')
  const search = page.locator('[data-batch-search-input]')
  await search.waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-search-input]')), true, '展开后自动聚焦搜索框')
  await search.fill('nacos')
  await page.waitForFunction(() => !document.querySelector('[data-batch-target="svc-1"]'))
  const searched = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('[data-batch-group]')].map(row => row.getAttribute('data-batch-group')),
    targets: [...document.querySelectorAll('[data-batch-target]')].map(row => row.getAttribute('data-batch-target')),
  }))
  assert.deepEqual(searched, { groups: ['生产', '核心'], targets: ['svc-2'] })
  assert.deepEqual(await page.locator('[data-batch-target="svc-2"] mark').evaluateAll(nodes => nodes.map(node => node.textContent)), ['nacos'])
  await search.fill('生产')
  await page.waitForFunction(() => !document.querySelector('[data-batch-target="svc-4"]'))
  assert.deepEqual(await page.locator('[data-batch-group="生产"] mark').evaluateAll(nodes => nodes.map(node => node.textContent)), ['生产'])
  assert.equal(await page.locator('[data-batch-target="svc-1"] mark').count(), 0, '仅命中祖先路径的目标行不误高亮')
  await search.fill('')
  await page.waitForSelector('[data-batch-target="svc-1"]')
  assert.equal(await page.locator('[data-batch-target]').count(), 4, '清空 query 后恢复全量树')
  // Esc 关闭搜索并清空 query
  await search.fill('nacos')
  await page.waitForFunction(() => !document.querySelector('[data-batch-target="svc-1"]'))
  await search.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-search-input]'))
  await page.waitForSelector('[data-batch-target="svc-1"]')
  await page.click('[data-batch-search-toggle]')
  await page.waitForSelector('[data-batch-search-input]')
  assert.equal(await page.locator('[data-batch-search-input]').inputValue(), '', 'Esc 关闭后 query 已清空')
  // 再次点击搜索图标关闭并清空 query
  await page.locator('[data-batch-search-input]').fill('redis')
  await page.click('[data-batch-search-toggle]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-search-input]'))
  await page.waitForSelector('[data-batch-target="svc-1"]')
  await page.click('[data-batch-search-toggle]')
  await page.waitForSelector('[data-batch-search-input]')
  assert.equal(await page.locator('[data-batch-search-input]').inputValue(), '', '再次点击图标关闭后 query 已清空')
  await page.click('[data-batch-search-toggle]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-search-input]'))

  // 回车执行；Shift+Enter 仅换行
  await parent.click()
  const textarea = page.locator('textarea[aria-label="批量命令"]')
  await textarea.fill('echo line1')
  await textarea.press('Shift+Enter')
  assert.equal(await textarea.inputValue(), 'echo line1\n')
  assert.equal(await page.evaluate(() => globalThis.__calls.filter(call => call.type === 'batch-start').length), 0)
  await textarea.fill('uptime')
  await textarea.press('Enter')
  await page.waitForFunction(() => globalThis.__calls.some(call => call.type === 'batch-start'))
  const start = await page.evaluate(() => globalThis.__calls.find(call => call.type === 'batch-start'))
  assert.equal(start.values.command, 'uptime')
  assert.deepEqual([...start.values.serviceIds].sort(), ['svc-1', 'svc-2'])
  // 历史默认折叠，点击底部触发栏后才渲染列表
  assert.equal(await page.locator('[data-batch-history-popover]').count(), 0, '历史默认折叠')
  assert.equal(await page.locator('[data-batch-history-row="batch-1"]').count(), 0, '折叠时不渲染历史列表')
  await page.click('[data-batch-history-toggle]')
  await page.waitForSelector('[data-batch-history-popover]')
  await page.waitForFunction(() => document.querySelector('[data-batch-history-row="batch-1"]'))
  assert.equal(await page.locator('[data-batch-panel]').count(), 1, '执行后批量面板保持展示')
  assert.equal(await page.locator('[data-batch-history-delete="batch-1"]').isDisabled(), true, '运行中的记录不可删除')

  await page.evaluate(() => globalThis.__complete())
  await ensureHistoryOpen()
  await page.waitForFunction(() => {
    const row = document.querySelector('[data-batch-history-row="batch-1"]')
    return row && /成功\s*2\/2/.test(row.textContent)
  })
  const historyTexts = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-batch-history-row]')].map(row => [row.getAttribute('data-batch-history-row'), row.textContent])))
  assert.match(historyTexts['old-1'], /成功\s*1\/1/, '历史行使用状态 pill 语义')
  assert.doesNotMatch(historyTexts['batch-1'], /共 \d+/, '不再渲染旧的双行计数副文案')
  assert.match(historyTexts['old-2'], /\$ echo oldest/, '命令仍在历史记录中可见')
  assert.equal(await page.locator('[data-batch-record="old-1:svc-1"]').count(), 1, '初始记录保留')
  assert.equal(await page.locator('[data-batch-record="batch-1:svc-1"]').count(), 1, '完成后的新结果追加到记录区')
  assert.equal(await page.locator('[data-batch-history-clear]').isDisabled(), false)

  // 点击历史记录回看旧批次输出（回看后关闭浮层），再删除指定记录与清空
  await ensureHistoryOpen()
  await page.click('[data-batch-history-view="old-2"]')
  await page.waitForSelector('[data-batch-row="svc-4"]')
  assert.equal(await page.locator('[data-batch-history-popover]').count(), 0, '点击历史回看后关闭浮层')
  assert.match(await page.locator('[data-batch-panel]').textContent(), /历史批次/)
  await page.click('[data-batch-row="svc-4"] > button')
  await page.waitForSelector('[data-batch-row="svc-4"] [data-output-block]')
  assert.match(await page.locator('[data-batch-row="svc-4"] [data-output-block]').textContent(), /oldest output/)
  await ensureHistoryOpen()
  await page.click('[data-batch-history-delete="batch-1"]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-row="batch-1"]'))
  const deleteCall = await page.evaluate(() => globalThis.__calls.find(call => call.type === 'batch-delete'))
  assert.equal(deleteCall.values.batchId, 'batch-1')

  await ensureHistoryOpen()
  await page.click('[data-batch-history-clear]')
  await page.waitForFunction(() => globalThis.__calls.some(call => call.type === 'batch-clear'))
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-row]'))
  await page.waitForFunction(() => /0\s*\/\s*100/.test(document.querySelector('[data-batch-history]')?.textContent ?? ''))
  await ensureHistoryOpen()
  const emptyText = await page.locator('[data-batch-panel]').textContent()
  assert.match(emptyText, /暂无执行历史/)
  assert.doesNotMatch(emptyText, /暂无批量执行记录/)
  assert.doesNotMatch(emptyText, /尚未开始批量执行/)
  assert.deepEqual(pageErrors, [])
})