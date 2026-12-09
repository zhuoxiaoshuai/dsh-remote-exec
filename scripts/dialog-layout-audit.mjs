/**
 * 弹窗版式取样：在隔离宿主里逐个打开弹窗，截全图并记录关键元素的计算样式与几何关系。
 * 只读不写业务状态；SSH 连接使用本地 ssh2 夹具（随机凭据），不触网。
 *
 * 用法：node scripts/dialog-layout-audit.mjs --url <带 token 地址> --out artifacts/dialog-layout/before
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import ssh2 from 'ssh2'

const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const url = arg('--url')
if (!url) throw new Error('缺少 --url')
const out = resolve(arg('--out', 'artifacts/dialog-layout/before'))
await mkdir(out, { recursive: true })
const delay = ms => new Promise(r => setTimeout(r, ms))
const { chromium } = await import(pathToFileURL(resolve('node_modules/playwright/index.mjs')).href)

const report = { url: url.replace(/token=[^&]+/, 'token=[REDACTED]'), startedAt: new Date().toISOString(), dialogs: {}, consoleErrors: [], pageErrors: [] }
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`), fullPage: false })

// ---- 本地 SSH 夹具 ----
const fixturePassword = randomUUID()
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
const peers = new Set()
const sshServer = new ssh2.Server({ hostKeys: [key] }, peer => {
  peers.add(peer); peer.on('close', () => peers.delete(peer)); peer.on('error', () => {})
  peer.on('authentication', auth => auth.method === 'password' && auth.password === fixturePassword ? auth.accept() : auth.reject())
  peer.on('ready', () => peer.on('session', accept => {
    const channel = accept()
    channel.on('pty', accept => accept())
    channel.on('shell', accept => { const shell = accept(); shell.write('fixture ready\r\n'); shell.on('data', data => shell.write(data)) })
  }))
})
await new Promise(r => sshServer.listen(0, '127.0.0.1', r))
const sshPort = sshServer.address().port

/** 采集当前打开的弹窗骨架、字段几何与溢出信息。 */
const measureDialog = page => page.evaluate(() => {
  const dialog = document.querySelector('.re-dialog') || document.querySelector('[role="dialog"].remote-chrome')
  if (!dialog) return null
  const rect = el => { const b = el.getBoundingClientRect(); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1) } }
  const styleOf = el => { const s = getComputedStyle(el); return { fontSize: s.fontSize, lineHeight: s.lineHeight, padding: s.padding, gap: s.gap, color: s.color, background: s.backgroundColor } }
  const textOverflow = el => ({ text: (el.textContent || '').slice(0, 60), scrollW: el.scrollWidth, clientW: el.clientWidth, truncated: el.scrollWidth > el.clientWidth + 1 })
  const fields = [...dialog.querySelectorAll('.re-field')].map(field => {
    const label = field.querySelector('.re-field-label')
    const control = field.querySelector('.re-ctl,.re-fill,[role="combobox"],button.re-opt')
    const aux = field.querySelector('.re-aux')
    return {
      label: label ? { ...textOverflow(label), rect: rect(label), style: styleOf(label) } : null,
      control: control ? { rect: rect(control), style: styleOf(control) } : null,
      aux: aux ? { ...textOverflow(aux), rect: rect(aux), style: styleOf(aux) } : null,
      fieldRect: rect(field),
    }
  })
  const rows = [...dialog.querySelectorAll('.re-row')].map(row => ({
    rect: rect(row),
    columns: getComputedStyle(row).gridTemplateColumns,
    gap: getComputedStyle(row).gap,
    children: [...row.children].map(child => ({ rect: rect(child), top: +child.getBoundingClientRect().top.toFixed(1), bottom: +child.getBoundingClientRect().bottom.toFixed(1) })),
  }))
  const body = dialog.querySelector('.re-dialog-body')
  const foot = dialog.querySelector('.re-dialog-foot')
  const head = dialog.querySelector('.re-dialog-head')
  const buttons = [...dialog.querySelectorAll('.re-dialog-foot button,.re-dialog-foot-actions button')].map(b => ({ label: b.textContent.trim().slice(0, 20), rect: rect(b), style: styleOf(b) }))
  const labels = [...dialog.querySelectorAll('.re-field-label')]
  const controls = [...dialog.querySelectorAll('.re-ctl,.re-fill')]
  const ctlRight = controls.map(c => +c.getBoundingClientRect().right.toFixed(1))
  return {
    rect: rect(dialog),
    overflow: { scrollW: dialog.scrollWidth, clientW: dialog.clientWidth, scrollH: dialog.scrollHeight, clientH: dialog.clientHeight },
    head: head ? { rect: rect(head), title: textOverflow(head.querySelector('.re-dialog-title') || head), meta: head.querySelector('.re-dialog-meta') ? { text: head.querySelector('.re-dialog-meta').textContent, style: styleOf(head.querySelector('.re-dialog-meta')) } : null } : null,
    body: body ? { rect: rect(body), style: styleOf(body), scrollW: body.scrollWidth, clientW: body.clientWidth, scrollH: body.scrollHeight, clientH: body.clientHeight } : null,
    foot: foot ? { rect: rect(foot), style: styleOf(foot), buttons } : null,
    rows,
    fields,
    labelWrapped: labels.filter(l => l.getBoundingClientRect().height > 15).map(l => textOverflow(l)),
    controlRightSpread: { values: [...new Set(ctlRight)], min: Math.min(...ctlRight), max: Math.max(...ctlRight) },
    noteCount: dialog.querySelectorAll('.re-dialog-note').length,
    groupCount: dialog.querySelectorAll('.re-group').length,
    feedbackCount: dialog.querySelectorAll('[role="alert"],[role="status"]').length,
    feedback: [...dialog.querySelectorAll('[role="alert"]')].map(el => ({ rect: rect(el), style: styleOf(el), text: el.textContent.slice(0, 80) })),
  }
})

const measureMenu = page => page.evaluate(() => {
  const menu = document.querySelector('.re-menu[aria-label="新建终端"]')
  if (!menu) return null
  const rect = el => { const b = el.getBoundingClientRect(); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) } }
  const styleOf = el => { const s = getComputedStyle(el); return { fontSize: s.fontSize, height: s.height, padding: s.padding, gap: s.gap } }
  return {
    rect: rect(menu),
    head: menu.querySelector('.re-menu-head') ? { text: menu.querySelector('.re-menu-head').textContent, rect: rect(menu.querySelector('.re-menu-head')), style: styleOf(menu.querySelector('.re-menu-head')) } : null,
    items: [...menu.querySelectorAll('.re-menu-item')].map(item => ({
      label: item.querySelector('.re-menu-label')?.textContent,
      hint: item.querySelector('.re-menu-hint')?.textContent,
      rect: rect(item),
      style: styleOf(item),
      labelRect: item.querySelector('.re-menu-label') ? rect(item.querySelector('.re-menu-label')) : null,
      hintRect: item.querySelector('.re-menu-hint') ? rect(item.querySelector('.re-menu-hint')) : null,
      hintRight: item.querySelector('.re-menu-hint') ? +item.querySelector('.re-menu-hint').getBoundingClientRect().right.toFixed(1) : null,
    })),
  }
})

let browser
const pageErrors = []
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror', e => pageErrors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') report.consoleErrors.push(m.text().slice(0, 300)) })
  const waitFor = async (fn, message, timeout = 20000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) { if (await fn()) return; await delay(120) }
    throw new Error(`等待超时：${message}`)
  }
  const scope = 'section[aria-label="连接分组"]'
  const panel = () => page.locator(`${scope}:visible`).last()
  const ensureList = async () => { if (!(await panel().count())) await page.getByRole('button', { name: '切换终端列表' }).click(); await panel().waitFor() }

  await page.goto(url)
  await waitFor(async () => (await page.getByRole('button', { name: '继续', exact: true }).count()) > 0 || (await page.getByRole('button', { name: '打开远程终端', exact: true }).count()) > 0, '首页')
  const notice = page.getByRole('button', { name: '继续', exact: true })
  if (await notice.count()) { await notice.first().click(); await delay(800) }
  const loginClose = page.getByRole('button', { name: '关闭', exact: true })
  if (await loginClose.count()) { await loginClose.last().click(); await delay(400) }
  await page.getByRole('button', { name: '打开远程终端', exact: true }).click()
  await page.getByRole('tab', { name: '远程终端' }).waitFor()
  await ensureList()

  const openMenu = async () => { await page.getByRole('button', { name: '新增终端' }).click(); await page.locator('.re-menu[aria-label="新建终端"]').waitFor() }

  // ---- 1. 新建终端菜单 ----
  await openMenu()
  await shot(page, '01-new-menu')
  report.dialogs.newMenu = { menu: await measureMenu(page) }
  await page.keyboard.press('Escape')

  // ---- 2. SSH 连接弹窗（默认 / 错误两条规则 / 长文本）----
  await openMenu()
  await page.getByRole('dialog', { name: '新建终端' }).getByRole('button', { name: 'SSH 连接', exact: true }).click()
  const sshDialog = page.getByRole('dialog', { name: 'SSH 连接' })
  await sshDialog.waitFor()
  await delay(300)
  await shot(page, '02-ssh-default')
  report.dialogs.sshDefault = await measureDialog(page)

  // 零位移：清空用户名，错误替换标签，控件位置不应变化。
  const userControl = sshDialog.getByRole('textbox', { name: '用户名', exact: true })
  const beforeUser = await userControl.evaluate(el => { const b = el.closest('.re-ctl').getBoundingClientRect(); return { y: b.y, h: b.height } })
  await userControl.fill('')
  await delay(400)
  const afterUser = await userControl.evaluate(el => { const b = el.closest('.re-ctl').getBoundingClientRect(); return { y: b.y, h: b.height } })
  report.dialogs.sshUserErrorShift = { before: beforeUser, after: afterUser }
  await shot(page, '03-ssh-user-error')

  // 两条错误规则：宽字段替换标签；窄字段常驻辅助行。
  await sshDialog.getByRole('combobox', { name: '通过跳板机' }).selectOption('use')
  await delay(300)
  await sshDialog.getByRole('textbox', { name: '跳板地址', exact: true }).fill('')
  await sshDialog.getByRole('textbox', { name: '跳板端口', exact: true }).fill('99999')
  await delay(500)
  await shot(page, '04-ssh-two-error-rules')
  report.dialogs.sshErrors = await measureDialog(page)

  // 长文本：显示名称 60 字、主机 120 字、用户名 60 字。
  await sshDialog.getByRole('textbox', { name: '显示名称', exact: true }).fill('名称'.repeat(30))
  await sshDialog.getByRole('textbox', { name: '主机地址', exact: true }).fill(`host-${'a'.repeat(110)}.example.com`)
  await sshDialog.getByRole('textbox', { name: '用户名', exact: true }).fill('u'.repeat(60))
  await delay(400)
  await shot(page, '05-ssh-long-text')
  report.dialogs.sshLongText = await measureDialog(page)
  await sshDialog.getByRole('button', { name: '取消', exact: true }).click()
  await sshDialog.waitFor({ state: 'detached' })

  // ---- 3. Docker 容器弹窗 ----
  await openMenu()
  await page.getByRole('dialog', { name: '新建终端' }).getByRole('button', { name: 'Docker 容器', exact: true }).click()
  const dockerDialog = page.getByRole('dialog', { name: 'Docker 容器' })
  await dockerDialog.waitFor()
  await delay(300)
  await shot(page, '06-docker-remote')
  report.dialogs.dockerRemote = await measureDialog(page)
  await dockerDialog.getByRole('radio', { name: '本机', exact: true }).check()
  await delay(300)
  await shot(page, '07-docker-local')
  report.dialogs.dockerLocal = await measureDialog(page)
  await dockerDialog.getByRole('button', { name: '获取容器', exact: true }).click()
  await delay(1200)
  await shot(page, '08-docker-local-error')
  report.dialogs.dockerLocalError = await measureDialog(page)
  await dockerDialog.getByRole('button', { name: '取消', exact: true }).click()
  await dockerDialog.waitFor({ state: 'detached' })

  // ---- 4. 真实 SSH 连接 + 关闭终端弹窗 ----
  await openMenu()
  await page.getByRole('dialog', { name: '新建终端' }).getByRole('button', { name: 'SSH 连接', exact: true }).click()
  const createDialog = page.getByRole('dialog', { name: 'SSH 连接' })
  await createDialog.waitFor()
  await createDialog.getByRole('textbox', { name: '显示名称', exact: true }).fill('版式取样')
  await createDialog.getByRole('textbox', { name: '主机地址', exact: true }).fill('127.0.0.1')
  await createDialog.getByRole('textbox', { name: '端口', exact: true }).fill(String(sshPort))
  await createDialog.getByRole('textbox', { name: '用户名', exact: true }).fill('probe')
  await createDialog.getByRole('textbox', { name: '密码', exact: true }).fill(fixturePassword)
  await createDialog.getByRole('button', { name: '连接并打开', exact: true }).click()
  await createDialog.waitFor({ state: 'detached' })
  await waitFor(async () => (await page.locator('[data-terminal-kind]').count()) > 0, '连接行出现')
  await ensureList()
  const connectionRow = panel().locator('[data-tree-row^="connection:"]').first()
  await connectionRow.hover()
  await connectionRow.locator('[data-row-action="close"]').click()
  const closeDialog = page.getByRole('dialog', { name: '关闭终端' })
  await closeDialog.waitFor()
  await delay(300)
  await shot(page, '09-close-terminal')
  report.dialogs.closeTerminal = await closeDialog.evaluate(node => {
    const rect = el => { const b = el.getBoundingClientRect(); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), right: +b.right.toFixed(1) } }
    const strong = node.querySelector('strong')
    const paragraph = node.querySelector('p')
    const buttons = [...node.querySelectorAll('button')].map(b => ({ text: b.textContent, rect: rect(b), fontSize: getComputedStyle(b).fontSize, radius: getComputedStyle(b).borderRadius }))
    return {
      rect: rect(node),
      radius: getComputedStyle(node).borderRadius,
      padding: getComputedStyle(node).padding,
      title: strong ? { text: strong.textContent, rect: rect(strong), fontSize: getComputedStyle(strong).fontSize, margin: getComputedStyle(strong).margin } : null,
      paragraph: paragraph ? { text: paragraph.textContent.slice(0, 90), rect: rect(paragraph), fontSize: getComputedStyle(paragraph).fontSize, margin: getComputedStyle(paragraph).margin, lineHeight: getComputedStyle(paragraph).lineHeight } : null,
      buttons,
      gaps: buttons.length > 1 ? +(buttons[1].rect.x - (buttons[0].rect.x + buttons[0].rect.w)).toFixed(1) : null,
    }
  })
  await closeDialog.getByRole('button', { name: '取消', exact: true }).click()
  await closeDialog.waitFor({ state: 'detached' })

  // ---- 5. FinOS 云平台弹窗 ----
  await openMenu()
  const finosItem = page.locator('.re-menu-item', { hasText: 'FinOS' }).first()
  if (await finosItem.count()) {
    await finosItem.click()
    const finosDialog = page.getByRole('dialog', { name: '新建云平台终端' })
    await finosDialog.waitFor()
    await delay(800)
    await shot(page, '10-finos')
    report.dialogs.finos = await measureDialog(page)
    const cancel = finosDialog.getByRole('button', { name: '取消', exact: true })
    if (await cancel.count()) await cancel.click()
    else await page.keyboard.press('Escape')
  } else {
    report.dialogs.finos = { skipped: '菜单未提供 FinOS 项（overlay 不可用）' }
  }
} catch (error) {
  report.fatal = String(error?.stack || error)
  if (browser) {
    const page = browser.contexts()[0]?.pages()[0]
    if (page) await page.screenshot({ path: join(out, '99-failure.png') }).catch(() => {})
  }
} finally {
  report.pageErrors = pageErrors
  if (browser) await browser.close()
  for (const peer of peers) { if (typeof peer.destroy === 'function') peer.destroy(); else peer.end() }
  sshServer.close()
}

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
console.log(report.fatal ? `FATAL: ${report.fatal}` : 'DONE')
console.log(`dialogs: ${Object.keys(report.dialogs).join(', ')}`)
process.exit(report.fatal ? 1 : 0)
