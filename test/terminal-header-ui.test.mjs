import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 真实布局回归：无头浏览器里渲染 TerminalPaneChrome，核对终端头部与 v3 设计稿的
 * 间距、尺寸、左侧动作组（接管按钮、图标簇、AI 执行触发器）、竖线分隔和标题紧凑度。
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
createRoot(document.getElementById('root')).render(
  React.createElement('div', { className: 'remote-shell-root', style: { width: 700, background: '#fff' } },
    React.createElement(TerminalPaneChrome, {
      service: { id: 'a', name: '测试', type: 'ssh', host: 'host.test', user: 'ops', port: 22 },
      focused: true, status: 'online', mode: 'idle', connected: true, terminalInput: true,
      split: false,
      traces: [{ runId: 'r1', purpose: '查看目录', command: 'ls', status: 'completed', time: '2026-12-17T08:00:00.000Z', exitCode: 0 }],
      onFocus() {}, onOpenList() {}, onControl() {}, onCopy() {}, onToggleLog() {}, onClone() {},
    })))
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
const page = await browser.newPage({ viewport: { width: 760, height: 260 } })
const pageErrors = []
page.on('pageerror', error => { pageErrors.push(error.message); console.error('[pageerror]', error.message) })
page.on('console', message => { if (message.type() === 'error' && !message.text().includes('404')) console.error('[console]', message.text()) })

after(async () => {
  await browser?.close()
  server.close()
})

test('terminal header matches v3 design: compact title, status pill, left action group with divider', async () => {
  await page.goto(base)
  await page.waitForSelector('[data-terminal-controls] [data-terminal-actions]')
  const m = await page.evaluate(() => {
    const aside = document.querySelector('[data-terminal-controls]')
    const header = aside.firstElementChild
    const actions = header.querySelector('[data-terminal-actions]')
    const bar = actions.parentElement
    const title = bar.querySelector(':scope > button')
    const status = bar.querySelector('[role=status]')
    const divider = bar.querySelector('[data-terminal-actions-divider]')
    const pill = bar.querySelector('[data-connection-state]')
    const ctrl = bar.querySelector('.re-term-ctrl')
    const cluster = bar.querySelector('[data-terminal-icon-cluster]')
    const buttons = [...cluster.querySelectorAll('button')]
    const copy = buttons[0]
    const trigger = bar.querySelector('[data-agent-trace-trigger]')
    const box = element => {
      const r = element.getBoundingClientRect()
      const css = getComputedStyle(element)
      return {
        left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
        background: css.backgroundColor, borderRadius: css.borderTopLeftRadius,
        borderWidth: css.borderTopWidth, borderStyle: css.borderTopStyle,
      }
    }
    const chevron = trigger.querySelector('span:last-child')
    return {
      header: box(header), title: { ...box(title), text: title.textContent.trim() },
      status: box(status), divider: box(divider), pill: box(pill), actions: box(actions),
      ctrl: { ...box(ctrl), text: ctrl.textContent.trim() },
      cluster: box(cluster), copy: box(copy), trigger: box(trigger),
      labels: buttons.map(b => b.getAttribute('aria-label')),
      chevronTransform: chevron?.style.transform || '',
      traceCount: trigger.textContent.trim(),
    }
  })

  assert.equal(m.header.height, 46, '头部总高与设计稿 46px 一致')
  assert.equal(m.title.text, '测试', '标题只显示名称，不再重复类型文字')
  assert.ok(m.title.left - m.header.left >= 12 && m.title.left - m.header.left <= 16, `标题左内边距应贴近 12px：${m.title.left - m.header.left}`)
  assert.ok(m.title.width < 110, `短名称标题应按内容收紧，而不是固定 240px：${m.title.width}`)
  assert.ok(m.status.left - m.title.right >= 7 && m.status.left - m.title.right <= 9, `标题与状态间距应贴近 8px：${m.status.left - m.title.right}`)
  assert.equal(m.pill.height, 22, '状态 pill 高 22px')
  assert.equal(m.pill.borderRadius, '6px')
  assert.notEqual(m.pill.background, 'rgba(0, 0, 0, 0)', '状态 pill 带柔和底色')
  assert.ok(m.divider.left - m.status.right >= 7 && m.divider.left - m.status.right <= 9, `状态与竖线分隔间距应贴近 8px：${m.divider.left - m.status.right}`)
  assert.equal(m.divider.width, 1, '分隔线宽 1px')
  assert.equal(m.divider.height, 14, '分隔线高 14px')
  assert.notEqual(m.divider.background, 'rgba(0, 0, 0, 0)', '分隔线应可见')
  assert.ok(m.actions.left - m.divider.right >= 7 && m.actions.left - m.divider.right <= 9, `动作组应紧跟分隔线左侧内容之后：${m.actions.left - m.divider.right}`)
  assert.ok(m.actions.left - m.header.left < 320, `动作组应放到左侧而不是右对齐：${m.actions.left - m.header.left}`)
  assert.ok(m.header.right - m.actions.right > 100, '右侧留出空白，不再贴右边缘')
  assert.equal(m.ctrl.height, 26)
  assert.equal(m.ctrl.borderWidth, '1px')
  assert.equal(m.ctrl.borderStyle, 'solid')
  assert.equal(m.ctrl.borderRadius, '7px')
  assert.equal(m.ctrl.background, 'rgb(255, 255, 255)', '接管按钮应为白底细描边')
  assert.ok(m.ctrl.width < 72, `接管按钮宽度随内容收紧：${m.ctrl.width}`)
  assert.equal(m.cluster.height, 26)
  assert.equal(m.cluster.borderRadius, '7px')
  assert.equal(m.cluster.borderWidth, '1px')
  assert.equal(m.cluster.background, 'rgb(255, 255, 255)')
  assert.equal(m.copy.width, 24)
  assert.equal(m.copy.height, 22)
  assert.equal(m.copy.background, 'rgba(0, 0, 0, 0)', '图标簇内按钮无独立灰底')
  assert.deepEqual(m.labels, ['复制信息：测试', '查看日志 测试', '克隆终端 测试'])
  assert.equal(m.trigger.height, 28)
  assert.ok(m.trigger.left - m.cluster.right >= 7 && m.trigger.left - m.cluster.right <= 9, `图标簇与 AI 触发器间距：${m.trigger.left - m.cluster.right}`)
  assert.equal(m.chevronTransform, 'rotate(0deg)', '关闭时箭头指向右侧')
  assert.match(m.traceCount, /AI 执行\s*1/)

  await page.click('[data-agent-trace-trigger]')
  await page.waitForSelector('[data-agent-trace-panel]')
  const openChevron = await page.evaluate(() => document.querySelector('[data-agent-trace-trigger] span:last-child')?.style.transform || '')
  assert.equal(openChevron, 'rotate(90deg)', '展开时箭头指向下方')
  await page.waitForTimeout(220)
  const placement = await page.evaluate(() => {
    const trigger = document.querySelector('[data-agent-trace-trigger]').getBoundingClientRect()
    const panel = document.querySelector('[data-agent-trace-panel]').getBoundingClientRect()
    const bar = document.querySelector('[data-terminal-actions]').getBoundingClientRect()
    return { triggerLeft: trigger.left, triggerRight: trigger.right, triggerBottom: trigger.bottom, panelLeft: panel.left, panelTop: panel.top, barRight: bar.right, panelRight: panel.right }
  })
  assert.ok(Math.abs(placement.panelLeft - placement.triggerLeft) <= 1, `记录浮层应左对齐 AI 执行按钮：${placement.panelLeft - placement.triggerLeft}`)
  assert.ok(placement.panelTop - placement.triggerBottom >= 5 && placement.panelTop - placement.triggerBottom <= 7, `记录浮层应出现在按钮正下方：${placement.panelTop - placement.triggerBottom}`)
  assert.ok(placement.panelLeft > placement.barRight - 200 && placement.panelLeft < placement.barRight, '记录浮层贴着触发按钮而不是靠右边缘')
  assert.ok(placement.panelRight - placement.triggerRight > 100, '记录浮层从按钮下方展开')
  assert.deepEqual(pageErrors, [])
})