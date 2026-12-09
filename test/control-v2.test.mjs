import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { createContext, listen } from './helpers/context.mjs'
import { registerVisualization, sendBounded } from '../src/visualization.ts'
import { readControlRequest, methodForLegacy, ControlRegistry } from '../src/control-contract.ts'

const operation = { id: 'run-a', serviceId: 'ssh-a', revision: 1, phase: 'running', persistence: 'saved' }
const request = (requestId, method, params = {}) => ({ version: 2, kind: 'request', requestId, method, params })
async function waitFor(predicate) {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  assert.fail('timed out waiting for protocol frame')
}
async function mount(t, service, extra = {}, query = '?controlVersion=2') {
  const ctx = createContext()
  await listen(ctx.host)
  const dispose = registerVisualization(ctx, { serviceFor: () => service, ...extra })
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}/plugins/remote-exec${query}`)
  const messages = []
  ws.on('message', data => messages.push(JSON.parse(String(data))))
  t.after(async () => { ws.terminate(); dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  await once(ws, 'open')
  return { ctx, ws, messages }
}

test('contract mapping validates envelope and prevents method/prototype or parameter spoofing', () => {
  assert.equal(methodForLegacy('reconnect'), 'services.reconnect')
  assert.deepEqual(readControlRequest(request('id', 'services.reconnect', { serviceId: 'a' })), { meta: { requestId: 'id', method: 'services.reconnect', wireVersion: 2 }, params: { serviceId: 'a' } })
  assert.throws(() => readControlRequest(request('id', 'toString')), /METHOD_UNAVAILABLE/)
  assert.throws(() => readControlRequest(request('id', 'services.reconnect', { type: 'input' })), /PROTOCOL_INVALID/)
  assert.throws(() => readControlRequest({ ...request('id', 'profiles.list'), version: 9 }), /PROTOCOL_VERSION/)
  assert.throws(() => readControlRequest(request('id', 'provider.arbitrary')), /METHOD_UNAVAILABLE/)
  assert.deepEqual(
    readControlRequest(request('pods', 'provider.finos-resources', { level: 'pods', cluster: 'c', namespace: 'ns', kind: 'Deployment', workload: 'app' }), new ControlRegistry([{ method: 'provider.finos-resources', legacyType: 'finos-resources', responseType: 'finos-resources-response', validate() {} }])),
    { meta: { requestId: 'pods', method: 'provider.finos-resources', wireVersion: 2 }, params: { level: 'pods', cluster: 'c', namespace: 'ns', kind: 'Deployment', workload: 'app' } },
  )
})

test('v2 snapshots, operations queries and ordered events use the same conversation scope', async t => {
  let retries = 0
  const service = {
    activate() {}, setActiveViewer() {}, list: () => [{ id: 'ssh-a', status: 'online' }],
    operationRecords: async id => { assert.ok(id === undefined || id === 'ssh-a'); return [operation] },
    operationRecord: async id => id === operation.id ? operation : undefined,
    retryOperationPersistence: async () => { retries++ },
  }
  const { ctx, ws, messages } = await mount(t, service)
  await waitFor(() => messages.some(row => row.kind === 'snapshot'))
  const snapshot = messages.find(row => row.kind === 'snapshot')
  assert.equal(snapshot.version, 2)
  assert.deepEqual(snapshot.snapshot.operations, [operation])
  ws.send(JSON.stringify(request('list', 'operations.list', { serviceId: 'ssh-a' })))
  ws.send(JSON.stringify(request('get', 'operations.get', { operationId: 'run-a' })))
  ws.send(JSON.stringify(request('retry', 'operations.retryPersistence')))
  await waitFor(() => messages.filter(row => row.kind === 'response').length === 3)
  assert.deepEqual(messages.find(row => row.requestId === 'get').result.record, operation)
  assert.equal(retries, 1)
  ctx.fire('remote-exec/status', { serviceId: 'ssh-a', status: 'error' })
  ctx.fire('remote-exec/operation', { record: { ...operation, revision: 2, phase: 'settled', outcome: 'unknown' } })
  await waitFor(() => messages.filter(row => row.kind === 'event').length === 2)
  const events = messages.filter(row => row.kind === 'event')
  assert.equal(events[0].epoch, snapshot.epoch)
  assert.equal(events[0].sequence, snapshot.sequence + 1)
  assert.equal(events[1].sequence, events[0].sequence + 1)
  ws.send(JSON.stringify(request('resync', 'conversation.snapshot')))
  await waitFor(() => messages.some(row => row.kind === 'snapshot' && row.requestId === 'resync'))
})

test('v2 hello carries the connection tree and roster updates keep it current', async t => {
  const tree = { tree: { revision: 3, nodes: [{ id: 'ssh-a' }] }, groups: [] }
  const service = { activate() {}, setActiveViewer() {}, list: () => [{ id: 'ssh-a', status: 'online' }], treeSnapshot: () => tree }
  const { ctx, messages } = await mount(t, service)
  await waitFor(() => messages.some(row => row.kind === 'snapshot'))
  assert.deepEqual(messages.find(row => row.kind === 'snapshot').snapshot.connectionTree, tree)
  ctx.fire('remote-exec/roster')
  await waitFor(() => messages.some(row => row.kind === 'event' && row.change.type === 'roster-update'))
  const event = messages.find(row => row.kind === 'event' && row.change.type === 'roster-update')
  assert.deepEqual(event.change.connectionTree, tree)
})

test('snapshot initialization folds concurrent record/status changes and preserves pending AI wake', async t => {
  let resolveRecords
  let rows = [{ id: 'ssh-a', status: 'offline' }]
  const service = { activate() {}, setActiveViewer() {}, list: () => rows, operationRecords: () => new Promise(resolve => { resolveRecords = resolve }) }
  const { ctx, messages } = await mount(t, service)
  rows = [{ id: 'ssh-a', status: 'online' }]
  ctx.fire('remote-exec/operation', { record: { ...operation, revision: 2, phase: 'settled', outcome: 'unknown' } })
  ctx.fire('remote-exec/status', { serviceId: 'ssh-a', status: 'online' })
  ctx.fire('remote-exec/run-started', { serviceId: 'ssh-a', source: 'agent' })
  resolveRecords([operation])
  await waitFor(() => messages.some(row => row.kind === 'snapshot'))
  const snapshot = messages.find(row => row.kind === 'snapshot')
  assert.equal(snapshot.sequence, 3)
  assert.equal(snapshot.snapshot.services[0].status, 'online')
  assert.equal(snapshot.snapshot.operations[0].outcome, 'unknown')
  assert.deepEqual(snapshot.snapshot.openRequests, ['ssh-a'])
  assert.equal(messages.filter(row => row.kind === 'event').length, 0)
})

test('invalid v2 control cannot fall through into PTY; private login progress stays correlated', async t => {
  let inputs = 0
  let spoofedFocus = 0
  const service = { activate() {}, setActiveViewer(_ws, id) { if (id === 'malicious') spoofedFocus++ }, list: () => [{ id: 'ssh-a', type: 'ssh', status: 'online' }], terminalTailOf: () => '', operationRecords: async () => [], input() { inputs++ } }
  const overlay = { controlOperations: [{ method: 'provider.finos-login', legacyType: 'finos-login', responseType: 'finos-login-result', progressTypes: ['finos-login-started', 'finos-progress'], validate() {} }], helloFields: () => ({ finos: true }), async handleControl(context, params) {
    assert.equal(context.meta.method, 'provider.finos-login')
    assert.deepEqual(params, {})
    context.progress('finos-login-started', { operationId: 'login-a' })
    context.progress('finos-progress', { diagnostic: { stage: 'waiting' } })
    return { operationId: 'login-a', state: 'ready' }
  } }
  const { ws, messages } = await mount(t, service, { overlay })
  await waitFor(() => messages.some(row => row.kind === 'snapshot'))
  ws.send(JSON.stringify({ type: 'open', serviceId: 'ssh-a' }))
  await waitFor(() => messages.some(row => row.type === 'attached'))
  ws.send(JSON.stringify({ version: 2, kind: 'request', requestId: 'bad', method: 'terminal.input', type: 'input', data: 'rm -rf /', params: {} }))
  ws.send(JSON.stringify({ version: 9, kind: 'request', requestId: 'wrong', type: 'input', data: 'rm -rf /' }))
  ws.send(JSON.stringify({ version: 2, kind: 'request', requestId: 'focus', method: 'profiles.list', params: {}, type: 'active-terminal', serviceId: 'malicious' }))
  ws.send(JSON.stringify(request('login', 'provider.finos-login')))
  await waitFor(() => messages.some(row => row.requestId === 'login' && row.kind === 'response'))
  assert.equal(inputs, 0)
  assert.equal(spoofedFocus, 0)
  assert.equal(messages.find(row => row.requestId === 'bad').error.code, 'PROTOCOL_INVALID')
  assert.equal(messages.find(row => row.requestId === 'wrong').error.code, 'PROTOCOL_VERSION')
  assert.deepEqual(messages.filter(row => row.requestId === 'login').map(row => row.kind), ['progress', 'progress', 'response'])
})

test('v1 sockets reject v2 envelopes before any files handler runs', async t => {
  let files = 0
  const service = { activate() {}, setActiveViewer() {}, list: () => [], fileRequest: async () => { files++ } }
  const { ws, messages } = await mount(t, service, {}, '')
  await waitFor(() => messages.some(row => row.type === 'hello'))
  // 第一条是评审给出的原始报文（files.list 并非注册方法）；第二条用真正的 files.request，
  // 一旦服务端缺失版本闸门就会落进 files 处理器，使“无副作用”断言具备变异意义。
  ws.send(JSON.stringify({ version: 2, kind: 'request', method: 'files.list', id: 'p1', params: { serviceId: 'x' } }))
  ws.send(JSON.stringify({ version: 2, kind: 'request', requestId: 'p1b', method: 'files.request', params: { serviceId: 'x', action: 'list' } }))
  const replies = () => messages.filter(row => row.type === 'request-error' || row.version === 2 && row.kind === 'response')
  await waitFor(() => replies().length === 2)
  assert.deepEqual(replies().map(row => row.type), ['request-error', 'request-error'])
  for (const reply of replies()) assert.match(reply.message, /^PROTOCOL_VERSION/)
  assert.equal(files, 0)
})

test('v2 sockets reject legacy frames instead of running their handler', async t => {
  let files = 0
  const service = { activate() {}, setActiveViewer() {}, list: () => [], operationRecords: async () => [], fileRequest: async () => { files++; return { entries: [] } } }
  const { ws, messages } = await mount(t, service)
  await waitFor(() => messages.some(row => row.kind === 'snapshot'))
  ws.send(JSON.stringify({ type: 'files-request', requestId: 'p2', serviceId: 'x', action: 'list' }))
  await waitFor(() => messages.some(row => row.requestId === 'p2'))
  const reply = messages.find(row => row.requestId === 'p2')
  assert.equal(reply?.error?.code, 'PROTOCOL_INVALID')
  assert.equal(reply?.ok, false)
  assert.equal(files, 0)
})

test('v2 SSH confirmation requires the displayed attempt binding and forwards it to the service', async t => {
  const confirmations = []
  let connects = 0
  const service = { activate() {}, setActiveViewer() {}, list: () => [], operationRecords: async () => [],
    confirmSshHost(id, fingerprint, binding) {
      assert.equal(id, 'ssh-a'); assert.equal(fingerprint, 'SHA256:trusted')
      if (binding.challengeId !== 'current') throw new Error('HOST_CHALLENGE_STALE: refresh challenge')
      confirmations.push(binding)
    },
    async connect() { connects++ },
  }
  const { ws, messages } = await mount(t, service)
  await waitFor(() => messages.some(row => row.kind === 'snapshot'))
  const params = { serviceId: 'ssh-a', fingerprint: 'SHA256:trusted' }
  ws.send(JSON.stringify(request('missing', 'ssh.confirmHost', params)))
  ws.send(JSON.stringify(request('stale', 'ssh.confirmHost', { ...params, challengeId: 'old', attempt: 1, generation: 1 })))
  ws.send(JSON.stringify(request('valid', 'ssh.confirmHost', { ...params, challengeId: 'current', attempt: 2, generation: 2 })))
  await waitFor(() => messages.some(row => row.requestId === 'valid'))
  assert.equal(messages.find(row => row.requestId === 'missing').error.code, 'CHALLENGE_REQUIRED')
  assert.equal(messages.find(row => row.requestId === 'stale').error.code, 'HOST_CHALLENGE_STALE')
  assert.deepEqual(confirmations, [{ challengeId: 'current', attempt: 2, generation: 2 }])
  assert.equal(connects, 1)
})

test('v2 PTY attaches with generation/cursor, drops stale input, and returns a fresh tail snapshot', async t => {
  let snapshot = { generation: 2, cursor: 100, transcript: 'tail' }
  const inputs = [], resizes = []
  const service = { activate() {}, setActiveViewer() {}, list: () => [{ id: 'ssh-a', type: 'ssh', status: 'online', shellGeneration: snapshot.generation }], operationRecords: async () => [],
    terminalSnapshotOf: () => snapshot, input(id, data) { inputs.push({ id, data }) }, resize(id, cols, rows) { resizes.push({ id, cols, rows }) },
  }
  const { ctx, ws, messages } = await mount(t, service)
  ws.send(JSON.stringify({ type: 'open', serviceId: 'ssh-a', streamVersion: 2 }))
  await waitFor(() => messages.some(row => row.type === 'attached'))
  const first = messages.find(row => row.type === 'attached')
  assert.equal(first.generation, 2)
  assert.equal(first.startCursor, 96)
  assert.equal(first.truncated, true)
  ws.send(JSON.stringify({ type: 'input', generation: 1, data: 'stale command\r' }))
  ws.send(JSON.stringify({ type: 'resize', generation: 1, cols: 80, rows: 24 }))
  ws.send(JSON.stringify({ type: 'input', generation: 2, data: 'pwd\r' }))
  ws.send(JSON.stringify({ type: 'resize', generation: 2, cols: 80, rows: 24 }))
  await waitFor(() => inputs.length === 1 && resizes.length === 1)
  assert.deepEqual(inputs, [{ id: 'ssh-a', data: 'pwd\r' }])
  snapshot = { generation: 2, cursor: 104, transcript: 'tailmore' }
  ctx.fire('remote-exec/terminal', { serviceId: 'ssh-a', generation: 2, cursor: 104, text: 'more' })
  await waitFor(() => messages.some(row => row.type === 'output'))
  assert.equal(messages.find(row => row.type === 'output').cursor, 104)
  ws.send(JSON.stringify({ type: 'stream-sync' }))
  await waitFor(() => messages.some(row => row.type === 'attached' && row.cursor === 104))
})

test('bounded slow-client send terminates only that socket and leaves a healthy sibling writable', () => {
  const slow = { readyState: WebSocket.OPEN, bufferedAmount: 128, terminated: false, send() { assert.fail('slow socket must not enqueue another frame') }, terminate() { this.terminated = true } }
  const healthy = { readyState: WebSocket.OPEN, bufferedAmount: 0, frames: [], terminate() { assert.fail('healthy sibling must stay connected') }, send(text) { this.frames.push(JSON.parse(text)) } }
  assert.equal(sendBounded(slow, { type: 'output', data: 'a' }, 128), false)
  assert.equal(slow.terminated, true)
  assert.equal(sendBounded(healthy, { type: 'output', data: 'a' }, 128), true)
  assert.deepEqual(healthy.frames, [{ type: 'output', data: 'a' }])
})
