import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { CONTROL_DEFINITIONS, CONTROL_OPERATIONS, CONTROL_TYPES, ControlRegistry, readControlRequest, readLegacyControlRequest, writeControlRequest, writeControlReply, readControlReply } from '../src/control-contract.ts'

const samples = {
  'workspace.tree.get': {},
  'workspace.tree.createFolder': { expectedRevision: 0, parentId: null, name: '项目' },
  'workspace.tree.renameFolder': { expectedRevision: 1, id: 'f', name: '环境' },
  'workspace.tree.renameConnection': { id: 's', name: '生产' },
  'workspace.tree.deleteFolder': { expectedRevision: 1, id: 'f' },
  'workspace.tree.move': { expectedRevision: 1, nodes: [{kind:'connection',serviceId:'s'}], parentId: null, before: null },
  'workspace.tree.removeConnection': { ids: ['s'] },
  'workspace.tree.cloneConnection': { id: 's' },
  'workspace.tree.updateConnection': { id: 's', name: '生产', host: 'h', port: 22, user: 'ops', authKind: 'publickey', identityFile: '/keys/prod' },
  'workspace.listPreferences.update': { key: 'pane', preferences: {mode:'docked',expanded:[]} },
  'workspace.view': { key: 'pane', layout: { primary: 's', ratio: 50 } }, 'workspace.migrationRetry': {},
  'files.request': { serviceId: 's', action: 'saveText', path: '/中文 file', text: 'edited', version: 'opaque:version', generation: 3, targetRevision: 'target' },
  'localFiles.request': { action: 'roots' },
  'profiles.list': {}, 'profiles.delete': { profileId: 'p' }, 'profiles.forgetSecret': { profileId: 'p' },
  'batches.submit': { serviceIds: ['s'], command: 'pwd', confirmed: true }, 'batches.cancel': { batchId: 'b' },
  'batches.delete': { batchId: 'b' }, 'batches.clear': {},
  'ssh.test': { host: 'h' }, 'ssh.open': { host: 'h', jump: { host: 'j', port: 22 }, authKind: 'publickey' },
  'ssh.confirmHost': { serviceId: 's', fingerprint: 'f', challengeId: 'c', attempt: 1, generation: 2 },
  'ssh.trustHost': { host: 'h', port: 22, user: 'ops', fingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
  'docker.test': {}, 'docker.discover': { engine: true }, 'docker.open': { engine: true, containerId: 'fixed' },
  'services.close': { serviceIds: ['s'] }, 'services.reconnect': { serviceId: 's', target: { kind: 'StatefulSet', version: 'business-version', podUid: 'fixed' } },
  'services.clone': { serviceId: 's' }, 'terminal.takeover': { serviceId: 's' }, 'terminal.handBack': { serviceId: 's' },
  'tunnels.open': { serviceId: 's', localPort: 3306, targetHost: 'localhost', targetPort: 3306 }, 'tunnels.close': { serviceId: 's', localPort: 3306 },
  'operations.list': { serviceId: 's' }, 'operations.get': { operationId: 'o' }, 'operations.retryPersistence': {}, 'conversation.snapshot': {},
}
test('every public operation has a sample and isolates parameters in both codecs', () => {
  const registry = new ControlRegistry()
  assert.deepEqual(Object.keys(samples).sort(), CONTROL_DEFINITIONS.map(row => row.method).sort())
  for (const [method, params] of Object.entries(samples)) for (const wireVersion of [1, 2]) {
    const invocation = { meta: { requestId: 'r', method, wireVersion }, params }
    const wire = writeControlRequest(invocation, registry)
    assert.deepEqual(wireVersion === 2 ? readControlRequest(wire, registry) : readLegacyControlRequest(wire, registry), invocation)
  }
})
test('localFiles.request accepts pickDirectory with an optional initial path', () => {
  const registry = new ControlRegistry()
  const roundTrip = params => {
    const invocation = { meta: { requestId: 'r', method: 'localFiles.request', wireVersion: 2 }, params }
    return readControlRequest(writeControlRequest(invocation, registry), registry).params
  }
  assert.deepEqual(roundTrip({ action: 'pickDirectory' }), { action: 'pickDirectory' })
  assert.deepEqual(roundTrip({ action: 'pickDirectory', path: 'C:\\Users\\demo' }), { action: 'pickDirectory', path: 'C:\\Users\\demo' })
  assert.throws(() => roundTrip({ action: 'pickDirectory', path: 7 }), /PROTOCOL_INVALID: invalid path/)
  assert.throws(() => roundTrip({ action: 'unknown' }), /PROTOCOL_INVALID: action/)
})

test('connection rename validates without expectedRevision while structural edits still require it', () => {
  const registry = new ControlRegistry()
  const read = (method, params) => readControlRequest(writeControlRequest({ meta: { requestId: 'r', method, wireVersion: 2 }, params }, registry), registry)
  const rename = { id: 's', name: '生产' }
  assert.deepEqual(read('workspace.tree.renameConnection', rename).params, rename)
  assert.throws(() => read('workspace.tree.renameFolder', { id: 'f', name: '环境' }), /PROTOCOL_INVALID: revision/)
  assert.throws(() => read('workspace.tree.move', { nodes: [{ kind: 'connection', serviceId: 's' }], parentId: null, before: null }), /PROTOCOL_INVALID: revision/)
})
test('opening a session accepts a target folder and rejects non-string placements', () => {
  const registry = new ControlRegistry()
  const read = (method, params) => readControlRequest(writeControlRequest({ meta: { requestId: 'r', method, wireVersion: 2 }, params }, registry), registry)
  // 分组内新建：目标分组随创建请求下发，宿主首次入树就用它，不再先落根目录。
  assert.equal(read('ssh.open', { host: 'h', parentId: 'folder-1' }).params.parentId, 'folder-1')
  assert.equal(read('docker.open', { engine: true, containerId: 'c', parentId: 'folder-1' }).params.parentId, 'folder-1')
  // 根级新建与查询类操作不带这个字段，行为与以前一致。
  assert.equal(read('ssh.open', { host: 'h' }).params.parentId, undefined)
  assert.throws(() => read('ssh.open', { host: 'h', parentId: 7 }), /PROTOCOL_INVALID: invalid parentId/)
  assert.throws(() => read('docker.open', { engine: true, containerId: 'c', parentId: null }), /PROTOCOL_INVALID: invalid parentId/)
})
test('editing a connection rejects unknown auth kinds and out-of-range ports before touching the host', () => {
  const registry = new ControlRegistry()
  const read = params => readControlRequest(writeControlRequest({ meta: { requestId: 'r', method: 'workspace.tree.updateConnection', wireVersion: 2 }, params }, registry), registry)
  assert.deepEqual(read({ id: 's', name: '生产', authKind: 'default' }).params.authKind, 'default')
  assert.throws(() => read({ id: 's', name: '生产', authKind: 'agent' }), /PROTOCOL_INVALID: authKind/)
  assert.throws(() => read({ id: 's', name: '生产', port: 0 }), /PROTOCOL_INVALID: port/)
  assert.throws(() => read({ id: 's', name: '   ' }), /PROTOCOL_INVALID: name/)
  // Docker 连接编辑可携带容器目标；格式非法时在进入宿主前拒绝。
  assert.equal(read({ id: 's', name: '本地', containerId: 'a'.repeat(64), containerName: 'app' }).params.containerId, 'a'.repeat(64))
  assert.throws(() => read({ id: 's', name: '本地', containerId: 'bad' }), /PROTOCOL_INVALID: containerId/)
  assert.throws(() => read({ id: 's', name: '本地', containerName: 'x'.repeat(256) }), /PROTOCOL_INVALID: containerName/)
})
test('form-side host trust confirmation maps to ssh.trustHost and requires a fingerprint', () => {
  const registry = new ControlRegistry()
  const fingerprint = 'SHA256:' + 'A'.repeat(43)
  const request = readLegacyControlRequest({ type: 'trust-ssh-host', requestId: 'r', host: 'h', port: 22, user: 'ops', fingerprint }, registry)
  assert.equal(request.meta.method, 'ssh.trustHost')
  assert.deepEqual(request.params, { host: 'h', port: 22, user: 'ops', fingerprint })
  assert.throws(() => readControlRequest({ version: 2, kind: 'request', requestId: 'r', method: 'ssh.trustHost', params: { host: 'h', port: 22, user: 'ops' } }, registry), /PROTOCOL_INVALID: invalid fingerprint/)
  const reply = writeControlReply({ meta: request.meta, kind: 'response', data: { success: true } }, registry)
  assert.equal(reply.type, 'ssh-host-trust-result')
  assert.equal(reply.success, true)
})
test('cloning accepts a bare id like rename and never requires a tree revision', () => {
  const registry = new ControlRegistry()
  const read = params => readControlRequest(writeControlRequest({ meta: { requestId: 'r', method: 'workspace.tree.cloneConnection', wireVersion: 2 }, params }, registry), registry)
  assert.deepEqual(read({ id: 's' }).params, { id: 's' })
  assert.throws(() => read({ id: '  ' }), /PROTOCOL_INVALID: id/)
})
test('legacy tree operation names stay aligned with the ones the browser sends', () => {
  // 客户端按 workspace-tree-${action} 发请求；名字漂移会让宿主找不到 spec，表现为点击无反应。
  assert.equal(CONTROL_OPERATIONS['workspace.tree.cloneConnection'], 'workspace-tree-cloneConnection')
  assert.equal(CONTROL_OPERATIONS['workspace.tree.updateConnection'], 'workspace-tree-updateConnection')
  assert.equal(CONTROL_OPERATIONS['workspace.tree.renameConnection'], 'workspace-tree-renameConnection')
  assert.equal(CONTROL_OPERATIONS['workspace.tree.removeConnection'], 'workspace-tree-remove-connection')
  // 客户端字面量能按该 legacy 名解析回对应的 v2 method。
  const registry = new ControlRegistry()
  const clone = readLegacyControlRequest({ type: 'workspace-tree-cloneConnection', requestId: 'r1', id: 's' }, registry)
  assert.equal(clone.meta.method, 'workspace.tree.cloneConnection')
  const update = readLegacyControlRequest({ type: 'workspace-tree-updateConnection', requestId: 'r2', id: 's', name: '生产' }, registry)
  assert.equal(update.meta.method, 'workspace.tree.updateConnection')
})
test('every control action the browser sends is registered in the contract', () => {
  // 静态扫描客户端源码里的请求名字面量，防止 kebab/camelCase 再次漂移。
  const dir = new URL('../src/client/', import.meta.url)
  const actions = new Set()
  // files-panel 的 request 是 files-request 的子动作，不是独立控制类型。
  // 日志开关是 overlay 扩展动作：public 契约不登记，methodForLegacy 会把它们
  // 兜底映射成 provider.finos-log-*，由 private/control-contract.ts 负责注册。
  const nonControl = new Set(['rejectTransfer', 'cancel', 'finos-log-open', 'finos-log-close'])
  const literal = /\b(?:query|sendAction|sendControl|request|load)\(\s*'([a-zA-Z][a-zA-Z0-9-]*)'/g
  for (const name of readdirSync(dir).filter(entry => entry.endsWith('.ts'))) {
    const source = readFileSync(new URL(name, dir), 'utf8')
    for (const match of source.matchAll(literal)) actions.add(match[1])
    // 连接树用 workspace-tree-${action} 拼请求名，这里把直接的 action 字面量补进集合。
    if (name === 'connection-drawer.ts') {
      for (const match of source.matchAll(/run\('([a-zA-Z]+)'/g)) actions.add(`workspace-tree-${match[1]}`)
      for (const match of source.matchAll(/'(renameConnection|renameFolder|createFolder|deleteFolder|move)'/g)) actions.add(`workspace-tree-${match[1]}`)
    }
  }
  const missing = [...actions].filter(name => !nonControl.has(name) && !CONTROL_TYPES.includes(name))
  assert.deepEqual(missing, [], `客户端发送了契约未注册的动作：${missing.join(', ')}`)
  assert.ok(actions.size >= 20, `扫描到的动作太少（${actions.size}），扫描规则可能失效`)
})
test('removing saved connections is idempotent but rejects empty, oversized and blank id batches', () => {
  const registry = new ControlRegistry()
  const read = params => readControlRequest(writeControlRequest({ meta: { requestId: 'r', method: 'workspace.tree.removeConnection', wireVersion: 2 }, params }, registry), registry)
  assert.deepEqual(read({ ids: ['a', 'b'] }).params, { ids: ['a', 'b'] })
  assert.deepEqual(read({ ids: ['missing'] }).params, { ids: ['missing'] })
  assert.throws(() => read({ ids: [] }), /PROTOCOL_INVALID: ids/)
  assert.throws(() => read({ ids: Array.from({ length: 65 }, (_, index) => `id-${index}`) }), /PROTOCOL_INVALID: ids/)
  assert.throws(() => read({ ids: ['  '] }), /PROTOCOL_INVALID: ids/)
  assert.throws(() => read({ ids: ['x'.repeat(201)] }), /PROTOCOL_INVALID: ids/)
})
test('metadata collisions cannot route or correlate a business request and prototype keys are rejected recursively', () => {
  const registry = new ControlRegistry()
  const meta = { requestId: 'trusted', method: 'files.request', wireVersion: 2 }
  const params = { ...samples['files.request'], kind: 'Deployment', type: 'input', requestId: 'spoof', method: 'terminal.input' }
  assert.deepEqual(readControlRequest(writeControlRequest({ meta, params }, registry), registry), { meta, params })
  assert.throws(() => readControlRequest({ version: 2, kind: 'request', type: 'input', requestId: 'r', method: 'files.request', params }, registry), /PROTOCOL_INVALID/)
  assert.throws(() => writeControlRequest({ meta: { ...meta, wireVersion: 1 }, params }, registry), /collision/)
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const unsafe = JSON.parse(`{"serviceId":"s","action":"list","nested":{"${key}":{}}}`)
    assert.throws(() => writeControlRequest({ meta, params: unsafe }, registry), /unsafe parameter/)
  }
})
test('duplicate registration and malformed requests cannot acquire a business handler', () => {
  assert.throws(() => new ControlRegistry([CONTROL_DEFINITIONS[0]]), /CONTROL_DUPLICATE/)
  const registry = new ControlRegistry()
  assert.throws(() => registry.byMethod('provider.unregistered'), /METHOD_UNAVAILABLE/)
  assert.throws(() => readLegacyControlRequest({ type: 'files-request', requestId: 'r', method: 'files.request', params: {} }, registry), /mixed/)
  assert.throws(() => readControlRequest({ version: 2, kind: 'request', requestId: 'r', method: 'files.request', params: { serviceId: 's', action: 'saveText', version: 2 } }, registry), /version/)
})
test('reply codecs use local metadata and preserve business kind/version without a second discriminator', () => {
  const registry = new ControlRegistry()
  for (const wireVersion of [1, 2]) {
    const meta = { requestId: 'real', method: 'files.request', wireVersion }
    const data = { result: { version: 'opaque', kind: 'file' } }
    const wire = writeControlReply({ meta, kind: 'response', data }, registry)
    const decoded = readControlReply(wire, meta, registry)
    assert.equal(decoded.meta.requestId, 'real')
    assert.deepEqual(decoded.data.result, data.result)
    assert.equal('requestId' in decoded.data, false)
  }
})
