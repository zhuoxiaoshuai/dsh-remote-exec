import assert from 'node:assert/strict'
import test from 'node:test'
import { Config } from '../src/index.ts'

test('public schema defaults without overlay fields', () => {
  const config = Config({})
  assert.equal(config.commandPolicy, 'blacklist')
  assert.equal(config.allowTerminalInput, true)
  assert.deepEqual(Object.keys(config).sort(), [
    'allowTerminalInput', 'commandPolicy', 'dangerousPatterns', 'denyPatterns',
    'execTimeoutMs', 'maxOutputChars', 'readOnlyPatterns',
  ])
})
