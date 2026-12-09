/**
 * 窄宽度版式探测：把弹窗容器压到 360px 宽，检查两列行是否挤压、标签是否截断、是否横向溢出。
 * 用法：node scripts/dialog-layout-narrow.mjs --url <带 token 地址>
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const url = arg('--url')
const out = resolve(arg('--out', 'artifacts/dialog-layout/before'))
await mkdir(out, { recursive: true })
const delay = ms => new Promise(r => setTimeout(r, ms))
const { chromium } = await import(pathToFileURL(resolve('node_modules/playwright/index.mjs')).href)

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
page.setDefaultTimeout(20000)
const waitFor = async (fn, m, t = 20000) => { const s = Date.now(); while (Date.now() - s < t) { if (await fn()) return; await delay(120) } throw new Error(`等待超时：${m}`) }
const scope = 'section[aria-label="连接分组"]'
const panel = () => page.locator(`${scope}:visible`).last()
const report = {}
try {
  await page.goto(url)
  await waitFor(async () => (await page.getByRole('button', { name: '继续', exact: true }).count()) > 0 || (await page.getByRole('button', { name: '打开远程终端', exact: true }).count()) > 0, '首页')
  const notice = page.getByRole('button', { name: '继续', exact: true })
  if (await notice.count()) { await notice.first().click(); await delay(700) }
  const loginClose = page.getByRole('button', { name: '关闭', exact: true })
  if (await loginClose.count()) { await loginClose.last().click(); await delay(300) }
  await page.getByRole('button', { name: '打开远程终端', exact: true }).click()
  await page.getByRole('tab', { name: '远程终端' }).waitFor()
  if (!(await panel().count())) await page.getByRole('button', { name: '切换终端列表' }).click()
  await panel().waitFor()
  await page.getByRole('button', { name: '新增终端' }).click()
  await page.locator('.re-menu[aria-label="新建终端"]').waitFor()
  await page.getByRole('dialog', { name: '新建终端' }).getByRole('button', { name: 'SSH 连接', exact: true }).click()
  const ssh = page.getByRole('dialog', { name: 'SSH 连接' })
  await ssh.waitFor()
  await page.evaluate(() => { const o = document.querySelector('.re-dialog-overlay'); o.style.right = 'auto'; o.style.width = '360px'; o.style.justifyItems = 'center' })
  await delay(300)
  await ssh.screenshot({ path: resolve(out, 'ssh-narrow-360.png') })
  report.sshNarrow = await page.evaluate(() => {
    const dlg = document.querySelector('.re-dialog')
    const body = dlg.querySelector('.re-dialog-body')
    return {
      dialog: { w: dlg.getBoundingClientRect().width, sw: dlg.scrollWidth },
      body: { sw: body.scrollWidth, cw: body.clientWidth },
      rows: [...dlg.querySelectorAll('.re-row')].map(row => ({ cols: getComputedStyle(row).gridTemplateColumns, width: row.getBoundingClientRect().width })),
      labels: [...dlg.querySelectorAll('.re-field-label')].map(el => ({ text: el.textContent, w: el.getBoundingClientRect().width, sw: el.scrollWidth, cw: el.clientWidth, truncated: el.scrollWidth > el.clientWidth + 1 })),
      foot: dlg.querySelector('.re-dialog-foot').getBoundingClientRect().width,
    }
  })
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser.close()
}
await writeFile(resolve(out, 'narrow.json'), JSON.stringify(report, null, 2))
