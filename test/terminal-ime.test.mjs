import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 真实浏览器 IME 回归：ShellTab 的 xterm 隐藏 textarea 走 composition* 事件时，
 * 提交的中文必须经 term.onData 进入 stream.input。
 * xterm 的 CompositionHelper 在 compositionend 后用 setTimeout(0) 才发出 onData，
 * 人工输入门控不能用同样 0ms 的定时器抢先清掉放行标记。
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const req = createRequire(path.join(ROOT, 'package.json'))
const { chromium } = req('playwright')

const read = rel => readFileSync(path.join(ROOT, rel), 'utf8')
const VENDOR = {
  '/vendor/react.js': read('node_modules/react/umd/react.development.js'),
  '/vendor/react-dom.js': read('node_modules/react-dom/umd/react-dom.development.js'),
  '/vendor/react-esm.js': "const R=window.React;export default R;export const {createElement,useState,useEffect,useRef,useId,useCallback,useMemo,createContext,useContext,Fragment,Children,cloneElement,forwardRef,memo,useLayoutEffect}=R",
  '/vendor/react-dom-client.js': 'const R=window.ReactDOM;export const createRoot=R.createRoot;export const hydrateRoot=R.hydrateRoot',
  '/vendor/xterm.js': read('node_modules/@xterm/xterm/lib/xterm.js'),
  '/vendor/addon-fit.js': read('node_modules/@xterm/addon-fit/lib/addon-fit.js'),
  '/vendor/addon-search.js': read('node_modules/@xterm/addon-search/lib/addon-search.js'),
  '/xterm-esm.js': "const X=window.Terminal;export const Terminal=X.Terminal||X",
  '/addon-fit-esm.js': "const X=window.FitAddon;export const FitAddon=X.FitAddon||X",
  '/addon-search-esm.js': "const X=window.SearchAddon;export const SearchAddon=X.SearchAddon||X",
}

const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#fff}#root{width:820px;height:420px}</style></head><body><div id="root"></div>
<script src="/vendor/react.js"></script><script src="/vendor/react-dom.js"></script>
<script src="/vendor/xterm.js"></script><script src="/vendor/addon-fit.js"></script><script src="/vendor/addon-search.js"></script>
<script type="importmap">{"imports":{"react":"/vendor/react-esm.js","react-dom/client":"/vendor/react-dom-client.js","#overlay/client":"/src/client/overlay.ts","@xterm/xterm":"/xterm-esm.js","@xterm/addon-fit":"/addon-fit-esm.js","@xterm/addon-search":"/addon-search-esm.js"}}</script>
<script type="module" src="/main.js"></script></body></html>`

const MAIN = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { ShellTab } from '/src/client/terminal-pane.ts'
window.__inputs = []
const stream = {
  attach(viewer) { this.viewer = viewer; viewer.replay(''); viewer.status('online') },
  detach() {},
  reconnect() {},
  focus() {},
  reassert() {},
  requestResize() {},
  input(data) { window.__inputs.push(data) },
}
createRoot(document.getElementById('root')).render(
  React.createElement('div', { style: { width: '100%', height: '100%', position: 'relative' } },
    React.createElement(ShellTab, {
      refreshVersion: 0, serviceId: 's1', active: true, terminalInput: true, fontSize: 14, stream,
      onStatus() {},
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
const page = await browser.newPage({ viewport: { width: 900, height: 500 } })
const pageErrors = []
page.on('pageerror', error => { pageErrors.push(error.message); console.error('[pageerror]', error.message) })

after(async () => {
  await browser?.close()
  server.close()
})

async function imeCommit(commitText, finalKey) {
  await page.evaluate(({ commitText, finalKey }) => {
    window.__inputs.length = 0
    const textarea = document.querySelector('.xterm-helper-textarea')
    if (!textarea) throw new Error('xterm helper textarea not mounted')
    textarea.focus()
    const setValue = value => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(textarea, value)
    }
    const base = textarea.value
    textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, cancelable: true, data: '' }))
    setValue(base + 'ni')
    textarea.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, cancelable: true, data: 'ni' }))
    if (finalKey) {
      const key = new KeyboardEvent('keydown', { key: 'Process', code: finalKey, keyCode: 229, which: 229, bubbles: true, cancelable: true })
      textarea.dispatchEvent(key)
    }
    setValue(base + commitText)
    textarea.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, cancelable: true, data: commitText }))
    textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, cancelable: true, data: commitText }))
  }, { commitText, finalKey })
  await page.waitForTimeout(60)
  return page.evaluate(() => [...window.__inputs])
}

test('IME 空格/数字选词提交的中文进入终端输入流', async () => {
  await page.goto(base)
  await page.waitForSelector('.xterm-helper-textarea', { state: 'attached' })
  await page.waitForTimeout(150)

  assert.deepEqual(await imeCommit('你好', 'Space'), ['你好'], '空格选词提交的中文不应被输入门控丢弃')
  assert.deepEqual(await imeCommit('世界', 'Digit1'), ['世界'], '数字选词提交的中文不应被输入门控丢弃')
  assert.deepEqual(await imeCommit('中文', null), ['中文'], '鼠标点选候选词也应提交中文')

  await page.evaluate(() => { window.__inputs.length = 0 })
  await page.keyboard.press('a')
  await page.waitForTimeout(30)
  assert.deepEqual(await page.evaluate(() => [...window.__inputs]), ['a'], '普通 ASCII 按键仍正常进入输入流')
  assert.deepEqual(pageErrors, [])
})