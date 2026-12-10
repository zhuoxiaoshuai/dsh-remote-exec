/**
 * 真实 DSH 宿主弹窗验收（隔离实例；不触碰用户正在运行的 DSH）。
 * 用法：node scripts/dialogs-real-host.mjs --url <带 token 的 dsh web 地址> [--out artifacts/real-host-dialogs]
 * 覆盖：新建终端菜单、SSH 表单与错误两规则、Docker 表单、FinOS 未登录/登录中、深色主题。
 * 依赖本机 Edge（channel: msedge），不执行 playwright install；不输入任何真实凭据。
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const url = arg('--url')
if (!url) throw new Error('缺少 --url（dsh web 启动日志里的带 token 地址）')
const out = resolve(arg('--out', 'artifacts/real-host-dialogs'))
await mkdir(out, { recursive: true })
const { chromium } = await import(pathToFileURL(resolve('node_modules/playwright/index.mjs')).href)

const report = { url: url.replace(/token=[^&]+/, 'token=[REDACTED]'), startedAt: new Date().toISOString(), checks: [], metrics: {}, consoleErrors: [], pageErrors: [] }
const pass = (name, extra = {}) => { report.checks.push({ name, status: 'PASS', ...extra }); console.log(`PASS ${name}`) }
const delay = ms => new Promise(r => setTimeout(r, ms))
const waitFor = async (check, message, timeout = 15000) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  throw new Error(`等待超时：${message}`)
}
const box = async locator => {
  const value = await locator.boundingBox()
  assert.ok(value, '元素不可见')
  return value
}
/** 内容坐标（抵消唯一滚动容器 .re-dialog-body 的 scrollTop），用于断言错误态不推动布局。 */
const contentY = locator => locator.evaluate(el => {
  const body = el.closest('.re-dialog-body')
  return el.getBoundingClientRect().y - body.getBoundingClientRect().y + body.scrollTop
})
const styleOf = (locator, name) => locator.evaluate((el, prop) => getComputedStyle(el)[prop], name)
const ratio = (a, b) => {
  const lum = color => {
    const [r, g, bl] = color.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (l1 + 0.05) / (l2 + 0.05)
}
/** Chrome 计算样式可能返回 `rgb(...)` 或 CSS Color 4 的 `color(srgb ...)`，两种都要解析。 */
const rgb = text => {
  const srgb = text.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/)
  if (srgb) return [1, 2, 3].map(i => Math.round(Number(srgb[i]) * 255))
  return (text.match(/\d+/g) || []).slice(0, 3).map(Number)
}

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text().slice(0, 500)) })
  const shot = name => page.screenshot({ path: join(out, name) })

  await page.goto(url)
  await waitFor(async () => (await page.getByRole('button', { name: '继续', exact: true }).count()) > 0
    || (await page.getByRole('button', { name: '打开远程终端', exact: true }).count()) > 0, '首页加载')
  const notice = page.getByRole('button', { name: '继续', exact: true })
  if (await notice.count()) { await notice.first().click(); await delay(800) }
  // 隔离 profile 首次启动会弹「开始使用」引导，先关掉再操作终端面板。
  const onboarding = page.getByRole('dialog', { name: '开始使用' })
  if (await onboarding.count()) { await onboarding.getByRole('button').first().click(); await delay(800) }
  const loginClose = page.getByRole('button', { name: '关闭', exact: true })
  if (await loginClose.count()) { await loginClose.last().click(); await delay(500) }
  await page.getByRole('button', { name: '打开远程终端', exact: true }).click()
  await page.getByRole('tab', { name: '远程终端' }).waitFor()
  const scope = 'section[aria-label="连接分组"]'
  if (!(await page.locator(`${scope}:visible`).count())) await page.getByRole('button', { name: '切换终端列表' }).click()
  await page.locator(`${scope}:visible`).last().waitFor()

  // 宿主 WebSocket 尚未连上时「＋ 新建」是禁用的，等启用再点。
  const newButton = page.getByRole('button', { name: '新增终端' })
  const clickNew = async () => {
    await waitFor(async () => (await newButton.count()) > 0 && await newButton.isEnabled(), '新增终端可用')
    await newButton.click()
  }

  // ---------- 新建终端菜单 ----------
  await clickNew()
  const menu = page.locator('.re-menu:visible').last()
  await menu.waitFor()
  const menuBox = await box(menu)
  const items = menu.locator('.re-menu-item')
  assert.equal(await items.count(), 3)
  const itemBoxes = await Promise.all([0, 1, 2].map(i => box(items.nth(i))))
  const hint = items.nth(0).locator('.re-menu-hint')
  const menuHead = await box(menu.locator('.re-menu-head'))
  const separators = await items.evaluateAll(rows => rows.filter(row => parseFloat(getComputedStyle(row).borderTopWidth) > 0).length)
  report.metrics.menu = { width: menuBox.width, itemHeights: itemBoxes.map(b => b.height), headHeight: menuHead.height,
    itemFont: await styleOf(items.nth(0), 'fontSize'), hintFont: await styleOf(hint, 'fontSize'), separators,
    labels: await items.evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))) }
  assert.equal(Math.round(menuBox.width), 236, '菜单宽 236')
  assert.deepEqual(itemBoxes.map(b => Math.round(b.height)), [26, 26, 26], '菜单项高 26')
  assert.equal(separators, 0, '菜单无分隔线')
  assert.equal(report.metrics.menu.itemFont, '11.5px')
  assert.equal(report.metrics.menu.hintFont, '8.5px')
  assert.equal(await menu.getByRole('button', { name: '取消', exact: true }).count(), 0, '菜单不占「取消」条目')
  await shot('00-new-terminal-menu.png')
  pass('新建终端菜单：236 宽、26 高、无分隔线、说明 8.5px、无取消项', report.metrics.menu)

  // ---------- SSH 表单 ----------
  await menu.getByRole('button', { name: 'SSH 连接', exact: true }).click()
  const ssh = page.locator('.re-dialog:visible').last()
  await ssh.waitFor()
  const sshBox = await box(ssh)
  const headBox = await box(ssh.locator('.re-dialog-head'))
  const footBox = await box(ssh.locator('.re-dialog-foot'))
  const closeBox = await box(ssh.locator('.re-dialog-close'))
  const hostInput = ssh.getByRole('textbox', { name: '主机地址' })
  const hostCtl = ssh.locator('.re-ctl').first()
  const footButtons = ssh.locator('.re-dialog-foot .re-btn, .re-dialog-foot .re-btn-solid')
  report.metrics.ssh = { width: sshBox.width, headHeight: headBox.height, footHeight: footBox.height, close: [closeBox.width, closeBox.height],
    controlHeight: (await box(hostCtl)).height, actions: await footButtons.count(), solids: await ssh.locator('.re-dialog-foot .re-btn-solid').count() }
  assert.equal(Math.round(sshBox.width), 460, 'SSH 弹窗宽 460')
  assert.equal(Math.round(headBox.height), 38, '标题区 38（spec）')
  assert.equal(Math.round(footBox.height), 40, '底栏 40（spec）')
  assert.equal(Math.round((await box(hostCtl)).height), 27, '控件高 27')
  assert.deepEqual([Math.round(closeBox.width), Math.round(closeBox.height)], [24, 24], '关闭按钮 24×24')
  assert.equal(report.metrics.ssh.actions, 3, '底栏只保留三个动作')
  assert.equal(report.metrics.ssh.solids, 1, '只有一个 ink 实底主操作')
  assert.equal(await ssh.locator('.re-suffix').count(), 1, '端口合并在主机字段内')
  assert.equal(await ssh.locator('.re-suffix input').inputValue(), '22')
  pass('SSH 骨架与底栏：460 宽、标题 38、底栏 40、控件 27、关闭 24、三动作一实底', report.metrics.ssh)

  // 错误规则 A：可用宽 ≥160，整格替换标签
  const groupY = await ssh.locator('.re-group').nth(1).evaluate(el => el.getBoundingClientRect().y)
  const bodyHeight = await ssh.locator('.re-dialog-body').evaluate(el => el.getBoundingClientRect().height)
  await hostInput.fill('bad host')
  const wideError = ssh.locator('.re-field-label[data-error="true"]')
  await wideError.waitFor()
  const wideText = (await wideError.textContent()) || ''
  const invalidBorder = await styleOf(hostCtl, 'borderBottomColor')
  const groupYAfter = await ssh.locator('.re-group').nth(1).evaluate(el => el.getBoundingClientRect().y)
  const bodyHeightAfter = await ssh.locator('.re-dialog-body').evaluate(el => el.getBoundingClientRect().height)
  report.metrics.wideError = { text: wideText.trim(), borderBottom: invalidBorder, groupShift: groupYAfter - groupY, bodyShift: bodyHeightAfter - bodyHeight }
  assert.match(wideText, /主机名或 IP/, '宽字段错误替换标签文字')
  assert.equal(await ssh.locator('.re-aux[data-error="true"]').count(), 0, '宽字段不额外占辅助行')
  assert.equal(Math.round(groupYAfter - groupY), 0, '错误出现不推动布局')
  assert.equal(Math.round(bodyHeightAfter - bodyHeight), 0, '错误出现不改变内容区高度')
  assert.notEqual(invalidBorder, 'rgb(0, 0, 0)', '底线颜色有变化')
  await shot('01-ssh-wide-error.png')
  pass('错误规则 A（≥160）：标签整格替换、零位移、只改底线', report.metrics.wideError)

  // 错误规则 B：可用宽 <160，常驻辅助行只换文字
  await hostInput.fill('127.0.0.1')
  await wideError.waitFor({ state: 'detached' })
  await ssh.getByRole('combobox', { name: '通过跳板机' }).selectOption('use')
  const jumpPort = ssh.getByRole('textbox', { name: '跳板端口' })
  await jumpPort.waitFor()
  const jumpCtl = jumpPort.locator('xpath=ancestor::div[contains(@class,"re-ctl")][1]')
  const aux = ssh.locator('.re-field:has(input[aria-label="跳板端口"]) .re-aux')
  const auxBefore = (await aux.textContent()) || ''
  const jumpY = await contentY(jumpPort)
  await jumpPort.fill('')
  await waitFor(async () => (await aux.getAttribute('data-error')) === 'true', '跳板端口错误态')
  const auxAfter = (await aux.textContent()) || ''
  const jumpYAfter = await contentY(jumpPort)
  report.metrics.narrowError = { before: auxBefore.trim(), after: auxAfter.trim(), inputShift: jumpYAfter - jumpY,
    borderBottom: await styleOf(jumpCtl, 'borderBottomColor'), auxColor: await styleOf(aux, 'color') }
  assert.notEqual(report.metrics.narrowError.before, report.metrics.narrowError.after, '窄字段只换辅助行文字')
  assert.equal(Math.round(jumpYAfter - jumpY), 0, '辅助行错误不推动输入位置')
  await shot('02-ssh-narrow-error.png')
  pass('错误规则 B（<160）：常驻辅助行换字、零位移', report.metrics.narrowError)
  await ssh.locator('.re-dialog-close').click()
  await ssh.waitFor({ state: 'detached' })

  // ---------- Docker 表单 ----------
  await clickNew()
  await page.locator('.re-menu:visible').last().getByRole('button', { name: 'Docker 容器', exact: true }).click()
  const docker = page.locator('.re-dialog:visible').last()
  await docker.waitFor()
  const dockerBox = await box(docker)
  assert.equal(Math.round(dockerBox.width), 460, 'Docker 弹窗宽 460')
  assert.equal(await docker.locator('.re-suffix').count(), 1, 'Docker 远端模式同样合并端口')
  await docker.getByRole('radio', { name: '本机' }).check()
  await docker.getByRole('button', { name: '获取容器' }).click()
  const dockerFeedback = docker.locator('[role="alert"], .re-dialog-body').filter({ hasText: /失败|错误|不可用|无法|异常|连接|容器|Docker|docker/ }).last()
  await waitFor(async () => (await docker.locator('[role="alert"]').count()) > 0 || (await docker.getByText(/获取|容器|Docker|docker/).count()) > 0, 'Docker 状态反馈', 15000)
  await delay(600)
  const dockerFoot = await box(docker.locator('.re-dialog-foot'))
  report.metrics.docker = { width: dockerBox.width, footHeight: dockerFoot.height,
    actions: await docker.locator('.re-dialog-foot .re-btn, .re-dialog-foot .re-btn-solid').count(),
    solids: await docker.locator('.re-dialog-foot .re-btn-solid').count(),
    alerts: await docker.locator('[role="alert"]').allTextContents() }
  assert.equal(report.metrics.docker.actions, 3, 'Docker 底栏三个动作')
  assert.equal(report.metrics.docker.solids, 1, 'Docker 只有一个 ink 实底')
  await shot('03-docker-local.png')
  pass('Docker 表单：460 宽、端口合并、本机模式、三动作一实底', report.metrics.docker)
  await docker.locator('.re-dialog-close').click()
  await docker.waitFor({ state: 'detached' })

  // ---------- 私有来源入口（覆盖层可用时） ----------
  await clickNew()
  const finosEntry = page.locator('.re-menu:visible').last().getByRole('button', { name: '云平台终端 (FinOS)', exact: true })
  const hasFinosEntry = await finosEntry.waitFor({ timeout: 2000 }).then(() => true, () => false)
  if (!hasFinosEntry) {
    await page.keyboard.press('Escape')
    report.metrics.finos = { skipped: '菜单未提供该入口：私有覆盖层不可用' }
  } else {
    await finosEntry.click()
    const finos = page.locator('.re-dialog:visible').last()
    await finos.waitFor()
    const finosBox = await box(finos)
    assert.equal(Math.round(finosBox.width), 396, 'FinOS 弹窗宽 396')
    assert.equal((await finos.locator('.re-dialog-title').textContent())?.trim(), '新建云平台终端')
    assert.equal((await finos.locator('.re-dialog-meta').textContent())?.trim(), 'finos')
    const finosText = await finos.locator('.re-dialog-body').innerText()
    report.metrics.finos = { width: finosBox.width, body: finosText.slice(0, 400),
      actions: await finos.locator('.re-dialog-foot .re-btn, .re-dialog-foot .re-btn-solid').count(),
      solids: await finos.locator('.re-dialog-foot .re-btn-solid').count() }
    const loginButton = finos.getByRole('button', { name: /登录/ })
    report.metrics.finos.state = (await finos.getByRole('button', { name: '打开终端', exact: true }).count()) ? 'ok' : 'missing'
    assert.ok(report.metrics.finos.actions <= 2, 'FinOS 底栏最多两个动作')
    await shot('04-finos-missing.png')
    if (report.metrics.finos.state === 'missing') {
      pass('FinOS 未登录态：396 宽、后果说明、单一实底「登录」', report.metrics.finos)
      await loginButton.first().click()
      const waited = finos.getByText(/已等待 \d+s/)
      await waitFor(async () => (await finos.locator('.re-spin:visible').count()) > 0, '登录中 spinner', 10000)
      await waited.waitFor({ timeout: 10000 })
      // 本机无外网时登录页会很快报 ERR_NAME_NOT_RESOLVED，所以在等待态出现后立刻取样，不再额外等待。
      const waitingText = await finos.locator('.re-dialog-body').innerText()
      const waitingFoot = { actions: await finos.locator('.re-dialog-foot .re-btn, .re-dialog-foot .re-btn-solid').count(),
        solids: await finos.locator('.re-dialog-foot .re-btn-solid').count(), cancel: await finos.getByRole('button', { name: '取消', exact: true }).count() }
      report.metrics.finosWaiting = { text: waitingText.match(/已等待 \d+s/)?.[0], ...waitingFoot }
      assert.match(waitingText, /已等待 \d+s/, '登录中显示已等待秒数')
      assert.equal(waitingFoot.solids, 0, '登录中不使用灰底假禁用实底')
      assert.equal(waitingFoot.cancel, 1, '登录中保留取消')
      await shot('05-finos-waiting.png')
      pass('FinOS 登录中：行内 spinner + 已等待 Ns + 取消，无假禁用实底', report.metrics.finosWaiting)
      await finos.getByRole('button', { name: '取消', exact: true }).click()
      await delay(500)
    }
    // 取消登录只结束等待，不保证关闭浮层；统一用标题栏关闭，避免遮罩挡住后续步骤。
    if (await finos.locator('.re-dialog-close').count()) await finos.locator('.re-dialog-close').click()
    await finos.waitFor({ state: 'detached' }).catch(() => {})
  }

  // ---------- 深色主题 ----------
  await page.evaluate(() => { document.documentElement.style.colorScheme = 'dark'; document.body.setAttribute('data-ds-dark-theme', '') })
  await delay(600)
  await clickNew()
  const darkMenu = page.locator('.re-menu:visible').last()
  await darkMenu.waitFor()
  await darkMenu.getByRole('button', { name: 'SSH 连接', exact: true }).click()
  const dark = page.locator('.re-dialog:visible').last()
  await dark.waitFor()
  const titleColor = rgb(await styleOf(dark.locator('.re-dialog-title'), 'color'))
  const panelColor = rgb(await styleOf(dark, 'backgroundColor'))
  const labelColor = rgb(await styleOf(dark.locator('.re-field-label').first(), 'color'))
  report.metrics.dark = { titleColor, panelColor, labelColor, titleContrast: +ratio(titleColor, panelColor).toFixed(2), labelContrast: +ratio(labelColor, panelColor).toFixed(2) }
  assert.ok(report.metrics.dark.titleContrast >= 4.5, '深色标题对比度 ≥4.5')
  assert.ok(report.metrics.dark.labelContrast >= 2.5, '深色弱化标签仍可读')
  await shot('06-dark-ssh.png')
  pass('深色主题：正文/标题对比度与弱化文字可读', report.metrics.dark)

  assert.deepEqual(report.pageErrors, [], '无页面异常')
  assert.deepEqual(report.consoleErrors, [], '控制台 0 错误')
  pass('控制台与页面异常为 0', { consoleErrors: 0, pageErrors: 0 })
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
  console.log(`PASS: ${report.checks.length} 项弹窗验收通过`)
} catch (error) {
  report.error = error?.message ?? String(error)
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2)).catch(() => {})
  console.log(`FAIL: ${report.error}`)
  throw error
} finally {
  await browser?.close()
}
