import test from 'node:test'
import assert from 'node:assert/strict'
import { MENU_ANCHOR_GAP, MENU_EDGE_MARGIN, MENU_ITEM_HEIGHT, menuContentHeight, menuPlacement } from '../src/client/dialog-kit.ts'

// 240px 侧栏、约 900px 高的可用容器：与真实右栏窄态一致。
const narrow = { width: 240, height: 900 }
const twoItems = menuContentHeight(2)
const threeItems = menuContentHeight(3)

test('should place the menu below the trigger when there is room below', () => {
  const placed = menuPlacement({ anchor: { top: 40, bottom: 60, left: 12 }, container: narrow, preferredWidth: 236, contentHeight: twoItems })

  assert.equal(placed.flipped, false)
  assert.equal(placed.top, 60 + MENU_ANCHOR_GAP)
  assert.equal(placed.maxHeight, twoItems)
})

test('should anchor the menu to the triggering row when the row is not at the top of the tree', () => {
  const placed = menuPlacement({ anchor: { top: 500, bottom: 530, left: 100 }, container: narrow, preferredWidth: 236, contentHeight: twoItems })

  assert.equal(placed.top, 530 + MENU_ANCHOR_GAP)
  assert.notEqual(placed.top, 48)
})

test('should flip the menu above the trigger when the space below is insufficient', () => {
  const placed = menuPlacement({ anchor: { top: 840, bottom: 870, left: 12 }, container: narrow, preferredWidth: 236, contentHeight: threeItems })

  assert.equal(placed.flipped, true)
  assert.equal(placed.top, undefined)
  assert.equal(placed.bottom, narrow.height - 840 + MENU_ANCHOR_GAP)
  assert.equal(placed.maxHeight, threeItems)
})

test('should clamp the menu width when the sidebar is 240px wide', () => {
  const placed = menuPlacement({ anchor: { top: 40, bottom: 60, left: 12 }, container: narrow, preferredWidth: 236, contentHeight: twoItems })

  assert.equal(placed.width, narrow.width - MENU_EDGE_MARGIN * 2)
  assert.equal(placed.left, MENU_EDGE_MARGIN)
  assert.ok(placed.left + placed.width <= narrow.width - MENU_EDGE_MARGIN)
})

test('should keep the menu height content-driven when the container is tall', () => {
  const two = menuPlacement({ anchor: { top: 40, bottom: 60, left: 12 }, container: narrow, preferredWidth: 236, contentHeight: twoItems })
  const three = menuPlacement({ anchor: { top: 40, bottom: 60, left: 12 }, container: narrow, preferredWidth: 236, contentHeight: threeItems })

  // 上限等于内容高：不是写死常量，多一项就多一行。
  assert.equal(two.maxHeight, twoItems)
  assert.equal(three.maxHeight, threeItems)
  assert.equal(three.maxHeight - two.maxHeight, MENU_ITEM_HEIGHT)
  assert.equal(twoItems, 82)
  assert.equal(threeItems, 108)
})

test('should let the menu scroll internally when the available height is smaller than its content', () => {
  const placed = menuPlacement({ anchor: { top: 100, bottom: 140, left: 12 }, container: { width: 240, height: 180 }, preferredWidth: 236, contentHeight: threeItems })

  assert.ok(placed.maxHeight < threeItems)
  assert.equal(placed.maxHeight, 90)
  assert.equal(placed.flipped, true)
})
