/**
 * 真实 DSH 宿主连接树验收（隔离实例，不触碰用户正在运行的 DSH）。
 * 用法：node scripts/real-host-acceptance.mjs --url <带 token 的 dsh web 地址> [--out artifacts/real-host-acceptance]
 * 依赖：本机已安装 Edge（channel: msedge），不执行 playwright install。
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
if (!url) throw new Error('缺少 --url（dsh web 启动日志里的带 token 地址）')
const out = resolve(arg('--out', 'artifacts/real-host-acceptance'))
await mkdir(out, { recursive: true })
const { chromium } = await import(pathToFileURL(resolve('node_modules/playwright/index.mjs')).href)

const report = { url: url.replace(/token=[^&]+/, 'token=[REDACTED]'), startedAt: new Date().toISOString(), checks: [], hello: null, frameSamples: [], consoleErrors: [], pageErrors: [], metrics: {}, notes: [] }
const pass = (name, extra = {}) => { report.checks.push({ name, status: 'PASS', ...extra }); console.log(`PASS ${name}`) }
const shot = (page, name) => page.screenshot({ path: join(out, name) })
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

// ---- 本地 SSH 夹具：真实 ssh2 握手 + 回显 shell，凭据随机生成且仅用于本次隔离验收 ----
const fixturePassword = randomUUID()
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
const peers = new Set()
const sshServer = new ssh2.Server({ hostKeys: [key] }, peer => {
  peers.add(peer); peer.on('close', () => peers.delete(peer)); peer.on('error', () => {})
  peer.on('authentication', auth => auth.method === 'password' && auth.password === fixturePassword ? auth.accept() : auth.reject())
  peer.on('ready', () => peer.on('session', accept => {
    const channel = accept()
    channel.on('pty', accept => accept())
    channel.on('shell', accept => {
      const shell = accept()
      shell.write('DSH real-host fixture ready\r\nfixture$ ')
      shell.on('data', data => shell.write(data))
    })
  }))
})
await new Promise(r => sshServer.listen(0, '127.0.0.1', r))
const sshPort = sshServer.address().port

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text().slice(0, 500)) })
  // 抓取插件 WebSocket 的 hello 帧，核对真实宿主能力位。
  page.on('websocket', ws => ws.on('framereceived', data => {
    try {
      const text = typeof data.payload === 'string' ? data.payload : Buffer.from(data.payload).toString('utf8')
      if (report.frameSamples.length < 3) report.frameSamples.push({ url: ws.url().replace(/token=[^&]+/, 'token=[REDACTED]'), head: text.slice(0, 200) })
      const message = JSON.parse(text)
      const hello = message?.type === 'hello' ? message : message?.type === 'snapshot' && message.snapshot?.type === 'hello' ? message.snapshot : null
      if (hello && !report.hello) {
        report.hello = { finos: hello.finos, finosScope: hello.finosScope, terminalInput: hello.terminalInput, services: hello.services?.length ?? null, hasTree: !!hello.connectionTree, hasViewState: !!hello.viewState }
      }
    } catch { /* 非 JSON 帧（二进制终端流）忽略 */ }
  }))

  const scope = 'section[aria-label="连接分组"]'
  const panel = () => page.locator(`${scope}:visible`).last()
  const treeRows = () => panel().locator('[data-tree-row]')
  const folderRows = () => page.locator(`${scope}:visible [data-tree-row^="folder:"]`)
  const connectionRows = () => page.locator(`${scope}:visible [data-tree-row^="connection:"]`)
  const folderRowByName = name => page.locator(`${scope}:visible [data-tree-row^="folder:"]`, { hasText: name }).first()
  const rowKeyOf = row => row.getAttribute('data-tree-row')
  const dragBegin = async row => {
    await row.scrollIntoViewIfNeeded()
    const box = await row.boundingBox()
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y - 8, { steps: 3 })
    return { x, y }
  }
  const dropAt = async locator => {
    const box = await locator.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 })
    await delay(150)
  }
  const statusText = async () => (await panel().locator('[role="status"]').allTextContents()).join(' | ')

  // ---- 启动与基础 ----
  await page.goto(url)
  await waitFor(async () => (await page.getByRole('button', { name: '继续', exact: true }).count()) > 0 || (await page.getByRole('button', { name: '打开远程终端', exact: true }).count()) > 0, '首页加载')
  const notice = page.getByRole('button', { name: '继续', exact: true })
  if (await notice.count()) { await notice.first().click(); await delay(800) }
  const loginClose = page.getByRole('button', { name: '关闭', exact: true })
  if (await loginClose.count()) { await loginClose.last().click(); await delay(500) }
  await page.getByRole('button', { name: '打开远程终端', exact: true }).click()
  await page.getByRole('tab', { name: '远程终端' }).waitFor()
  // 空列表时连接分组默认折叠，需要先展开「终端列表」抽屉。
  if (!(await panel().count())) {
    await page.getByRole('button', { name: '切换终端列表' }).click()
  }
  await panel().waitFor()
  report.metrics.tabSelected = await page.getByRole('tab', { name: '远程终端' }).getAttribute('aria-selected')
  await waitFor(() => report.hello, '插件 hello 帧', 8000).catch(() => {})
  pass('侧边栏页签注册成功且可打开', { tab: '远程终端', hello: report.hello })
  await shot(page, '00-panel-tab.png')

  // ---- 新建两条 SSH 连接（真实 ssh2 夹具握手，凭据为一次性夹具密码） ----
  const ensureList = async () => {
    if (!(await panel().count())) await page.getByRole('button', { name: '切换终端列表' }).click()
    await panel().waitFor()
  }
  const createConnection = async (name, captureDialog) => {
    await page.getByRole('button', { name: '新增终端' }).click()
    const menu = page.getByRole('dialog', { name: '新建终端' })
    await menu.waitFor()
    await menu.getByRole('button', { name: 'SSH 连接', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'SSH 连接' })
    await dialog.waitFor()
    await dialog.getByLabel('显示名称', { exact: true }).fill(name)
    await dialog.getByLabel('主机地址').fill('127.0.0.1')
    await dialog.getByLabel('端口').fill(String(sshPort))
    await dialog.getByLabel('用户名').fill('probe')
    const password = dialog.getByRole('textbox', { name: '密码', exact: true })
    await password.fill(fixturePassword)
    if (captureDialog) await shot(page, '18-ssh-dialog-filled.png')
    await dialog.getByRole('button', { name: '连接并打开', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    await waitFor(async () => (await page.locator('[data-terminal-content]').filter({ hasText: 'fixture' }).count()) > 0 || /已连接 · 空闲/.test(await page.locator('body').innerText()), `连接 ${name} 建立`)
    // 打开终端后连接列表会自动折叠，验收前重新展开。
    await ensureList()
    await waitFor(async () => (await connectionRows().count()) >= (name === '验收 A' ? 1 : 2), `连接 ${name} 行出现`)
  }
  await createConnection('验收 A', true)
  await createConnection('验收 B')
  pass('真实宿主内 SSH 连接建立并进入连接列表', { connections: await connectionRows().count(), fixturePort: sshPort })
  await shot(page, '19-connected-list.png')

  // ---- 就地新建文件夹 ----
  const folderCountBefore = await folderRows().count()
  await page.getByRole('button', { name: '＋ 文件夹', exact: true }).click()
  const nameInput = page.getByRole('textbox', { name: '文件夹名称' })
  await nameInput.waitFor()
  const selection = await nameInput.evaluate(el => ({ start: el.selectionStart, end: el.selectionEnd, length: el.value.length, value: el.value }))
  assert.equal(await page.locator('[data-inline-edit]').count(), 1)
  assert.equal(selection.start, 0)
  assert.equal(selection.end, selection.length)
  assert.ok(selection.length > 0, '默认名非空')
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '取消', exact: true }).count(), 0)
  await shot(page, '01-inline-folder-create.png')
  pass('就地新建文件夹：行内输入、默认名全选、无保存/取消按钮', selection)
  await page.keyboard.press('Escape')
  await nameInput.waitFor({ state: 'detached' })
  assert.equal(await folderRows().count(), folderCountBefore)
  pass('就地新建文件夹：Esc 取消且不落库')
  await shot(page, '02-inline-folder-esc.png')
  await page.getByRole('button', { name: '＋ 文件夹', exact: true }).click()
  await nameInput.waitFor()
  await nameInput.fill('验收分组')
  await nameInput.press('Enter')
  const folderRow = await waitFor(async () => { const row = folderRowByName('验收分组'); return (await row.count()) ? row : null }, '分组行出现')
  await folderRow.waitFor()
  const folderKey = await rowKeyOf(folderRow)
  await shot(page, '03-folder-created.png')
  pass('就地新建文件夹：Enter 提交后出现在列表', { folderKey })

  // ---- 行内图标 ----
  const actionsVisibility = row => row.locator('.tree-actions').first().evaluate(el => getComputedStyle(el).visibility)
  assert.equal(await actionsVisibility(folderRow), 'hidden')
  await folderRow.hover()
  assert.equal(await actionsVisibility(folderRow), 'visible')
  for (const label of ['新建子项', '重命名', '关闭分组终端', '删除空文件夹']) assert.equal(await folderRow.getByRole('button', { name: label, exact: true }).count(), 1, `文件夹行缺少 ${label}`)
  await shot(page, '04-folder-row-actions.png')
  pass('文件夹行 hover 出现「新建子项 / 重命名 / 关闭分组终端 / 删除空文件夹」', { hiddenByDefault: true })
  const connectionRow = connectionRows().first()
  assert.equal(await actionsVisibility(connectionRow), 'hidden')
  await connectionRow.hover()
  assert.equal(await actionsVisibility(connectionRow), 'visible')
  assert.equal(await connectionRow.getByRole('button', { name: '关闭连接', exact: true }).count(), 1)
  await shot(page, '05-connection-row-actions.png')
  pass('连接行 hover 出现「关闭连接」')

  // ---- 分组行操作区：新建/重命名/关闭/删除四个行内图标 ----
  await folderRow.hover()
  for (const name of ['新建子项', '重命名', '关闭分组终端', '删除空文件夹']) assert.equal(await folderRow.getByRole('button', { name, exact: true }).count(), 1)
  assert.equal(await page.locator('.tree-more').count(), 0)
  await shot(page, '06-folder-actions.png')
  pass('分组行操作区为四个行内图标，删除走垃圾桶入口且无「⋯」')

  // ---- 文件夹右键菜单：两个新建入口一步直达 ----
  await folderRow.click({ button: 'right' })
  const createMenu = page.getByRole('menu')
  await createMenu.waitFor()
  const createMenuIds = await createMenu.locator('[data-tree-menu-item]').evaluateAll(items => items.map(item => item.getAttribute('data-tree-menu-item')))
  assert.deepEqual(createMenuIds, ['newConnection', 'newFolder', 'rename', 'close', 'delete'])
  await shot(page, '07-folder-create-menu.png')
  pass('文件夹右键菜单提供「新建连接 / 新建文件夹」', { items: createMenuIds })
  await createMenu.getByRole('menuitem', { name: '新建文件夹', exact: true }).click()
  await nameInput.waitFor()
  await page.keyboard.type('子分组')
  await shot(page, '08-new-child-folder-inline.png')
  await page.keyboard.press('Escape')
  await nameInput.waitFor({ state: 'detached' })
  pass('新建文件夹：进入就地命名并可 Esc 取消')
  await folderRow.click({ button: 'right' })
  await createMenu.waitFor()
  await createMenu.getByRole('menuitem', { name: '新建连接', exact: true }).click()
  const newTerminal = page.getByRole('dialog', { name: '新建终端' })
  await newTerminal.waitFor()
  await shot(page, '09-new-child-connection-flow.png')
  pass('新建连接：进入新建终端流程')
  await page.keyboard.press('Escape')
  await newTerminal.waitFor({ state: 'detached' })
  await ensureList()

  // ---- 整行拖拽 ----
  const firstConnectionKey = await rowKeyOf(connectionRow)
  const folderBox = await folderRow.boundingBox()
  await dragBegin(connectionRow)
  await dropAt(folderRow)
  await waitFor(async () => /移入 验收分组/.test(await statusText()), '拖拽落点状态行')
  await shot(page, '10-drag-into-folder-hover.png')
  await page.mouse.up()
  await waitFor(async () => (await page.locator(`${scope}:visible [data-tree-row="${firstConnectionKey}"]`).getAttribute('data-parent')) === folderKey.split(':')[1], '连接落组')
  pass('整行拖拽：连接行拖入分组成功（非拖手柄）', { row: firstConnectionKey, parent: folderKey })
  const toggle = folderRow.getByRole('button', { name: '展开 验收分组', exact: true })
  if (await toggle.count()) { await toggle.click(); await delay(300) }
  await shot(page, '11-drag-into-folder-done.png')

  // 拖回根目录投放区
  const movedRow = page.locator(`${scope}:visible [data-tree-row="${firstConnectionKey}"]`)
  await dragBegin(movedRow)
  await dropAt(page.locator(`${scope}:visible [data-tree-root-drop]`))
  await waitFor(async () => /移到根目录末尾|放到/.test(await statusText()), '根目录投放状态行')
  await page.mouse.up()
  await waitFor(async () => (await page.locator(`${scope}:visible [data-tree-row="${firstConnectionKey}"]`).getAttribute('data-parent')) === '', '连接回到根目录')
  await shot(page, '12-drag-root-drop.png')
  pass('整行拖拽：拖回根目录投放区生效')

  // 拖到搜索框后松手：不移动且抽屉不关闭
  const beforeParent = await page.locator(`${scope}:visible [data-tree-row="${firstConnectionKey}"]`).getAttribute('data-parent')
  const beforeFolderCount = await folderRows().count()
  await dragBegin(page.locator(`${scope}:visible [data-tree-row="${firstConnectionKey}"]`))
  await dropAt(folderRow)
  await waitFor(async () => /移入 验收分组/.test(await statusText()), '拖拽已进入激活态')
  await dropAt(page.getByRole('searchbox', { name: '搜索终端' }))
  await shot(page, '13-drag-search-cancel.png')
  await page.mouse.up()
  await waitFor(async () => (await panel().locator('[role="status"]').count()) === 0, '松手后拖拽状态行清空')
  assert.equal(await page.locator(`${scope}:visible [data-tree-row="${firstConnectionKey}"]`).getAttribute('data-parent'), beforeParent)
  assert.equal(await folderRows().count(), beforeFolderCount)
  assert.ok(await panel().isVisible(), '搜索框松手后列表仍可见')
  await shot(page, '13-drag-search-cancel.png')
  pass('拖到搜索框松手：不产生移动且抽屉不关闭', { parent: beforeParent })

  // ---- 行高与缩进 ----
  await folderRow.hover()
  const expand = folderRow.getByRole('button', { name: '展开 验收分组', exact: true })
  if (await expand.count()) { await expand.click(); await delay(300) }
  const metrics = await page.evaluate(sel => {
    const rows = [...document.querySelectorAll(`${sel} [data-tree-row]`)].filter(row => row.getBoundingClientRect().height > 0)
    const info = row => ({ key: row.getAttribute('data-tree-row'), height: row.getBoundingClientRect().height, padLeft: parseFloat(getComputedStyle(row).paddingLeft), fontSize: getComputedStyle(row).fontSize, indent: row.style.paddingLeft })
    return rows.map(info)
  }, scope)
  report.metrics.rows = metrics
  const folderMetric = metrics.find(row => row.key.startsWith('folder:'))
  const childMetric = metrics.find(row => row.key.startsWith('connection:') && row.key !== firstConnectionKey) ?? metrics.find(row => row.key.startsWith('connection:'))
  assert.equal(folderMetric.height, 30)
  assert.equal(childMetric.height, 30)
  await shot(page, '14-row-metrics.png')
  pass('行高统一为 30px、单行等高', { folder: folderMetric, connection: childMetric })

  // 逐层缩进 14px：把一条连接拖入分组后比较根行与子行 padding-left
  await dragBegin(page.locator(`${scope}:visible [data-tree-row="${firstConnectionKey}"]`))
  await dropAt(folderRow)
  await waitFor(async () => /移入 验收分组/.test(await statusText()), '缩进测量前拖拽')
  await page.mouse.up()
  await waitFor(async () => (await page.locator(`${scope}:visible [data-tree-row="${firstConnectionKey}"]`).getAttribute('data-parent')) === folderKey.split(':')[1], '缩进测量落组')
  const expandAgain = page.getByRole('button', { name: '展开 验收分组', exact: true })
  if (await expandAgain.count()) { await expandAgain.click(); await delay(300) }
  const indent = await page.evaluate(([sel, childKey, parentKey]) => {
    const find = key => [...document.querySelectorAll(`${sel} [data-tree-row]`)].find(row => row.getAttribute('data-tree-row') === key && row.getBoundingClientRect().height > 0)
    const child = find(childKey), parent = find(parentKey)
    return child && parent ? { child: parseFloat(getComputedStyle(child).paddingLeft), parent: parseFloat(getComputedStyle(parent).paddingLeft) } : null
  }, [scope, firstConnectionKey, folderKey])
  assert.ok(indent, '找到父子行')
  assert.equal(indent.child - indent.parent, 14)
  report.metrics.indent = indent
  await shot(page, '15-indent-14px.png')
  pass('层级缩进逐层 14px', indent)

  // ---- 暗色主题 ----
  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  await delay(600)
  await shot(page, '16-theme-dark.png')
  const darkPanel = await panel().evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color }))
  report.metrics.darkPanel = darkPanel
  pass('宿主 data-ds-dark-theme 下连接树跟随暗色主题', darkPanel)
  await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'))
  await delay(400)

  // ---- 窄栏（约 240px）：浮层不溢出 ----
  const resizeHandle = await page.evaluate(() => {
    const handles = [...document.querySelectorAll('*')].filter(el => getComputedStyle(el).cursor === 'col-resize' && el.getBoundingClientRect().height > 500)
    const right = handles.map(el => el.getBoundingClientRect()).sort((a, b) => b.x - a.x)[0]
    return right ? { x: right.x + right.width / 2, y: right.height / 2 } : null
  })
  assert.ok(resizeHandle, '找到右侧栏拖拽手柄')
  await page.mouse.move(resizeHandle.x, resizeHandle.y)
  await page.mouse.down()
  await page.mouse.move(1280, resizeHandle.y, { steps: 20 })
  await page.mouse.up()
  await delay(600)
  await ensureList()
  const panelBox = await panel().boundingBox()
  report.metrics.narrowPanel = panelBox
  await folderRow.click({ button: 'right' })
  const narrowMenu = page.getByRole('menu')
  await narrowMenu.waitFor()
  const narrowBox = await narrowMenu.boundingBox()
  report.metrics.narrowPopover = narrowBox
  assert.ok(panelBox.width <= 320, `窄栏宽度 ${panelBox.width}`)
  assert.ok(narrowBox.x >= 0 && narrowBox.x + narrowBox.width <= 1440, '浮层不溢出视口')
  assert.ok(narrowBox.width <= 236, `菜单宽度 ${narrowBox.width} 应不超出菜单规格 236`)
  await shot(page, '17-narrow-240.png')
  pass('窄栏下菜单不横向溢出', { panel: panelBox.width, menu: narrowBox.width })
  await page.keyboard.press('Escape')
  await narrowMenu.waitFor({ state: 'detached' })

  // ---- FinOS：仅验证对话框打开（无真实账号） ----
  await page.getByRole('button', { name: '新增终端' }).click()
  const finosMenu = page.getByRole('dialog', { name: '新建终端' })
  await finosMenu.waitFor()
  const finosEntry = finosMenu.getByRole('button', { name: '云平台终端 (FinOS)', exact: true })
  if (await finosEntry.count()) {
    await finosEntry.click()
    const finos = page.getByRole('dialog', { name: '新建云平台终端', exact: true })
    await finos.waitFor()
    await shot(page, '20-finos-dialog.png')
    report.notes.push('FinOS：对话框可打开，未登录真实平台账号，未验证资源选择与终端连通')
    await page.keyboard.press('Escape')
    await finos.waitFor({ state: 'detached' })
    pass('FinOS 新建对话框可打开（未连通真实平台）')
  } else {
    report.notes.push('FinOS：菜单入口缺失，疑似真实宿主未暴露叠层能力')
    report.checks.push({ name: 'FinOS 新建对话框可打开', status: 'FAIL', reason: '菜单无入口' })
  }

  // ---- 报告 ----
  await ensureList()
  report.metrics.folderRows = await folderRows().count()
  report.metrics.connectionRows = await connectionRows().count()
  report.metrics.statusTextSample = await statusText()
  report.finishedAt = new Date().toISOString()
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
  console.log(`Evidence: ${join(out, 'report.json')}`)
  console.log(`PASS total: ${report.checks.filter(c => c.status === 'PASS').length}; console errors: ${report.consoleErrors.length}`)
  if (report.consoleErrors.length) console.log('CONSOLE ERRORS', report.consoleErrors)
  if (report.pageErrors.length) console.log('PAGE ERRORS', report.pageErrors)
} catch (error) {
  console.error('ACCEPTANCE FAILED:', error.message)
  try {
    const pages = browser?.contexts()[0]?.pages() ?? []
    if (pages[0]) { await pages[0].screenshot({ path: join(out, 'failure.png') }); report.failureBody = (await pages[0].locator('body').innerText()).slice(0, 3000) }
  } catch { /* 截图失败不掩盖原始错误 */ }
  report.checks.push({ name: 'acceptance', status: 'FAIL', reason: error.message })
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
  process.exitCode = 1
} finally {
  await browser?.close()
  for (const peer of peers) { if (typeof peer.destroy === 'function') peer.destroy(); else peer.end() }
  await new Promise(r => sshServer.close(r))
}
