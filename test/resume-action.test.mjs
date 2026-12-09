import test from 'node:test'
import assert from 'node:assert/strict'
import { resumeAction } from '../src/client/resume-action.ts'

test('reconnect retries the existing service instead of opening the new-terminal overlay', () => {
  // FinOS login recovery used to route "reconnect" into the creation picker.
  assert.equal(resumeAction({ recovery: 'login', type: 'finos' }), 'reconnect')
  assert.equal(resumeAction({ recovery: 'pending', type: 'finos' }), 'reconnect')
  assert.equal(resumeAction({ recovery: undefined, type: 'finos' }), 'reconnect')
  assert.equal(resumeAction({ recovery: 'login', type: 'finos' }, () => false), 'reconnect')
})

test('only explicit credential or target recovery opens a repair dialog', () => {
  assert.equal(resumeAction({ recovery: 'password' }), 'repair')
  assert.equal(resumeAction({ recovery: 'container' }), 'repair')
  assert.equal(resumeAction({ trustChallenge: { key: 'host:22', fingerprint: 'SHA256:x' } }), 'repair')
  assert.equal(resumeAction({ recovery: 'pod', type: 'finos' }, row => row.recovery === 'pod' && row.type === 'finos'), 'repair')
})
