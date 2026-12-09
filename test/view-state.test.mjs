import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ViewStateStore } from '../src/workspace/view-state.ts'
test('layout survives restart and new viewport keys use the last interaction default', t => {
  const dir = mkdtempSync(join(tmpdir(), 'view-state-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'view-state.json'), store = new ViewStateStore(path)
  store.update('one', { primary: 'a', secondary: 'b', focused: 'b', ratio: 65 }, ['a', 'b'])
  store.update('two', { primary: 'b', ratio: 40 }, ['a', 'b'])
  const restored = new ViewStateStore(path).snapshot(['a', 'b'])
  assert.equal(restored.views.one.secondary, 'b'); assert.equal(restored.views.one.ratio, 65)
  assert.equal(restored.default.primary, 'b')
  assert.equal(new ViewStateStore(path).snapshot(['b']).views.one.primary, 'b')
  assert.equal(new ViewStateStore(path).snapshot([]).views.one.primary, undefined)
})
test('corrupt layout is preserved and save failure never replaces it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'view-corrupt-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'view-state.json'); writeFileSync(path, 'broken')
  const store = new ViewStateStore(path)
 assert.deepEqual(store.snapshot([]).views, {})
 assert.match(store.snapshot([]).warning, /视图状态文件损坏/)
  assert.throws(() => store.update('one', { primary: 'a' }, ['a']))
  assert.equal(readFileSync(path, 'utf8'), 'broken')
})

test('view instances reject external changes instead of overwriting the newer layout', t => {
 const dir = mkdtempSync(join(tmpdir(), 'view-instances-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
 const path = join(dir, 'view-state.json'), seed = new ViewStateStore(path)
 seed.update('one', { primary: 'a', ratio: 40 }, ['a'])
 const stale = new ViewStateStore(path), winner = new ViewStateStore(path)
 winner.update('one', { primary: 'b', ratio: 60 }, ['a', 'b'])
 const disk = readFileSync(path, 'utf8')
 assert.throws(() => stale.update('one', { primary: 'a', ratio: 30 }, ['a']), /VIEW_STATE_CHANGED/)
 assert.equal(readFileSync(path, 'utf8'), disk)
 assert.equal(winner.snapshot(['a', 'b']).views.one.ratio, 60)
 assert.equal(disk.includes('warning'), false)
})
