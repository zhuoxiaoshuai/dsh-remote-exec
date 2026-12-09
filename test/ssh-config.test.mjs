import assert from 'node:assert/strict'
import test from 'node:test'
import { applySshConfig, expandHome } from '../src/ssh-config.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'

const sample = `
Host dev
  HostName 10.0.0.10
  User dev
  IdentityFile ~/keys/id_ed25519
  ProxyJump bastion

Host bastion
  HostName 10.0.0.1
  Port 2222
  User jump
  IdentityFile ~/.ssh/bastion

Host multi
  HostName 10.0.0.3
  ProxyJump a,b

Host *
  User root
  Port 2222
`

test('ssh config alias fills unset defaults and expands one ProxyJump', () => {
  const resolved = applySshConfig({ host: 'dev', port: 22, user: 'root' }, sample)
  assert.equal(resolved.host, '10.0.0.10')
  assert.equal(resolved.user, 'dev')
  assert.equal(resolved.port, 2222)
  assert.equal(resolved.authKind, 'publickey')
  assert.equal(resolved.identityFile, join(homedir(), 'keys', 'id_ed25519'))
  assert.equal(resolved.jump.host, '10.0.0.1')
  assert.equal(resolved.jump.port, 2222)
  assert.equal(resolved.jump.user, 'jump')
  assert.equal(resolved.jump.identityFile, join(homedir(), '.ssh', 'bastion'))
})

test('explicit UI values are not replaced by ssh config', () => {
  const resolved = applySshConfig({
    host: 'dev', port: 22, user: 'keep', password: 'secret', authKind: 'password',
    jump: { host: 'direct-jump', port: 22, user: 'a', password: 'j' },
  }, sample)
  assert.equal(resolved.host, '10.0.0.10')
  assert.equal(resolved.user, 'keep')
  assert.equal(resolved.authKind, 'password')
  assert.equal(resolved.identityFile, undefined)
  assert.equal(resolved.jump.host, 'direct-jump')
  assert.equal(resolved.password, 'secret')
})

test('an empty password still takes a config IdentityFile', () => {
  const resolved = applySshConfig({ host: 'dev', port: 22, user: 'root', authKind: 'password' }, sample)
  assert.equal(resolved.authKind, 'publickey')
  assert.equal(resolved.identityFile, join(homedir(), 'keys', 'id_ed25519'))
})

test('a comma ProxyJump is rejected', () => {
  assert.throws(() => applySshConfig({ host: 'multi' }, sample), /一级跳板/)
})

test('ProxyJump aliases merge first-obtained values from Host * blocks', () => {
  const text = [
    'Host target',
    '  HostName 192.0.2.1',
    '  ProxyJump jump-alias',
    'Host jump-alias',
    '  HostName 192.0.2.2',
    'Host *',
    '  User shared-user',
    '  Port 2222',
    '  IdentityFile ~/keys/shared',
  ].join('\n')
  const resolved = applySshConfig({ host: 'target', port: 22, user: 'root' }, text)
  assert.deepEqual(resolved.jump, {
    host: '192.0.2.2', port: 2222, user: 'shared-user',
    identityFile: join(homedir(), 'keys', 'shared'), authKind: 'publickey',
  })
})

test('expandHome only rewrites a leading tilde', () => {
  assert.equal(expandHome('~'), homedir())
  assert.equal(expandHome('~/a'), join(homedir(), 'a'))
  assert.equal(expandHome('/tmp/key'), '/tmp/key')
})

test('unreadable personal config permits explicit addresses but never treats an unresolved short alias as a host', () => {
  const unreadable=()=>{throw Object.assign(new Error('fixture inaccessible'),{code:'EACCES'})}
  for(const host of ['127.0.0.1','[::1]','server.example.test','localhost']) {
    const input={host,port:2222,user:'admin',password:'fixture'}
    assert.deepEqual(applySshConfig(input,undefined,unreadable),input)
  }
  assert.throws(()=>applySshConfig({host:'dev',port:22,user:'root'},undefined,unreadable),/无法读取/)
  assert.equal(applySshConfig({host:'dev'},undefined,()=>{throw Object.assign(new Error(),{code:'ENOENT'})}).host,'dev')
})

test('ssh config accepts Key=Value, global defaults and ignores Match blocks', () => {
  const text = [
    'User=deploy',
    'Host web',
    '  HostName = 192.0.2.10',
    '  Port=2222',
    'Match host web exec "true"',
    '  User intruder',
    '  Port 9',
    'Host db',
    '  HostName 192.0.2.20',
  ].join('\n')
  const web = applySshConfig({ host: 'web', port: 22, user: 'root' }, text)
  assert.equal(web.host, '192.0.2.10')
  assert.equal(web.port, 2222)
  assert.equal(web.user, 'deploy')
  const db = applySshConfig({ host: 'db', port: 22, user: 'root' }, text)
  assert.equal(db.host, '192.0.2.20')
  assert.equal(db.port, 22)
  assert.equal(db.user, 'deploy')
  // Explicit UI values still win over the file.
  assert.equal(applySshConfig({ host: 'web', port: 2200, user: 'admin' }, text).user, 'admin')
  assert.equal(applySshConfig({ host: 'web', port: 2200, user: 'admin' }, text).port, 2200)
})
