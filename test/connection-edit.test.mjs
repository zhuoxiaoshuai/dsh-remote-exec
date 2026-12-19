import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectionStore } from '../src/connection-store.ts'
import { RemoteExecService } from '../src/service.ts'
import { SshSessionPicker } from '../src/client/session-picker.ts'
import { DockerSessionPicker, dockerListKey } from '../src/client/docker-picker.ts'
import { connectionEditParams, formSecrets } from '../src/client/connection-edit.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

const saved = { id: 'one', name: 'one', type: 'ssh', host: 'host.test', port: 22, user: 'ops', passwordAuth: false }

const tick = () => new Promise(resolve => setImmediate(resolve))
/** 自动重连是异步的：轮询到条件成立再断言，失败时给出明确信号。 */
async function settle(predicate = () => true, message = 'condition not reached') {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return
    await tick()
  }
  assert.fail(message)
}

/** 在线 SSH 连接夹具：记录目标端点、会话关闭状态与执行次数。 */
function sshFixture(t, connectImpl) {
  const dir = mkdtempSync(join(tmpdir(), 'connection-restart-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ConnectionStore('workspace', dir)
  store.save([{ ...saved, host: 'old.test' }])
  const endpoints = []
  const sessions = []
  let connects = 0
  const adapter = { kind: 'ssh', async connect(endpoint) {
    const index = connects++
    endpoints.push(new URL(endpoint).hostname)
    const session = connectImpl ? await connectImpl(index) : fakeSession()
    const close = session.close
    session.closed = false
    session.close = async () => { session.closed = true; await close() }
    sessions.push(session)
    return session
  } }
  const service = new RemoteExecService(createContext(), { store, adapters: [adapter] })
  t.after(() => service.dispose())
  return { service, store, endpoints, sessions, connects: () => connects }
}

function fixture(t, rows = [saved]) {
  const dir = mkdtempSync(join(tmpdir(), 'connection-edit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ConnectionStore('workspace', dir)
  store.save(rows)
  const ctx = createContext()
  const service = new RemoteExecService(ctx, { store })
  t.after(() => service.dispose())
  return { ctx, service, store, revision: () => service.treeSnapshot().tree.revision }
}

const rootIds = service => service.treeSnapshot().tree.roots
  .filter(node => node.kind === 'connection')
  .map(node => node.serviceId)

test('should edit jump host configuration on Docker-over-SSH connections', t => {
  const { service, store } = fixture(t, [
    { id: 'remote', type: 'docker', name: '远端容器', host: 'host.test', port: 22, user: 'ops', passwordAuth: false, containerId: 'b'.repeat(64), containerName: 'db' },
  ])
  service.treeRequest('updateConnection', {
    id: 'remote', name: '远端容器', host: 'host.test', port: 22, user: 'ops', authKind: 'default',
    jumpEnabled: true, jump: { host: 'jump.test', port: 2222, user: 'jump', authKind: 'publickey', identityFile: '/keys/jump' },
  })
  assert.deepEqual(service.connectionOf('remote').jump, { host: 'jump.test', port: 2222, user: 'jump', authKind: 'publickey', identityFile: '/keys/jump' })
  assert.deepEqual(store.load()[0].jump, service.connectionOf('remote').jump)
})

test('should delete a folder with more than 64 child connections', async t => {
  const rows = Array.from({ length: 65 }, (_, index) => ({ ...saved, id: `one-${index}`, name: `one-${index}` }))
  const { service, store } = fixture(t, rows)
  service.treeRequest('createFolder', { expectedRevision: service.treeSnapshot().tree.revision, parentId: null, name: '批量' })
  const folder = service.treeSnapshot().tree.roots.find(node => node.kind === 'folder')
  for (let offset = 0; offset < rows.length; offset += 64) {
    service.treeRequest('move', {
      nodes: rows.slice(offset, offset + 64).map(row => ({ kind: 'connection', serviceId: row.id })), parentId: folder.id, before: null,
      expectedRevision: service.treeSnapshot().tree.revision,
    })
  }
  const result = await service.treeRequest('deleteFolder', { expectedRevision: service.treeSnapshot().tree.revision, id: folder.id, withChildren: true })
  assert.deepEqual(result.tree.roots, [])
  assert.equal(store.load().length, 0)
  assert.equal(service.list().length, 0)
})

test('should clone a saved connection as an offline record right after the original', t => {
  const { ctx, service, store } = fixture(t)
  service.treeRequest('cloneConnection', { id: 'one' })
  const ids = rootIds(service)
  assert.equal(ids.length, 2)
  const copyId = ids[1]
  assert.notEqual(copyId, 'one')
  const copy = service.connectionOf(copyId)
  assert.equal(copy.name, 'one · 副本')
  assert.equal(copy.host, 'host.test')
  assert.equal(copy.port, 22)
  assert.equal(copy.user, 'ops')
  assert.equal(store.load().length, 2)
  assert.equal(service.list().find(row => row.id === copyId)?.status, 'offline')
  assert.ok(ctx.events.some(event => event.name === 'remote-exec/roster'))
})

test('should promote child records when only the folder is deleted', t => {
  const { service, store } = fixture(t)
  service.treeRequest('createFolder', { expectedRevision: service.treeSnapshot().tree.revision, parentId: null, name: '生产' })
  const folder = service.treeSnapshot().tree.roots.find(node => node.kind === 'folder')
  service.treeRequest('move', {
    nodes: [{ kind: 'connection', serviceId: 'one' }], parentId: folder.id, before: null,
    expectedRevision: service.treeSnapshot().tree.revision,
  })
  const result = service.treeRequest('deleteFolder', { expectedRevision: service.treeSnapshot().tree.revision, id: folder.id })
  assert.equal(result.tree.roots.some(node => node.kind === 'folder'), false)
  assert.deepEqual(rootIds(service), ['one'])
  assert.equal(store.load().length, 1, '只删分组不删除连接记录')
})

test('should remove child records when the folder is deleted with its children', async t => {
  const { service, store } = fixture(t)
  service.treeRequest('createFolder', { expectedRevision: service.treeSnapshot().tree.revision, parentId: null, name: '生产' })
  const folder = service.treeSnapshot().tree.roots.find(node => node.kind === 'folder')
  service.treeRequest('move', {
    nodes: [{ kind: 'connection', serviceId: 'one' }], parentId: folder.id, before: null,
    expectedRevision: service.treeSnapshot().tree.revision,
  })
  const result = await service.treeRequest('deleteFolder', { expectedRevision: service.treeSnapshot().tree.revision, id: folder.id, withChildren: true })
  assert.deepEqual(result.tree.roots, [])
  assert.equal(store.load().length, 0, '连同子项删除要一并清理记录，避免 reconcile 重新挂回')
  assert.equal(service.list().length, 0)
})

test('should clone into the same folder and keep appending a numbered suffix on repeat', t => {
  const { service } = fixture(t)
  service.treeRequest('createFolder', { expectedRevision: service.treeSnapshot().tree.revision, parentId: null, name: '生产' })
  const folder = service.treeSnapshot().tree.roots.find(node => node.kind === 'folder')
  service.treeRequest('move', {
    nodes: [{ kind: 'connection', serviceId: 'one' }],
    parentId: folder.id,
    before: null,
    expectedRevision: service.treeSnapshot().tree.revision,
  })
  service.treeRequest('cloneConnection', { id: 'one' })
  service.treeRequest('cloneConnection', { id: 'one' })
  const children = service.treeSnapshot().tree.roots.find(node => node.id === folder.id).children
    .filter(node => node.kind === 'connection')
    .map(node => node.serviceId)
  assert.equal(children.length, 3)
  assert.equal(children[0], 'one', '原连接仍是锚点')
  const names = children.slice(1).map(id => service.connectionOf(id).name)
  assert.deepEqual(names, ['one · 副本 2', 'one · 副本'])
})

test('should reject cloning an unknown or unsupported connection', t => {
  const { service } = fixture(t)
  assert.throws(() => service.treeRequest('cloneConnection', { id: 'missing' }), /TREE_NODE_NOT_FOUND/)
})

test('should update the saved record in place without touching the tree revision', t => {
  const { service, store } = fixture(t)
  const revision = service.treeSnapshot().tree.revision
  service.treeRequest('updateConnection', { id: 'one', name: '生产库', host: '10.0.0.8', port: 2200, user: 'deploy', authKind: 'publickey', identityFile: '/keys/prod' })
  const row = service.connectionOf('one')
  assert.equal(row.name, '生产库')
  assert.equal(row.baseName, '生产库')
  assert.equal(row.host, '10.0.0.8')
  assert.equal(row.port, 2200)
  assert.equal(row.user, 'deploy')
  assert.equal(row.authKind, 'publickey')
  assert.equal(row.identityFile, '/keys/prod')
  assert.equal(row.passwordAuth, false)
  assert.equal(store.load()[0].host, '10.0.0.8')
  assert.equal(store.load()[0].identityFile, '/keys/prod')
  const listed = service.list().find(item => item.id === 'one')
  assert.equal(listed.name, '生产库')
  assert.equal(listed.host, '10.0.0.8')
  assert.equal(service.treeSnapshot().tree.revision, revision, '编辑配置不应推进树 revision')
})

test('should require an identity file when switching to publickey auth', t => {
  const { service, store } = fixture(t)
  assert.throws(() => service.treeRequest('updateConnection', { id: 'one', name: 'one', host: 'host.test', port: 22, user: 'ops', authKind: 'publickey' }), /请填写私钥文件路径/)
  assert.equal(store.load()[0].authKind, undefined)
})

test('should clear publickey leftovers when switching back to default keys', t => {
  const { service } = fixture(t, [{ ...saved, authKind: 'publickey', identityFile: '/keys/old' }])
  service.treeRequest('updateConnection', { id: 'one', name: 'one', host: 'host.test', port: 22, user: 'ops', authKind: 'default' })
  const row = service.connectionOf('one')
  assert.equal(row.authKind, undefined)
  assert.equal(row.identityFile, undefined)
})

test('should include editable details in the tree snapshot without any credential', t => {
  const { service } = fixture(t)
  const snapshot = service.treeRequest('get', {})
  const details = snapshot.connections.find(item => item.id === 'one')
  assert.equal(details.host, 'host.test')
  assert.equal(details.port, 22)
  assert.equal(details.user, 'ops')
  assert.equal(details.authKind, undefined)
  assert.equal('password' in details, false)
  assert.equal('secret' in details, false)
})

test('docker container list identity includes every jump connection field', () => {
  const base = { host: 'host.test', port: 22, user: 'ops', authKind: 'password', jump: { host: 'jump.test', port: 2222, user: 'jump', authKind: 'publickey', identityFile: '/jump-key' } }
  const key = dockerListKey(base, false)
  assert.equal(dockerListKey(base, true), 'local')
  for (const patch of [
    { jump: { ...base.jump, port: 2200 } },
    { jump: { ...base.jump, user: 'other' } },
    { jump: { ...base.jump, authKind: 'password' } },
    { jump: { ...base.jump, identityFile: '/other-key' } },
  ]) assert.notEqual(dockerListKey({ ...base, ...patch }, false), key)
})

test('client edit forwards the credential selected by target and jump auth kind', () => {
  const current = { id: 'one', name: 'one', type: 'ssh' }
  const base = { name: 'one', host: 'host.test', port: 22, user: 'ops' }
  assert.equal(connectionEditParams(current, { ...base, authKind: 'password', password: 'target-password' }).password, 'target-password')
  assert.equal(connectionEditParams(current, { ...base, authKind: 'publickey', identityFile: '/key', passphrase: 'key-secret' }).password, 'key-secret')
  assert.equal(connectionEditParams(current, { ...base, authKind: 'keyboard-interactive', keyboardInteractive: 'interactive-secret' }).password, 'interactive-secret')
  for (const [authKind, field, secret] of [
    ['password', 'password', 'jump-password'],
    ['publickey', 'passphrase', 'jump-key-secret'],
    ['keyboard-interactive', 'keyboardInteractive', 'jump-interactive-secret'],
  ]) {
    const params = connectionEditParams(current, { ...base, authKind: 'password', jump: { host: 'jump.test', port: 2222, user: 'jump', authKind, [field]: secret } })
    assert.equal(params.jumpCredential, secret)
    assert.equal(formSecrets(params).includes(secret), true)
  }
  assert.equal(connectionEditParams(current, { ...base, authKind: 'password' }).password, undefined)
})

test('client edit preserves the default jump authentication when only renaming', () => {
  const current = { id: 'one', name: 'one', type: 'ssh', jump: { host: 'jump.test', port: 2222, user: 'jump' } }
  const params = connectionEditParams(current, {
    name: 'renamed', host: 'host.test', port: 22, user: 'ops', authKind: 'password',
    jump: { host: 'jump.test', port: 2222, user: 'jump', authKind: 'password' },
  })
  assert.equal('authKind' in params.jump, false)
  assert.equal(params.jumpCredential, undefined)
})

test('client request redacts jump credentials from failure text', async () => {
  const { ClientRequests } = await import('../src/client/client-requests.ts')
  const requests = new ClientRequests()
  let frame
  const params = { jumpCredential: 'jump-private-secret' }
  const pending = requests.request(value => { frame = value }, 'reconnect', {}, { scope: 'form', secret: formSecrets(params) })
  requests.receive({ meta: frame.meta, kind: 'response', data: { type: 'request-error' }, error: { code: 'FAILED', message: 'jump-private-secret rejected' } })
  assert.equal((await pending).error, '[已隐藏] rejected')
})

const sshDetails = {
  id: 'one', name: 'redis', type: 'ssh', status: 'online',
  host: 'redis.internal', port: 6379, user: 'ops', authKind: 'password', passwordAuth: true,
}

const pickerProps = overrides => ({
  busy: false, connected: true, result: { kind: 'idle' },
  onClose() {}, onTest() {}, onCreate() {}, onEdit() {},
  request: async () => ({}),
  ...overrides,
})

/** SSR 下 aria-label 是字段稳定的锚点，用它比较新建/编辑两种形态的字段集合。 */
const fieldLabels = html => [...html.matchAll(/aria-label="([^"]+)"/g)].map(match => match[1]).sort()

const inputOf = (html, label) => html.match(new RegExp(`<input[^>]*aria-label="${label}"[^>]*>`))?.[0] || ''

test('should prefill the edit picker and only change the title, primary label and submit target', () => {
  const edit = renderToStaticMarkup(React.createElement(SshSessionPicker, pickerProps({ mode: 'edit', initial: sshDetails })))
  const create = renderToStaticMarkup(React.createElement(SshSessionPicker, pickerProps({})))
  // 差异只允许三处：标题、主按钮、提交去向；其余字段与校验完全复用新建表单。
  assert.match(edit, /编辑连接/)
  assert.doesNotMatch(edit, /连接并打开/)
  assert.match(edit, />保存</)
  assert.match(edit, /value="redis"/)
  assert.match(edit, /value="redis\.internal"/)
  assert.match(edit, /value="6379"/)
  assert.match(edit, /value="ops"/)
  // 口令始终不预填：留空表示沿用已保存凭据。
  assert.match(inputOf(edit, '密码'), /value=""/)
  assert.doesNotMatch(edit, /value="[^"]*secret[^"]*"/i)
  // 预填不触发校验或脏标记。
  assert.doesNotMatch(edit, /aria-invalid="true"/)
  assert.deepEqual(fieldLabels(edit), fieldLabels(create))
})

test('should update an overlay connection target in place and expose it for editing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'connection-edit-overlay-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ConnectionStore('workspace', dir)
  const codec = {
    encode(row) {
      const target = row.target
      if (!target || typeof target.cluster !== 'string' || !target.cluster.trim() || typeof target.pod !== 'string' || !target.pod.trim()) throw new Error('Invalid overlay target')
      return { ...row, target: { ...target } }
    },
    decode(row) { return row },
  }
  store.registerCodec('overlay-test', codec)
  store.save([{ id: 'cloud', name: '云端', type: 'overlay-test', target: { cluster: 'c1', pod: 'p1' } }])
  const source = {
    kind: 'overlay-test', persistence: codec,
    hydrate(row) { return { spec: { id: row.id, name: row.name, baseName: row.baseName, endpoint: `overlay://${row.target.cluster}/${row.target.pod}`, adapter: 'overlay-test' }, nameKey: row.target.pod } },
    async recover() { return true },
    snapshot() { return { type: 'overlay-test' } },
    async clone() {},
    supply() { return false },
    drop() {},
  }
  const endpoints = []
  const sessions = []
  const provider = { kind: 'overlay-test', apiVersion: 1, capabilities: ['terminal'], source,
    async connect(endpoint) {
      endpoints.push(endpoint)
      const session = fakeSession()
      const close = session.close
      session.closed = false
      session.close = async () => { session.closed = true; await close() }
      sessions.push(session)
      return session
    },
  }
  const service = new RemoteExecService(createContext(), { store, providers: [provider] })
  t.after(() => service.dispose())
  await service.connect('cloud')
  const beforeRevision = (await service.prepareExecution('cloud', 'pwd', { source: 'agent', actorKey: 'host:agent:test', purpose: 'check target' })).record.targetRevision

  const before = service.treeRequest('get', {}).connections.find(row => row.id === 'cloud')
  assert.deepEqual(before.target, { cluster: 'c1', pod: 'p1' })

  service.treeRequest('updateConnection', { id: 'cloud', name: '云端新', target: { cluster: 'c1', pod: 'p2' } })
  assert.deepEqual(service.connectionOf('cloud').target, { cluster: 'c1', pod: 'p2' })
  assert.equal(service.list().find(row => row.id === 'cloud').name, '云端新')
  assert.deepEqual(store.load()[0].target, { cluster: 'c1', pod: 'p2' })
  // 在线编辑目标变化：旧会话立即关闭并按新目标重连。
  await settle(() => endpoints.length === 2 && service.statusOf('cloud') === 'online', 'online overlay edit did not reconnect')
  assert.deepEqual(endpoints, ['overlay://c1/p1', 'overlay://c1/p2'], '在线编辑必须按新目标重建会话')
  assert.ok(sessions[0].closed, '旧会话必须被关闭')
  assert.equal(service.list().find(row => row.id === 'cloud').shellGeneration, 2)
  const afterRevision = (await service.prepareExecution('cloud', 'pwd', { source: 'agent', actorKey: 'host:agent:test', purpose: 'check target' })).record.targetRevision
  assert.notEqual(afterRevision, beforeRevision, '在线编辑必须改变已批准目标的身份')

  // 编解码器拒绝的目标不能落进运行态或磁盘。
  assert.throws(() => service.treeRequest('updateConnection', { id: 'cloud', name: '云端新', target: { cluster: '' } }), /Invalid overlay target/)
  assert.deepEqual(service.connectionOf('cloud').target, { cluster: 'c1', pod: 'p2' })
  assert.deepEqual(store.load()[0].target, { cluster: 'c1', pod: 'p2' })

  // 不带 target 时保持原目标，只改名。
  service.treeRequest('updateConnection', { id: 'cloud', name: '仅改名' })
  assert.equal(service.connectionOf('cloud').name, '仅改名')
  assert.deepEqual(service.connectionOf('cloud').target, { cluster: 'c1', pod: 'p2' })

  sessions[1].emitLifecycle({})
  await tick()
  await service.connect('cloud')
  assert.deepEqual(endpoints, ['overlay://c1/p1', 'overlay://c1/p2', 'overlay://c1/p2'], '意外断线后必须按最新保存配置重连')
})

test('should clone local Docker and Docker-over-SSH connections right after their originals', t => {
  const { service, store } = fixture(t, [
    { id: 'engine', type: 'docker', engine: true, name: '本地容器', containerId: 'a'.repeat(64), containerName: 'app' },
    { id: 'remote', type: 'docker', name: '远端容器', host: 'host.test', port: 22, user: 'ops', passwordAuth: false, containerId: 'b'.repeat(64), containerName: 'db' },
  ])
  service.treeRequest('cloneConnection', { id: 'engine' })
  service.treeRequest('cloneConnection', { id: 'remote' })
  const ids = rootIds(service)
  assert.deepEqual(ids.slice(0, 4), ['engine', ids[1], 'remote', ids[3]])
  const engineCopy = service.connectionOf(ids[1])
  assert.equal(engineCopy.name, '本地容器 · 副本')
  assert.equal(engineCopy.type, 'docker')
  assert.equal(engineCopy.engine, true)
  assert.equal(engineCopy.containerId, 'a'.repeat(64))
  const remoteCopy = service.connectionOf(ids[3])
  assert.equal(remoteCopy.name, '远端容器 · 副本')
  assert.equal(remoteCopy.host, 'host.test')
  assert.equal(remoteCopy.port, 22)
  assert.equal(remoteCopy.user, 'ops')
  assert.equal(remoteCopy.containerId, 'b'.repeat(64))
  assert.equal(remoteCopy.engine, undefined)
  assert.equal(store.load().length, 4)
  for (const id of [ids[1], ids[3]]) assert.equal(service.list().find(row => row.id === id)?.status, 'offline')
})

test('should keep the saved record and tree row when closing a connection', async t => {
  // 关闭只断会话：记录、树节点与离线占位都保留，重开复用同一 id。
  const dir = mkdtempSync(join(tmpdir(), 'connection-close-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ConnectionStore('workspace', dir)
  store.save([{ id: 'one', type: 'fixture', name: 'one', baseName: 'one', target: { node: 'a' } }])
  const sessions = []
  let service
  const source = {
    kind: 'fixture',
    hydrate(row) {
      return { spec: { id: row.id, name: row.name, baseName: row.baseName, endpoint: `fixture://${row.target.node}`, adapter: 'fixture' }, nameKey: row.target.node }
    },
    async recover(_row, signal) { signal.throwIfAborted(); return true },
    snapshot(row) { return { type: 'fixture', namespace: row.target.node } },
    supply() { return false },
    async clone() {},
    drop() {},
  }
  const provider = {
    kind: 'fixture', apiVersion: 1, capabilities: ['terminal'], source,
    async connect() { const session = fakeSession(); sessions.push(session); return session },
  }
  service = new RemoteExecService(createContext(), { store, providers: [provider] })
  t.after(() => service.dispose())
  await service.connect('one')
  assert.equal(service.statusOf('one'), 'online')
  await service.closeService('one')
  assert.ok(service.list().some(row => row.id === 'one'), '关闭后记录仍在')
  assert.equal(service.statusOf('one'), 'offline')
  assert.deepEqual(store.load().map(row => row.id), ['one'])
  assert.deepEqual(rootIds(service), ['one'], '关闭后树里仍有该行')
  const before = sessions.length
  await service.connect('one')
  assert.equal(sessions.length, before + 1)
  assert.equal(service.statusOf('one'), 'online')
  assert.deepEqual(service.list().map(row => row.id), ['one'], '重开复用同一 id')
  assert.deepEqual(rootIds(service), ['one'])
})

test('should read, save and reflect an edited connection end to end without a duplicate', t => {
  const { service, store } = fixture(t)
  const revision = service.treeSnapshot().tree.revision
  // 弹窗读取路径：与 openConnectionEditor 相同，走 workspace.tree.get 的 connections。
  const before = service.treeRequest('get', {}).connections.find(item => item.id === 'one')
  assert.equal(before.host, 'host.test')
  assert.equal(before.user, 'ops')
  // 保存路径：与 ConnectionEditDialog.onSave 相同，原地更新。
  service.treeRequest('updateConnection', { id: before.id, name: 'redis 生产', host: '10.0.0.9', port: 6380, user: 'cache', authKind: 'password' })
  const after = service.treeRequest('get', {}).connections.find(item => item.id === 'one')
  assert.equal(after.name, 'redis 生产')
  assert.equal(after.host, '10.0.0.9')
  assert.equal(after.port, 6380)
  assert.equal(after.user, 'cache')
  assert.equal(after.authKind, 'password')
  // 树上名称与 roster 同步，记录数不变，树 revision 不因编辑而推进。
  assert.equal(service.list().find(row => row.id === 'one')?.name, 'redis 生产')
  assert.equal(service.list().filter(row => row.id === 'one').length, 1)
  assert.equal(store.load().length, 1)
  assert.equal(service.treeSnapshot().tree.revision, revision)
  assert.deepEqual(rootIds(service), ['one'])
  // 弹窗按保存后的配置重新渲染，预填的是新值。
  const html = renderToStaticMarkup(React.createElement(SshSessionPicker, pickerProps({ mode: 'edit', initial: after })))
  assert.match(html, /value="10\.0\.0\.9"/)
  assert.match(html, /value="6380"/)
  assert.match(html, /value="cache"/)
})

test('should prefill the Docker edit picker with name and allow changing the container', () => {
  const html = renderToStaticMarkup(React.createElement(DockerSessionPicker, pickerProps({
    mode: 'edit',
    initial: { engine: true, name: '本地容器', containerId: 'a'.repeat(64), containerName: 'app' },
  })))
  assert.match(html, /编辑连接/)
  assert.match(html, /value="本地容器"/)
  assert.match(html, /aria-label="显示名称"/)
  assert.match(html, /当前容器：app/)
  assert.match(html, /获取容器/)
  assert.doesNotMatch(html, /容器固定为/)
  assert.doesNotMatch(html, /本次编辑不改变容器/)
  // Attribute order is a React-version detail; only the pairing matters.
  assert.match(html, /<input(?=[^>]*\sname="docker-target")(?=[^>]*\sdisabled="")[^>]*>/)
})

test('should expose display name when creating a local Docker connection', () => {
  const html = renderToStaticMarkup(React.createElement(DockerSessionPicker, pickerProps({ initial: { engine: true } })))
  assert.match(html, /aria-label="显示名称"/)
  assert.match(html, /placeholder="留空使用容器名"/)
})

test('should edit local Docker name and switch its container target', t => {
  const { service, store } = fixture(t, [
    { id: 'engine', type: 'docker', engine: true, name: '本地容器', containerId: 'a'.repeat(64), containerName: 'app' },
  ])
  service.treeRequest('updateConnection', { id: 'engine', name: '新名称' })
  assert.equal(service.connectionOf('engine').name, '新名称')
  assert.equal(service.connectionOf('engine').baseName, '新名称')
  assert.equal('host' in store.load()[0], false)
  service.treeRequest('updateConnection', { id: 'engine', name: '新名称', containerId: 'c'.repeat(64), containerName: 'web' })
  const row = service.connectionOf('engine')
  assert.equal(row.containerId, 'c'.repeat(64))
  assert.equal(row.containerName, 'web')
  assert.equal(store.load()[0].containerId, 'c'.repeat(64))
  assert.equal(store.load()[0].containerName, 'web')
  const editable = service.treeRequest('get', {}).connections.find(item => item.id === 'engine')
  assert.equal(editable.containerId, 'c'.repeat(64))
  assert.equal(editable.containerName, 'web')
  assert.throws(() => service.treeRequest('updateConnection', { id: 'engine', name: '新名称', containerId: 'not-a-container' }), /容器 ID 无效/)
  assert.throws(() => service.treeRequest('updateConnection', { id: 'engine', name: '新名称', containerName: 7 }), /容器名称无效/)
})

test('should switch Docker-over-SSH container without losing SSH target fields', t => {
  const { service, store } = fixture(t, [
    { id: 'remote', type: 'docker', name: '远端容器', host: 'host.test', port: 22, user: 'ops', passwordAuth: false, containerId: 'b'.repeat(64), containerName: 'db' },
  ])
  service.treeRequest('updateConnection', {
    id: 'remote', name: '远端新', host: 'host.test', port: 22, user: 'ops', authKind: 'default',
    containerId: 'd'.repeat(64), containerName: 'cache',
  })
  const row = service.connectionOf('remote')
  assert.equal(row.name, '远端新')
  assert.equal(row.host, 'host.test')
  assert.equal(row.port, 22)
  assert.equal(row.user, 'ops')
  assert.equal(row.containerId, 'd'.repeat(64))
  assert.equal(row.containerName, 'cache')
  assert.equal(store.load()[0].containerId, 'd'.repeat(64))
})

test('client edit params keep local Docker updates to name and container', () => {
  const engine = { id: 'engine', name: '旧名', type: 'docker', engine: true, containerId: 'a'.repeat(64), containerName: 'app' }
  assert.deepEqual(connectionEditParams(engine, { name: '新名' }), { id: 'engine', name: '新名' })
  assert.deepEqual(connectionEditParams(engine, { name: '新名', containerId: 'c'.repeat(64), containerName: 'web' }), { id: 'engine', name: '新名', containerId: 'c'.repeat(64), containerName: 'web' })
  assert.equal(connectionEditParams(engine, {}).name, '旧名')
  const remote = { id: 'remote', name: '远端', type: 'docker', engine: false, host: 'h', port: 22, user: 'u', containerId: 'b'.repeat(64), containerName: 'db' }
  const params = connectionEditParams(remote, { host: 'h', port: 22, user: 'u', containerId: 'd'.repeat(64), containerName: 'cache' })
  assert.equal(params.containerId, 'd'.repeat(64))
  assert.equal(params.containerName, 'cache')
  assert.equal(params.host, 'h')
})

const editSsh = (service, host, name = 'one') => service.treeRequest('updateConnection', {
  id: 'one', name, host, port: 22, user: 'ops', authKind: 'default',
})

test('should close the old session and connect once to the edited target while online', async t => {
  const { service, endpoints, sessions, connects } = sshFixture(t)
  await service.connect('one')
  assert.equal(service.list()[0].shellGeneration, 1)

  editSsh(service, 'new.test')
  await settle(() => endpoints.length === 2 && service.statusOf('one') === 'online', 'online edit did not reconnect')

  assert.deepEqual(endpoints, ['old.test', 'new.test'], '只允许新建一次到新目标')
  assert.equal(connects(), 2)
  assert.equal(sessions[0].closed, true, '旧会话必须关闭')
  assert.equal(service.list()[0].shellGeneration, 2, '新会话必须递增 shellGeneration')
  assert.equal(service.connectionOf('one').host, 'new.test')
})

test('should keep the session when only the connection name changes', async t => {
  const { service, endpoints, sessions } = sshFixture(t)
  await service.connect('one')
  const generation = service.list()[0].shellGeneration

  editSsh(service, 'old.test', '仅改名')
  await tick()
  await tick()

  assert.equal(service.connectionOf('one').name, '仅改名')
  assert.deepEqual(endpoints, ['old.test'])
  assert.equal(sessions[0].closed, false)
  assert.equal(service.list()[0].shellGeneration, generation)
})

test('should fail an approved execution on the old target instead of dispatching it to the new one', async t => {
  let executions = 0
  const { service, endpoints } = sshFixture(t, () => fakeSession(async () => {
    executions++
    return { output: 'ok', exitCode: 0 }
  }))
  await service.connect('one')
  const lease = service.acquire('one', {})
  const approved = await service.prepareExecution('one', 'pwd', { source: 'agent', lease })

  editSsh(service, 'new.test')
  await settle(() => endpoints.length === 2 && service.statusOf('one') === 'online', 'online edit did not reconnect')

  await assert.rejects(
    service.exec('one', 'pwd', { source: 'agent', lease, operationId: approved.record.id }),
    /SESSION_RESET|TARGET_CHANGED/,
  )
  assert.equal(executions, 0, '已批准执行不能落到新目标')
})

test('should serialize two rapid target saves into the final target', async t => {
  const { service, endpoints, sessions } = sshFixture(t)
  await service.connect('one')

  editSsh(service, 'first.test')
  editSsh(service, 'last.test')
  await settle(() => endpoints.length === 2 && service.statusOf('one') === 'online', 'rapid saves did not reconnect')

  assert.deepEqual(endpoints, ['old.test', 'last.test'], '中间目标不能建立会话')
  assert.equal(sessions[0].closed, true)
  assert.equal(service.connectionOf('one').host, 'last.test')
})

test('should switch to the edited target when the old connection is still connecting', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { service, endpoints, sessions } = sshFixture(t, async index => {
    if (index === 0) await gate
    return fakeSession()
  })
  const first = service.connect('one')
  await settle(() => endpoints.length === 1, 'initial connect did not start')
  assert.equal(service.statusOf('one'), 'connecting')

  // 首个连接握手未完成时编辑目标：保存必须中止旧流程并按新目标重连。
  editSsh(service, 'new.test')
  await settle(() => endpoints.length === 2, 'restart did not start while connecting')
  release()
  let firstError
  await first.catch(error => { firstError = error })
  assert.ok(firstError, '旧连接流程必须以失败收口')
  await settle(() => service.statusOf('one') === 'online', 'edited target did not become online')

  assert.deepEqual(endpoints, ['old.test', 'new.test'], '连接中的旧目标不能被复活或再次建立')
  assert.equal(service.connectionOf('one').host, 'new.test')
  assert.equal(sessions.length, 2)
  assert.equal(sessions.at(-1).closed, true, '被中止的旧会话必须关闭')
  assert.equal(sessions.filter(session => !session.closed).length, 1, '只保留新目标的会话')
})

test('should not revive a connection closed during its reconnect', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { service, endpoints } = sshFixture(t, async index => {
    if (index === 1) await gate
    return fakeSession()
  })
  await service.connect('one')

  editSsh(service, 'new.test')
  await settle(() => endpoints.length === 2, 'reconnect did not start')
  await service.closeService('one')
  release()
  await settle(() => service.statusOf('one') === 'offline', 'closed connection was revived')

  assert.equal(service.statusOf('one'), 'offline')
  assert.equal(service.list().find(row => row.id === 'one')?.status, 'offline')
})

test('should not revive a deleted connection during its reconnect', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { service, store, endpoints } = sshFixture(t, async index => {
    if (index === 1) await gate
    return fakeSession()
  })
  await service.connect('one')

  editSsh(service, 'new.test')
  await settle(() => endpoints.length === 2, 'reconnect did not start')
  await service.treeRequest('removeConnection', { ids: ['one'] })
  release()
  await settle(() => !service.list().some(row => row.id === 'one'), 'deleted connection was revived')

  assert.equal(service.statusOf('one'), 'offline')
  assert.deepEqual(store.load(), [])
})

test('should not leave a ghost service when a deleted connection fails to reconnect', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { service, endpoints } = sshFixture(t, async index => {
    if (index === 1) { await gate; throw new Error('ECONNREFUSED: target refused') }
    return fakeSession()
  })
  await service.connect('one')

  editSsh(service, 'new.test')
  await settle(() => endpoints.length === 2, 'reconnect did not start')
  await service.treeRequest('removeConnection', { ids: ['one'] })
  release()
  await settle(() => !service.list().some(row => row.id === 'one'), 'deleted connection left a ghost service')

  assert.equal(service.statusOf('one'), 'offline')
})

test('should retry the last target when an intermediate reconnect fails', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { service, endpoints } = sshFixture(t, async index => {
    if (index === 1) { await gate; throw new Error('ECONNREFUSED: first target refused') }
    return fakeSession()
  })
  await service.connect('one')

  editSsh(service, 'first.test')
  await settle(() => endpoints.length === 2, 'first reconnect did not start')
  editSsh(service, 'last.test')
  release()
  await settle(() => endpoints.length === 3 && service.statusOf('one') === 'online', 'last target was not retried')

  assert.deepEqual(endpoints, ['old.test', 'first.test', 'last.test'])
  assert.equal(service.connectionOf('one').host, 'last.test')
})
