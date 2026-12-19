import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SETS_KEY, SETS_LIMIT, SET_IDS_MAX, nextTargetSetName, readTargetSets, removeTargetSet, saveTargetSet, writeTargetSets,
} from '../src/client/batch-target-sets.ts'

const memoryStorage = (initial = {}) => {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => { map.set(key, String(value)) },
  }
}

test('readTargetSets cleans malformed entries, caps ids and drops duplicates', () => {
  const storage = memoryStorage({ [SETS_KEY]: '{oops' })
  assert.deepEqual(readTargetSets(storage), [])

  storage.setItem(SETS_KEY, JSON.stringify({ version: 1, items: [
    null,
    { name: 'empty', ids: [] },
    { name: 'dup', ids: ['a', 'a', ' b ', 3, ''] },
    { name: 'dup', ids: ['b'] },
    { name: 'x'.repeat(40), ids: Array.from({ length: SET_IDS_MAX + 5 }, (_, i) => `s-${i}`) },
  ] }))
  const sets = readTargetSets(storage)
  assert.deepEqual(sets[0], { name: 'dup', ids: ['a', 'b'] })
  assert.equal(sets[1].name.length, 24)
  assert.equal(sets[1].ids.length, SET_IDS_MAX)
  assert.equal(sets.length, 2)
})

test('nextTargetSetName picks the smallest free auto name', () => {
  assert.equal(nextTargetSetName([]), '集合 1')
  assert.equal(nextTargetSetName([{ name: '集合 1', ids: ['a'] }, { name: '集合 3', ids: ['b'] }]), '集合 2')
})

test('saveTargetSet overwrites same name, prepends new sets and enforces limits', () => {
  const storage = memoryStorage()
  let sets = saveTargetSet([], '集合 1', ['a', 'b'], storage)
  assert.deepEqual(sets, [{ name: '集合 1', ids: ['a', 'b'] }])
  sets = saveTargetSet(sets, '集合 2', ['c'], storage)
  assert.equal(sets[0].name, '集合 2', '新集合置顶')
  sets = saveTargetSet(sets, '集合 1', ['c'], storage)
  assert.deepEqual(sets, [{ name: '集合 2', ids: ['c'] }, { name: '集合 1', ids: ['c'] }], '同名覆盖不新增')
  assert.equal(saveTargetSet(sets, '空白', [], storage), undefined)
  assert.deepEqual(readTargetSets(storage), sets)

  let full = []
  for (let i = 0; i < SETS_LIMIT; i++) full.push({ name: `s${i}`, ids: [`t${i}`] })
  assert.equal(saveTargetSet(full, 'overflow', ['x'], storage), undefined)
  assert.ok(saveTargetSet(full, 's0', ['y'], storage), '达到上限时仍可覆盖已有集合')
  assert.equal(writeTargetSets(full, storage), true)
  assert.equal(readTargetSets(storage).length, SETS_LIMIT)
})

test('removeTargetSet and storage failures do not throw', () => {
  const storage = memoryStorage()
  const sets = [{ name: 'a', ids: ['1'] }, { name: 'b', ids: ['2'] }]
  assert.deepEqual(removeTargetSet(sets, 'a', storage), [{ name: 'b', ids: ['2'] }])
  assert.deepEqual(readTargetSets(storage), [{ name: 'b', ids: ['2'] }])
  const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } }
  assert.deepEqual(readTargetSets(broken), [])
  assert.equal(writeTargetSets(sets, broken), false)
  assert.deepEqual(readTargetSets(null), [])
})