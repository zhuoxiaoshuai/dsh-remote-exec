import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SshHostTrust } from '../src/ssh-host-trust.ts'

test('SSH host trust automatically persists the first key and rejects a changed key', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-trust-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'hosts.json')
  const trust = new SshHostTrust(path)
  assert.equal(trust.verify('host\u000022\u0000root', 'SHA256:first'), true)
  assert.equal(trust.pendingFingerprint('host\u000022\u0000root'), undefined)
  assert.equal(new SshHostTrust(path).verify('host\u000022\u0000root', 'SHA256:first'), true)
  const reloaded = new SshHostTrust(path)
  assert.equal(reloaded.verify('host\u000022\u0000root', 'SHA256:changed'), false)
  assert.equal(reloaded.isChanged('host\u000022\u0000root'), true)
})

test('legacy hex trust records preserve the exact trusted key in standard format', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-trust-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'hosts.json')
  const digest = createHash('sha256').update('previously confirmed key').digest()
  const standard = `SHA256:${digest.toString('base64').replace(/=+$/, '')}`
  writeFileSync(path, JSON.stringify({ version: 1, hosts: { existing: `SHA256:${digest.toString('hex')}` } }))
  const trust = new SshHostTrust(path)
  assert.equal(trust.verify('existing', standard), true)
  assert.equal(trust.isChanged('existing'), false)
  assert.equal(trust.verify('existing', 'SHA256:different'), false)
  assert.equal(trust.isChanged('existing'), true)
  trust.verify('another', 'SHA256:new')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).hosts.existing, standard)
  assert.equal(new SshHostTrust(path).verify('existing', standard), true)
})

test('failed persistence does not trust a key in memory and damaged files are not replaced', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-trust-failure-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const blocker = join(dir, 'file')
  writeFileSync(blocker, 'not a directory')
  const trust = new SshHostTrust(join(blocker, 'hosts.json'))
  assert.throws(() => trust.verify('host', 'SHA256:first'))
  assert.throws(() => trust.verify('host', 'SHA256:first'))
  const damaged = join(dir, 'hosts.json')
  writeFileSync(damaged, '{broken')
  assert.throws(() => new SshHostTrust(damaged).verify('host', 'SHA256:first'), /Could not read/)
  assert.equal(readFileSync(damaged, 'utf8'), '{broken')
})
