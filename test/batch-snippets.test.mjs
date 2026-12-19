import assert from 'node:assert/strict'
import test from 'node:test'
import { SNIPPETS_KEY, SNIPPETS_LIMIT, addSnippet, readSnippets, removeSnippet, snippetNameFromCommand, writeSnippets } from '../src/client/batch-snippets.ts'

const memoryStorage = (initial = {}) => {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => { map.set(key, String(value)) },
    dump: () => Object.fromEntries(map),
  }
}

test('snippetNameFromCommand uses the first non-empty line capped at 24 chars', () => {
  assert.equal(snippetNameFromCommand('\n  \n  df -h && free -m  \nuptime'), 'df -h && free -m')
  assert.equal(snippetNameFromCommand('a'.repeat(40)), 'a'.repeat(24))
  assert.equal(snippetNameFromCommand('   '), '未命名命令')
})

test('readSnippets cleans corrupt, wrong-version and duplicate entries', () => {
  const storage = memoryStorage({ [SNIPPETS_KEY]: '{bad json' })
  assert.deepEqual(readSnippets(storage), [])

  storage.setItem(SNIPPETS_KEY, JSON.stringify({ version: 2, items: [{ name: 'a', command: 'uptime' }] }))
  assert.deepEqual(readSnippets(storage), [])

  storage.setItem(SNIPPETS_KEY, JSON.stringify({
    version: 1,
    items: [
      null,
      { name: '', command: '   ' },
      { name: 'x'.repeat(40), command: 'df -h' },
      { name: 'dup', command: 'df -h' },
      { name: '', command: 'uptime' },
    ],
  }))
  assert.deepEqual(readSnippets(storage), [
    { name: 'x'.repeat(24), command: 'df -h' },
    { name: 'uptime', command: 'uptime' },
  ])
})

test('readSnippets and writeSnippets swallow storage errors', () => {
  const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } }
  assert.deepEqual(readSnippets(broken), [])
  assert.equal(writeSnippets([{ name: 'a', command: 'uptime' }], broken), false)
  assert.deepEqual(readSnippets(null), [])
})

test('addSnippet dedupes by command, updates names, prepends new ones and enforces the limit', () => {
  const storage = memoryStorage()
  let items = []
  items = addSnippet(items, 'uptime', undefined, storage)
  assert.equal(addSnippet(items, '  ', undefined, storage), undefined, '空白命令不保存')
  items = addSnippet(items, 'df -h', '磁盘', storage)
  assert.deepEqual(items, [{ name: '磁盘', command: 'df -h' }, { name: 'uptime', command: 'uptime' }])
  const renamed = addSnippet(items, 'uptime', '在线', storage)
  assert.deepEqual(renamed, [{ name: '磁盘', command: 'df -h' }, { name: '在线', command: 'uptime' }])
  assert.deepEqual(readSnippets(storage), renamed, '写入后可读回')

  let full = []
  for (let i = 0; i < SNIPPETS_LIMIT; i++) full.push({ name: `c${i}`, command: `cmd-${i}` })
  assert.equal(addSnippet(full, 'cmd-new', undefined, storage), undefined, '达到上限时新命令被拒绝')
  assert.ok(addSnippet(full, 'cmd-0', '改名', storage), '已达上限时仍可更新已有命令名称')
  assert.equal(writeSnippets(full, storage), true)
  assert.equal(readSnippets(storage).length, SNIPPETS_LIMIT)
})

test('removeSnippet filters and persists only when something changed', () => {
  const storage = memoryStorage()
  const items = [{ name: 'a', command: 'uptime' }, { name: 'b', command: 'df -h' }]
  assert.deepEqual(removeSnippet(items, 'missing', storage), items)
  assert.equal(storage.getItem(SNIPPETS_KEY), null, '未变化不写存储')
  const next = removeSnippet(items, 'uptime', storage)
  assert.deepEqual(next, [{ name: 'b', command: 'df -h' }])
  assert.deepEqual(readSnippets(storage), next)
})