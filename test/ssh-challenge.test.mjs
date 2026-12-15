import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RemoteExecService } from '../src/service.ts'
import { fakeSession } from './helpers/session.mjs'
import { SshHostTrust } from '../src/ssh-host-trust.ts'
import { createContext } from './helpers/context.mjs'

test('SSH trust confirmation is bound to the current failed connection attempt and fingerprint', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'ssh-challenge-'))
  const trust = new SshHostTrust(join(directory, 'hosts.json'), { knownHostsPath: false })
  trust.verify('host.test\u000022', 'SHA256:first')
  let initial = true
  const service = new RemoteExecService(createContext(), { sshTrust: trust, adapters: [{ kind: 'ssh', async connect(_endpoint, _signal, options) {
    if (initial) return fakeSession()
    assert.equal(options.verifyHostKey('SHA256:changed'), false)
    throw new Error('HOST_KEY_CHANGED')
  } }] })
  t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }) })
  const { id } = await service.createSsh({ host: 'host.test', user: 'ops', skipConfig: true })
  await service.close(id); initial = false
  await assert.rejects(service.connect(id))
  const first = service.sshTrustChallenge(id)
  assert.ok(first.challengeId); assert.equal(first.fingerprint, 'SHA256:changed')
  assert.deepEqual(service.sshTrustChallenge(id), first)
  await assert.rejects(service.connect(id))
  assert.throws(() => service.confirmSshHost(id, first.fingerprint, first), /CHALLENGE_STALE/)
  const second = service.sshTrustChallenge(id)
  assert.notEqual(first.challengeId, second.challengeId)
  assert.throws(() => service.confirmSshHost(id, 'SHA256:other', second), /CHALLENGE_STALE/)
  service.confirmSshHost(id, second.fingerprint, second)
  assert.equal(service.sshTrustChallenge(id), undefined)
  assert.equal(trust.verify('host.test\u000022', 'SHA256:changed'), true)
})

function changedService(directory, username, received) {
  const trust = new SshHostTrust(join(directory, 'hosts.json'), { knownHostsPath: false })
  trust.verify(`host.test\u000022\u0000${username}`, 'SHA256:old')
  const service = new RemoteExecService(createContext(), { sshTrust: trust, adapters: [{ kind: 'ssh', async connect(_endpoint, _signal, options) {
    assert.equal(options.verifyHostKey(received), false)
    throw new Error('HOST_KEY_UNTRUSTED: Target')
  } }] })
  return { trust, service }
}

test('fingerprint change carries the known and received fingerprints for the form', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'ssh-challenge-'))
  const { service } = changedService(directory, 'ops', 'SHA256:new')
  t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }) })
  await assert.rejects(service.testSsh({ host: 'host.test', user: 'ops', skipConfig: true }), error => {
    assert.match(error.message, /HOST_KEY_CHANGED/)
    assert.deepEqual(error.hostKey, { hop: 'target', host: 'host.test', port: 22, user: 'ops', known: 'SHA256:old', received: 'SHA256:new' })
    return true
  })
})

test('form-side trust rejects a fingerprint that is not the current pending value', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'ssh-challenge-'))
  const { trust, service } = changedService(directory, 'ops', 'SHA256:new')
  t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }) })
  await assert.rejects(service.testSsh({ host: 'host.test', user: 'ops', skipConfig: true }), /HOST_KEY_CHANGED/)
  const key = 'host.test\u000022\u0000ops'
  assert.throws(() => service.trustSshHost('host.test', 22, 'ops', 'SHA256:forged'), /HOST_CHALLENGE_STALE/)
  assert.equal(trust.trustedFingerprint(key), 'SHA256:old')
  assert.equal(trust.pendingFingerprint(key), 'SHA256:new')
  service.trustSshHost('host.test', 22, 'ops', 'SHA256:new')
  assert.equal(trust.trustedFingerprint(key), 'SHA256:new')
  assert.equal(trust.pendingFingerprint(key), undefined)
  assert.equal(trust.verify(key, 'SHA256:new'), true)
})

test('form-side trust rejects a host that was never challenged', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'ssh-challenge-'))
  const trust = new SshHostTrust(join(directory, 'hosts.json'), { knownHostsPath: false })
  const service = new RemoteExecService(createContext(), { sshTrust: trust })
  t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }) })
  assert.throws(() => service.trustSshHost('other.test', 22, 'ops', 'SHA256:' + 'A'.repeat(43)), /HOST_CHALLENGE_STALE/)
})

test('a changed jump host reports the jump identity and old fingerprint', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'ssh-challenge-'))
  const trust = new SshHostTrust(join(directory, 'hosts.json'), { knownHostsPath: false })
  trust.verify('jump.test\u00002222\u0000jumper', 'SHA256:jump-old')
  const service = new RemoteExecService(createContext(), { sshTrust: trust, adapters: [{ kind: 'ssh', async connect(_endpoint, _signal, options) {
    assert.equal(options.jump.options.verifyHostKey('SHA256:jump-new'), false)
    throw new Error('HOST_KEY_UNTRUSTED: Jump')
  } }] })
  t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }) })
  await assert.rejects(service.testSsh({ host: 'host.test', user: 'ops', skipConfig: true, jump: { host: 'jump.test', port: 2222, user: 'jumper' } }), error => {
    assert.deepEqual(error.hostKey, { hop: 'jump', host: 'jump.test', port: 2222, user: 'jumper', known: 'SHA256:jump-old', received: 'SHA256:jump-new' })
    return true
  })
  assert.throws(() => service.trustSshHost('jump.test', 2222, 'jumper', 'SHA256:forged'), /HOST_CHALLENGE_STALE/)
  service.trustSshHost('jump.test', 2222, 'jumper', 'SHA256:jump-new')
  assert.equal(trust.trustedFingerprint('jump.test\u00002222\u0000jumper'), 'SHA256:jump-new')
})
