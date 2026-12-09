/**
 * FinOS 恢复弹窗定向验收。
 *
 * 为什么不在隔离宿主里点：恢复弹窗只对「FinOS 服务丢失 Pod」的行出现，
 * 需要真实 FinOS 平台登录与后端资源，验收环境没有真实凭据，无法造出该行。
 * 因此用同一份源码（private/client/pod-repair.ts + dialog-kit）打成 iife，
 * 在 Edge 里用固定 Pod/容器夹具驱动，核对样式、容器联动与禁用条件。
 *
 * 用法：node scripts/repair-dialog-acceptance.mjs [--out artifacts/...]
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const outDir = resolve(root, arg('--out') || 'artifacts/final-repair-dialog')
const bundlePath = resolve(root, 'artifacts/repair-harness/dist/entry.iife.js')

function arg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>repair-harness</title>
<style>
  html,body{margin:0;height:100%}
  body{background:#f6f8fa;font-family:"Segoe UI","PingFang SC",sans-serif;font-size:13px}
  body[data-ds-dark-theme]{background:#11151d}
  .remote-shell-root{position:relative;height:100%;--re-panel:var(--re-panel)}
</style></head>
<body><div class="remote-shell-root"><div id="root" style="position:absolute;inset:0"></div></div>
<script src="/entry.iife.js"></script></body></html>`

let bundle = ''
const server = createServer(async (req, res) => {
  if (req.url === '/' || req.url?.startsWith('/?')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(page)
    return
  }
  if (req.url === '/favicon.ico') {
    res.writeHead(204)
    res.end()
    return
  }
  if (req.url === '/entry.iife.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    res.end(bundle)
    return
  }
  res.writeHead(404)
  res.end('not found')
})

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail })
}
function text(value, fallback = '') {
  return value === null || value === undefined ? fallback : String(value)
}
function parseColor(value) {
  const nums = text(value).match(/[\d.]+/g)?.map(Number) || []
  return { r: nums[0] ?? 0, g: nums[1] ?? 1, b: nums[2] ?? 2, a: nums[3] ?? 1 }
}
function composite(fg, bg) {
  return { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 }
}
function luminance({ r, g, b }) {
  const f = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m)
  return (x + 0.05) / (y + 0.05)
}

await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const port = server.address().port
bundle = await readFile(bundlePath, 'utf8')
await mkdir(outDir, { recursive: true })

const playwright = await import(pathToFileURL(resolve(root, 'node_modules/playwright/index.mjs')).href)
const browser = await playwright.chromium.launch({ channel: 'msedge', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const tab = await context.newPage()
const consoleErrors = []
tab.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
tab.on('pageerror', error => consoleErrors.push(String(error)))

const measures = {}
try {
  await tab.goto(`http://127.0.0.1:${port}/`)
  const dialog = tab.getByRole('dialog', { name: '恢复连接' })
  await dialog.waitFor({ state: 'visible' })
  await tab.waitForFunction(() => window.__repair?.state.calls.length > 0)
  await tab.waitForTimeout(120)

  const shell = await tab.evaluate(() => {
    const box = element => {
      const node = document.querySelector(element)
      if (!node) return null
      const rect = node.getBoundingClientRect()
      const style = getComputedStyle(node)
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, background: style.backgroundColor, color: style.color, fontSize: style.fontSize }
    }
    return {
      dialog: box('.re-dialog'),
      head: box('.re-dialog-head'),
      foot: box('.re-dialog-foot'),
      control: box('.re-dialog .re-ctl'),
      overlay: box('.re-dialog-overlay'),
      note: box('.re-dialog-note'),
      pageBg: getComputedStyle(document.body).backgroundColor,
      title: box('.re-dialog-title'),
      noteText: document.querySelector('.re-dialog-note')?.textContent || '',
    }
  })
  measures.shell = shell
  check('弹窗宽度 396', Math.round(shell.dialog?.width) === 396, `width=${shell.dialog?.width}`)
  check('骨架高度 head=38 / foot=40 / control=27', Math.round(shell.head?.height) === 38 && Math.round(shell.foot?.height) === 40 && Math.round(shell.control?.height) === 27,
    `head=${shell.head?.height}, foot=${shell.foot?.height}, control=${shell.control?.height}`)
  check('副标题显示 target', shell.noteText.includes('ns-a') && shell.noteText.includes('Deployment') && shell.noteText.includes('web'), shell.noteText)

  const initial = await tab.evaluate(() => ({
    calls: window.__repair.state.calls.filter(call => call.type === 'finos-resources'),
    podDisabled: document.querySelector('[role="combobox"][aria-label="Pod"]')?.disabled,
    containerDisabled: document.querySelector('[role="combobox"][aria-label="容器"]')?.disabled,
    connectDisabled: [...document.querySelectorAll('button')].find(node => node.textContent === '连接')?.disabled,
    retryDisabled: [...document.querySelectorAll('button')].find(node => node.textContent === '重新查询')?.disabled,
  }))
  measures.initial = initial
  check('打开即查询 Pod（level=pods + target 参数）',
    initial.calls.length === 1 && initial.calls[0].values.level === 'pods' && initial.calls[0].values.workload === 'web',
    JSON.stringify(initial.calls[0]?.values))
  check('未选 Pod 时容器与连接禁用、Pod/重新查询可用',
    initial.podDisabled === false && initial.containerDisabled === true && initial.connectDisabled === true && initial.retryDisabled === false,
    JSON.stringify(initial))

  const pickPod = async label => {
    await tab.getByRole('combobox', { name: 'Pod' }).click()
    await tab.locator('[role="listbox"][aria-label="Pod候选"]').waitFor({ state: 'visible' })
    await tab.locator(`[role="option"]`).filter({ hasText: label }).click()
  }

  await pickPod('web-1 · Running')
  await tab.waitForTimeout(60)
  const multi = await tab.evaluate(() => ({
    pod: document.querySelector('[role="combobox"][aria-label="Pod"]')?.value,
    container: document.querySelector('[role="combobox"][aria-label="容器"]')?.value,
    containerDisabled: document.querySelector('[role="combobox"][aria-label="容器"]')?.disabled,
    connectDisabled: [...document.querySelectorAll('button')].find(node => node.textContent === '连接')?.disabled,
  }))
  await tab.getByRole('combobox', { name: '容器' }).click()
  const containerOptions = await tab.locator('[role="listbox"][aria-label="容器候选"] [role="option"]').allTextContents()
  await tab.keyboard.press('Escape')
  measures.multi = { ...multi, containerOptions }
  check('多容器 Pod 不自动选中容器、连接保持禁用', multi.container === '' && multi.containerDisabled === false && multi.connectDisabled === true,
    JSON.stringify(measures.multi))
  check('多容器候选项完整', containerOptions.length === 2 && containerOptions.includes('app') && containerOptions.includes('sidecar'), containerOptions.join(','))
  await tab.screenshot({ path: resolve(outDir, 'repair-01-multi-container.png') })

  await pickPod('web-0 · Running')
  await tab.waitForTimeout(60)
  const single = await tab.evaluate(() => ({
    container: document.querySelector('[role="combobox"][aria-label="容器"]')?.value,
    connectDisabled: [...document.querySelectorAll('button')].find(node => node.textContent === '连接')?.disabled,
  }))
  measures.single = single
  check('单容器 Pod 自动选中唯一容器并允许连接', single.container === 'app' && single.connectDisabled === false, JSON.stringify(single))
  await tab.screenshot({ path: resolve(outDir, 'repair-02-single-auto-select.png') })

  await tab.evaluate(() => window.__repair.setMode('slow'))
  await tab.getByRole('button', { name: '重新查询' }).click()
  await tab.waitForFunction(() => [...document.querySelectorAll('button')].some(node => node.textContent === '正在查询…'), null, { timeout: 3000 })
  const during = await tab.evaluate(() => ({
    text: [...document.querySelectorAll('button')].find(node => /查询/.test(node.textContent || ''))?.textContent,
    disabled: [...document.querySelectorAll('button')].find(node => /查询/.test(node.textContent || ''))?.disabled,
  }))
  await tab.waitForTimeout(600)
  const after = await tab.evaluate(() => ({
    text: [...document.querySelectorAll('button')].find(node => /查询/.test(node.textContent || ''))?.textContent,
    calls: window.__repair.state.calls.filter(call => call.type === 'finos-resources').length,
  }))
  measures.retry = { during, after }
  check('重新查询期间按钮禁用并显示“正在查询…”', during.text === '正在查询…' && during.disabled === true, JSON.stringify(during))
  check('重新查询完成后恢复并再次请求', after.text === '重新查询' && after.calls === 2, JSON.stringify(after))

  await tab.evaluate(() => window.__repair.setMode('error'))
  await tab.getByRole('button', { name: '重新查询' }).click()
  await tab.locator('[role="alert"]').waitFor({ state: 'visible' })
  const failed = await tab.evaluate(() => ({
    alert: document.querySelector('[role="alert"]')?.textContent,
    connectDisabled: [...document.querySelectorAll('button')].find(node => node.textContent === '连接')?.disabled,
    containerDisabled: document.querySelector('[role="combobox"][aria-label="容器"]')?.disabled,
  }))
  measures.queryError = failed
  check('查询失败显示错误且连接禁用', text(failed.alert).includes('查询失败') && failed.connectDisabled === true && failed.containerDisabled === true,
    JSON.stringify(failed))
  await tab.screenshot({ path: resolve(outDir, 'repair-03-query-error.png') })

  await tab.evaluate(() => window.__repair.setMode('ok'))
  await tab.getByRole('button', { name: '重新查询' }).click()
  await tab.waitForTimeout(120)
  await pickPod('web-0 · Running')
  await tab.evaluate(() => window.__repair.setMode('reconnect-error'))
  await tab.getByRole('button', { name: '连接', exact: true }).click()
  await tab.locator('[role="alert"]').waitFor({ state: 'visible' })
  const reconnect = await tab.evaluate(() => ({
    alert: document.querySelector('[role="alert"]')?.textContent,
    dialogVisible: !!document.querySelector('.re-dialog'),
    busy: window.__repair.state.calls.filter(call => call.type === 'reconnect').length,
  }))
  measures.reconnectError = reconnect
  check('重连失败保留弹窗、展示错误且不关闭',
    /连接失败|重连失败/.test(text(reconnect.alert)) && text(reconnect.alert).includes('RECONNECT_FAILED') && reconnect.dialogVisible && reconnect.busy === 1,
    JSON.stringify(reconnect))

  await tab.evaluate(() => { window.__repair.setMode('ok'); window.__repair.setConnected(false) })
  await tab.waitForTimeout(100)
  const offline = await tab.evaluate(() => ({
    podDisabled: document.querySelector('[role="combobox"][aria-label="Pod"]')?.disabled,
    containerDisabled: document.querySelector('[role="combobox"][aria-label="容器"]')?.disabled,
    connectDisabled: [...document.querySelectorAll('button')].find(node => node.textContent === '连接')?.disabled,
    retryDisabled: [...document.querySelectorAll('button')].find(node => /查询/.test(node.textContent || ''))?.disabled,
    cancelDisabled: [...document.querySelectorAll('button')].find(node => node.textContent === '取消')?.disabled,
  }))
  measures.offline = offline
  check('未连接时 Pod/容器/重新查询/连接全部禁用，取消仍可用',
    [offline.podDisabled, offline.containerDisabled, offline.connectDisabled, offline.retryDisabled].every(Boolean) && offline.cancelDisabled === false,
    JSON.stringify(offline))
  await tab.screenshot({ path: resolve(outDir, 'repair-04-offline.png') })

  await tab.evaluate(() => {
    window.__repair.setConnected(true)
    document.body.dataset.dsDarkTheme = ''
  })
  await tab.waitForTimeout(200)
  const dark = await tab.evaluate(() => {
    const overlay = document.querySelector('.re-dialog-overlay')
    const panel = document.querySelector('.re-dialog')
    const box = node => ({ background: getComputedStyle(node).backgroundColor, border: getComputedStyle(node).borderTopColor })
    return { overlay: box(overlay), panel: box(panel), pageBg: getComputedStyle(document.body).backgroundColor, titleColor: getComputedStyle(document.querySelector('.re-dialog-title')).color }
  })
  const pageColor = parseColor(dark.pageBg)
  const backdrop = composite(parseColor(dark.overlay.background), pageColor)
  const panelColor = parseColor(dark.panel.background)
  const borderColor = parseColor(dark.panel.border)
  measures.dark = { ...dark, backdrop, panelVsBackdrop: contrast(panelColor, backdrop), borderVsBackdrop: contrast(borderColor, backdrop), pageVsBackdrop: contrast(pageColor, backdrop) }
  check('深色遮罩使用 dialog-kit 统一色 rgba(3,6,11,.55)', dark.overlay.background.replace(/\s/g, '') === 'rgba(3,6,11,0.55)', dark.overlay.background)
  check('深色下弹窗与遮罩可区分（面板≥1.15、边框≥1.5）',
    contrast(panelColor, backdrop) >= 1.15 && contrast(borderColor, backdrop) >= 1.5,
    `panel=${contrast(panelColor, backdrop).toFixed(2)}, border=${contrast(borderColor, backdrop).toFixed(2)}`)
  await tab.screenshot({ path: resolve(outDir, 'repair-05-dark.png') })

  check('零控制台/页面错误', consoleErrors.length === 0, consoleErrors.join(' | ').slice(0, 300))
} catch (error) {
  results.push({ name: '执行异常', ok: false, detail: String(error?.stack || error) })
  await tab.screenshot({ path: resolve(outDir, 'repair-99-failure.png') }).catch(() => {})
} finally {
  await browser.close()
  server.close()
}

const passed = results.filter(item => item.ok).length
const report = {
  generatedAt: new Date().toISOString(),
  target: 'private/client/pod-repair.ts (dialog-kit 迁移后)',
  bundle: { path: bundlePath, bytes: Buffer.byteLength(bundle) },
  passed,
  total: results.length,
  checks: results,
  measures,
  consoleErrors,
}
await writeFile(resolve(outDir, 'report.json'), JSON.stringify(report, null, 2))
for (const item of results) console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}${item.ok ? '' : ` :: ${item.detail}`}`)
console.log(`\n${passed}/${results.length} 项通过`)
process.exit(passed === results.length ? 0 : 1)
