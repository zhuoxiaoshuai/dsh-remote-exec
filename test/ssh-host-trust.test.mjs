import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SshHostTrust } from '../src/ssh-host-trust.ts'

test('SSH host trust automatically persists the first key and rejects a changed key', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-trust-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'hosts.json')
  const trust = new SshHostTrust(path, { knownHostsPath: false })
  assert.equal(trust.verify('host\u000022\u0000root', 'SHA256:first'), true)
  assert.equal(trust.pendingFingerprint('host\u000022\u0000root'), undefined)
  assert.equal(new SshHostTrust(path, { knownHostsPath: false }).verify('host\u000022\u0000root', 'SHA256:first'), true)
  const reloaded = new SshHostTrust(path, { knownHostsPath: false })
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
  const trust = new SshHostTrust(path, { knownHostsPath: false })
  assert.equal(trust.verify('existing', standard), true)
  assert.equal(trust.isChanged('existing'), false)
  assert.equal(trust.verify('existing', 'SHA256:different'), false)
  assert.equal(trust.isChanged('existing'), true)
  trust.verify('another', 'SHA256:new')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).hosts.existing, standard)
  assert.equal(new SshHostTrust(path, { knownHostsPath: false }).verify('existing', standard), true)
})

test('failed persistence does not trust a key in memory and damaged files are not replaced', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-trust-failure-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const blocker = join(dir, 'file')
  writeFileSync(blocker, 'not a directory')
  const trust = new SshHostTrust(join(blocker, 'hosts.json'), { knownHostsPath: false })
  assert.throws(() => trust.verify('host', 'SHA256:first'))
  assert.throws(() => trust.verify('host', 'SHA256:first'))
  const damaged = join(dir, 'hosts.json')
  writeFileSync(damaged, '{broken')
  assert.throws(() => new SshHostTrust(damaged, { knownHostsPath: false }).verify('host', 'SHA256:first'), /Could not read/)
  assert.equal(readFileSync(damaged, 'utf8'), '{broken')
})

test('host identity is shared across users and conflicting legacy user keys fail closed', t => {
  const dir=mkdtempSync(join(tmpdir(),'ssh-trust-users-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'hosts.json'), trust=new SshHostTrust(path, { knownHostsPath: false })
  assert.equal(trust.verify('Host\u000022\u0000alice','SHA256:first'),true)
  assert.equal(trust.verify('host\u000022\u0000bob','SHA256:changed'),false)
  assert.equal(trust.isChanged('host\u000022'),true)
  trust.confirm('host\u000022\u0000bob','SHA256:changed')
  assert.equal(trust.verify('host\u000022\u0000alice','SHA256:changed'),true)
  writeFileSync(path,JSON.stringify({version:1,hosts:{'host\u000022\u0000alice':'SHA256:a','host\u000022\u0000bob':'SHA256:b'}}))
  assert.throws(()=>new SshHostTrust(path, { knownHostsPath: false }).verify('host\u000022','SHA256:a'),/Conflicting/)
})

test('removing a host is atomic and never replaces an unreadable trust file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-trust-remove-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'hosts.json')
  const trust = new SshHostTrust(path, { knownHostsPath: false })
  trust.verify('a\u000022', 'SHA256:a')
  trust.verify('b\u000022', 'SHA256:b')
  trust.remove('A\u000022\u0000root')
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).hosts, { 'b\u000022': 'SHA256:b' })
  assert.equal(new SshHostTrust(path, { knownHostsPath: false }).trustedFingerprint('a\u000022'), undefined)
  assert.deepEqual(readdirSync(dir), ['hosts.json'])
  writeFileSync(path, '{broken')
  assert.throws(() => new SshHostTrust(path, { knownHostsPath: false }).remove('b\u000022'), /Could not read/)
  assert.equal(readFileSync(path, 'utf8'), '{broken')
})
