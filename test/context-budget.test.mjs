import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BATCH_TOTAL_CHARS,
  HISTORY_REPLY_CHARS,
  TERMINAL_TOOL_CHARS,
  TRACE_COMMAND_CHARS,
  batchRowBudget,
  fitPreviewBudget,
  fitText,
} from '../src/context-budget.ts'

const marker = '\n…(truncated)'

test('fitText 截断后不超过预算，并报告省略量', () => {
  const long = 'x'.repeat(5000)
  const fitted = fitText(long, 4000)
  assert.equal(fitted.truncated, true)
  assert.ok(fitted.text.length <= 4000)
  assert.ok(fitted.omittedChars > 1000)
  assert.ok(fitted.text.endsWith(marker.trimEnd()))

  const short = fitText('ok', 4000)
  assert.deepEqual(short, { text: 'ok', truncated: false, omittedChars: 0 })
})

test('批量行预算随行数摊平，32 行总量不随行数膨胀', () => {
  assert.equal(batchRowBudget(0), 4000)
  assert.equal(batchRowBudget(1), 4000)
  assert.equal(batchRowBudget(8), 3000)
  assert.equal(batchRowBudget(32), 800)
  assert.ok(batchRowBudget(32) * 32 <= BATCH_TOTAL_CHARS + 1600)
})

test('任务回查的 preview 按总预算收口', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ id: String(index), outputPreview: 'y'.repeat(2000) }))
  const fitted = fitPreviewBudget(rows)
  assert.equal(fitted.length, 10)
  const total = fitted.reduce((sum, row) => sum + (row.outputPreview?.length ?? 0), 0)
  assert.ok(total <= 8000 + rows.length * marker.length)
  for (const row of fitted) assert.ok((row.outputPreview?.length ?? 0) <= 600)
})

test('预算常量与文档约定一致', () => {
  assert.equal(HISTORY_REPLY_CHARS, 12_000)
  assert.equal(TERMINAL_TOOL_CHARS, 12_000)
  assert.equal(TRACE_COMMAND_CHARS, 4_000)
})
