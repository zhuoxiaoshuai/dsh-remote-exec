import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanListPreferences, clampTreeWidth, TREE_WIDTH_DEFAULT, TREE_WIDTH_MAX, TREE_WIDTH_MIN } from '../src/list-preferences.ts'

test('should fall back to the default docked width for missing or junk values', () => {
  for (const value of [undefined, null, '320', Number.NaN, Number.POSITIVE_INFINITY, {}]) {
    assert.equal(clampTreeWidth(value), TREE_WIDTH_DEFAULT, `${String(value)} 应回落到默认宽度`)
  }
})

test('should clamp the docked width to the configured bounds', () => {
  assert.equal(clampTreeWidth(120), TREE_WIDTH_MIN)
  assert.equal(clampTreeWidth(900), TREE_WIDTH_MAX)
  assert.equal(clampTreeWidth(318.6), 319, '像素值取整，避免半像素导致文字发虚')
})

test('should never let the tree take more than 60% of the container', () => {
  // 500 的容器最多 300：请求 400 也只会拿到 300，终端始终留出空间。
  assert.equal(clampTreeWidth(400, 500), 300)
  // 极窄容器下上限低于下限时以上限为准，宁可窄也不把终端挤成一条缝。
  assert.equal(clampTreeWidth(240, 200), 120)
  // 容器宽度未知（SSR / 尚未布局）时只按上下限钳制。
  assert.equal(clampTreeWidth(400), 400)
})

test('should keep a saved width but leave old files without one untouched', () => {
  assert.deepEqual(cleanListPreferences({ mode: 'docked', expanded: ['f'], width: 320 }), { mode: 'docked', expanded: ['f'], width: 320 })
  assert.deepEqual(cleanListPreferences({ mode: 'docked', expanded: ['f'], width: 9999 }), { mode: 'docked', expanded: ['f'], width: TREE_WIDTH_MAX })
  // 没有 width 的旧文件不能凭空多出一个键，否则与既有读取结果的 deepEqual 会失配。
  assert.deepEqual(cleanListPreferences({ mode: 'floating', expanded: ['a'] }), { mode: 'collapsed', expanded: ['a'] })
  assert.deepEqual(cleanListPreferences({ mode: 'docked', expanded: [], width: '320' }), { mode: 'docked', expanded: [] })
})
