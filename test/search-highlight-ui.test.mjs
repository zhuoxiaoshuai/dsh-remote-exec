import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 执行记录搜索与资源候选搜索的真实浏览器回归：折叠命中摘要、展开命令/输出高亮、
 * 以及资源下拉连续/模糊两种高亮口径。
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
${themeCss}
</style></head><body><div class="remote-shell-root" style="position:static;height:760px">
<div id="ops" style="height:600px"></div><div id="res" style="padding:16px 22px"></div>
</div>
<script src="/vendor/react.js"></script><script src="/vendor/react-dom.js"></script>
<script type="importmap">{"imports":{"react":"/vendor/react-esm.js","react-dom/client":"/vendor/react-dom-client.js"}}</script>
<script type="module" src="/main.js"></script></body></html>`

const MAIN = `import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { OperationPanel } from '/src/client/operation-panel.ts'
import { ResourceSelect } from '/src/client/resource-select.ts'
const services = [
  { id: 'ssh-a', name: 'nacos', type: 'ssh', status: 'online', user: 'ops', host: '10.0.0.1', port: 22 },
  { id: 'docker-b', name: 'redis', type: 'docker', status: 'online', engine: true, containerName: 'redis-main' },
]
const base = { actorKey: 'host:agent:task-1', entrypoint: 'agent', requestKey: 'req-1', generation: 2, targetRevision: 1, kind: 'exec',
  parameterDigest: 'digest', revision: 4, phase: 'settled', dispatch: 'started', settledAt: '2026-10-05T00:00:02Z', exitCode: 0, persistence: 'saved' }
const records = {
  'run-11111111': { ...base, id: 'run-11111111', serviceId: 'ssh-a', purpose: '检查磁盘容量', commandPreview: 'df -h /var/log/needle/path', outputPreview: 'server ok', outcome: 'succeeded', createdAt: '2026-10-05T00:00:00Z' },
  'run-22222222': { ...base, id: 'run-22222222', serviceId: 'docker-b', purpose: '清理缓存', commandPreview: 'redis-cli flushdb', outputPreview: 'permission denied', outcome: 'failed', exitCode: 1, createdAt: '2026-10-05T00:01:00Z' },
  'run-33333333': { ...base, id: 'run-33333333', serviceId: 'ssh-a', purpose: '查看状态', commandPreview: 'uptime', outputPreview: 'all good', outcome: 'succeeded', createdAt: '2026-10-05T00:02:00Z' },
}
createRoot(document.getElementById('ops')).render(React.createElement(OperationPanel, {
  connected: true, services, records, request: async () => ({}), close() {},
}))
function ResourceHarness() {
  const [value, setValue] = useState('')
  return React.createElement(ResourceSelect, { label: '目标资源', value, disabled: false, onChange: setValue, rows: [
    { value: 'a', label: 'StatefulSet · sonic-db' },
    { value: 'b', label: 'StatefulSet · sonic-db-backup' },
    { value: 'c', label: 'Deployment · monitor-service' },
  ] })
}
createRoot(document.getElementById('res')).render(React.createElement(ResourceHarness))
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

after(async () => {
  await browser?.close()
  server.close()
})

const marks = locator => locator.evaluateAll(nodes => nodes.map(node => node.textContent))

test('operation search highlights collapsed metadata, exposes hidden-match excerpts and highlights expanded detail', { timeout: 60000 }, async () => {
  await page.goto(base)
  await page.waitForSelector('[data-record-card="run-11111111"]')
  const search = page.locator('[data-operation-panel] input[type="search"]')

  await search.fill('needle')
  await page.waitForFunction(() => document.querySelectorAll('[data-record-card]').length === 1)
  const card = page.locator('[data-record-card="run-11111111"]')
  assert.equal(await card.getAttribute('aria-expanded'), 'false')
  const excerpt = page.locator('[data-record-match-excerpt="command"]')
  assert.match(await excerpt.textContent(), /命令/)
  assert.deepEqual(await marks(excerpt.locator('mark')), ['needle'])
  assert.equal(await page.locator('[data-record-card] .re-ws-cmd').count(), 0, '折叠态仍不渲染命令块')

  await card.click()
  await page.waitForFunction(() => document.querySelector('[data-record-card="run-11111111"]')?.getAttribute('aria-expanded') === 'true')
  assert.equal(await page.locator('[data-record-match-excerpt]').count(), 0, '展开后隐藏命中摘要行')
  assert.deepEqual(await marks(page.locator('.re-ws-cmd mark')), ['needle'])
  assert.equal(await page.locator('[data-output-block] mark').count(), 0)

  await search.fill('denied')
  await page.waitForFunction(() => document.querySelectorAll('[data-record-card]').length === 1 && !!document.querySelector('[data-record-card="run-22222222"]'))
  const denied = page.locator('[data-record-match-excerpt="output"]')
  assert.match(await denied.textContent(), /输出/)
  assert.deepEqual(await marks(denied.locator('mark')), ['denied'])
  await page.locator('[data-record-card="run-22222222"]').click()
  await page.waitForSelector('[data-output-block] mark')
  assert.deepEqual(await marks(page.locator('[data-output-block] mark')), ['denied'])
  assert.equal(await page.locator('.re-ws-cmd mark').count(), 0)

  await search.fill('nacos')
  await page.waitForFunction(() => document.querySelectorAll('[data-record-card]').length === 2)
  assert.equal(await page.locator('[data-record-match-excerpt]').count(), 0, '常显元信息命中时不再补摘要')
  const metaMarks = await marks(page.locator('[data-record-card] mark'))
  assert.equal(metaMarks.filter(text => text === 'nacos').length, 2)
  const markColors = () => page.evaluate(() => {
    const mark = document.querySelector('[data-record-card] mark')
    const style = mark ? getComputedStyle(mark) : null
    return style ? { color: style.color, background: style.backgroundColor } : null
  })
  assert.deepEqual(await markColors(), { color: 'rgb(40, 53, 70)', background: 'rgba(245, 158, 11, 0.58)' })
  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  assert.deepEqual(await markColors(), { color: 'rgb(232, 232, 232)', background: 'rgba(245, 158, 11, 0.45)' })
  await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'))
  assert.equal(pageErrors.length, 0, pageErrors.join('\n'))
})

test('resource select highlights contiguous matches by word and falls back to per-character subsequence highlights', { timeout: 60000 }, async () => {
  await page.goto(base)
  const input = page.locator('[aria-label="目标资源"]')
  await input.click()
  await input.fill('sonic')
  await page.waitForSelector('.re-res-pop [data-value="a"]')
  assert.equal(await page.locator('.re-res-pop [data-value]').count(), 2)
  assert.deepEqual(await marks(page.locator('.re-res-pop [data-value="a"] mark')), ['sonic'])

  await input.fill('sonicc')
  await page.waitForFunction(() => {
    const options = [...document.querySelectorAll('.re-res-pop [data-value]')]
    return options.length === 1 && options[0].getAttribute('data-value') === 'b'
  })
  assert.deepEqual(await marks(page.locator('.re-res-pop [data-value="b"] mark')), ['sonic', 'c'])
  assert.equal(pageErrors.length, 0, pageErrors.join('\n'))
})