import assert from 'node:assert/strict'
import test from 'node:test'
import { Config } from '../src/index.ts'

test('public schema defaults without overlay fields', () => {
  const config = Config({})
  assert.equal(config.allowTerminalInput, true)
  assert.deepEqual(Object.keys(config).sort(), [
    'allowTerminalInput', 'denyPatterns', 'execTimeoutMs', 'maxOutputChars',
  ])
})

test('numeric defaults and lower bounds are pinned', () => {
  assert.equal(Config({}).execTimeoutMs, 120_000)
  assert.equal(Config({}).maxOutputChars, 4_000)
  assert.throws(() => Config({ execTimeoutMs: 999 }), /execTimeoutMs/)
  assert.throws(() => Config({ maxOutputChars: 999 }), /maxOutputChars/)
})

test('deny patterns default empty and accept configuration', () => {
  assert.deepEqual(Config({}).denyPatterns, [])
  assert.deepEqual(Config({ denyPatterns: ['^forbidden$'] }).denyPatterns, ['^forbidden$'])
})
