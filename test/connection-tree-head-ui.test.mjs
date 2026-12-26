import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { EDGE_PATH, startHarness } from './helpers/drag-harness.mjs'

/** 树头 v4 真实浏览器验收依赖本机 Edge；缺席时跳过并给出原因。 */
const SKIP = EDGE_PATH ? false : '本机未安装 Microsoft Edge，跳过树头交互验收'

let browser
let harness
let page

test.before(async () => {
  if (SKIP) return
  harness = await startHarness()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
}, { timeout: 120000 })

test.after(async () => {
  await browser?.close()
  await harness?.close()
})

test.beforeEach(async () => {
  if (SKIP) return
  page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  page.on('pageerror', error => console.error('[tree-head]', error.message))
  await page.goto(harness.url + '?mode=docked&rows=4&mixed=1')
  await page.waitForSelector('[data-tree-row="connection:c1"]')
})

test.afterEach(async () => {
  await page?.close()
  page = undefined
})

const rowKeys = () => page.locator('[data-tree-row]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-tree-row')))

test('search expands on demand, autofocuses, filters and clears on Escape', { skip: SKIP, timeout: 60000 }, async () => {
  assert.equal(await page.locator('[data-tree-search="true"]').count(), 0, '默认不渲染搜索框')
  const toggle = page.locator('[data-tree-search-toggle="true"]')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await toggle.click()
  const input = page.locator('[data-tree-search="true"] input')
  await input.waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '搜索终端')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  await input.fill('kafka-2')
  assert.deepEqual(await rowKeys(), ['folder:folder-a', 'connection:c2'])
  assert.deepEqual(await page.locator('[data-tree-row="connection:c2"] mark').evaluateAll(nodes => nodes.map(node => node.textContent)), ['kafka-2'])
  assert.equal(await page.locator('[data-tree-row="folder:folder-a"] mark').count(), 0, '仅作祖先路径展示的文件夹不误高亮')
  await input.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-tree-search="true"]'))
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-tree-search-toggle') === 'true')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await rowKeys(), ['folder:folder-a', 'connection:c1', 'connection:c2', 'connection:c3', 'connection:c4'])
  // 再次展开时 query 已清空；清空按钮同样收起并清空 query。
  await toggle.click()
  await input.waitFor()
  assert.equal(await input.inputValue(), '')
  await input.fill('kafka')
  await page.locator('[data-tree-search="true"] [aria-label="清空搜索"]').click()
  await page.waitForFunction(() => !document.querySelector('[data-tree-search="true"]'))
  await toggle.click()
  await input.waitFor()
  assert.equal(await input.inputValue(), '')
  await toggle.click()
  await page.waitForFunction(() => !document.querySelector('[data-tree-search="true"]'))
})

test('operator filter popover shows counts, filters rows and closes on outside click or Escape', { skip: SKIP, timeout: 60000 }, async () => {
  const trigger = page.locator('[data-tree-filter-toggle="true"]')
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
  await trigger.click()
  const menu = page.locator('[data-tree-filter-menu="true"]')
  await menu.waitFor()
  assert.equal(await menu.getAttribute('role'), 'menu')
  assert.equal(await menu.getAttribute('aria-label'), '按操作方筛选')
  assert.deepEqual(await page.locator('[data-operator-filter]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-operator-filter'))), ['all', 'ai', 'human'])
  assert.match(await menu.innerText(), /全部连接\s*4/)
  assert.match(await menu.innerText(), /AI 执行\s*2/)
  assert.match(await menu.innerText(), /人工接管\s*2/)
  assert.equal(await page.locator('[data-operator-filter="all"]').getAttribute('aria-checked'), 'true')
  // 菜单完整落在侧栏面板内。
  const menuBox = await menu.boundingBox()
  const panelBox = await page.locator('[data-drawer-panel]').boundingBox()
  assert.ok(menuBox && panelBox)
  assert.ok(menuBox.x >= panelBox.x && menuBox.x + menuBox.width <= panelBox.x + panelBox.width + 1)
  // 键盘：首项聚焦，方向键移到下一项，Enter 选中并归还焦点。
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-operator-filter') === 'all')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => !document.querySelector('[data-tree-filter-menu="true"]'))
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-tree-filter-toggle') === 'true')
  assert.deepEqual(await rowKeys(), ['folder:folder-a', 'connection:c1', 'connection:c3'])
  assert.match(await trigger.getAttribute('class'), /\bon\b/, '非全部筛选时漏斗显示激活圆点')
  // 再次打开后选回全部，然后验证点击外部与 Esc 都能关闭。
  await trigger.click()
  await menu.waitFor()
  assert.equal(await page.locator('[data-operator-filter="ai"]').getAttribute('aria-checked'), 'true')
  await page.locator('[data-operator-filter="all"]').click()
  await page.waitForFunction(() => !document.querySelector('[data-tree-filter-menu="true"]'))
  assert.equal((await rowKeys()).length, 5)
  assert.doesNotMatch(await trigger.getAttribute('class'), /\bon\b/)
  await trigger.click()
  await menu.waitFor()
  await page.mouse.click(800, 500)
  await page.waitForFunction(() => !document.querySelector('[data-tree-filter-menu="true"]'))
  await trigger.click()
  await menu.waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-tree-filter-menu="true"]'))
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-tree-filter-toggle') === 'true')
})

test('new menu consolidates creation and fold actions with disabled reasons', { skip: SKIP, timeout: 60000 }, async () => {
  const trigger = page.locator('[data-tree-new-toggle="true"]')
  await trigger.click()
  const menu = page.locator('[data-tree-new-menu="true"]')
  await menu.waitFor()
  assert.equal(await menu.getAttribute('role'), 'menu')
  assert.deepEqual(await page.locator('[data-head-menu-item]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-head-menu-item'))), ['newConnection', 'newFolder', 'expandAll', 'collapseAll'])
  assert.match(await menu.innerText(), /新建连接[\s\S]*新建文件夹[\s\S]*全部展开[\s\S]*全部收起/)
  // 初始 folder-a 已展开：全部展开禁用并给出原因，全部收起可用。
  assert.equal(await page.locator('[data-head-menu-item="expandAll"]').isDisabled(), true)
  assert.equal(await page.locator('[data-head-menu-item="expandAll"]').getAttribute('title'), '文件夹已全部展开')
  assert.equal(await page.locator('[data-head-menu-item="collapseAll"]').isDisabled(), false)
  await page.locator('[data-head-menu-item="collapseAll"]').click()
  await page.waitForFunction(() => !document.querySelector('[data-tree-new-menu="true"]'))
  assert.deepEqual(await rowKeys(), ['folder:folder-a', 'connection:c3', 'connection:c4'])
  await trigger.click()
  await menu.waitFor()
  assert.equal(await page.locator('[data-head-menu-item="expandAll"]').isDisabled(), false)
  assert.equal(await page.locator('[data-head-menu-item="collapseAll"]').isDisabled(), true)
  await page.locator('[data-head-menu-item="expandAll"]').click()
  await page.waitForFunction(() => !document.querySelector('[data-tree-new-menu="true"]'))
  assert.deepEqual(await rowKeys(), ['folder:folder-a', 'connection:c1', 'connection:c2', 'connection:c3', 'connection:c4'])
  // 新建连接回调与新建文件夹内联编辑行。
  await trigger.click()
  await page.locator('[data-head-menu-item="newConnection"]').click()
  await page.waitForFunction(() => !document.querySelector('[data-tree-new-menu="true"]'))
  assert.ok((await page.evaluate(() => globalThis.__calls)).some(call => call[0] === 'create'))
  await trigger.click()
  await page.locator('[data-head-menu-item="newFolder"]').click()
  const folderInput = page.locator('input[aria-label="文件夹名称"]')
  await folderInput.waitFor()
  assert.equal(await folderInput.inputValue(), '新建文件夹')
  await folderInput.press('Escape')
  await page.waitForFunction(() => !document.querySelector('input[aria-label="文件夹名称"]'))
  // Esc 关闭菜单并把焦点还回触发按钮。
  await trigger.click()
  await menu.waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-head-menu-item') === 'newConnection')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-tree-new-menu="true"]'))
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-tree-new-toggle') === 'true')
})

test('offline or read-only tree keeps entries visible with disabled reasons', { skip: SKIP, timeout: 60000 }, async () => {
  await page.goto(harness.url + '?mode=docked&rows=2&mixed=1&folder=0&connected=0&writable=0')
  await page.waitForSelector('[data-tree-row="connection:c1"]')
  await page.locator('[data-tree-new-toggle="true"]').click()
  const menu = page.locator('[data-tree-new-menu="true"]')
  await menu.waitFor()
  const create = page.locator('[data-head-menu-item="newConnection"]')
  const folder = page.locator('[data-head-menu-item="newFolder"]')
  assert.equal(await create.isDisabled(), true)
  assert.equal(await create.getAttribute('title'), '连接服务不可用')
  assert.equal(await folder.isDisabled(), true)
  assert.equal(await folder.getAttribute('title'), '只读连接树')
  assert.equal(await page.locator('[data-head-menu-item="expandAll"]').getAttribute('title'), '没有可展开的文件夹')
  assert.equal(await page.locator('[data-head-menu-item="collapseAll"]').getAttribute('title'), '没有可收起的文件夹')
})