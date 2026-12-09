import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 真实渲染断言：无头浏览器里跑 FilesPanel，量工具条按钮的计算样式与几何，
 * 覆盖浅色/深色、hover、禁用态；不靠源码常量反推数值。
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const req = createRequire(path.join(ROOT, 'package.json'))
const { chromium } = req('playwright')
const { themeCss } = await import(`file:///${ROOT.replace(/\\/g, '/')}/src/client/theme.ts`)

const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const ts = p => stripTypeScriptTypes(read(p))
const FILES = {}
for (const file of ['src/client/files-panel.ts', 'src/client/file-row.ts', 'src/client/file-kind.ts', 'src/client/file-sort.ts', 'src/client/tree-row-kit.ts', 'src/client/connection-tree-model.ts', 'src/client/connection-tree-menu.ts', 'src/client/connection-tree-popover.ts', 'src/client/connection-tree-icons.ts', 'src/client/dialog-kit.ts', 'src/client/dialog-metrics.ts', 'src/client/use-dismiss.ts', 'src/client/icons/contract.ts', 'src/client/icons/tree.ts', 'src/client/icons/file-kinds.ts', 'src/client/icons/generated.ts', 'src/client/icons/index.ts', 'src/client/path-input.ts', 'src/client/path-complete.ts', 'src/client/ui.ts', 'src/client/theme.ts', 'src/client/file-transfer.ts', 'src/client/file-zip.ts', 'src/client/socket-url.ts']) FILES[`/${file}`] = ts(file)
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

const MAIN = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { FilesPanel } from '/src/client/files-panel.ts'
const params = new URLSearchParams(location.search)
const caps = params.get('caps') === 'readonly'
  ? { supported: true, read: true, write: false, mkdir: false, rename: false, remove: false, safeReplace: false }
  : { supported: true, read: true, write: true, mkdir: true, rename: true, remove: true, safeReplace: true }
const entries = [{ name: 'demo.txt', path: '/demo.txt', type: 'file', size: 12, mtimeMs: 1700000000000 }, { name: 'demo-dir', path: '/demo-dir', type: 'directory', size: 0 }]
const calls = globalThis.__calls = []
const terminalPaths = globalThis.__terminalPaths = []
const handlers = globalThis.__handlers = {}
globalThis.__capabilities = caps
globalThis.__preparedResult = direction => ({
  task: { id: 'old-' + direction, serviceId: 's', phase: 'running', items: [], bytes: 0, total: 3 },
  tickets: [{ id: 'old-' + direction + '-ticket', taskId: 'old-' + direction, path: direction === 'upload' ? '/root/demo.txt' : '/demo.txt', direction, size: 3, expiresAt: Date.now() + 10000 }],
})
globalThis.__deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const listEntries = path => path === '/A'
  ? [{ name: 'from-A', path: '/A/from-A', type: 'file', size: 1 }]
  : path === '/B'
    ? [{ name: 'from-B', path: '/B/from-B', type: 'file', size: 1 }]
    : path === '/demo-dir'
      ? [{ name: 'child.txt', path: '/demo-dir/child.txt', type: 'file', size: 1 }]
      : entries
const request = async (type, values) => {
  const action = values && values.action
  calls.push([type, values])
  if (Object.hasOwn(handlers, action)) return handlers[action](values)
  if (action === 'capabilities') return { result: { capabilities: caps } }
  if (action === 'list') return { result: { entries: listEntries(values.path), capabilities: caps } }
  return { result: {} }
}
if (params.get('race') === '1') {
  globalThis.__sockets = []
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; globalThis.__sockets.push(this) }
    send(data) { this.sent.push(data) }
    close() { this.readyState = 3 }
    receive(data) { this.readyState = 1; this.onmessage?.({ data }) }
  }
  const NativeAbortController = globalThis.AbortController
  globalThis.__abortControllers = 0
  globalThis.AbortController = class extends NativeAbortController {
    constructor() { super(); globalThis.__abortControllers++ }
  }
}
const root = createRoot(document.getElementById('root'))
let serviceId = 's'
const panel = () => React.createElement(FilesPanel, {
  conversationId: 'c', serviceId, active: true,
  connected: params.get('connected') !== '0', request,
  onGoToTerminal: path => terminalPaths.push(path),
})
globalThis.__switchService = value => { serviceId = value; root.render(panel()) }
globalThis.__unmount = () => root.render(null)
root.render(panel())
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
const page = await browser.newPage({ viewport: { width: 620, height: 400 } })

const open = async ({ caps = 'all', dark = false, connected = true, select = false } = {}) => {
  await page.goto('about:blank')
  await page.goto(`${base}/?caps=${caps}&connected=${connected ? '1' : '0'}`)
  await page.waitForSelector('button[aria-label="下载"]')
  if (dark) await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  if (select) await page.click('tbody tr')
  await page.mouse.move(4, 4)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

const measure = () => page.evaluate(() => {
  const section = document.querySelector('section[aria-label="远程文件"]')
  const buttons = [...section.querySelectorAll('button')].filter(button => !button.closest('tbody, thead'))
  const rect = element => element.getBoundingClientRect()
  const style = element => getComputedStyle(element)
  const round = value => Math.round(value * 100) / 100
  const named = button => button.textContent.trim() || button.getAttribute('aria-label')
  const textGroup = buttons.find(button => button.textContent.trim() === '上传文件').parentElement
  const iconGroup = section.querySelector('button[aria-label="下载"]').parentElement
  const actionIcons = [...iconGroup.querySelectorAll('button')]
  const forward = buttons.find(button => button.textContent.trim() === '前往')
  return {
    height: [...new Set(buttons.map(button => round(rect(button).height)))],
    radius: [...new Set(buttons.map(button => style(button).borderRadius))],
    fontSize: [...new Set(buttons.map(button => style(button).fontSize))],
    iconOnly: buttons.filter(button => !button.textContent.trim()).map(button => ({
      name: button.getAttribute('aria-label'), title: button.getAttribute('title'),
      width: round(rect(button).width), height: round(rect(button).height),
    })),
    icons: buttons.filter(button => button.querySelector('svg')).map(button => {
      const box = rect(button.querySelector('svg'))
      return { name: named(button), width: round(box.width), height: round(box.height) }
    }),
    iconTextGap: round(rect(forward.querySelector('span')).left - rect(forward.querySelector('svg')).right),
    groupGap: round(rect(iconGroup).left - rect(textGroup).right),
    iconGaps: actionIcons.slice(1).map((button, index) => round(rect(button).left - rect(actionIcons[index]).right)),
    colors: Object.fromEntries(buttons.map(button => [named(button), {
      background: style(button).backgroundColor, color: style(button).color,
      opacity: style(button).opacity, disabled: button.disabled,
    }])),
  }
})

const reset = () => page.mouse.move(4, 4)

const shot = async name => {
  const dir = process.env.FILES_TOOLBAR_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await page.locator('section[aria-label="远程文件"]').screenshot({ path: path.join(dir, `${name}.png`) })
}

after(async () => {
  await browser?.close()
  server.close()
})

test('should keep every toolbar button at 26px, 6px radius and 12px font when the panel renders', async () => {
  await open()
  const m = await measure()
  assert.deepEqual(m.height, [26])
  assert.deepEqual(m.radius, ['6px'])
  assert.deepEqual(m.fontSize, ['12px'])
  assert.equal(m.icons.length, 6)
  for (const icon of m.icons) assert.deepEqual([icon.width, icon.height], [14, 14], `${icon.name} 图标应为 14px`)
  assert.equal(m.iconTextGap, 6)
})

test('should render file rows with tree metrics and type icons when the panel opens', async () => {
  await open()
  const metrics = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('tbody tr')]
    const fileRow = rows.find(row => row.textContent.includes('demo.txt'))
    const dirRow = rows.find(row => row.textContent.includes('demo-dir'))
    const icon = fileRow.querySelector('[data-file-icon]')
    const chevron = dirRow.querySelector('button[aria-expanded]')
    return {
      rowHeight: Math.round(fileRow.getBoundingClientRect().height),
      indent: getComputedStyle(fileRow.querySelector('td')).paddingLeft,
      iconSize: Math.round(icon.getBoundingClientRect().width),
      iconKind: icon.getAttribute('data-file-icon'),
      chevronWidth: Math.round(chevron.getBoundingClientRect().width),
      chevronLabel: chevron.getAttribute('aria-label'),
    }
  })
  assert.equal(metrics.rowHeight, 30)
  assert.equal(metrics.indent, '5px')
  assert.equal(metrics.iconSize, 20)
  assert.equal(metrics.iconKind, 'file')
  assert.equal(metrics.chevronWidth, 14)
  assert.equal(metrics.chevronLabel, '展开 demo-dir')
})

test('should put folders first and toggle sort from the header', async () => {
  await open()
  const rows = () => page.evaluate(() => [...document.querySelectorAll('tbody tr')].map(row => row.textContent.trim()))
  const headerSort = () => page.evaluate(() => [...document.querySelectorAll('thead th')].map(th => th.getAttribute('aria-sort')))
  assert.match((await rows())[0], /demo-dir/)
  assert.match((await rows())[1], /demo\.txt/)
  assert.deepEqual(await headerSort(), ['ascending', 'none', 'none', null])
  await page.getByRole('button', { name: '按名称排序' }).click()
  assert.deepEqual(await headerSort(), ['descending', 'none', 'none', null])
  await page.getByRole('button', { name: '按修改时间排序' }).click()
  assert.deepEqual(await headerSort(), ['none', 'none', 'ascending', null])
})

test('should move the selected row with arrow keys and toggle folders with Enter', async () => {
  await open()
  const first = page.locator('tbody tr').first()
  await first.focus()
  assert.equal(await first.getAttribute('aria-selected'), 'true')
  await shot('keyboard-focus')
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.locator('tbody tr').nth(1).getAttribute('aria-selected'), 'true')
  await page.keyboard.press('ArrowUp')
  assert.equal(await first.getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('tbody tr button[aria-expanded="true"]') !== null)
  assert.match(await page.locator('tbody').innerText(), /child\.txt/)
})

test('should open the terminal menu from a row and use the target directory', async () => {
  await open()
  await page.locator('tbody tr').filter({ hasText: 'demo.txt' }).click({ button: 'right' })
  await shot('context-menu')
  const item = page.getByRole('menuitem', { name: '转到命令行' })
  assert.equal(await item.isDisabled(), false)
  await item.click()
  assert.deepEqual(await page.evaluate(() => globalThis.__terminalPaths), ['/'])
  await page.locator('tbody tr').filter({ hasText: 'demo-dir' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '转到命令行' }).click()
  assert.deepEqual(await page.evaluate(() => globalThis.__terminalPaths), ['/', '/demo-dir'])
})

test('should label every icon-only button and keep 2px icon gaps and an 8px group gap', async () => {
  await open()
  const m = await measure()
  assert.deepEqual(m.iconOnly.map(button => button.name), ['上级目录', '刷新', '下载', '重命名', '删除'])
  for (const button of m.iconOnly) {
    assert.equal(button.title, button.name, `${button.name} 缺少一致的 title`)
    assert.equal(button.width, 26)
    assert.equal(button.height, 26)
  }
  assert.deepEqual(m.iconGaps, [2, 2])
  assert.equal(m.groupGap, 8)
})

test('should tint only the primary action and turn delete red only on hover', async () => {
  await open({ select: true })
  const rest = await measure()
  assert.equal(rest.colors['新建目录'].background === 'rgba(0, 0, 0, 0)', false, '新建目录应有 tonal 底')
  for (const name of ['上传文件', '上传目录', '下载', '重命名', '删除']) assert.equal(rest.colors[name].background, 'rgba(0, 0, 0, 0)', `${name} 静止态应透明`)
  const muted = rest.colors['下载'].color
  const danger = rest.colors['删除'].color
  assert.equal(danger, muted, '删除静止态不应是红色')

  await page.hover('button[aria-label="下载"]')
  const hovered = await measure()
  assert.notEqual(hovered.colors['下载'].background, 'rgba(0, 0, 0, 0)')
  assert.notEqual(hovered.colors['下载'].color, muted)
  assert.equal(hovered.colors['删除'].color, muted, '未悬停的删除按钮不应变红')

  await page.hover('button[aria-label="删除"]')
  const dangerHover = await measure()
  assert.notEqual(dangerHover.colors['删除'].color, muted)
  // 计算值是 color(srgb r g b) 形式，直接比较三个通道判断红色系。
  const rgb = dangerHover.colors['删除'].color.match(/[\d.]+/g).map(Number)
  assert.ok(rgb[0] > rgb[1] && rgb[0] > rgb[2], `删除 hover 应为红色系，实际 ${dangerHover.colors['删除'].color}`)
  assert.notEqual(dangerHover.colors['删除'].background, 'rgba(0, 0, 0, 0)', '删除 hover 仍走中性浅底，不整块红')
  await shot('light-hover')
  await reset()
  await shot('light')
})

test('should keep disabled buttons visible instead of fading them out', async () => {
  await open({ caps: 'readonly' })
  const m = await measure()
  for (const name of ['上传文件', '上传目录', '新建目录', '下载', '重命名', '删除']) {
    assert.equal(m.colors[name].disabled, true, `${name} 应禁用`)
    assert.equal(Number(m.colors[name].opacity), 0.5, `${name} 禁用态透明度`)
  }
  assert.equal(m.colors['前往'].disabled, false)

  await open({ connected: false })
  const offline = await measure()
  assert.equal(offline.colors['前往'].disabled, true)
  assert.equal(offline.colors['上传文件'].disabled, true)
})

test('should keep the same toolbar metrics in dark mode and adapt the tonal surface', async () => {
  await open({ select: true })
  const light = await measure()
  await open({ select: true, dark: true })
  const dark = await measure()
  assert.deepEqual(dark.height, [26])
  assert.deepEqual(dark.radius, ['6px'])
  assert.deepEqual(dark.fontSize, ['12px'])
  assert.equal(dark.groupGap, 8)
  assert.notEqual(dark.colors['新建目录'].background, light.colors['新建目录'].background, 'tonal 底应跟随主题令牌')
  assert.equal(dark.colors['上传文件'].background, 'rgba(0, 0, 0, 0)')
  await page.hover('button[aria-label="删除"]')
  await shot('dark-hover')
  await reset()
  await shot('dark')
})

const openRace = async () => {
  await page.goto(`${base}/?race=1`)
  await page.waitForSelector('button[aria-label="下载"]')
}
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const actionCalls = action => page.evaluate(action => globalThis.__calls.filter(call => call[1]?.action === action), action)
const navigate = async path => {
  await page.getByRole('textbox', { name: '远程路径' }).fill(path)
  await page.getByRole('textbox', { name: '远程路径' }).press('Enter')
  await page.waitForFunction(path => document.querySelector('tbody')?.textContent.includes(path === '/A' ? 'from-A' : 'from-B'), path)
}
const selectDemo = async () => {
  await page.locator('tbody tr').filter({ hasText: 'demo.txt' }).click()
  await page.getByRole('button', { name: '下载', exact: true }).click()
}
const chooseUpload = async () => {
  page.once('dialog', dialog => dialog.accept())
  await page.evaluate(() => {
    window.showDirectoryPicker = async () => ({ kind: 'directory', name: 'root', async *values() {
      yield { kind: 'file', name: 'demo.txt', getFile: async () => new File(['abc'], 'demo.txt') }
    } })
  })
  await page.getByRole('button', { name: '上传目录', exact: true }).click()
}

test('manual refresh preserves a valid selection and expanded tree, then prunes vanished paths', async () => {
  await openRace()
  await page.locator('tbody tr').filter({ hasText: 'demo.txt' }).click()
  await page.getByRole('button', { name: '展开 demo-dir', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('tbody')?.textContent.includes('child.txt'))
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('button[aria-label="刷新"]').disabled)
  assert.equal(await page.locator('tr[aria-selected="true"]').innerText().then(text => text.includes('demo.txt')), true)
  assert.equal(await page.getByRole('button', { name: '收起 demo-dir', exact: true }).count(), 1)
  assert.match(await page.locator('tbody').innerText(), /child.txt/)

  await page.evaluate(() => {
    globalThis.__handlers.list = values => Promise.resolve({ result: { entries: values.path === '/demo-dir'
      ? [{ name: 'child.txt', path: '/demo-dir/child.txt', type: 'file', size: 1 }]
      : [{ name: 'remaining.txt', path: '/remaining.txt', type: 'file', size: 1 }], capabilities: globalThis.__capabilities } })
  })
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('tbody')?.textContent.includes('remaining.txt'))
  assert.equal(await page.locator('tr[aria-selected="true"]').count(), 0)
  assert.equal(await page.getByRole('button', { name: '展开 demo-dir', exact: true }).count(), 0)
  assert.doesNotMatch(await page.locator('tbody').innerText(), /child.txt/)
})

test('failed mkdir keeps the draft and restores input focus; success clears it afterwards', async () => {
  await openRace()
  await page.evaluate(() => {
    globalThis.__mkdir = globalThis.__deferred()
    globalThis.__handlers.mkdir = () => globalThis.__mkdir.promise
  })
  await page.getByRole('button', { name: '新建目录', exact: true }).click()
  const input = page.getByRole('textbox', { name: '目录名称' })
  await input.fill('retry-me')
  await page.getByRole('button', { name: '确定', exact: true }).click()
  await page.waitForFunction(() => globalThis.__calls.some(call => call[1]?.action === 'mkdir'))
  assert.equal(await input.inputValue(), 'retry-me')
  await page.evaluate(() => globalThis.__mkdir.reject(new Error('FILES_MKDIR_DENIED')))
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '目录名称')
  assert.equal(await input.inputValue(), 'retry-me')
  await page.evaluate(() => { globalThis.__mkdir = globalThis.__deferred() })
  await input.press('Enter')
  await page.waitForFunction(() => globalThis.__calls.filter(call => call[1]?.action === 'mkdir').length === 2)
  await page.evaluate(() => globalThis.__mkdir.resolve({ result: {} }))
  await page.waitForFunction(() => !document.querySelector('input[aria-label="目录名称"]'))
})

test('failed rename keeps the edited name and restores input focus; success closes the editor', async () => {
  await openRace()
  await page.evaluate(() => {
    globalThis.__rename = globalThis.__deferred()
    globalThis.__handlers.rename = () => globalThis.__rename.promise
  })
  await page.locator('tbody tr').filter({ hasText: 'demo.txt' }).click()
  await page.getByRole('button', { name: '重命名', exact: true }).click()
  const input = page.getByRole('textbox', { name: '重命名 demo.txt' })
  await input.fill('retry-name.txt')
  await input.press('Enter')
  await page.waitForFunction(() => globalThis.__calls.some(call => call[1]?.action === 'rename'))
  assert.equal(await input.inputValue(), 'retry-name.txt')
  await page.evaluate(() => globalThis.__rename.reject(new Error('FILES_RENAME_DENIED')))
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '重命名 demo.txt')
  assert.equal(await input.inputValue(), 'retry-name.txt')
  await page.evaluate(() => { globalThis.__rename = globalThis.__deferred() })
  await input.press('Enter')
  await page.waitForFunction(() => globalThis.__calls.filter(call => call[1]?.action === 'rename').length === 2)
  await page.evaluate(() => globalThis.__rename.resolve({ result: {} }))
  await page.waitForFunction(() => !document.querySelector('input[aria-label="重命名 demo.txt"]'))
})

test('an expired directory refresh cannot replace the newly navigated directory', async () => {
  await openRace()
  await page.evaluate(() => {
    globalThis.__refresh = globalThis.__deferred()
    globalThis.__handlers.list = values => {
      const pending = values.path === '/A' && globalThis.__calls.filter(call => call[1]?.action === 'list' && call[1]?.path === '/A').length > 1
      if (pending) return globalThis.__refresh.promise
      const entries = values.path === '/A'
        ? [{ name: 'from-A', path: '/A/from-A', type: 'file', size: 1 }]
        : values.path === '/B'
          ? [{ name: 'from-B', path: '/B/from-B', type: 'file', size: 1 }]
          : [{ name: 'A', path: '/A', type: 'directory', size: 0 }, { name: 'demo.txt', path: '/demo.txt', type: 'file', size: 12 }]
      return Promise.resolve({ result: { entries, capabilities: globalThis.__capabilities } })
    }
  })
  await navigate('/A')
  await page.getByRole('button', { name: '新建目录', exact: true }).click()
  await page.locator('input[aria-label="目录名称"]').fill('created')
  await page.getByRole('button', { name: '确定', exact: true }).click()
  await page.waitForFunction(() => globalThis.__calls.filter(call => call[1]?.action === 'list' && call[1]?.path === '/A').length > 1)
  await navigate('/B')
  await page.evaluate(() => globalThis.__refresh.resolve({ result: { entries: [{ name: 'stale-A', path: '/A/stale-A', type: 'file', size: 1 }] } }))
  await settle()
  assert.match(await page.locator('tbody').innerText(), /from-B/)
  assert.doesNotMatch(await page.locator('tbody').innerText(), /stale-A/)
})

for (const mode of ['service switch', 'unmount']) test(`a prepared upload is cancelled without opening a socket after ${mode}`, async () => {
  await openRace()
  const before = await page.evaluate(() => globalThis.__abortControllers)
  await page.evaluate(() => {
    globalThis.__preparedGate = globalThis.__deferred()
    globalThis.__handlers.prepareUpload = () => globalThis.__preparedGate.promise
  })
  await chooseUpload()
  await page.waitForFunction(() => globalThis.__calls.some(call => call[1]?.action === 'prepareUpload'))
  await page.evaluate(mode => mode === 'unmount' ? globalThis.__unmount() : globalThis.__switchService('s2'), mode)
  await settle()
  await page.evaluate(() => globalThis.__preparedGate.resolve({ result: globalThis.__preparedResult('upload') }))
  await page.waitForFunction(() => globalThis.__calls.some(call => call[1]?.action === 'cancel' && call[1]?.taskId === 'old-upload'))
  await settle()
  const state = await page.evaluate(() => ({ sockets: globalThis.__sockets.length, controllers: globalThis.__abortControllers }))
  assert.deepEqual(state, { sockets: 0, controllers: before })
  if (mode === 'service switch') {
    assert.equal(await page.locator('[aria-label="文件任务"]').count(), 0)
    assert.equal(await page.getByRole('button', { name: '上传文件', exact: true }).isEnabled(), true)
  }
})

test('normal upload and download still use their sockets and local writable', async () => {
  await openRace()
  await page.evaluate(() => {
    globalThis.__handlers.prepareUpload = () => Promise.resolve({ result: globalThis.__preparedResult('upload') })
    globalThis.__handlers.prepareDownload = () => Promise.resolve({ result: globalThis.__preparedResult('download') })
    globalThis.__handlers.task = values => Promise.resolve({ result: { ...globalThis.__preparedResult(values.taskId.includes('download') ? 'download' : 'upload').task, phase: 'settled', outcome: 'succeeded' } })
    globalThis.__writes = []
    globalThis.__closes = 0
    window.showSaveFilePicker = async () => ({ kind: 'file', name: 'demo.txt', createWritable: async () => ({
      write: async data => globalThis.__writes.push([...new Uint8Array(data)]),
      close: async () => { globalThis.__closes++ },
      abort: async () => {},
    }) })
  })
  await chooseUpload()
  await page.waitForFunction(() => globalThis.__sockets.length === 1)
  await page.evaluate(() => globalThis.__sockets[0].receive(JSON.stringify({ type: 'ready' })))
  await page.waitForFunction(() => globalThis.__sockets[0].sent.some(data => typeof data !== 'string'))
  await page.evaluate(() => globalThis.__sockets[0].receive(JSON.stringify({ type: 'ack' })))
  await page.waitForFunction(() => globalThis.__sockets[0].sent.some(data => typeof data === 'string' && JSON.parse(data).type === 'end'))
  await page.evaluate(() => globalThis.__sockets[0].receive(JSON.stringify({ type: 'complete' })))
  await page.waitForFunction(() => !document.querySelector('button[aria-label="刷新"]').disabled)

  await selectDemo()
  await page.waitForFunction(() => globalThis.__sockets.length === 2)
  await page.evaluate(() => globalThis.__sockets[1].receive(new Uint8Array([1, 2, 3]).buffer))
  await page.waitForFunction(() => globalThis.__sockets[1].sent.some(data => typeof data === 'string' && JSON.parse(data).type === 'ack'))
  await page.evaluate(() => globalThis.__sockets[1].receive(JSON.stringify({ type: 'end' })))
  await page.waitForFunction(() => globalThis.__sockets[1].sent.some(data => typeof data === 'string' && JSON.parse(data).type === 'complete'))
  assert.deepEqual(await page.evaluate(() => ({ writes: globalThis.__writes, closes: globalThis.__closes })), { writes: [[1, 2, 3]], closes: 1 })
})

test('a download picker resolved after a service switch cannot prepare a task', async () => {
  await openRace()
  await page.evaluate(() => {
    globalThis.__picker = globalThis.__deferred()
    window.showSaveFilePicker = () => globalThis.__picker.promise
  })
  await selectDemo()
  await page.evaluate(() => globalThis.__switchService('s2'))
  await settle()
  await page.evaluate(() => globalThis.__picker.resolve({ kind: 'file', name: 'demo.txt', createWritable: async () => { throw new Error('must not create writable') } }))
  await settle()
  assert.equal((await actionCalls('prepareDownload')).length, 0)
  assert.equal(await page.evaluate(() => globalThis.__sockets.length), 0)
})

test('a prepared download is cancelled without a writable or socket after unmount', async () => {
  await openRace()
  const before = await page.evaluate(() => globalThis.__abortControllers)
  await page.evaluate(() => {
    globalThis.__preparedGate = globalThis.__deferred()
    globalThis.__handlers.prepareDownload = () => globalThis.__preparedGate.promise
    window.showSaveFilePicker = async () => ({ kind: 'file', name: 'demo.txt', createWritable: async () => { throw new Error('must not create writable') } })
  })
  await selectDemo()
  await page.waitForFunction(() => globalThis.__calls.some(call => call[1]?.action === 'prepareDownload'))
  await page.evaluate(() => globalThis.__unmount())
  await settle()
  await page.evaluate(() => globalThis.__preparedGate.resolve({ result: globalThis.__preparedResult('download') }))
  await page.waitForFunction(() => globalThis.__calls.some(call => call[1]?.action === 'cancel' && call[1]?.taskId === 'old-download'))
  await settle()
  assert.deepEqual(await page.evaluate(() => ({ sockets: globalThis.__sockets.length, controllers: globalThis.__abortControllers })), { sockets: 0, controllers: before })
})

for (const phase of ['picker', 'collection']) test(`directory upload stops after service switch during ${phase}`, async () => {
  await openRace()
  await page.evaluate(phase => {
    globalThis.__directoryGate = globalThis.__deferred()
    globalThis.__readFile = false
    const root = { kind: 'directory', name: 'root', async *values() {
      yield { kind: 'file', name: 'demo.txt', getFile: async () => { globalThis.__readFile = true; return globalThis.__directoryGate.promise } }
    } }
    window.showDirectoryPicker = phase === 'picker' ? () => globalThis.__directoryGate.promise : async () => root
  }, phase)
  await page.getByRole('button', { name: '上传目录', exact: true }).click()
  if (phase === 'collection') await page.waitForFunction(() => globalThis.__readFile)
  await page.evaluate(() => globalThis.__switchService('s2'))
  await settle()
  await page.evaluate(phase => globalThis.__directoryGate.resolve(phase === 'picker'
    ? { kind: 'directory', name: 'root', async *values() {} }
    : new File(['abc'], 'demo.txt')), phase)
  await settle()
  assert.equal((await actionCalls('prepareUpload')).length, 0)
  assert.equal(await page.evaluate(() => globalThis.__sockets.length), 0)
})
