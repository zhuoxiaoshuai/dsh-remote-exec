import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 终端头部新增控件回归：查找按钮与「更多」菜单不改变既有头部几何与图标簇，
 * 菜单可开合、Esc 回焦、无输出时导出项禁用。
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
html,body{margin:0;height:100%;background:#eef1f5}
${themeCss}
</style></head><body><div id="root"></div>
<script src="/vendor/react.js"></script><script src="/vendor/react-dom.js"></script>
<script type="importmap">{"imports":{"react":"/vendor/react-esm.js","react-dom/client":"/vendor/react-dom-client.js","#overlay/client":"/src/client/overlay.ts"}}</script>
<script type="module" src="/main.js"></script></body></html>`

const MAIN = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { TerminalPaneChrome } from '/src/client/terminal-chrome.ts'
globalThis.__findCalls = 0
globalThis.__exportCalls = 0
globalThis.__hasOutput = false
createRoot(document.getElementById('root')).render(
  React.createElement('div', { className: 'remote-shell-root', style: { width: 700, background: '#fff' } },
    React.createElement(TerminalPaneChrome, {
      service: { id: 'a', name: '测试', type: 'ssh', host: 'host.test', user: 'ops', port: 22 },
      focused: true, status: 'online', mode: 'idle', connected: true, terminalInput: true,
      split: false,
      traces: [{ runId: 'r1', purpose: '查看目录', command: 'ls', status: 'completed', time: '2026-12-17T08:00:00.000Z', exitCode: 0 }],
      onFocus() {}, onOpenList() {}, onControl() {}, onCopy() {}, onToggleLog() {}, onClone() {},
      onFind: () => { globalThis.__findCalls += 1 },
      onExport: () => { globalThis.__exportCalls += 1 },
      hasExport: () => globalThis.__hasOutput,
    })))
`

const FIND_MAIN = `import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FindBar } from '/src/client/terminal-find.ts'
function App() {
  const [seq, setSeq] = useState(1)
  globalThis.__bump = () => setSeq(value => value + 1)
  return React.createElement('div', {},
    React.createElement('button', { id: 'outside' }, 'outside'),
    React.createElement(FindBar, {
      query: '', result: undefined, caseSensitive: false, ignoreWidth: true, wrapHint: false, focusSequence: seq,
      onQuery() {}, onCaseSensitive() {}, onIgnoreWidth() {}, onNext() {}, onPrev() {}, onClose() {},
    }))
}
createRoot(document.getElementById('root')).render(React.createElement(App))
`

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (url.pathname === '/' || url.pathname === '/find.html') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(url.pathname === '/find.html' ? HTML.replace('/main.js', '/find.js') : HTML)
    return
  }
  if (url.pathname === '/main.js') {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(MAIN)
    return
  }
  if (url.pathname === '/find.js') {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(FIND_MAIN)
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
const page = await browser.newPage({ viewport: { width: 760, height: 260 } })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))

after(async () => {
  await browser?.close()
  server.close()
})

test('find button and more menu keep header geometry and icon cluster intact', async () => {
  await page.goto(base)
  await page.waitForSelector('[data-terminal-controls] [data-terminal-actions]')
  const m = await page.evaluate(() => {
    const bar = document.querySelector('[data-terminal-actions]').parentElement
    const header = bar.querySelector('[data-terminal-controls], .remote-chrome') ?? bar
    const actions = bar.querySelector('[data-terminal-actions]')
    const cluster = bar.querySelector('[data-terminal-icon-cluster]')
    const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
    const aside = document.querySelector('[data-terminal-controls]')
    return {
      header: rect(aside.firstElementChild), actions: rect(actions), cluster: rect(cluster),
      labels: [...cluster.querySelectorAll('button')].map(b => b.getAttribute('aria-label')),
      ctrl: bar.querySelector('.re-term-ctrl').textContent.trim(),
      find: !!bar.querySelector('[data-terminal-find-toggle]'),
      more: !!bar.querySelector('[data-terminal-more-toggle]'),
      findW: bar.querySelector('[data-terminal-find-toggle]')?.getBoundingClientRect().width,
    }
  })
  assert.equal(m.header.height, 46, '新增按钮不改变头部 46px 高度')
  assert.ok(m.actions.left - m.header.left < 320, '动作组仍然靠左')
  assert.ok(m.header.right - m.actions.right > 100, '右侧仍保有留白')
  assert.deepEqual(m.labels, ['复制信息：测试', '查看日志 测试', '克隆终端 测试'], '图标簇按钮集合与顺序不变')
  assert.equal(m.ctrl, '接管', '首个 .re-term-ctrl 仍是接管按钮')
  assert.equal(m.find, true)
  assert.equal(m.more, true)
  assert.equal(m.findW, 26)

  await page.click('[data-terminal-find-toggle]')
  assert.equal(await page.evaluate(() => globalThis.__findCalls), 1, '点击查找按钮触发 onFind')

  assert.equal(await page.locator('[data-terminal-more-menu]').count(), 0)
  await page.click('[data-terminal-more-toggle]')
  await page.waitForSelector('[data-terminal-more-menu]')
  assert.equal(await page.locator('[data-terminal-more-menu] [role="menuitem"]').count(), 1)
  assert.match(await page.locator('[data-terminal-more-menu]').innerText(), /导出终端输出 \(\.txt\)/)
  assert.match(await page.locator('[data-terminal-more-menu]').innerText(), /仅当前回滚缓冲，不含完整日志/)
  assert.equal(await page.locator('[data-terminal-export]').isDisabled(), true, '缓冲为空时导出项禁用')
  await page.click('[data-terminal-export]', { force: true }).catch(() => {})

  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-terminal-more-menu]'))
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-terminal-more-toggle]')), true, 'Esc 关闭后焦点回到更多按钮')

  await page.evaluate(() => { globalThis.__hasOutput = true })
  await page.click('[data-terminal-more-toggle]')
  await page.waitForSelector('[data-terminal-more-menu]')
  assert.equal(await page.locator('[data-terminal-export]').isDisabled(), false, '有回滚输出时导出项可用')
  await page.click('[data-terminal-export]')
  await page.waitForFunction(() => !document.querySelector('[data-terminal-more-menu]'))
  assert.equal(await page.evaluate(() => globalThis.__exportCalls), 1, '点击导出调用 onExport 并收起菜单')

  await page.click('[data-terminal-more-toggle]')
  await page.waitForSelector('[data-terminal-more-menu]')
  await page.mouse.click(690, 240)
  await page.waitForFunction(() => !document.querySelector('[data-terminal-more-menu]'))
  assert.deepEqual(pageErrors, [])
})

test('find bar refocuses its input when the external focus sequence advances', async () => {
  const findPage = await browser.newPage({ viewport: { width: 700, height: 120 } })
  const errors = []
  findPage.on('pageerror', error => errors.push(error.message))
  await findPage.goto(`${base}/find.html`)
  await findPage.waitForSelector('[role="search"] input')
  assert.equal(await findPage.evaluate(() => document.activeElement?.getAttribute('aria-label')), '查找内容', '打开时聚焦输入框')
  await findPage.click('#outside')
  assert.equal(await findPage.evaluate(() => document.activeElement?.id), 'outside')
  await findPage.evaluate(() => globalThis.__bump())
  await findPage.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '查找内容')
  assert.deepEqual(errors, [])
  await findPage.close()
})