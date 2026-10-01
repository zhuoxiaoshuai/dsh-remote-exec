import assert from 'node:assert/strict'
import test from 'node:test'
import { CommandHistory } from '../src/command-history.ts'

test('history records original commands, completion revisions and independent output ranges', () => {
  const h = new CommandHistory()
  const entry = h.add({ source: 'agent', kind: 'command', text: 'pwd', purpose: 'check cwd', status: 'running', runId: 'run', outputStart: 12, outputEnd: 12 })
  const first = h.read()
  h.finish(entry, 'completed', 29, 3)
  const update = h.read(first.cursor)
  assert.equal(update.entries.length, 1)
  assert.equal(update.entries[0].runId, 'run')
  assert.equal(update.entries[0].exitCode, 3)
  assert.equal(update.entries[0].purpose, 'check cwd')
  assert.equal(update.entries[0].outputStart, 12)
  assert.equal(update.entries[0].outputEnd, 29)
  assert.deepEqual(h.read(), h.read())
})
test('history bounds both entry count and retained characters with explicit gaps', () => {
  const h = new CommandHistory()
  for (let i = 0; i < 510; i++) h.add({ source: 'human', kind: 'input', status: 'unknown', outputStart: i, outputEnd: i })
  assert.equal(h.read(0).gap, true)
  assert.ok(h.read(0).entries.length <= 500)
  for (let i = 0; i < 10; i++) h.add({ source: 'agent', kind: 'command', text: 'x'.repeat(40000), status: 'completed', outputStart: i, outputEnd: i })
  const result = h.read(0)
  assert.equal(result.gap, true)
  assert.ok(JSON.stringify(result.entries).length <= 50000)
  assert.throws(() => h.read(-1), /Invalid/)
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
