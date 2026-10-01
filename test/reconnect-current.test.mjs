import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ConnectionStore } from '../src/connection-store.ts'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

const policy = compileCommandPolicy({ policy: 'blacklist' })
const agent = {}

function recordingSession() {
  const session = fakeSession()
  session.inputs = []
  session.input = data => session.inputs.push(data)
  return session
}

test('SSH exec reconnects the same service after the transport drops', async t => {
  const sessions = []
  const adapter = { kind: 'ssh', async connect() { const next = recordingSession(); sessions.push(next); return next } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  const ssh = await service.createSsh({ host: 'host.test', password: 'secret' })
  sessions[0].emitLifecycle({ type: 'closed', error: new Error('lost') })
  assert.equal(service.statusOf(ssh.id), 'offline')
  await service.exec(ssh.id, 'pwd', { source: 'agent' })
  assert.equal(service.list().filter(row => row.type === 'ssh').length, 1)
  assert.equal(service.statusOf(ssh.id), 'online')
  assert.match(service.terminalTailOf(ssh.id), /建立新 Shell/)
  const typed = await service.createSsh({ host: 'other.test', password: 'secret' })
  const lease = service.acquire(typed.id, agent)
  sessions.at(-1).emitLifecycle({ type: 'closed', error: new Error('lost') })
  await service.agentInput(typed.id, lease, 'ls', true)
  assert.deepEqual(sessions.at(-1).inputs, ['ls\r'])
  assert.equal(service.statusOf(typed.id), 'online')
})

test('remote_connect reuses an offline SSH record, creates after a transport failure, and stops for a missing password', async t => {
  let live
  let fails = 0
  const adapter = { kind: 'ssh', async connect() { if (fails > 0) { fails -= 1; throw new Error('CONNECTION_REFUSED') } live = fakeSession(); return live } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  const tools = createToolHandlers({}, service, policy)
  const first = await tools.remote_connect({ host: 'Host.TEST', user: 'ops', password: 'secret' }, { agent })
  assert.equal(first.reused, false)
  live.emitLifecycle({ type: 'closed', error: new Error('lost') })
  const again = await tools.remote_connect({ host: 'host.test', user: 'ops' }, { agent })
  assert.equal(again.reused, true)
  assert.equal(again.id, first.id)
  assert.equal(service.list().length, 1)

  live.emitLifecycle({ type: 'closed', error: new Error('lost') })
  fails = 1
  const created = await tools.remote_connect({ host: 'host.test', user: 'ops', password: 'secret' }, { agent })
  assert.equal(created.reused, false)
  assert.notEqual(created.id, first.id)
  assert.equal(service.list().length, 2)

  live.emitLifecycle({ type: 'closed', error: new Error('lost') })
  fails = 0
  adapter.connect = async () => { throw new Error('HOST_KEY_CHANGED: fingerprint') }
  await assert.rejects(tools.remote_connect({ host: 'host.test', user: 'ops' }, { agent }), /不要另开终端/)
  assert.equal(service.list().length, 2)

  const dir = mkdtempSync(join(tmpdir(), 'reconnect-password-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ConnectionStore('password', dir)
  store.save([{ id: 'saved', name: 'saved', type: 'ssh', host: 'locked.test', port: 22, user: 'ops', passwordAuth: true }])
  const locked = new RemoteExecService(createContext(), { store, adapters: [{ kind: 'ssh', async connect() { return fakeSession() } }] })
  t.after(() => locked.dispose())
  locked.activate({}, true)
  for (let i = 0; i < 200 && locked.statusOf('saved') !== 'error'; i++) await delay(5)
  assert.equal(locked.list()[0].recovery, 'password')
  const lockedTools = createToolHandlers({}, locked, policy)
  await assert.rejects(lockedTools.remote_connect({ host: 'locked.test', user: 'ops' }, { agent }), /不要另开终端/)
  assert.equal(locked.list().length, 1)
})
