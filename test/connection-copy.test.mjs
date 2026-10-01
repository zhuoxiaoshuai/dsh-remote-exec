import assert from 'node:assert/strict'
import test from 'node:test'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'
import { RemoteExecService } from '../src/service.ts'
import { connectionText, canClone } from '../src/client/connection-text.ts'

test('cloning an SSH terminal reuses host credentials and stays independent', async t => {
  let connects = 0
  const adapter = { kind: 'ssh', async connect() { connects++; return fakeSession() } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  const original = await service.createSsh({ host: 'host.test', port: 2222, user: 'ops', password: 'secret' })
  const clone = await service.cloneService(original.id)
  assert.notEqual(clone.id, original.id)
  assert.equal(connects, 2)
  assert.equal(clone.type, 'ssh')
  assert.equal(clone.host, 'host.test')
  assert.equal(clone.port, 2222)
  assert.equal(clone.user, 'ops')
  // A clone is a full peer, so closing the original leaves it alive.
  await service.closeService(original.id)
  assert.equal(service.statusOf(clone.id), 'online')
})

test('a cloned SSH name does not accumulate sequence suffixes', async t => {
  const adapter = { kind: 'ssh', async connect() { return fakeSession() } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  const original = await service.createSsh({ host: 'host.test', user: 'ops', password: 'secret', name: 'staging' })
  const second = await service.cloneService(original.id)
  const third = await service.cloneService(second.id)
  assert.equal(second.name, 'staging · 2')
  assert.equal(third.name, 'staging · 3')
})

test('cloning an unknown service reports instead of connecting', async t => {
  const adapter = { kind: 'ssh', async connect() { return fakeSession() } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  await assert.rejects(service.cloneService('nope'), /unknown service/)
})

test('a key-based SSH session clones without a stored password', async t => {
  const seen = []
  const adapter = { kind: 'ssh', async connect(endpoint, signal, options) { seen.push(options); return fakeSession() } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  t.after(() => service.dispose())
  const original = await service.createSsh({ host: 'host.test', user: 'ops' })
  const clone = await service.cloneService(original.id)
  assert.notEqual(clone.id, original.id)
  assert.equal(clone.type, 'ssh')
  // Both connects asked for default keys; the clone never invented a password.
  assert.equal(seen.length, 2)
  for (const options of seen) assert.equal(options.password, undefined)
})

test('the connection summary carries identifiers but never a secret', async () => {
  const ssh = { id: 'ssh-1', name: 'staging', type: 'ssh', host: 'host.test', port: 2222, user: 'ops' }
  const text = connectionText(ssh)
  assert.match(text, /SSH/)
  assert.match(text, /host\.test/)
  assert.match(text, /2222/)
  assert.match(text, /ops/)
  assert.doesNotMatch(text, /password|secret|token/i)

})

test('an unknown target is not offered as cloneable', async () => {
  assert.equal(canClone({ id: 'a', type: 'ssh', host: 'host.test' }), true)
  assert.equal(canClone({ id: 'b', type: 'ssh' }), false)
  assert.equal(canClone({ id: 'c', type: 'other' }), false)
  assert.equal(canClone({ id: 'e' }), false)
})

test('duplicate clone request IDs reuse one new Shell and cannot target another source', async t => {
  let connects = 0
  const service = new RemoteExecService(createContext(), { adapters: [{ kind:'ssh', async connect() { connects++; return fakeSession() } }] })
  t.after(() => service.dispose())
  const original = await service.createSsh({host:'host.test'})
  const [a,b] = await Promise.all([service.cloneService(original.id,undefined,undefined,'request'),service.cloneService(original.id,undefined,undefined,'request')])
  assert.equal(a.id,b.id); assert.equal(connects,2)
  assert.equal((await service.cloneService(original.id,undefined,undefined,'request')).id,a.id)
  await assert.rejects(service.cloneService(a.id,undefined,undefined,'request'),/其他连接/)
})
