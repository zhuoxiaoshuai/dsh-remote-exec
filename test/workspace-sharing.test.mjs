import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectionStore } from '../src/connection-store.ts'
import { RemoteExecService } from '../src/service.ts'
// 临时目录放在系统临时区，跑测试不弄脏工作区。
const tempRoot = prefix => mkdtempSync(join(tmpdir(), `dsh-remote-${prefix}-`))
const row = (id, host = 'one.test') => ({ id, name: id, type: 'ssh', host, port: 22, user: 'root', passwordAuth: false })
test('workspace merges legacy IDs without merging endpoints and does not resurrect deleted rows', t => {
  const root = tempRoot('workspace')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'connections'))
  for (const [conversationId, connections] of [['a', [row('same'), row('other')]], ['b', [row('same', 'two.test')]]]) {
    writeFileSync(join(root, 'connections', conversationId + '.json'), JSON.stringify({ version: 1, conversationId, connections }))
  }
  const store = new ConnectionStore('workspace', join(root, 'workspace'))
  assert.equal(store.load().length, 3)
  assert.equal(Object.keys(JSON.parse(readFileSync(join(root, 'workspace', 'migration.json'))).mappings).length, 3)
  store.save([])
  assert.deepEqual(new ConnectionStore('workspace', join(root, 'workspace')).load(), [])
})
test('activating and hiding a workspace never opens saved connections', async t => {
  let connections = 0
  const service = new RemoteExecService({ emit() {} }, {
    store: { load: () => [row('one')], migrationWarnings: [], save() {} },
    adapters: [{ kind: 'ssh', async connect() { connections++; throw new Error('unexpected connect') } }],
  })
  t.after(() => service.dispose())
  service.activate({}, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(connections, 0)
  assert.equal(service.list()[0].status, 'offline')
})

test('migration upgrades old warning markers and isolates malformed records', t => {
  const root = tempRoot('migration')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'connections')); mkdirSync(join(root, 'workspace'))
  writeFileSync(join(root, 'connections', 'mixed.json'), JSON.stringify({ version: 1, conversationId: 'old', connections: [null, row('valid'), { id: 'cloud', name: 'cloud', type: 'fixture' }] }))
  writeFileSync(join(root, 'workspace', 'migration.json'), JSON.stringify({ version: 1, mappings: {}, warnings: ['old warning'] }))
  const store = new ConnectionStore('workspace', join(root, 'workspace'))
  const codec = { decode: value => value, encode: value => value }
  store.registerCodec('fixture', codec)
  assert.equal(store.load().length, 2); assert.equal(store.migrationWarnings.length, 1)
  assert.doesNotMatch(store.migrationWarnings[0], /old warning/)
  assert.equal(JSON.parse(readFileSync(join(root, 'workspace', 'migration.json'))).version, 2)
  rmSync(join(root, 'workspace', 'migration.json'))
  assert.equal(store.load().length, 2)
  store.save([]); assert.equal(store.load().length, 0)
})
test('undecodable current rows block later saves without erasing the original file', t => {
  const root = tempRoot('invalid-row')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'workspace'))
  const path = join(root, 'workspace', 'connections.json')
  const original = JSON.stringify({ version: 1, conversationId: 'workspace', connections: [row('valid'), null] })
  writeFileSync(path, original)
  const store = new ConnectionStore('workspace', join(root, 'workspace'))
  assert.deepEqual(store.load().map(item => item.id), ['valid'])
  assert.equal(store.migrationWarnings.length, 1)
  assert.throws(() => store.save([row('valid')]), /原文件已保留/)
  assert.equal(readFileSync(path, 'utf8'), original)
})

test('corrupt workspace connections block migration writes', t => {
  const root = tempRoot('corrupt')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'workspace'))
  const path = join(root, 'workspace', 'connections.json'); writeFileSync(path, 'broken')
  const store = new ConnectionStore('workspace', join(root, 'workspace'))
  assert.throws(() => store.load()); assert.throws(() => store.save([]))
  assert.equal(readFileSync(path, 'utf8'), 'broken')
})
