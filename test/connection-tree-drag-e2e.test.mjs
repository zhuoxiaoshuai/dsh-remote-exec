import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { EDGE_PATH, startHarness } from './helpers/drag-harness.mjs'
import { CONNECTION_ROW_HEIGHT, DRAG_CARD_HEIGHT, DRAG_CARD_WIDTH, GAP_INDICATOR_HEIGHT, ROW_GAP } from '../src/client/connection-tree-model.ts'
import { CONFIRM_DIALOG_WIDTH, DIALOG_VIEWPORT_MARGIN, FLOATING_DIALOG_RADIUS, FLOATING_DIALOG_SCRIM, FLOATING_DIALOG_SHADOW } from '../src/client/dialog-kit.ts'

/** 真实手势用例依赖本机 Edge（channel: msedge）；缺席时整体跳过并给出原因。 */
const SKIP = EDGE_PATH ? false : '本机未安装 Microsoft Edge，跳过真实手势验收'
/** 树内共 7 行：分组 A + 2 个子连接 + 4 个根级连接。 */
const TOTAL_ROWS = 7
const CARD = '[data-drag-card]'
const GAP = '[data-tree-gap]'
const DRAGGING = '[data-tree-dragging="true"]'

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
  page = await browser.newPage({ viewport: { width: 900, height: 800 } })
  page.on('pageerror', error => console.error('[harness]', error.message))
  page.on('console', message => { if (message.type() === 'error') console.error('[harness]', message.text()) })
  await page.goto(harness.url)
  await page.waitForSelector('[data-tree-row="connection:c6"]')
})

test.afterEach(async () => {
  await page?.close()
  page = undefined
})

/** 行几何必须在按下前测量：拖拽一旦开始，被拖行隐藏、其它行会位移。 */
const rowBox = async key => {
  const box = await page.locator(`[data-tree-row="${key}"]`).boundingBox()
  assert.ok(box, `行 ${key} 必须可测量`)
  return box
}

/** 在行内按下左键，返回落点坐标。 */
const press = async key => {
  const box = await rowBox(key)
  const x = box.x + Math.min(100, box.width / 2)
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  return { x, y }
}

const rowNames = async () => (await page.evaluate(() => globalThis.__calls)).map(call => call[0])

/** 真实拖拽手势：按下后立即位移 6px，达标即拿起（不存在原地长按门槛）。 */
const startDrag = async key => {
  const { x, y } = await press(key)
  await page.mouse.move(x, y + 6)
  await page.waitForSelector('[data-drag-card="dragging"]', { timeout: 3000 })
  return { x, y }
}

/**
 * 拿起后源行卸载、其余行上移；目标必须在布局稳定后量，才与用户看到的、
 * 以及命中快照使用的布局一致。先移出行区清掉落点，等过渡跑完再量。
 */
const aimAfterLift = async key => {
  const scroller = await page.locator('[data-tree-scroller]').boundingBox()
  await page.mouse.move(scroller.x + scroller.width / 2, scroller.y - 12, { steps: 4 })
  await page.waitForTimeout(260)
  const box = await page.locator(`[data-tree-row="${key}"]`).boundingBox()
  assert.ok(box, `行 ${key} 必须可测量`)
  return box
}

/** 三条结束路径共同的初始态：无空隙、无卡片、所有行可见、拖拽样式已撤。 */
const assertInitialState = async () => {
  assert.equal(await page.locator(GAP).count(), 0, '不得残留插入空隙')
  assert.equal(await page.locator(CARD).count(), 0, '不得残留拖拽卡片')
  assert.equal(await page.locator('[data-tree-row]').count(), TOTAL_ROWS, '被拖行必须恢复可见')
  assert.equal(await page.locator(DRAGGING).count(), 0, '拖拽样式必须撤掉')
}

test('should lift when the pointer moves right after the press', { skip: SKIP, timeout: 60000 }, async () => {
  // 0.2.78 真机回归：这里曾要求原地按住 320ms，日常「按下即拖」被判定为放弃，
  // 整个手势作废且松手被当成点击。位移达标必须立刻拿起。
  const { x, y } = await press('connection:c3')
  await page.waitForTimeout(60)
  await page.mouse.move(x, y + 40, { steps: 4 })

  const card = await page.waitForSelector('[data-drag-card="dragging"]', { timeout: 2000 }).catch(() => null)
  assert.ok(card, '按下后立即拖动必须拿起：不得要求原地长按')
  assert.equal(await page.locator(DRAGGING).count(), 1, '拿起后进入拖拽布局')
  assert.equal(await page.locator('[data-tree-row="connection:c3"]').count(), 0, '源行在拖拽期间隐藏')

  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await assertInitialState()
})

test('should keep click semantics when the press ends without moving', { skip: SKIP, timeout: 60000 }, async () => {
  await press('connection:c3')
  await page.waitForTimeout(120)
  await page.mouse.up()
  await page.waitForTimeout(120)

  assert.equal(await page.locator(CARD).count(), 0, '没有位移的按下不得拿起')
  const calls = await page.evaluate(() => globalThis.__calls)
  assert.ok(calls.some(call => call[0] === 'select' && call[1] === 'c3'), '本次按下仍按单击处理')
})

test('should lift on the first move that reaches the 4px threshold', { skip: SKIP, timeout: 60000 }, async () => {
  const { x, y } = await press('connection:c3')
  await page.mouse.move(x + 2, y)
  assert.equal(await page.locator(CARD).count(), 0, '2px 仍在点击容差内')

  await page.mouse.move(x + 6, y)
  await page.waitForSelector('[data-drag-card="dragging"]', { timeout: 3000 })
  assert.equal(await page.locator(DRAGGING).count(), 1, '达到阈值后进入拖拽布局')
  assert.equal(await page.locator('[data-tree-row="connection:c3"]').count(), 0, '源行在拖拽期间隐藏')
  await page.mouse.up()
  assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '', '拖拽不应选中行文本')
  await page.waitForTimeout(400)
  await assertInitialState()
})

// 手势层备份用例：右键（button === 2）只应打开行菜单，绝不进入拖拽态。
// 与右键菜单实现侧的用例互为备份，防止任一侧单独回归。
test('should not lift on a right-button press', { skip: SKIP, timeout: 60000 }, async () => {
  const box = await rowBox('connection:c3')
  const x = box.x + Math.min(100, box.width / 2), y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(x + 40, y + 40, { steps: 6 })

  assert.equal(await page.locator(CARD).count(), 0, '右键按下不得拿起拖拽卡片')
  assert.equal(await page.locator(DRAGGING).count(), 0, '右键按下不得进入拖拽布局')
  assert.equal(await page.locator('[data-tree-row]').count(), TOTAL_ROWS, '右键拖动期间所有行保持可见')
  await page.mouse.up({ button: 'right' })
  await page.waitForTimeout(120)
  await assertInitialState()
})

test('should show one flat insertion line when dragging a connection', { skip: SKIP, timeout: 60000 }, async () => {
  const target = await rowBox('connection:c5')
  await startDrag('connection:c3')
  await page.mouse.move(target.x + 60, target.y + target.height / 2)
  await page.waitForSelector(GAP)

  // 需求变更：旧断言 38px（按行高撑槽）→ 新值 10px（固定扁插入线）。
  assert.equal(await page.locator(GAP).evaluate(element => element.style.height), `${GAP_INDICATOR_HEIGHT}px`, '落位槽固定 10px')
  const gap = await page.locator(GAP).boundingBox()
  assert.ok(gap.height <= 12, `插入槽必须压扁，实际 ${gap.height}px`)

  const card = await page.locator(CARD).boundingBox()
  assert.equal(Math.round(card.width), DRAG_CARD_WIDTH, '卡片宽度 200 → 176')
  assert.equal(Math.round(card.height), DRAG_CARD_HEIGHT, '卡片高度 46 → 34')
  assert.equal(await page.locator('[data-drag-card-name]').evaluate(element => getComputedStyle(element).fontSize), '12px', '名称仍保持 12px 可读')

  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await assertInitialState()
})

test('should show the same flat insertion line when dragging a folder row', { skip: SKIP, timeout: 60000 }, async () => {
  await startDrag('folder:folder-a')
  const target = await aimAfterLift('connection:c6')
  await page.mouse.move(target.x + 60, target.y + target.height / 2)
  await page.waitForSelector(GAP)

  // 需求变更：旧断言 30px（文件夹行高）→ 新值 10px；层级改由缩进表达。
  assert.equal(await page.locator(GAP).evaluate(element => element.style.height), `${GAP_INDICATOR_HEIGHT}px`, '文件夹行同样使用扁插入线')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await assertInitialState()
})

test('should express the multi-select count on the card instead of the gap height', { skip: SKIP, timeout: 60000 }, async () => {
  for (const [id, name] of [['c3', 'kafka-3'], ['c4', 'kafka-4'], ['c5', 'kafka-5'], ['c6', 'kafka-6']]) {
    await page.locator(`[data-tree-row="connection:${id}"]`).hover()
    await page.locator(`input[aria-label="选择 ${name}"]`).click()
  }
  const target = await rowBox('folder:folder-a')
  await startDrag('connection:c3')
  await page.mouse.move(target.x + 60, target.y + target.height / 2)
  await page.waitForSelector(GAP)

  assert.equal(await page.locator(CARD).getAttribute('data-drag-card'), 'dragging')
  // 需求变更：旧断言 114px（4 行封顶 3 行）→ 新值 10px，条数改由角标表达。
  assert.equal(await page.locator(GAP).evaluate(element => element.style.height), `${GAP_INDICATOR_HEIGHT}px`, '多选不再加高插入槽')
  assert.equal(await page.locator('[data-drag-card-count]').textContent(), '4', '卡片角标必须显示拖拽条数')
  assert.ok(Number(await page.locator('[data-drag-card-count]').evaluate(element => getComputedStyle(element).fontSize.replace('px', ''))) >= 9, '角标字号不得小于 9px')
  assert.ok((await page.locator(GAP).boundingBox()).height <= 12, '多选插入槽同样保持扁的')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
})

test('should keep the rows below the insertion line visible', { skip: SKIP, timeout: 60000 }, async () => {
  const below = ['connection:c4', 'connection:c5', 'connection:c6']
  const before = {}
  for (const key of below) before[key] = await rowBox(key)

  await startDrag('connection:c3')
  const target = await aimAfterLift('connection:c4')
  // 落在 c4 的上半区，确保插入点在 c4 之前，三行都在槽下方。
  await page.mouse.move(target.x + 60, target.y + 8)
  await page.waitForSelector(GAP)
  // 等让位过渡跑完再量位移，否则读到的是动画中间帧。
  await page.waitForTimeout(260)

  const gap = await page.locator(GAP).boundingBox()
  const scroller = await page.locator('[data-tree-scroller]').boundingBox()
  assert.ok(gap.height <= 12, `槽高必须压到 12px 以内，实际 ${gap.height}px`)
  for (const key of below) {
    const after = await rowBox(key)
    const shift = after.y - before[key].y
    // 上移只允许是「源行隐藏」这一行的距离；下移只允许一条扁槽，绝不能被槽顶走。
    assert.ok(shift >= -(CONNECTION_ROW_HEIGHT + ROW_GAP) - 1, `${key} 不得被插入槽推离视口，实际位移 ${shift}px`)
    assert.ok(shift <= GAP_INDICATOR_HEIGHT + 2, `${key} 只应让位一条扁槽，实际位移 ${shift}px`)
    assert.ok(after.y >= gap.y + gap.height - 1, `${key} 不得被插入槽压住`)
    assert.ok(after.y + after.height <= scroller.y + scroller.height + 1, `${key} 必须仍完整可见`)
  }
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await assertInitialState()
})

test('should land on release and restore gap, rows and card', { skip: SKIP, timeout: 60000 }, async () => {
  await startDrag('connection:c3')
  const target = await aimAfterLift('connection:c5')
  await page.mouse.move(target.x + 60, target.y + target.height / 2)
  await page.waitForSelector(GAP)
  await page.mouse.up()
  await page.waitForTimeout(400)

  await assertInitialState()
  const calls = await page.evaluate(() => globalThis.__calls)
  const move = calls.find(call => call[0] === 'request' && call[1] === 'workspace-tree-move')
  assert.ok(move, '松手命中目标后必须提交移动')
  assert.deepEqual(move[2].nodes, [{ kind: 'connection', serviceId: 'c3' }])
})

test('should fly back and restore the initial state when Escape interrupts', { skip: SKIP, timeout: 60000 }, async () => {
  await startDrag('connection:c4')
  const target = await aimAfterLift('connection:c6')
  await page.mouse.move(target.x + 60, target.y + target.height / 2)
  await page.waitForSelector(GAP)

  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-drag-card="returning"]', { timeout: 3000 })
  await page.waitForTimeout(400)

  await assertInitialState()
  assert.ok(!(await rowNames()).includes('request'), '取消路径不得提交移动')
})

/** 连接行行内动作组：常驻 DOM，默认 hidden 且不占布局流，悬停/聚焦后浮在文字上方。 */
const actionsOf = key => page.locator(`[data-tree-row="${key}"] [data-row-actions]`)
const visibilityOf = locator => locator.evaluate(element => getComputedStyle(element).visibility)

test('should overlay row actions on hover without reserving empty width', { skip: SKIP, timeout: 60000 }, async () => {
  const row = page.locator('[data-tree-row="connection:c6"]')
  const actions = actionsOf('connection:c6')
  const name = row.locator('button[data-terminal-choice]')
  await page.mouse.move(0, 0)
  assert.equal(await visibilityOf(actions), 'hidden', '默认必须隐藏，但三个图标常驻 DOM')

  const rowBox = await row.boundingBox()
  const nameBefore = await name.boundingBox()
  assert.ok(rowBox && nameBefore)
  const rightGap = rowBox.x + rowBox.width - (nameBefore.x + nameBefore.width)
  assert.ok(rightGap >= 0 && rightGap <= 6, `名称必须铺到行右内边距，不得为操作组预留空槽，实际间隙 ${rightGap}px`)
  const hitHidden = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-row-actions]'), {
    x: rowBox.x + rowBox.width - 30,
    y: rowBox.y + 12,
  })
  assert.equal(hitHidden, false, '隐藏态操作组不得拦截右侧文字区域的指针')

  await row.hover()
  await page.waitForTimeout(160)
  assert.equal(await visibilityOf(actions), 'visible', '悬停后必须可见')
  const order = await actions.locator('button').evaluateAll(nodes => nodes.map(node => node.dataset.rowAction))
  assert.deepEqual(order, ['edit', 'disconnect', 'delete'], '顺序必须是编辑、断开连接、删除')
  const actionsBox = await actions.boundingBox()
  assert.ok(actionsBox)
  assert.ok(actionsBox.x < nameBefore.x + nameBefore.width, '悬停操作组应浮在名称文字区域上方')
  const actionsRightGap = rowBox.x + rowBox.width - (actionsBox.x + actionsBox.width)
  assert.ok(actionsRightGap >= 0 && actionsRightGap <= 6, `操作组应贴齐行右内边距，实际间隙 ${actionsRightGap}px`)
  assert.ok(actionsBox.x >= rowBox.x, '操作组不得越过行左边界')

  // 操作组脱离布局流后，悬停显隐不应改变名称可用宽度。
  await page.mouse.move(0, 0)
  await page.waitForTimeout(160)
  const nameAfter = await name.boundingBox()
  assert.ok(nameAfter)
  assert.equal(nameAfter.width, nameBefore.width, '悬停前后名称可用宽度必须一致')
})

test('should call onEdit and deleteConnections when row actions are clicked', { skip: SKIP, timeout: 60000 }, async () => {
  const row = page.locator('[data-tree-row="connection:c6"]')
  await row.hover()
  await row.locator('[data-row-action="edit"]').click()
  let calls = await page.evaluate(() => globalThis.__calls)
  assert.ok(calls.some(call => call[0] === 'edit' && call[1] === 'c6'), '点编辑必须打开编辑入口')

  await row.hover()
  await row.locator('[data-row-action="delete"]').click()
  calls = await page.evaluate(() => globalThis.__calls)
  const removed = calls.find(call => call[0] === 'deleteConnections')
  assert.deepEqual(removed?.[1], ['c6'], '删除只作用于该行连接')
  assert.deepEqual(removed?.[2], ['kafka-6'], '确认文案使用连接名')
  assert.ok(!calls.some(call => call[0] === 'select'), '点图标不得触发行激活')
})

test('should not start dragging when the press lands on a row action', { skip: SKIP, timeout: 60000 }, async () => {
  const row = page.locator('[data-tree-row="connection:c6"]')
  await row.hover()
  const box = await row.locator('[data-row-action="edit"]').boundingBox()
  assert.ok(box)
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 30, { steps: 5 })
  await page.waitForTimeout(120)

  assert.equal(await page.locator(CARD).count(), 0, '图标区按下不得拿起拖拽卡片')
  assert.equal(await page.locator(DRAGGING).count(), 0, '图标区按下不得进入拖拽布局')
  await page.mouse.up()
  await page.waitForTimeout(120)
  await assertInitialState()
})

test('should reveal row actions and tab into edit when the row is focused by keyboard', { skip: SKIP, timeout: 60000 }, async () => {
  const row = page.locator('[data-tree-row="connection:c6"]')
  const actions = actionsOf('connection:c6')
  // 指针停在行外，确保可见性来自 focus-within 而不是 hover。
  await page.mouse.move(0, 0)
  await row.locator('button[data-terminal-choice]').focus()
  await page.waitForTimeout(80)
  assert.equal(await visibilityOf(actions), 'visible', '键盘聚焦时动作必须出现')

  await page.keyboard.press('Tab')
  const active = await page.evaluate(() => document.activeElement?.dataset?.rowAction ?? '')
  assert.equal(active, 'edit', 'Tab 必须落到编辑按钮')
})

test('should restore the initial state when pointercancel interrupts', { skip: SKIP, timeout: 60000 }, async () => {
  await startDrag('connection:c4')
  const target = await aimAfterLift('connection:c6')
  await page.mouse.move(target.x + 60, target.y + target.height / 2)
  await page.waitForSelector(GAP)

  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })))
  await page.waitForTimeout(400)

  await assertInitialState()
  assert.ok(!(await rowNames()).includes('request'), '中断路径不得提交移动')
})

/** 两态断言入口：根节点标记模式与浮层开合，面板标记布局形态。 */
const drawerState = () => page.locator('[data-drawer-state]').evaluate(element => ({
  state: element.getAttribute('data-drawer-state'),
  open: element.getAttribute('data-drawer-open'),
  panel: element.querySelector('[data-drawer-panel]')?.getAttribute('data-drawer-panel'),
}))
/** 顶栏两枚按钮：停靠图标（展开/收起）与「终端列表」（收起态下开合浮层）。 */
const dockButton = '[data-test="dock"]'
const listButton = '[data-test="list"]'
/** 收起态面板 display:none，必须等状态标记而不是等可见性。 */
const waitState = (state, open) => page.waitForFunction(([next, opened]) => {
  const root = document.querySelector('[data-drawer-state]')
  return !!root && root.getAttribute('data-drawer-state') === next && root.getAttribute('data-drawer-open') === opened
}, [state, open])

test('should expose only the top-bar pair for the two tree states', { skip: SKIP, timeout: 60000 }, async () => {
  assert.deepEqual(await drawerState(), { state: 'docked', open: 'false', panel: 'docked' })
  assert.equal(await page.locator(dockButton).getAttribute('aria-label'), '收起连接树')
  assert.equal(await page.locator(dockButton).getAttribute('aria-pressed'), 'true')
  // 展开态树已把连接信息显示全，入口按钮直接不渲染。
  assert.equal(await page.locator(listButton).count(), 0, '展示态不得渲染入口按钮')
  // 抽屉内不再有树头切换或贴边浮标：状态只由顶栏两枚按钮驱动。
  assert.equal(await page.locator('[data-drawer-toggle]').count(), 0, '不得再有贴左边缘的浮标')
  assert.equal(await page.locator('[data-toolbar-action="drawer-toggle"]').count(), 0, '树头切换已移除')

  // 展示 → 收起：面板隐藏，两枚按钮同时落到未按下态，入口按钮重新可见。
  await page.locator(dockButton).click()
  await waitState('collapsed', 'false')
  assert.deepEqual(await drawerState(), { state: 'collapsed', open: 'false', panel: 'collapsed' })
  assert.equal(await page.locator('[data-drawer-panel="collapsed"]').evaluate(element => getComputedStyle(element).display), 'none')
  assert.equal(await page.locator(dockButton).getAttribute('aria-label'), '展开连接树')
  assert.equal(await page.locator(dockButton).getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator(listButton).count(), 1, '收起态必须渲染入口按钮')
  assert.equal(await page.locator(listButton).getAttribute('aria-pressed'), 'false')

  // 收起 → 展示：同一枚图标把树固定回左侧，入口按钮再次从 DOM 移除。
  await page.locator(dockButton).click()
  await waitState('docked', 'false')
  assert.deepEqual(await drawerState(), { state: 'docked', open: 'false', panel: 'docked' })
  assert.equal(await page.locator(listButton).count(), 0)
})

test('should drop the list entry from the DOM when docked and let neighbours shift left', { skip: SKIP, timeout: 60000 }, async () => {
  // 接受并验证左移：收起态入口出现后，其后的第一枚按钮必须往右挪；展示态则回落到左边。
  const after = page.locator('[data-test="after"]')
  const dockedAfter = await after.boundingBox()
  assert.equal(await page.locator(listButton).count(), 0, '展示态不得渲染入口按钮')

  await page.locator(dockButton).click()
  await waitState('collapsed', 'false')
  const collapsedAfter = await after.boundingBox()
  assert.ok(collapsedAfter.x > dockedAfter.x, `收起态入口出现后其后按钮应右移：docked ${dockedAfter.x} / collapsed ${collapsedAfter.x}`)
  assert.equal(await page.locator(listButton).count(), 1)
  // 重新进入 DOM 的按钮自然回到 Tab 序列。
  assert.equal(await page.locator(listButton).evaluate(element => { element.focus(); return document.activeElement === element }), true, '收起态入口按钮必须可聚焦')
})

test('should open a temporary popover from the list button and close it three ways', { skip: SKIP, timeout: 60000 }, async () => {
  const openPopover = async () => {
    await page.locator(listButton).click()
    await page.waitForSelector('[data-drawer-panel="floating"]')
  }
  // 展开态没有「终端列表」入口（隐藏），先收起让入口出现。
  await page.locator(dockButton).click()
  await waitState('collapsed', 'false')
  // 收起态点入口：浮层是临时查看，模式仍是 collapsed。
  await openPopover()
  assert.deepEqual(await drawerState(), { state: 'collapsed', open: 'true', panel: 'floating' })
  const box = await page.locator('[data-drawer-panel="floating"]').boundingBox()
  assert.ok(box.width <= 340, `浮层宽度不得铺满，实际 ${box.width}px`)
  assert.ok(box.y >= 38, `浮层不得盖住顶栏，实际 y=${box.y}`)
  assert.equal(await page.locator(listButton).getAttribute('aria-pressed'), 'true', '浮层打开时两枚入口同为按下态')

  // 再点同一个按钮关闭。
  await page.locator(listButton).click()
  await waitState('collapsed', 'false')
  assert.deepEqual(await drawerState(), { state: 'collapsed', open: 'false', panel: 'collapsed' })

  // 点外部（遮罩空白处）关闭。
  await openPopover()
  const scrim = await page.locator('[data-drawer-scrim]').boundingBox()
  await page.mouse.click(scrim.x + scrim.width - 16, scrim.y + scrim.height - 16)
  await waitState('collapsed', 'false')
  assert.deepEqual(await drawerState(), { state: 'collapsed', open: 'false', panel: 'collapsed' })

  // Esc 关闭。
  await openPopover()
  await page.keyboard.press('Escape')
  await waitState('collapsed', 'false')
  assert.deepEqual(await drawerState(), { state: 'collapsed', open: 'false', panel: 'collapsed' })
  // 收起态不留任何浮标，只靠顶栏按钮再次打开。
  assert.equal(await page.locator('[data-drawer-toggle]').count(), 0)
})

/** 浮层几何量测：宽度、高度、外框位置与内部滚动量，全部取渲染后的真实值。 */
const popoverGeometry = async query => {
  await page.goto(harness.url + query)
  await page.waitForSelector('[data-drawer-panel="floating"]')
  return page.locator('[data-drawer-panel="floating"]').evaluate(element => {
    const box = element.getBoundingClientRect()
    const scroller = element.querySelector('[data-tree-scroller]')
    const style = getComputedStyle(element)
    return {
      width: box.width, height: box.height, top: box.top,
      radius: style.borderTopLeftRadius, shadow: style.boxShadow, shell: element.getAttribute('data-shell'),
      scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight,
      rows: element.querySelectorAll('[data-tree-row]').length,
    }
  })
}

test('should size the popover by content and clamp it to the viewport', { skip: SKIP, timeout: 60000 }, async () => {
  // folder=0：面板里的行数就等于 rows，3 行与 20 行可直接对比。
  const three = await popoverGeometry('?rows=3&folder=0&mode=collapsed&open=1')
  const twenty = await popoverGeometry('?rows=20&folder=0&mode=collapsed&open=1')
  const viewport = page.viewportSize()
  // 视口上限 = 视口高 − 顶栏 38 − 遮罩两侧留白 24（dialog-kit 的 12px 内边距）。
  const limit = viewport.height - 38 - 24

  assert.equal(three.rows, 3)
  assert.equal(twenty.rows, 20)
  assert.ok(three.width <= 340, `3 行浮层宽度必须 ≤340，实际 ${three.width}px`)
  assert.ok(twenty.width <= 340, `20 行浮层宽度必须 ≤340，实际 ${twenty.width}px`)
  assert.ok(three.height < twenty.height, `高度必须随行数增长：3 行 ${three.height}px，20 行 ${twenty.height}px`)
  // 3 行时贴着内容，不铺到视口底（远小于视口上限）。
  assert.ok(three.height < limit - 100, `3 行不得撑到视口底，实际 ${three.height}px / 上限 ${limit}px`)
  assert.ok(three.scrollHeight <= three.clientHeight + 1, '3 行内容不应出现内部滚动')
  // 20 行时封顶到视口上限，超出部分在面板内部滚动。
  assert.ok(twenty.height <= limit + 1, `20 行不得超过视口上限，实际 ${twenty.height}px / 上限 ${limit}px`)
  assert.ok(twenty.scrollHeight > twenty.clientHeight, '20 行必须改为面板内部滚动')
  // 非拖拽态不渲染根投放区，浮层底部不留空白块。
  assert.equal(await page.locator('[data-tree-root-drop]').count(), 0)
  assert.equal(twenty.shell, 'floating')
})

test('should reuse the floating dialog tokens for the popover shell', { skip: SKIP, timeout: 60000 }, async () => {
  await page.goto(harness.url + '?rows=3&folder=0&mode=collapsed&open=1')
  await page.waitForSelector('[data-drawer-panel="floating"]')
  const tokens = await page.evaluate(({ radius, shadow, scrim }) => {
    const panel = document.querySelector('[data-drawer-panel="floating"]')
    const overlay = document.querySelector('[data-drawer-scrim]')
    // 用 dialog-kit 导出的同一组值造一个探针，比较「计算后的值」而不是自己再写一遍常量。
    const probe = document.createElement('div')
    probe.style.cssText = `position:absolute;left:-9999px;top:0;border-radius:${radius}px;box-shadow:${shadow};background:${scrim}`
    panel.appendChild(probe)
    const expected = getComputedStyle(probe)
    const actual = {
      radius: getComputedStyle(panel).borderTopLeftRadius,
      shadow: getComputedStyle(panel).boxShadow,
      scrim: getComputedStyle(overlay).backgroundColor,
      backdrop: getComputedStyle(overlay).position,
    }
    const result = { radius: actual.radius, shadow: actual.shadow, scrim: actual.scrim, backdrop: actual.backdrop, expected: { radius: expected.borderTopLeftRadius, shadow: expected.boxShadow, scrim: expected.backgroundColor } }
    probe.remove()
    return result
  }, { radius: FLOATING_DIALOG_RADIUS, shadow: FLOATING_DIALOG_SHADOW, scrim: FLOATING_DIALOG_SCRIM })
  assert.equal(tokens.radius, tokens.expected.radius, `圆角必须与 dialog-kit 一致（${FLOATING_DIALOG_RADIUS}px）`)
  assert.equal(tokens.shadow, tokens.expected.shadow, '双层阴影必须与 dialog-kit 逐字一致')
  assert.equal(tokens.scrim, tokens.expected.scrim, '遮罩必须与 dialog-kit 的 30% 遮罩逐字一致')
  assert.equal(tokens.backdrop, 'absolute', '遮罩层必须铺满抽屉根容器')
})

test('should persist the collapsed mode written by the dock entry', { skip: SKIP, timeout: 60000 }, async () => {
  await page.locator(dockButton).click()
  await waitState('collapsed', 'false')
  // 持久化写入成对：模式 collapsed + expanded 原样带回。
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'savePreferences' && call[1]?.mode === 'collapsed'))
  const saved = await page.evaluate(() => globalThis.__calls.filter(call => call[0] === 'savePreferences').at(-1)[1])
  assert.equal(saved.mode, 'collapsed')
  assert.deepEqual(saved.expanded, ['folder-a'])
  // 浮层是临时 open，打开它不应产生新的偏好写入。
  const before = await page.evaluate(() => globalThis.__calls.filter(call => call[0] === 'savePreferences').length)
  await page.locator(listButton).click()
  await page.waitForSelector('[data-drawer-panel="floating"]')
  await page.waitForTimeout(300)
  const after = await page.evaluate(() => globalThis.__calls.filter(call => call[0] === 'savePreferences').length)
  assert.equal(after, before, '打开浮层不应产生新的偏好写入')
})

test('should keep menu, hover actions and dragging usable inside the popover', { skip: SKIP, timeout: 60000 }, async () => {
  // 展示态入口隐藏：先收起，再用入口打开浮层。
  await page.locator(dockButton).click()
  await waitState('collapsed', 'false')
  await page.locator(listButton).click()
  await page.waitForSelector('[data-drawer-panel="floating"]')

  // 右键菜单：在浮层里同样打开行菜单，不进入拖拽态。
  const row = page.locator('[data-tree-row="connection:c6"]')
  await row.click({ button: 'right' })
  await page.waitForSelector('[data-tree-menu="kafka-6"]')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[role="menu"]', { state: 'detached' })
  assert.equal(await page.locator(DRAGGING).count(), 0, '右键不得进入拖拽布局')

  // 行内悬停图标：编辑/删除仍只在悬停时出现，顺序不变。
  await row.hover()
  await page.waitForTimeout(160)
  assert.equal(await visibilityOf(actionsOf('connection:c6')), 'visible', '浮层态悬停必须显示行内图标')
  const order = await actionsOf('connection:c6').locator('button').evaluateAll(nodes => nodes.map(node => node.dataset.rowAction))
  assert.deepEqual(order, ['edit', 'disconnect', 'delete'])

  // 拖拽：浮层态同样能拿起、显示插入线并提交移动。
  const target = await rowBox('connection:c5')
  await startDrag('connection:c3')
  await page.mouse.move(target.x + 60, target.y + target.height / 2)
  await page.waitForSelector(GAP)
  await page.mouse.up()
  await page.waitForTimeout(400)
  const calls = await page.evaluate(() => globalThis.__calls)
  const move = calls.find(call => call[0] === 'request' && call[1] === 'workspace-tree-move')
  assert.ok(move, '浮层态松手命中目标后必须提交移动')
  assert.deepEqual(move[2].nodes, [{ kind: 'connection', serviceId: 'c3' }])
})

test('should open the folder delete dialog across the shell instead of inside the narrow drawer', { skip: SKIP, timeout: 60000 }, async () => {
  const drawer = await page.locator('[data-drawer-panel="docked"]').boundingBox()
  await page.locator('[data-row-action="delete"][aria-label="删除文件夹 分组 A"]').click()
  const dialog = page.getByRole('dialog', { name: /删除文件夹/ })
  await dialog.waitFor()

  const shell = await page.locator('.remote-shell-root').boundingBox()
  const overlay = await page.locator('.re-dialog-overlay').last().boundingBox()
  const box = await dialog.boundingBox()
  assert.ok(shell && overlay && box && drawer)
  // 遮罩铺满整个 Remote Shell，与「删除连接记录」等确认框同一套挂载位置。
  assert.ok(Math.abs(overlay.width - shell.width) < 1, `遮罩应铺满 Shell：${overlay.width} / ${shell.width}`)
  assert.ok(Math.abs(overlay.x - shell.x) < 1 && Math.abs(overlay.y - shell.y) < 1, '遮罩必须与 Shell 同原点')
  // 宽度取确认框规格：不再被抽屉面板宽度限制，但仍受视窗边距约束。
  assert.equal(box.width, Math.min(CONFIRM_DIALOG_WIDTH, shell.width - DIALOG_VIEWPORT_MARGIN * 2), '弹窗宽度必须按确认框规格居中')
  assert.ok(box.width > drawer.width, `弹窗 ${box.width}px 必须宽于抽屉 ${drawer.width}px`)

  // 二次确认沿用同一挂载位置与宽度，返回后关闭。
  await dialog.getByRole('button', { name: '连同子项删除' }).click()
  const confirm = page.getByRole('dialog', { name: '再次确认：连同子项删除' })
  await confirm.waitFor()
  assert.equal(await page.locator('.re-dialog-overlay').count(), 1, '二次确认只保留一个遮罩')
  assert.equal((await confirm.boundingBox()).width, box.width, '两步确认宽度一致')
  await confirm.getByRole('button', { name: '返回' }).click()
  await confirm.waitFor({ state: 'detached' })
})

const harnessRows = () => Array.from({ length: 6 }, (_, index) => ({ id: `c${index + 1}`, name: `kafka-${index + 1}`, status: 'online', type: 'ssh', host: `10.0.0.${index + 1}`, user: 'root', port: 22 }))
const connectionNode = serviceId => ({ kind: 'connection', serviceId })
const folderNode = children => ({ kind: 'folder', id: 'folder-a', name: '分组 A', children })
const setTree = async (tree, rows = harnessRows()) => {
  await page.evaluate(({ tree, rows }) => globalThis.__setDrawerTree(tree, rows), { tree, rows })
}

test('revision updates discard a rename whose connection was deleted in another viewport', { skip: SKIP, timeout: 60000 }, async () => {
  await page.locator('[data-tree-row="connection:c1"]').click({ button: 'right' })
  await page.locator('[data-tree-menu-item="rename"]').click()
  const input = page.getByRole('textbox', { name: '连接名称' })
  await input.waitFor()

  const rows = harnessRows()
  await setTree({ version: 1, revision: 2, roots: [folderNode([connectionNode('c2')]), ...rows.slice(2).map(row => connectionNode(row.id))] }, rows.slice(1))
  await input.waitFor({ state: 'detached' })

  // Reusing the id must not resurrect the stale, previously invisible edit row.
  await setTree({ version: 1, revision: 3, roots: [folderNode([connectionNode('c1'), connectionNode('c2')]), ...rows.slice(2).map(row => connectionNode(row.id))] }, rows)
  await page.waitForTimeout(50)
  assert.equal(await page.getByRole('textbox', { name: '连接名称' }).count(), 0)
})

test('revision updates discard a child-create draft when its parent folder disappears', { skip: SKIP, timeout: 60000 }, async () => {
  await page.locator('[data-tree-row="folder:folder-a"]').click({ button: 'right' })
  await page.locator('[data-tree-menu-item="newFolder"]').click()
  const input = page.getByRole('textbox', { name: '文件夹名称' })
  await input.waitFor()

  const rows = harnessRows()
  await setTree({ version: 1, revision: 2, roots: rows.map(row => connectionNode(row.id)) }, rows)
  await input.waitFor({ state: 'detached' })

  await setTree({ version: 1, revision: 3, roots: [folderNode([]), ...rows.map(row => connectionNode(row.id))] }, rows)
  await page.waitForTimeout(50)
  assert.equal(await page.getByRole('textbox', { name: '文件夹名称' }).count(), 0)
})

test('should resize the docked tree by dragging its right edge', { skip: SKIP, timeout: 60000 }, async () => {
  const read = () => page.evaluate(() => {
    const root = document.querySelector('[data-drawer-state]')
    const shell = document.querySelector('.remote-shell-root')
    return {
      width: Math.round(root.getBoundingClientRect().width),
      variable: getComputedStyle(shell).getPropertyValue('--re-tree-width').trim(),
    }
  })
  const before = await read()
  assert.equal(before.width, 240, '停靠态默认宽度仍是 240')
  const handle = page.locator('[data-tree-resizer]')
  const box = await handle.boundingBox()
  assert.ok(box, '停靠态必须渲染宽度拖拽条')
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 120, y, { steps: 8 })
  const during = await read()
  assert.ok(during.width >= 350, `拖拽中应实时变宽（实际 ${during.width}）`)
  await page.mouse.up()
  const after = await read()
  assert.equal(after.variable, `${after.width}px`, 'CSS 变量与抽屉宽度必须同源')
  assert.ok(after.width > before.width, '松手后保持新宽度')

  // 拖拽过程不写偏好；松手后写入一次并带上宽度。
  await page.waitForFunction(() => globalThis.__calls.some(call => call[0] === 'savePreferences' && typeof call[1]?.width === 'number'))
  const saved = await page.evaluate(() => globalThis.__calls.filter(call => call[0] === 'savePreferences').at(-1)[1])
  assert.equal(saved.width, after.width)

  // 键盘等价操作：方向键收窄/放宽，Home 回到默认。
  await handle.focus()
  await page.keyboard.press('ArrowLeft')
  assert.equal((await read()).width, after.width - 16, 'ArrowLeft 收窄 16px')
  await page.keyboard.press('ArrowRight')
  assert.equal((await read()).width, after.width, 'ArrowRight 放宽 16px')
  // 双击复位到默认宽度。
  await handle.dblclick()
  const reset = await read()
  assert.equal(reset.width, 240, '双击恢复默认宽度')
  assert.equal(reset.variable, '240px')
})
