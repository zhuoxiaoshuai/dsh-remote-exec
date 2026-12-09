import assert from 'node:assert/strict'
import test from 'node:test'
import { CommandHistory } from '../src/command-history.ts'

test('history records original commands, in-place completion and independent output ranges', () => {
  const h = new CommandHistory()
  const entry = h.add({ source: 'agent', kind: 'command', text: 'pwd', purpose: 'check cwd', status: 'running', runId: 'run', outputStart: 12, outputEnd: 12 })
  const first = h.read()
  assert.equal(first.entries.length, 1)
  h.finish(entry, 'completed', 29, 3)
  // 续读旧 cursor 也要看到原地收口：revision 推进后该行重新可见。
  const update = h.read({ cursor: first.cursor, revision: first.revision })
  assert.equal(update.entries.length, 1)
  assert.equal(update.entries[0].runId, 'run')
  assert.equal(update.entries[0].status, 'completed')
  assert.equal(update.entries[0].exitCode, 3)
  assert.equal(update.entries[0].purpose, 'check cwd')
  assert.equal(update.entries[0].outputStart, 12)
  assert.equal(update.entries[0].outputEnd, 29)
  assert.deepEqual(h.read(), h.read())
})
test('history returns an in-place status change to a reader whose cursor already passed the row', () => {
  const h = new CommandHistory()
  const entry = h.add({ source: 'agent', kind: 'command', text: 'pwd', status: 'running', runId: 'run', outputStart: 0, outputEnd: 0 })
  h.finish(entry, 'completed', 1, 0)
  const first = h.read()
  assert.equal(first.entries[0].status, 'completed')
  h.finish(entry, 'failed', 2, 2)
  const again = h.read({ cursor: first.cursor, revision: first.revision })
  assert.equal(again.entries.length, 1)
  assert.equal(again.entries[0].runId, 'run')
  assert.equal(again.entries[0].status, 'failed')
  assert.equal(again.entries[0].exitCode, 2)
})

/** 造 500 条可触发 50KB 分页截断的历史行。 */
function seedHistory(count) {
  const h = new CommandHistory()
  const rows = []
  for (let index = 0; index < count; index++) {
    rows.push(h.add({
      source: 'agent', kind: 'command', text: `row-${index} ${'x'.repeat(100)}`, status: 'running',
      runId: `run-${index}`, outputStart: index, outputEnd: index,
    }))
  }
  return { h, rows }
}

/** 按 cursor + revision 逐页读完，返回每页实际看到的行。 */
function pageAll(h) {
  const pages = []
  let since = { cursor: 0, revision: 0 }
  for (let index = 0; index < 50; index++) {
    const page = h.read(since)
    pages.push(page)
    if (!page.entries.length) break
    since = { cursor: page.cursor, revision: page.revision }
  }
  return pages
}

test('should not skip unread rows when an old row is updated and the page is truncated', () => {
  const { h, rows } = seedHistory(500)
  // 第 1 条在 500 条之后才原地收口：cursor 很小，revision 很大。
  h.finish(rows[0], 'failed', 0, 1)
  const pages = pageAll(h)
  assert.ok(pages.length > 2, '50KB 上限应把 500 条切成多页')
  const seen = new Map()
  for (const page of pages) {
    for (const row of page.entries) {
      assert.equal(seen.has(row.runId), false, `重复返回了 ${row.runId}`)
      seen.set(row.runId, row.cursor)
    }
  }
  assert.equal(seen.size, 500)
  assert.equal(new Set(seen.values()).size, 500)
  assert.equal(seen.get('run-0'), 1)
})

test('should not return the same row twice across pages after an in-place update', () => {
  const { h, rows } = seedHistory(500)
  // 三条旧行在尾部插入之后才更新，revision 全都大于总 cursor。
  for (const index of [0, 10, 200]) h.finish(rows[index], 'failed', 0, 1)
  const pages = pageAll(h)
  const cursors = pages.flatMap(page => page.entries.map(row => row.cursor))
  const runIds = pages.flatMap(page => page.entries.map(row => row.runId))
  assert.equal(runIds.length, 500)
  assert.equal(new Set(runIds).size, 500)
  assert.equal(new Set(cursors).size, cursors.length)
  assert.equal(cursors.filter(cursor => cursor === 1).length, 1)
})
test('should converge when a reader passes only cursor and old rows were updated', () => {
  const { h, rows } = seedHistory(500)
  h.finish(rows[0], 'failed', 0, 1)
  h.finish(rows[10], 'failed', 0, 1)
  const runIds = []
  let cursor = 0
  let pages = 0
  while (pages < 50) {
    const page = h.read({ cursor })
    pages++
    if (!page.entries.length) break
    assert.ok(page.cursor >= cursor, 'cursor 必须单调前进')
    runIds.push(...page.entries.map(row => row.runId))
    cursor = page.cursor
  }
  assert.ok(pages < 50, 'cursor-only 分页必须收敛到空页')
  assert.equal(runIds.length, 500)
  assert.equal(new Set(runIds).size, 500)
  assert.equal(runIds.filter(runId => runId === 'run-0').length, 1)
  assert.equal(runIds.filter(runId => runId === 'run-10').length, 1)
  assert.equal(cursor, 500)
})
test('history bounds both entry count and retained characters with explicit gaps', () => {
  const h = new CommandHistory()
  for (let i = 0; i < 510; i++) h.add({ source: 'human', kind: 'input', status: 'unknown', outputStart: i, outputEnd: i })
  assert.equal(h.read({ cursor: 0 }).gap, true)
  assert.ok(h.read({ cursor: 0 }).entries.length <= 500)
  for (let i = 0; i < 10; i++) h.add({ source: 'agent', kind: 'command', text: 'x'.repeat(40000), status: 'completed', outputStart: i, outputEnd: i })
  const result = h.read({ cursor: 0 })
  assert.equal(result.gap, true)
  assert.ok(JSON.stringify(result.entries).length <= 50000)
  assert.throws(() => h.read({ cursor: -1 }), /Invalid/)
})
test('bracketed paste remains redacted when markers, echo and submit arrive separately', () => {
  const h = new CommandHistory()
  h.input('\x1b[200~', 0, 'human')
  h.input('super-secret', 12, 'human')
  h.input('super-secret\r', 13, 'human')
  h.input('\x1b[201~', 14, 'human')
  h.input('\r', 15, 'human')
  const result = h.read()
  assert.equal(JSON.stringify(result).includes('super-secret'), false)
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].text, undefined)
  assert.equal(result.entries[0].textSource, undefined)
})

test('pasted, hidden and complex input is never stored as raw plaintext or claimed as a command', () => {
  const h = new CommandHistory()
  h.input('secret-value\r', 10, 'human')
  h.input('\x1b[A', 10, 'human')
  h.input('paste-a\npaste-b\n', 10, 'human')
  const result = h.read()
  assert.ok(!JSON.stringify(result).includes('secret-value'))
  assert.ok(!JSON.stringify(result).includes('paste-a'))
  assert.ok(result.entries.every(row => row.kind === 'input' && row.status === 'unknown'))
})
