import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 批量执行页 V6 工作台聚焦版回归：真实浏览器渲染下的结构/几何、帮助浮层、
 * 历史浮层、搜索折叠、异常提示与结果几何契约。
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

const MAIN = `import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BatchPanel } from '/src/client/batch-panel.ts'
const calls = globalThis.__calls = []
const initialServices = [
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
let seq = 0
function App() {
  const [services, setServices] = useState(initialServices)
  const [connected, setConnected] = useState(true)
  const [snapshot, setSnapshot] = useState(undefined)
  const [history, setHistory] = useState([])
  const errorRef = useRef('')
  const finish = item => item ? ({ ...item, running: false, rows: item.rows.map(row => ({ ...row, state: 'completed', exitCode: 0, outputPreview: 'done:' + row.serviceId })) }) : item
  const request = async (type, values) => {
    calls.push({ type, values })
    if (errorRef.current) { const message = errorRef.current; errorRef.current = ''; return { error: message } }
    if (type === 'batch-start') {
      seq++
      const next = {
        id: 'batch-' + seq, command: values.command, running: true, startedAt: new Date().toISOString(),
        rows: values.serviceIds.map((serviceId, index) => ({ serviceId, state: index === 0 ? 'running' : 'queued', runId: 'run-' + seq + '-' + serviceId })),
      }
      setServices(current => current.map(row => values.serviceIds.includes(row.id) ? { ...row, control: { mode: 'agent' } } : row))
      setSnapshot(next)
      setHistory(current => [next, ...current].slice(0, 100))
    } else if (type === 'batch-cancel') {
      setHistory(current => current.map(item => item.running ? { ...item, rows: item.rows.map(row => row.state === 'queued' ? { ...row, state: 'cancelled' } : row) } : item))
      setSnapshot(prev => prev && prev.running ? { ...prev, rows: prev.rows.map(row => row.state === 'queued' ? { ...row, state: 'cancelled' } : row) } : prev)
    } else if (type === 'batch-delete') {
      setHistory(current => current.filter(item => item.id !== values.batchId))
      setSnapshot(prev => prev && prev.id === values.batchId ? undefined : prev)
    } else if (type === 'batch-clear') {
      setHistory(current => current.filter(item => item.running))
      setSnapshot(prev => prev && !prev.running ? undefined : prev)
    }
    return {}
  }
  useEffect(() => {
    globalThis.__complete = () => {
      setServices(current => current.map(row => ({ ...row, control: { mode: 'idle' } })))
      setSnapshot(prev => prev && prev.running ? finish(prev) : prev)
      setHistory(current => current.map(item => item.running ? finish(item) : item))
    }
    globalThis.__completeRow = serviceId => {
      const finishRow = row => row.serviceId === serviceId && (row.state === 'running' || row.state === 'queued')
        ? { ...row, state: 'completed', exitCode: 0, outputPreview: 'done:' + row.serviceId }
        : row
      const finishItem = item => {
        if (!item) return item
        const rows = item.rows.map(finishRow)
        return { ...item, running: rows.some(row => row.state === 'running' || row.state === 'queued'), rows }
      }
      setServices(current => current.map(row => row.control?.mode === 'agent' ? { ...row, control: { mode: 'idle' } } : row))
      setSnapshot(prev => finishItem(prev))
      setHistory(current => current.map(item => item.running ? finishItem(item) : item))
    }
    globalThis.__setConnected = value => setConnected(value)
    globalThis.__setRequestError = message => { errorRef.current = message }
    globalThis.__blockFirst = () => setServices(current => current.map((row, index) => index === 0 ? { ...row, status: 'offline' } : row))
    globalThis.__seedHistory = items => { setHistory(items); setSnapshot(undefined) }
  }, [])
  return React.createElement(BatchPanel, { services, tree, connected, snapshot, history, request, close() { globalThis.__closed = (globalThis.__closed ?? 0) + 1 } })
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

const fresh = async () => {
  await page.goto(base)
  await page.waitForSelector('[data-batch-target="svc-1"]')
}
const panelText = () => page.evaluate(() => document.querySelector('[data-batch-panel]')?.innerText ?? '')
const measureLayout = () => page.evaluate(() => {
  const rect = el => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }
  const wb = document.querySelector('[data-batch-workbench]')
  const left = wb ? [...wb.parentElement.children].find(child => child !== wb) : null
  return {
    workbench: rect(wb),
    left: rect(left),
    commandZone: rect(document.querySelector('[data-batch-command-zone]')),
    results: rect(document.querySelector('[data-batch-results]')),
  }
})
const assertRectEqual = (a, b, label) => {
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(a[key] - b[key]) < 0.5, `${label} ${key} 不应变化：${a[key]} -> ${b[key]}`)
  }
}
const assertLayoutUnchanged = async (before, label) => {
  const after = await measureLayout()
  for (const key of ['workbench', 'left', 'commandZone', 'results']) {
    if (!before[key] || !after[key]) continue
    assertRectEqual(before[key], after[key], `${label} ${key}`)
  }
  return after
}
const openHistory = async () => {
  if (!(await page.locator('[data-batch-history-popover]').count())) {
    await page.click('[data-batch-history-toggle]')
    await page.waitForSelector('[data-batch-history-popover]')
  }
}
const FORBIDDEN_STATIC = [
  '选择已有终端', '在各自终端的当前目录执行', 'Enter 执行', '尚未开始批量执行',
  '点击目标行展开输出', '运行中返回终端不会取消批次', '暂无批量执行记录',
  '仅已连接且空闲的终端可选', '请先选择目标终端', '将依次投递', '已保留',
]

after(async () => {
  await page.waitForTimeout(0)
  await browser?.close()
  server.close()
})

test('redesign structure and geometry match the v6 workbench contract', async () => {
  await fresh()
  const info = await page.evaluate(() => {
    const rect = el => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height, top: r.top, right: r.right, bottom: r.bottom, left: r.left }
    }
    const panel = document.querySelector('[data-batch-panel]')
    const back = document.querySelector('[data-batch-back]')
    const help = document.querySelector('[data-batch-help-toggle]')
    const workbenches = [...document.querySelectorAll('[data-batch-workbench]')]
    const wb = workbenches[0]
    const grid = wb.parentElement
    const left = [...grid.children].find(child => child !== wb)
    const textarea = document.querySelector('textarea[aria-label="批量命令"]')
    const editor = textarea.parentElement
    const folder = document.querySelector('[data-batch-group]')
    const target = document.querySelector('[data-batch-target="svc-1"]')
    const check = target.querySelector('input[type=checkbox]')
    const checkStyle = getComputedStyle(check)
    const rootStyle = getComputedStyle(panel)
    const backStyle = getComputedStyle(back)
    const wbStyle = getComputedStyle(wb)
    const historyToggle = document.querySelector('[data-batch-history-toggle]')
    return {
      ariaLabel: panel.getAttribute('aria-label'),
      workspaceView: panel.getAttribute('data-workspace-view'),
      panelRect: rect(panel),
      backRect: rect(back),
      helpRect: rect(help),
      gridRect: rect(grid),
      leftRect: rect(left),
      wbRect: rect(wb),
      editorRect: rect(editor),
      folderHeight: rect(folder).height,
      targetHeight: rect(target).height,
      historyToggleHeight: rect(historyToggle).height,
      workbenchCount: workbenches.length,
      h1Count: panel.querySelectorAll('h1').length,
      stepBadgeCount: panel.querySelectorAll('[data-step-badge], .re-step-badge, [class*="step-badge"]').length,
      helpAriaLabel: help.getAttribute('aria-label'),
      helpExpanded: help.getAttribute('aria-expanded'),
      helpTitle: help.getAttribute('title'),
      rootPaddingTop: rootStyle.paddingTop,
      rootPaddingRight: rootStyle.paddingRight,
      rootPaddingBottom: rootStyle.paddingBottom,
      rootPaddingLeft: rootStyle.paddingLeft,
      backFontSize: backStyle.fontSize,
      backFontWeight: backStyle.fontWeight,
      backBorderWidth: backStyle.borderTopWidth,
      wbBorderRadius: wbStyle.borderRadius,
      wbOverflow: wbStyle.overflow,
      wbDirection: wbStyle.flexDirection,
      checkWidth: checkStyle.width,
      checkHeight: checkStyle.height,
      checkRadius: checkStyle.borderRadius,
      checkBorderWidth: checkStyle.borderTopWidth,
      checkAppearance: checkStyle.appearance,
      checkBackground: checkStyle.backgroundColor,
      hasResults: !!document.querySelector('[data-batch-results]'),
      hasHelpPopover: !!document.querySelector('[data-batch-help-popover]'),
      hasHistoryPopover: !!document.querySelector('[data-batch-history-popover]'),
      hasSearchInput: !!document.querySelector('[data-batch-search-input]'),
      text: panel.innerText,
    }
  })
  assert.equal(info.ariaLabel, '批量执行')
  assert.equal(info.workspaceView, 'batch')
  assert.equal(info.h1Count, 0, '页面不得再有 h1 标题')
  assert.equal(info.stepBadgeCount, 0, '页面不得再有 StepBadge')
  assert.doesNotMatch(info.text, /已选\s*\d+\s*个终端/, '顶部旧已选 pill 已移除')
  assert.doesNotMatch(info.text, /执行命令/)
  assert.equal(info.workbenchCount, 1, '右列合并为单一工作台')
  for (const forbidden of FORBIDDEN_STATIC) {
    assert.equal(info.text.includes(forbidden), false, `静态页面不应出现文案：${forbidden}`)
  }
  // 顶部工具行 24px；页面顶端到内容区起始 36px = 8 + 24 + 4
  assert.ok(Math.abs(info.backRect.height - 24) <= 0.5, `返回终端按钮高度应为 24，实际 ${info.backRect.height}`)
  assert.ok(Math.abs(info.helpRect.width - 20) <= 0.5 && Math.abs(info.helpRect.height - 20) <= 0.5, '帮助按钮应为 20×20')
  assert.equal(info.helpAriaLabel, '批量执行说明')
  assert.equal(info.helpExpanded, 'false')
  assert.ok(info.helpTitle, '帮助按钮应有 title 或 aria-label')
  assert.deepEqual(
    [info.rootPaddingTop, info.rootPaddingRight, info.rootPaddingBottom, info.rootPaddingLeft],
    ['8px', '22px', '12px', '22px'],
    '根容器 padding 应为 8px 22px 12px',
  )
  const contentTop = info.gridRect.y - info.panelRect.y
  assert.ok(Math.abs(contentTop - 36) <= 1, `顶部到内容区起始应约 36px，实际 ${contentTop}`)
  assert.equal(info.backFontSize, '11px')
  assert.equal(info.backFontWeight, '500')
  assert.equal(parseFloat(info.backBorderWidth), 0, '返回终端应为无边框文字按钮')
  // 1440 基准：左列 284px + gap 12px
  assert.ok(Math.abs(info.leftRect.width - 284) <= 1, `左列宽度应为 284，实际 ${info.leftRect.width}`)
  const gap = info.wbRect.left - info.leftRect.right
  assert.ok(Math.abs(gap - 12) <= 1, `列间距应为 12，实际 ${gap}`)
  assert.equal(info.wbBorderRadius, '12px')
  assert.equal(info.wbOverflow, 'hidden')
  assert.equal(info.wbDirection, 'column')
  // 树行高
  assert.ok(Math.abs(info.folderHeight - 30) <= 1, `folder 行高应为 30，实际 ${info.folderHeight}`)
  assert.ok(Math.abs(info.targetHeight - 36) <= 1, `target 行高应为 36，实际 ${info.targetHeight}`)
  assert.ok(Math.abs(info.historyToggleHeight - 38) <= 1, `历史触发栏高度应为 38，实际 ${info.historyToggleHeight}`)
  // 定制原生 checkbox：14×14、4px 圆角、约 1.2px 边框、appearance:none
  assert.equal(info.checkWidth, '14px')
  assert.equal(info.checkHeight, '14px')
  assert.equal(info.checkRadius, '4px')
  assert.equal(info.checkAppearance, 'none')
  const borderWidth = parseFloat(info.checkBorderWidth)
  // CSS 写 1.2px，但 Chromium 会把 subpixel 边框落到整数 CSS px（常为 1px），按实际计算值验收细边框。
  assert.ok(borderWidth >= 1 && borderWidth <= 1.5, `复选框边框应为细边框（约 1px），实际 ${info.checkBorderWidth}`)
  // 默认空态：不渲染进度区、不渲染浮层与搜索输入；编辑器撑满工作台
  assert.equal(info.hasResults, false)
  assert.equal(info.hasHelpPopover, false)
  assert.equal(info.hasHistoryPopover, false)
  assert.equal(info.hasSearchInput, false)
  assert.ok(info.editorRect.height > 200, `默认空态编辑器应撑满工作台，实际 ${info.editorRect.height}`)
  assert.equal(await page.locator('[data-batch-history-row]').count(), 0, '历史默认折叠不渲染列表')

  // 小视口（≤1180）左列允许收窄但不小于 258px
  await page.setViewportSize({ width: 1180, height: 760 })
  const narrowLeft = await page.evaluate(() => {
    const wb = document.querySelector('[data-batch-workbench]')
    const left = [...wb.parentElement.children].find(child => child !== wb)
    return left.getBoundingClientRect().width
  })
  assert.ok(narrowLeft >= 257.5 && narrowLeft <= 284.5, `1180 视口左列宽度应在 258–284，实际 ${narrowLeft}`)
  await page.setViewportSize({ width: 1440, height: 900 })

  // 选中态复选框视觉变化
  await page.check('[data-batch-target="svc-1"] input[type=checkbox]')
  const checkedStyle = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('[data-batch-target="svc-1"] input[type=checkbox]'))
    return { background: style.backgroundColor, image: style.backgroundImage }
  })
  assert.notEqual(checkedStyle.background, info.checkBackground, '选中态应切换为 accent 实底')
  assert.notEqual(checkedStyle.image, 'none', '选中态应带白色勾选图形')

  // 有结果态：结果区渲染且编辑器固定 116px；工作台仍只有一个
  await page.fill('textarea[aria-label="批量命令"]', 'uptime')
  await page.click('[data-batch-run]')
  await page.waitForSelector('[data-batch-results]')
  const resultGeometry = await page.evaluate(() => {
    const wb = document.querySelector('[data-batch-workbench]')
    const textarea = document.querySelector('textarea[aria-label="批量命令"]')
    const editor = textarea.parentElement
    return {
      workbenchCount: document.querySelectorAll('[data-batch-workbench]').length,
      editorHeight: editor.getBoundingClientRect().height,
      hasResults: !!document.querySelector('[data-batch-results]'),
    }
  })
  assert.equal(resultGeometry.workbenchCount, 1)
  assert.equal(resultGeometry.hasResults, true)
  assert.ok(Math.abs(resultGeometry.editorHeight - 116) <= 1, `有结果态编辑器应固定 116px，实际 ${resultGeometry.editorHeight}`)
  assert.equal(await page.locator('[data-batch-command-chip]').count(), 0)

  // 返回终端调用 props.close
  await page.click('[data-batch-back]')
  assert.equal(await page.evaluate(() => globalThis.__closed), 1)
  assert.deepEqual(pageErrors, [])
})

test('help popover holds all rules, closes by outside/Esc/toggle and never shifts layout', async () => {
  await fresh()
  const before = await measureLayout()
  const staticBefore = await panelText()
  for (const forbidden of FORBIDDEN_STATIC) {
    assert.equal(staticBefore.includes(forbidden), false, `关闭态不应出现说明文案：${forbidden}`)
  }
  assert.equal(await page.locator('[data-batch-help-popover]').count(), 0)
  const toggle = page.locator('[data-batch-help-toggle]')
  const closedStyle = await toggle.evaluate(el => { const s = getComputedStyle(el); return { color: s.color, background: s.backgroundColor, border: s.borderColor } })

  await toggle.click()
  await page.waitForSelector('[data-batch-help-popover]')
  const popover = page.locator('[data-batch-help-popover]')
  assert.equal(await popover.getAttribute('role'), 'dialog')
  assert.equal(await popover.getAttribute('aria-label'), '批量执行使用说明')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  const openStyle = await toggle.evaluate(el => { const s = getComputedStyle(el); return { color: s.color, background: s.backgroundColor, border: s.borderColor } })
  assert.notDeepEqual(openStyle, closedStyle, '打开态帮助按钮应高亮')
  const popText = await popover.innerText()
  for (const token of [
    'Enter 执行', 'Shift+Enter 换行', '在各自当前目录执行',
    '最多 4 个同时运行', '最多选 32 个', '仅已连接且空闲的终端可选', '16000 字符',
    '不取消批次', '保留勾选', '危险命令', '展开输出', '最近 100 条', '回看', '单条删除', '清空',
  ]) {
    assert.ok(popText.includes(token), `帮助浮层缺少规则：${token}`)
  }
  const popGeom = await page.evaluate(() => {
    const pop = document.querySelector('[data-batch-help-popover]')
    const help = document.querySelector('[data-batch-help-toggle]')
    const s = getComputedStyle(pop)
    return {
      width: pop.getBoundingClientRect().width,
      top: pop.getBoundingClientRect().top,
      bottom: pop.getBoundingClientRect().bottom,
      right: pop.getBoundingClientRect().right,
      helpBottom: help.getBoundingClientRect().bottom,
      helpRight: help.getBoundingClientRect().right,
      radius: s.borderRadius,
      shadow: s.boxShadow,
    }
  })
  assert.ok(Math.abs(popGeom.width - 356) <= 2, `帮助浮层宽约 356，实际 ${popGeom.width}`)
  assert.equal(popGeom.radius, '9px')
  assert.notEqual(popGeom.shadow, 'none')
  assert.ok(popGeom.top > popGeom.helpBottom, '帮助浮层应锚定在 ? 下方')
  assert.ok(Math.abs(popGeom.right - popGeom.helpRight) <= 2, '帮助浮层应右对齐 ?')
  await assertLayoutUnchanged(before, '帮助浮层打开')

  // 点击外部关闭
  await page.mouse.click(700, 16)
  await page.waitForFunction(() => !document.querySelector('[data-batch-help-popover]'))
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  const afterCloseText = await panelText()
  for (const token of ['Shift+Enter', '16000', '最近 100 条', '仅已连接且空闲的终端可选']) {
    assert.equal(afterCloseText.includes(token), false, `关闭后静态文本不应残留规则：${token}`)
  }

  // Esc 关闭并回到 ?
  await toggle.click()
  await page.waitForSelector('[data-batch-help-popover]')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-help-popover]'))
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-help-toggle]')), true, 'Esc 关闭后焦点回到 ?')
  assert.ok(Math.abs((await measureLayout()).workbench.y - before.workbench.y) < 0.5)

  // 再次点击 ? 关闭
  await toggle.click()
  await page.waitForSelector('[data-batch-help-popover]')
  await toggle.click()
  await page.waitForFunction(() => !document.querySelector('[data-batch-help-popover]'))
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(pageErrors, [])
})

test('history trigger is collapsed by default, opens as overlay without shifting results, and handles close keys', async () => {
  await fresh()
  assert.equal(await page.locator('[data-batch-history]').count(), 1)
  const toggle = page.locator('[data-batch-history-toggle]')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('[data-batch-history-popover]').count(), 0)
  assert.equal(await page.locator('[data-batch-history-row]').count(), 0)
  const emptyTriggerText = await page.locator('[data-batch-history]').innerText()
  assert.match(emptyTriggerText, /执行历史/)
  assert.match(emptyTriggerText, /0\s*\/\s*100/)

  // 空历史打开浮层只显示短文案
  await toggle.click()
  await page.waitForSelector('[data-batch-history-popover]')
  const emptyPopText = await page.locator('[data-batch-history-popover]').innerText()
  assert.match(emptyPopText, /暂无执行历史/)
  assert.doesNotMatch(emptyPopText, /暂无批量执行记录/)
  const historyPop = page.locator('[data-batch-history-popover]')
  assert.equal(await historyPop.getAttribute('role'), 'dialog')
  assert.equal(await historyPop.getAttribute('aria-label'), '执行历史')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-popover]'))
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-history-toggle]')), true, 'Esc 关闭后焦点回到触发栏')

  // 执行并完成一个批次，形成结果与历史
  await page.check('[data-batch-target="svc-1"] input[type=checkbox]')
  await page.fill('textarea[aria-label="批量命令"]', 'uptime')
  await page.click('[data-batch-run]')
  await page.waitForSelector('[data-batch-results]')
  await page.evaluate(() => globalThis.__complete())
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-batch-run]')
    const trigger = document.querySelector('[data-batch-history-toggle]')
    return button?.textContent.trim() === '再次执行 (1)' && trigger?.textContent.includes('1 / 100') && trigger?.textContent.includes('已完成')
  })
  const before = await measureLayout()
  await openHistory()
  const after = await measureLayout()
  assertRectEqual(before.results, after.results, '历史浮层打开时的结果区')
  assertRectEqual(before.workbench, after.workbench, '历史浮层打开时的工作台')
  assert.ok(after.results && before.results, '历史浮层打开时结果区仍在')
  const popGeom = await page.evaluate(() => {
    const pop = document.querySelector('[data-batch-history-popover]').getBoundingClientRect()
    const trigger = document.querySelector('[data-batch-history-toggle]').getBoundingClientRect()
    const results = document.querySelector('[data-batch-results]').getBoundingClientRect()
    return { popTop: pop.top, popBottom: pop.bottom, popWidth: pop.width, triggerTop: trigger.top, resultsTop: results.top, resultsBottom: results.bottom }
  })
  assert.ok(popGeom.popBottom <= popGeom.triggerTop + 1, '历史浮层应位于触发栏上方')
  assert.ok(popGeom.popTop >= popGeom.resultsTop - 1, '历史浮层覆盖在结果区上方而非挤压布局')
  assert.ok(popGeom.popWidth <= 380.5, `历史浮层宽度不超过 380，实际 ${popGeom.popWidth}`)
  const popText = await historyPop.innerText()
  assert.match(popText, /\$ uptime/)
  assert.match(popText, /成功\s*1\/1/)
  assert.equal(await page.locator('[data-batch-history-delete="batch-1"]').isDisabled(), false)
  assert.equal(await page.locator('[data-batch-history-clear]').isDisabled(), false)

  // 点击回看：关闭浮层，结果布局不被挤压
  await page.click('[data-batch-history-view="batch-1"]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-popover]'))
  await assertLayoutUnchanged(before, '点击历史回看')
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-history-toggle]')), true, '回看关闭后焦点回到触发栏')

  // Esc 关闭
  await openHistory()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-popover]'))
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-history-toggle]')), true)

  // 点击外部关闭
  await openHistory()
  await page.mouse.click(700, 16)
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-popover]'))
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(pageErrors, [])
})

test('history rows keep status pill semantics, view/delete/clear and running protection', async () => {
  await fresh()
  const seeded = [
    { id: 'h-run', command: 'sleep 100', running: true, startedAt: '2026-12-17T09:42:00.000Z', rows: [
      { serviceId: 'svc-1', state: 'running', runId: 'r1' },
      { serviceId: 'svc-2', state: 'queued', runId: 'r2' },
    ] },
    { id: 'h-ok', command: 'uptime', running: false, startedAt: '2026-12-17T09:18:00.000Z', rows: [
      { serviceId: 'svc-1', state: 'completed', exitCode: 0, outputPreview: 'ok1' },
      { serviceId: 'svc-2', state: 'completed', exitCode: 0, outputPreview: 'ok2' },
    ] },
    { id: 'h-fail', command: 'false', running: false, startedAt: '2026-12-16T09:00:00.000Z', rows: [
      { serviceId: 'svc-1', state: 'failed', exitCode: 1, error: 'boom' },
      { serviceId: 'svc-2', state: 'failed', exitCode: 1, error: 'boom' },
    ] },
    { id: 'h-partial', command: 'mixed', running: false, startedAt: '2026-12-15T09:00:00.000Z', rows: [
      { serviceId: 'svc-1', state: 'completed', exitCode: 0, outputPreview: 'ok' },
      { serviceId: 'svc-2', state: 'failed', exitCode: 2, error: 'bad' },
    ] },
    { id: 'h-cancel', command: 'cancel', running: false, startedAt: '2026-12-14T09:00:00.000Z', rows: [
      { serviceId: 'svc-1', state: 'cancelled' },
    ] },
    { id: 'h-empty', command: 'empty', running: false, startedAt: '2026-12-13T09:00:00.000Z', rows: [] },
  ]
  await page.evaluate(items => globalThis.__seedHistory(items), seeded)
  await page.waitForFunction(() => document.querySelector('[data-batch-history-toggle]')?.textContent.includes('6 / 100'))
  await openHistory()
  const rows = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-batch-history-row]')].map(row => [row.getAttribute('data-batch-history-row'), row.textContent])))
  assert.match(rows['h-run'], /运行中/)
  assert.match(rows['h-ok'], /成功\s*2\/2/)
  assert.match(rows['h-fail'], /失败 2/)
  assert.match(rows['h-partial'], /部分失败 1/)
  assert.match(rows['h-cancel'], /已取消/)
  assert.match(rows['h-empty'], /空批次/)
  assert.doesNotMatch(rows['h-ok'], /共 2/, '历史行不再渲染旧的双行计数副文案')
  assert.equal(await page.locator('[data-batch-history-delete="h-run"]').isDisabled(), true, '运行中的记录不可删除')
  assert.equal(await page.locator('[data-batch-history-delete="h-ok"]').isDisabled(), false)
  assert.equal(await page.locator('[data-batch-history-clear]').isDisabled(), false)

  const beforeView = await measureLayout()
  await page.click('[data-batch-history-view="h-ok"]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-popover]'))
  await page.waitForFunction(() => /2\s*\/\s*2/.test(document.querySelector('[data-batch-results]')?.textContent ?? ''))
  await assertLayoutUnchanged(beforeView, '回看历史批次')
  const resultsText = await page.locator('[data-batch-results]').innerText()
  assert.match(resultsText, /历史批次/)
  assert.equal(await page.locator('[data-batch-command-chip]').count(), 0, '结果区不再渲染命令 chip')
  assert.doesNotMatch(await page.locator('[data-batch-row="svc-1"]').innerText(), /\$ uptime/, '结果行不重复命令')
  await page.click('[data-batch-row="svc-1"] > button')
  await page.waitForSelector('[data-batch-row="svc-1"] [data-output-block]')
  assert.match(await page.locator('[data-batch-row="svc-1"] [data-output-block]').textContent(), /ok1/)

  // 单条删除
  await openHistory()
  await page.click('[data-batch-history-delete="h-fail"]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-history-row="h-fail"]'))
  const deleteCall = await page.evaluate(() => globalThis.__calls.find(call => call.type === 'batch-delete'))
  assert.equal(deleteCall.values.batchId, 'h-fail')

  // 清空：保留运行中记录
  await openHistory()
  await page.click('[data-batch-history-clear]')
  await page.waitForFunction(() => globalThis.__calls.some(call => call.type === 'batch-clear'))
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-history-row]').length === 1 && !!document.querySelector('[data-batch-history-row="h-run"]'))
  assert.equal(await page.locator('[data-batch-history-clear]').isDisabled(), true, '只剩运行中记录时清空按钮禁用')
  assert.match(await page.locator('[data-batch-history-toggle]').innerText(), /1\s*\/\s*100/)
  assert.deepEqual(pageErrors, [])
})

test('target search stays collapsed until toggled, filters with ancestors, and clears on Esc or toggle', async () => {
  await fresh()
  const toggle = page.locator('[data-batch-search-toggle]')
  assert.equal(await page.locator('[data-batch-search-input]').count(), 0, '默认不显示搜索输入')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await toggle.click()
  const input = page.locator('[data-batch-search-input]')
  await input.waitFor()
  await page.waitForFunction(() => document.activeElement?.matches('[data-batch-search-input]'))
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  const searchInputHeight = await input.evaluate(el => el.parentElement.getBoundingClientRect().height)
  assert.ok(Math.abs(searchInputHeight - 28) <= 1, `搜索输入框高度应为 28，实际 ${searchInputHeight}`)

  await input.fill('nacos')
  await page.waitForFunction(() => !document.querySelector('[data-batch-target="svc-1"]'))
  const searched = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('[data-batch-group]')].map(row => row.getAttribute('data-batch-group')),
    targets: [...document.querySelectorAll('[data-batch-target]')].map(row => row.getAttribute('data-batch-target')),
  }))
  assert.deepEqual(searched, { groups: ['生产', '核心'], targets: ['svc-2'] }, '过滤保留祖先路径')

  await input.fill('no-such-target')
  await page.waitForFunction(() => document.querySelector('[data-batch-panel]')?.textContent.includes('没有匹配的终端'))
  await input.fill('')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-target]').length === 5)

  await input.fill('nacos')
  await page.waitForFunction(() => !document.querySelector('[data-batch-target="svc-1"]'))
  await input.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-batch-search-input]'))
  await page.waitForFunction(() => !!document.querySelector('[data-batch-target="svc-1"]'))
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-batch-search-toggle]')), true, 'Esc 关闭后焦点回到搜索按钮')
  await toggle.click()
  await input.waitFor()
  assert.equal(await input.inputValue(), '', 'Esc 关闭后 query 已清空')

  // 再次点击搜索图标关闭并清空 query
  await input.fill('redis')
  await toggle.click()
  await page.waitForFunction(() => !document.querySelector('[data-batch-search-input]'))
  await toggle.click()
  await input.waitFor()
  assert.equal(await input.inputValue(), '', '再次点击图标关闭后 query 已清空')
  await toggle.click()
  await page.waitForFunction(() => !document.querySelector('[data-batch-search-input]'))
  assert.deepEqual(pageErrors, [])
})

test('no extra action-hint line is rendered; blocked states surface on controls only', async () => {
  // 正常态：无 hint 节点
  await fresh()
  await page.check('[data-batch-target="svc-1"] input[type=checkbox]')
  await page.fill('textarea[aria-label="批量命令"]', 'ls -la')
  await page.waitForFunction(() => document.querySelector('[data-batch-run]')?.textContent.trim() === '执行 (1)')
  assert.equal(await page.locator('[data-batch-action-hint]').count(), 0, '正常态不应渲染提示行')
  const normalText = await panelText()
  for (const forbidden of ['请先选择目标终端', '将依次投递', '已保留', '正在执行 · 返回终端不会取消批次']) {
    assert.equal(normalText.includes(forbidden), false, `正常态不应出现常驻提示：${forbidden}`)
  }

  // 断线：只禁用执行按钮，不在编辑框下方出现提示行
  await fresh()
  await page.evaluate(() => globalThis.__setConnected(false))
  await page.waitForFunction(() => document.querySelector('[data-batch-run]')?.getAttribute('title')?.includes('连接已断开'))
  assert.equal(await page.locator('[data-batch-action-hint]').count(), 0, '断线不渲染提示行')
  assert.match(await page.locator('[data-batch-run]').getAttribute('title'), /连接已断开，恢复连接后可继续执行/)
  assert.equal(await page.locator('[data-batch-run]').isDisabled(), true, '断线时不能执行')

  // 不可执行排除数：只保留勾选与按钮投递数量，不渲染提示行、不挤占下方结果区
  await fresh()
  await page.check('[data-batch-target="svc-1"] input[type=checkbox]')
  await page.check('[data-batch-target="svc-4"] input[type=checkbox]')
  await page.fill('textarea[aria-label="批量命令"]', 'ls -la')
  await page.waitForFunction(() => document.querySelector('[data-batch-run]')?.textContent.trim() === '执行 (2)')
  await page.evaluate(() => globalThis.__blockFirst())
  await page.waitForFunction(() => document.querySelector('[data-batch-run]')?.textContent.trim() === '执行 (1)')
  assert.equal(await page.locator('[data-batch-action-hint]').count(), 0, '排除目标不渲染提示行')
  assert.match(await page.locator('[data-batch-run]').getAttribute('title'), /已勾选 2 个，1 个当前不可执行，将投递 1 个/)
  assert.equal(await page.locator('[data-batch-target="svc-1"] input[type=checkbox]').isChecked(), true, '阻塞后保留勾选')

  // 危险命令拒绝：由策略胶囊与禁用按钮表达，不追加提示行
  await fresh()
  await page.check('[data-batch-target="svc-1"] input[type=checkbox]')
  await page.fill('textarea[aria-label="批量命令"]', 'rm -rf /')
  await page.waitForFunction(() => document.querySelector('[data-batch-command-zone]')?.textContent.includes('危险命令已拒绝'))
  assert.equal(await page.locator('[data-batch-action-hint]').count(), 0, '危险命令不渲染提示行')
  assert.match(await page.locator('[data-batch-run]').getAttribute('title'), /该命令命中危险命令策略，无法执行/)
  assert.equal(await page.locator('[data-batch-run]').isDisabled(), true, '危险命令不能执行')

  // 请求错误：保留 role=alert 内联错误
  await fresh()
  await page.check('[data-batch-target="svc-1"] input[type=checkbox]')
  await page.fill('textarea[aria-label="批量命令"]', 'uptime')
  await page.evaluate(() => globalThis.__setRequestError('模拟请求失败：batch-start'))
  await page.click('[data-batch-run]')
  await page.waitForSelector('[data-batch-panel] [role="alert"]')
  assert.match(await page.locator('[data-batch-panel] [role="alert"]').innerText(), /模拟请求失败：batch-start/)
  assert.equal(await page.evaluate(() => globalThis.__calls.some(call => call.type === 'batch-start')), true)
  assert.deepEqual(pageErrors, [])
})

test('finished results accumulate in place with reveal animation, per-record delete and clear all', async () => {
  await fresh()
  await page.check('[data-batch-target="svc-1"] input[type=checkbox]')
  await page.check('[data-batch-target="svc-2"] input[type=checkbox]')
  const textarea = page.locator('textarea[aria-label="批量命令"]')
  await textarea.fill('echo first')
  await textarea.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-batch-run]')?.textContent.trim() === '执行中…')
  assert.equal(await page.locator('[data-batch-record]').count(), 0, '运行中不铺占位结果行')
  assert.equal(await page.locator('[data-batch-records-empty]').count(), 0, '运行中不显示额外提示行')
  assert.doesNotMatch(await panelText(), /执行完成后将在这里生成记录/)

  await page.evaluate(() => globalThis.__completeRow('svc-1'))
  await page.waitForSelector('[data-batch-record="batch-1:svc-1"]')
  assert.equal(await page.locator('[data-batch-record]').count(), 1, '每条结果完成后依次追加')
  assert.equal(await page.locator('[data-batch-record="batch-1:svc-2"]').count(), 0, '未完成目标不提前出现')
  const firstStyle = await page.locator('[data-batch-record="batch-1:svc-1"]').evaluate(el => {
    const style = getComputedStyle(el.parentElement)
    return { animationName: style.animationName, animationDuration: style.animationDuration }
  })
  assert.equal(firstStyle.animationName, 're-bs-record-in', '新记录应使用自上而下划出动画')
  assert.notEqual(firstStyle.animationDuration, '0s')

  await page.evaluate(() => globalThis.__completeRow('svc-2'))
  await page.waitForSelector('[data-batch-record="batch-1:svc-2"]')
  assert.deepEqual(
    await page.locator('[data-batch-record]').evaluateAll(rows => rows.map(row => row.getAttribute('data-batch-record'))),
    ['batch-1:svc-2', 'batch-1:svc-1'],
    '记录向上累加，最新产出的在最上面',
  )
  const stackOrder = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-batch-record]')].map(row => row.getBoundingClientRect())
    return rows[0].top < rows[1].top
  })
  assert.equal(stackOrder, true, '最新记录位于列表顶部')
  await page.waitForFunction(() => document.querySelector('[data-batch-results]')?.textContent.includes('100%'))
  const progress = await page.evaluate(() => {
    const track = document.querySelector('.re-bs-bar')
    const fill = track?.querySelector('i')
    return {
      text: document.querySelector('.re-bs-pct')?.textContent,
      trackWidth: track?.getBoundingClientRect().width ?? 0,
      fillWidth: fill?.getBoundingClientRect().width ?? 0,
      transitionDuration: track?.querySelector('i') ? getComputedStyle(fill).transitionDuration : '',
    }
  })
  assert.equal(progress.text, '100%')
  assert.ok(Math.abs(progress.fillWidth - progress.trackWidth) <= 0.5, `100% 时进度条应铺满，实际 ${progress.fillWidth}/${progress.trackWidth}`)
  assert.equal(progress.transitionDuration, '0s', '进度条不得因过渡动画滞后于 100% 文案')

  // Linux 风格输入历史：↑ 调出上一条，↓ 回到当前草稿
  await textarea.fill('draft command')
  await textarea.press('ArrowUp')
  assert.equal(await textarea.inputValue(), 'echo first', '↑ 应调出最近执行的命令')
  await textarea.press('ArrowUp')
  assert.equal(await textarea.inputValue(), 'echo first', '到达最早一条后保持当前命令')
  await textarea.press('ArrowDown')
  assert.equal(await textarea.inputValue(), 'draft command', '↓ 越过最新一条后恢复输入草稿')
  await textarea.press('ArrowDown')
  assert.equal(await textarea.inputValue(), 'draft command', '无更多历史时 ↓ 不改变输入')

  // 第二次执行：旧记录不刷新覆盖，新记录继续往后追加
  await textarea.fill('uptime')
  await textarea.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-batch-run]')?.textContent.trim() === '执行中…')
  assert.equal(await page.locator('[data-batch-record]').count(), 2, '再次执行开始时旧记录保持不动')
  await page.evaluate(() => globalThis.__completeRow('svc-1'))
  await page.waitForSelector('[data-batch-record="batch-2:svc-1"]')
  await page.evaluate(() => globalThis.__completeRow('svc-2'))
  await page.waitForSelector('[data-batch-record="batch-2:svc-2"]')
  assert.deepEqual(
    await page.locator('[data-batch-record]').evaluateAll(rows => rows.map(row => row.getAttribute('data-batch-record'))),
    ['batch-2:svc-2', 'batch-2:svc-1', 'batch-1:svc-2', 'batch-1:svc-1'],
    '跨批次向上累加，最新批次在最上面',
  )
  await page.click('[data-batch-record="batch-1:svc-1"] > button')
  await page.waitForSelector('[data-batch-record="batch-1:svc-1"] [data-output-block]')
  assert.match(await page.locator('[data-batch-record="batch-1:svc-1"] [data-output-block]').textContent(), /done:svc-1/)

  // 手动删除单条，不影响其余记录与历史
  await page.click('[data-batch-record-delete="batch-1:svc-1"]')
  await page.waitForFunction(() => !document.querySelector('[data-batch-record="batch-1:svc-1"]'))
  assert.equal(await page.locator('[data-batch-record]').count(), 3)
  assert.equal(await page.locator('[data-batch-record="batch-1:svc-2"]').count(), 1)

  // 一键清空当前记录区；不调用后端 batch-delete / batch-clear
  await page.click('[data-batch-records-clear]')
  await page.waitForFunction(() => document.querySelectorAll('[data-batch-record]').length === 0)
  assert.equal(await page.locator('[data-batch-records-empty]').count(), 0, '清空后不显示额外提示行')
  assert.doesNotMatch(await panelText(), /暂无执行记录/)
  assert.equal(await page.locator('[data-batch-records-clear]').count(), 0, '空记录时不显示清空按钮')
  assert.equal(await page.evaluate(() => globalThis.__calls.some(call => call.type === 'batch-delete' || call.type === 'batch-clear')), false)

  // 清空后新执行的记录继续正常产出
  await page.click('[data-batch-run]')
  await page.waitForFunction(() => document.querySelector('[data-batch-run]')?.textContent.trim() === '执行中…')
  await page.evaluate(() => globalThis.__completeRow('svc-1'))
  await page.waitForSelector('[data-batch-record="batch-3:svc-1"]')
  await page.evaluate(() => globalThis.__completeRow('svc-2'))
  await page.waitForSelector('[data-batch-record="batch-3:svc-2"]')
  assert.deepEqual(
    await page.locator('[data-batch-record]').evaluateAll(rows => rows.map(row => row.getAttribute('data-batch-record'))),
    ['batch-3:svc-2', 'batch-3:svc-1'],
  )
  assert.deepEqual(pageErrors, [])
})

test('input history also seeds from batch history newest-last', async () => {
  await fresh()
  await page.evaluate(() => globalThis.__seedHistory([
    { id: 'seed-2', command: 'echo newer', running: false, startedAt: '2026-12-17T09:00:00.000Z', rows: [] },
    { id: 'seed-1', command: 'echo older', running: false, startedAt: '2026-12-16T09:00:00.000Z', rows: [] },
  ]))
  await page.waitForFunction(() => document.querySelector('[data-batch-history-toggle]')?.textContent.includes('2 / 100'))
  const textarea = page.locator('textarea[aria-label="批量命令"]')
  await textarea.focus()
  await textarea.press('ArrowUp')
  assert.equal(await textarea.inputValue(), 'echo newer')
  await textarea.press('ArrowUp')
  assert.equal(await textarea.inputValue(), 'echo older')
  await textarea.press('ArrowDown')
  assert.equal(await textarea.inputValue(), 'echo newer')
  await textarea.press('ArrowDown')
  assert.equal(await textarea.inputValue(), '')
  assert.deepEqual(pageErrors, [])
})