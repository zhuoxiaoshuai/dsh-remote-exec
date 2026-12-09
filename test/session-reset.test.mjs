import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

function fixture(t, options = {}) {
  let connects = 0
  const sessions = []
  const adapter = {
    kind: 'reset',
    async connect() {
      connects++
      const index = connects
      const session = fakeSession(options.exec ?? (async () => ({ output: `shell-${index}`, exitCode: 0 })))
      sessions.push(session)
      return session
    },
  }
  const service = new RemoteExecService(createContext(), { adapters: [adapter], ...options.config })
  service.ensureState({ id: 'a', endpoint: 'mock://a', adapter: 'reset' })
  t.after(() => service.dispose())
  return { service, sessions }
}

test('should mark sessionReset when the session is replaced between prepare and exec', async t => {
  const { service, sessions } = fixture(t)
  await service.connect('a')
  sessions[0].emitLifecycle({ type: 'closed', error: new Error('lost') })
  const result = await service.exec('a', 'pwd', { source: 'agent' })
  assert.equal(result.sessionReset, true)
  assert.equal(result.output, 'shell-2')
})

test('should not mark sessionReset when the same shell is reused', async t => {
  const { service } = fixture(t)
  await service.connect('a')
  await service.exec('a', 'pwd', { source: 'agent' })
  const again = await service.exec('a', 'pwd', { source: 'agent' })
  assert.equal('sessionReset' in again, false)
})

test('should mention shell reset in the timeout error when the command times out', async t => {
  const { service } = fixture(t, { exec: () => new Promise(() => {}), config: { execTimeoutMs: 1_000 } })
  await assert.rejects(service.exec('a', 'pwd', { source: 'agent' }), error => {
    assert.match(error.message, /timed out/)
    assert.match(error.message, /工作目录/)
    return true
  })
})

test('should keep the error unchanged when the failure happens before dispatch', async t => {
  const adapter = { kind: 'reset', async connect() { throw new Error('ECONNREFUSED: connect failed') } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  service.ensureState({ id: 'a', endpoint: 'mock://a', adapter: 'reset' })
  t.after(() => service.dispose())
  await assert.rejects(service.exec('a', 'pwd', { source: 'agent' }), error => {
    assert.match(error.message, /ECONNREFUSED/)
    assert.doesNotMatch(error.message, /工作目录/)
    return true
  })
})
