import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { SshHostTrust, fingerprintOf, parseKnownHosts } from '../src/ssh-host-trust.ts'

const dir = () => mkdtempSync(join(tmpdir(), 'remote-exec-known-hosts-'))

// 不依赖真实密钥：known_hosts 只按 base64 字节算指纹，用固定字节即可。
const rawA = Buffer.from('host-key-material-A')
const rawB = Buffer.from('host-key-material-B')
const keyA = fingerprintOf(rawA)
const keyB = fingerprintOf(rawB)
const line = (hosts, raw, type = 'ssh-ed25519') => `${hosts} ${type} ${raw.toString('base64')}`

function store(knownHosts, options = {}) {
  const root = dir()
  const knownPath = join(root, 'known_hosts')
  writeFileSync(knownPath, knownHosts)
  return new SshHostTrust(join(root, 'hosts.json'), { knownHostsPath: knownPath, ...options })
}

test('known_hosts 命中相同指纹：直接信任并落到本地存储', () => {
  const trust = store(`${line('example.com', rawA)}\n`)
  assert.equal(trust.verify('example.com\u000022\u0000root', keyA), true)
  assert.equal(trust.trustedFingerprint('example.com\u000022'), keyA)
})

test('known_hosts 非 22 端口按 [host]:port 匹配', () => {
  const trust = store(`${line('[example.com]:2222', rawA)}\n`)
  assert.equal(trust.verify('example.com\u00002222\u0000root', keyA), true)
})

test('known_hosts 指纹不一致：HOST_KEY_MISMATCH，不会被当成待确认', () => {
  const trust = store(`${line('example.com', rawA)}\n`)
  assert.throws(() => trust.verify('example.com\u000022\u0000root', keyB), /HOST_KEY_MISMATCH/)
  assert.equal(trust.pendingFingerprint('example.com\u000022'), undefined)
})

test('known_hosts 支持 |1| 哈希主机名', () => {
  const salt = Buffer.from('0123456789abcdef')
  const mac = createHmac('sha1', salt).update('example.com').digest()
  const hashed = `|1|${salt.toString('base64')}|${mac.toString('base64')}`
  const trust = store(`${line(hashed, rawA)}\n`)
  assert.equal(trust.verify('example.com\u000022\u0000root', keyA), true)
})

test('@revoked 命中即拒绝', () => {
  const trust = store(`@revoked ${line('example.com', rawA)}\n`)
  assert.throws(() => trust.verify('example.com\u000022\u0000root', keyA), /HOST_KEY_REVOKED/)
})

test('strict：未知主机直接拒绝，不静默信任', () => {
  const trust = store('', { policy: 'strict' })
  assert.throws(() => trust.verify('other.example\u000022\u0000root', keyA), /HOST_KEY_UNKNOWN/)
  assert.equal(trust.trustedFingerprint('other.example\u000022'), undefined)
})

test('tofu：未知主机仍然记录（与 accept-new 一致）', () => {
  const trust = store('')
  assert.equal(trust.verify('other.example\u000022\u0000root', keyA), true)
  assert.equal(trust.trustedFingerprint('other.example\u000022'), keyA)
})

test('known_hosts 缺失或不适用时不阻断 TOFU', () => {
  const trust = store('# 只有注释\n@cert-authority *.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAA\n')
  assert.equal(trust.verify('nobody.example\u000022\u0000root', keyA), true)
})

test('knownHostsPath: false 完全不读 known_hosts', () => {
  const trust = store(`${line('example.com', rawA)}\n`, { knownHostsPath: false, policy: 'strict' })
  // 若读了 known_hosts 就会被信任；关闭后 strict 必须拒绝。
  assert.throws(() => trust.verify('example.com\u000022\u0000root', keyA), /HOST_KEY_UNKNOWN/)
})

test('parseKnownHosts 跳过注释、证书行与残缺行', () => {
  const rows = parseKnownHosts([
    '# comment',
    '',
    '@cert-authority *.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5',
    'broken line',
    `${line('a.example,b.example', rawA)}`,
  ].join('\n'))
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].names, ['a.example', 'b.example'])
  assert.equal(rows[0].fingerprint, keyA)
  assert.equal(rows[0].revoked, false)
})