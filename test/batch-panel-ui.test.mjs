import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 真实渲染交互回归：无头浏览器里操作 BatchPanel，覆盖运行中勾选保留、
 * 完成后的再次执行 / 手动取消 / 清空，以及结果行只展开输出块并保留命令提示。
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
const initial = [
  { id: 'svc-1', name: 'redis', type: 'ssh', status: 'online', control: { mode: 'idle' } },
  { id: 'svc-2', name: 'nacos', type: 'docker', status: 'online', control: { mode: 'idle' } },
]
let seq = 0
function App() {
  const [services, setServices] = useState(initial)
  const [snapshot, setSnapshot] = useState(undefined)
  const request = async (type, values) => {
    calls.push({ type, values })
    if (type === 'batch-start') {
      seq++
      const id = 'batch-' + seq
      setServices(current => current.map(row => values.serviceIds.includes(row.id) ? { ...row, control: { mode: 'agent' } } : row))
      setSnapshot({ id, running: true, command: values.command, rows: values.serviceIds.map((serviceId, index) => ({ serviceId, state: index === 0 ? 'running' : 'queued', runId: 'run-' + seq + '-' + serviceId })) })
    }
    return {}
  }
  useEffect(() => {
    globalThis.__complete = output => {
      setServices(current => current.map(row => ({ ...row, control: { mode: 'idle' } })))
      setSnapshot(prev => prev && ({ ...prev, running: false, rows: prev.rows.map((row, index) => ({ ...row, state: 'completed', exitCode: 0, outputPreview: index === 0 ? output : 'ok:' + row.serviceId })) }))
    }
    globalThis.__setBlocked = () => {
      setServices(current => current.map((row, index) => index === 0 ? { ...row, status: 'offline' } : { ...row, control: { mode: 'human' } }))
    }
  }, [])
  return React.createElement(BatchPanel, { services, connected: true, snapshot, request, close() {} })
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
const page = await browser.newPage({ viewport: { width: 1180, height: 760 } })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
const waitButton = text => page.waitForFunction(expected => {
  const button = document.querySelector('[data-batch-run]')
  return button && button.textContent.trim() === expected
}, text, { timeout: 5000 })
const checkState = () => page.evaluate(() => {
  const panelText = document.querySelector('[data-batch-panel]')?.textContent ?? ''
  const selected = panelText.match(/已选\s*(\d+)\s*\/\s*(\d+)/)
  return {
    checked: [...document.querySelectorAll('[data-batch-target] input[type=checkbox]')].map(input => input.checked),
    disabled: [...document.querySelectorAll('[data-batch-target] input[type=checkbox]')].map(input => input.disabled),
    selectedLabel: selected ? `${selected[1]}/${selected[2]}` : null,
    legacyHeader: panelText.includes('个终端'),
    clearDisabled: document.querySelector('[data-batch-clear]')?.disabled,
    blockedLabels: [...document.querySelectorAll('[data-batch-target]')].map(row => row.textContent),
  }
})

after(async () => {
  await browser?.close()
  server.close()
})

test('batch panel preserves selection through running and completion, then reruns or clears manually', async () => {
  await page.goto(base)
  await page.waitForSelector('[data-batch-target="svc-1"]')
  await page.check('[data-batch-target="svc-1"] input[type=checkbox]')
  await page.check('[data-batch-target="svc-2"] input[type=checkbox]')
  await page.fill('textarea[aria-label="批量命令"]', 'ls -la')
  await waitButton('执行 (2)')
  await page.click('[data-batch-run]')
  await waitButton('执行中…')

  const running = await checkState()
  assert.deepEqual(running.checked, [true, true], '运行中必须保持勾选')
  assert.deepEqual(running.disabled, [true, true], '运行中复选框锁定但不清空')
  assert.equal(running.selectedLabel, '2/2')
  assert.equal(running.legacyHeader, false, '顶部旧「已选 x 个终端」文案已移除')
  assert.equal(running.clearDisabled, true)
  for (const text of running.blockedLabels) assert.doesNotMatch(text, /AI 执行中/)
  const cancelText = await page.locator('button', { hasText: '取消未开始' }).textContent()
  assert.match(cancelText, /取消未开始 \(1\)/)
  await page.locator('button', { hasText: '取消未开始' }).click()
  await page.waitForFunction(() => globalThis.__calls.some(call => call.type === 'batch-cancel'))
  const cancelCall = await page.evaluate(() => globalThis.__calls.find(call => call.type === 'batch-cancel'))
  assert.equal(cancelCall.values.batchId, 'batch-1')

  await page.evaluate(() => globalThis.__complete('total 4\ndemo.txt'))
  await waitButton('再次执行 (2)')
  const completed = await checkState()
  assert.deepEqual(completed.checked, [true, true], '完成后保留勾选')
  assert.deepEqual(completed.disabled, [false, false], '完成后恢复可编辑')
  assert.equal(completed.clearDisabled, false)
  await page.waitForFunction(() => {
    const row = document.querySelector('[data-batch-row="svc-1"]')
    return row && row.textContent.includes('exit 0') && row.textContent.includes('成功')
  })
  assert.equal(await page.locator('[data-batch-command-chip]').count(), 0, '结果行不再渲染重复命令 chip')
  assert.doesNotMatch(await page.locator('[data-batch-row="svc-1"]').textContent(), /\$ ls -la/)
  assert.equal(await page.locator('textarea[aria-label="批量命令"]').inputValue(), 'ls -la', '命令仍保留在编辑器中')

  // 展开结果行只出现返回输出代码块，不把输入命令块塞进展开区。
  assert.equal(await page.locator('[data-batch-row="svc-1"] [data-output-block]').count(), 0)
  await page.click('[data-batch-row="svc-1"] > button')
  await page.waitForSelector('[data-batch-row="svc-1"] [data-output-block]')
  assert.match(await page.locator('[data-batch-row="svc-1"] [data-output-block]').textContent(), /total 4/)
  assert.equal(await page.locator('[data-batch-row="svc-1"] .re-ws-cmd').count(), 0, '展开区不渲染输入命令块')
  assert.equal(await page.locator('[data-batch-row="svc-1"] pre').count(), 1)

  // 用户手动取消一个目标后，按钮数量与投递列表同步；重新勾选后可以再次执行。
  await page.uncheck('[data-batch-target="svc-2"] input[type=checkbox]')
  await waitButton('再次执行 (1)')
  await page.check('[data-batch-target="svc-2"] input[type=checkbox]')
  await waitButton('再次执行 (2)')
  await page.click('[data-batch-run]')
  await waitButton('执行中…')
  const starts = await page.evaluate(() => globalThis.__calls.filter(call => call.type === 'batch-start').map(call => call.values))
  assert.equal(starts.length, 2)
  assert.deepEqual(starts[1].serviceIds, ['svc-1', 'svc-2'])
  assert.equal(starts[1].command, 'ls -la')
  const rerunning = await checkState()
  assert.deepEqual(rerunning.checked, [true, true])
  assert.equal(rerunning.selectedLabel, '2/2')

  await page.evaluate(() => globalThis.__complete('second run output'))
  await waitButton('再次执行 (2)')
  await page.click('[data-batch-record="batch-2:svc-1"] > button')
  await page.waitForSelector('[data-batch-record="batch-2:svc-1"] [data-output-block]')
  assert.match(await page.locator('[data-batch-record="batch-2:svc-1"] [data-output-block]').textContent(), /second run output/)

  await page.click('[data-batch-clear]')
  await page.waitForFunction(() => /已选\s*0\s*\/\s*2/.test(document.querySelector('[data-batch-panel]')?.textContent ?? ''))
  const cleared = await checkState()
  assert.equal(cleared.selectedLabel, '0/2')
  assert.deepEqual(cleared.checked, [false, false])
  assert.deepEqual(cleared.disabled, [false, false])
  await waitButton('执行 (0)')
  assert.equal(await page.locator('[data-batch-run]').isDisabled(), true)
  assert.deepEqual(pageErrors, [])
})