import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { WebSocket } from 'ws'
import { createContext, listen } from './helpers/context.mjs'
import { RemoteExecService } from '../src/service.ts'
import { registerVisualization } from '../src/visualization.ts'

async function fixture(t, options = {}) {
  const ctx = createContext({ admittedPeer: { id: 'host-peer', principal: { kind: 'owner' } } })
  const nodes = new Map([['/file', Buffer.from('original')]])
  let terminals = 0, channels = 0, runtimeClose = 0
  const entry = path => path === '/' ? { name: '/', path, type: 'directory', size: 0, mtimeMs: 1, version: 'root' } : nodes.has(path) ? { name: path.slice(1), path, type: 'file', size: nodes.get(path).length, mtimeMs: 1, version: nodes.get(path).toString('hex') } : null
  const handle = {
    capabilities: { read: true, write: true, mkdir: true, rename: true, remove: true },
    async stat(path) { return entry(path) }, async list() { return [...nodes.keys()].map(entry) },
    async *read(path) { yield nodes.get(path) },
    async beginWrite(path) { const chunks = []; return { async write(chunk) { chunks.push(Buffer.from(chunk)) }, async commit(version) { assert.equal(entry(path)?.version ?? null, version); nodes.set(path, Buffer.concat(chunks)) }, async abort() {} } },
    async mkdir() {}, async rename(from, to) { nodes.set(to, nodes.get(from)); nodes.delete(from) }, async remove(path) { nodes.delete(path) }, async close() {},
  }
  const runtime = { terminalReady: false, async ensureTerminal() { if (!this.terminalReady) { this.terminalReady = true; terminals++ } }, async openFiles() { channels++; return handle }, async exec() { return { output: '', exitCode: 0 } }, input() {}, resize() {}, async close() { runtimeClose++ } }
  const adapter = { kind: 'test-files', capabilities: ['terminal', 'command', 'files'], async connect() { await runtime.ensureTerminal(); return runtime }, async openRuntime() { return runtime } }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'target', adapter: 'test-files', endpoint: 'test://fixed', name: 'Target' })
  const unsupported = new RemoteExecService(ctx, { adapters: [{ kind: 'unsupported', async connect() { throw new Error('must not connect') } }] })
  unsupported.ensureState({ id: 'finos', adapter: 'unsupported', endpoint: 'private://fixed' })
  await listen(ctx.host)
  const dispose = registerVisualization(ctx, { serviceFor: id => id === 'other' ? unsupported : service, allowTerminalInput: options.writes !== false, ...(options.localFilesHost ? { localFilesHost: options.localFilesHost } : {}) })
  const sockets = []
  t.after(async () => { for (const ws of sockets) ws.terminate(); dispose(); await service.dispose(); await unsupported.dispose(); await new Promise(resolve => ctx.host.close(resolve)) })
  const open = async (path, query = '') => {
    const ws = new WebSocket(`ws://127.0.0.1:${ctx.host.address().port}${path}${query}`)
    const frames = [], waiters = []
    ws.on('message', (data, binary) => { const value = binary ? Buffer.from(data) : JSON.parse(String(data)); if (waiters.length) waiters.shift()(value); else frames.push(value) })
    sockets.push(ws)
    await once(ws, 'open')
    return { ws, next: () => frames.length ? Promise.resolve(frames.shift()) : new Promise(resolve => waiters.push(resolve)) }
  }
  const control = await open('/plugins/remote-exec', options.wireVersion === 1 ? '' : '?controlVersion=2')
  await control.next()
  let key = 0
  const request = async (action, params = {}) => { const id = `request-${++key}`; control.ws.send(JSON.stringify(options.wireVersion === 1 ? { type: 'files-request', requestId: id, serviceId: 'target', action, ...params } : { version: 2, kind: 'request', requestId: id, method: 'files.request', params: { serviceId: 'target', action, ...params } })); while (true) { const frame = await control.next(); if (frame.requestId === id) return frame } }
  const localRequest = async (action, params = {}) => { const id = `local-${++key}`; control.ws.send(JSON.stringify(options.wireVersion === 1 ? { type: 'local-files-request', requestId: id, action, ...params } : { version: 2, kind: 'request', requestId: id, method: 'localFiles.request', params: { action, ...params } })); while (true) { const frame = await control.next(); if (frame.requestId === id) return frame } }
  return { ctx, service, unsupported, nodes, open, request, localRequest, counts: () => ({ terminals, channels, runtimeClose }) }
}

test('v2 editor save and rename carry file versions through the control boundary', async t => {
  const f = await fixture(t)
  const opened = (await f.request('readText', { path: '/file' })).result.result
  const saved = await f.request('saveText', { path: '/file', text: 'edited 中文', version: opened.version, generation: opened.generation, targetRevision: opened.targetRevision })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.equal(saved.result.result.task.outcome, 'succeeded')
  assert.equal(f.nodes.get('/file').toString(), 'edited 中文')
  const refreshed = (await f.request('readText', { path: '/file' })).result.result
  const renamed = await f.request('rename', { path: '/file', to: '/renamed', version: refreshed.entry.version })
  assert.equal(renamed.ok, true, JSON.stringify(renamed))
  assert.equal(renamed.result.result.task.outcome, 'succeeded')
  assert.equal(f.nodes.has('/file'), false)
  assert.equal(f.nodes.get('/renamed').toString(), 'edited 中文')
})

for (const wireVersion of [1, 2]) test(`file edit conflict and stale identity cannot write through v${wireVersion}`, async t => {
  const f = await fixture(t, { wireVersion })
  const data = frame => wireVersion === 1 ? frame.result : frame.result.result
  const opened = data(await f.request('readText', { path: '/file' }))
  const values = { path: '/file', text: 'keep my edit', version: opened.version, generation: opened.generation, targetRevision: opened.targetRevision }
  f.nodes.set('/file', Buffer.from('external change'))
  const conflict = data(await f.request('saveText', values)).task
  assert.equal(conflict.outcome, 'failed')
  assert.match(conflict.items[0].error, /FILE_CONFLICT/)
  assert.equal(f.nodes.get('/file').toString(), 'external change')
  const current = data(await f.request('readText', { path: '/file' }))
  for (const stale of [{ generation: current.generation + 1 }, { targetRevision: 'replaced' }]) {
    const result = data(await f.request('saveText', { ...values, version: current.version, ...stale })).task
    assert.equal(result.outcome, 'failed')
    assert.match(result.items[0].error, /FILE_TARGET_CHANGED/)
    assert.equal(f.nodes.get('/file').toString(), 'external change')
  }
  const renamed = data(await f.request('rename', { path: '/file', to: '/旧协议 中文', version: current.entry.version })).task
  assert.equal(renamed.outcome, 'succeeded')
  assert.equal(f.nodes.get('/旧协议 中文').toString(), 'external change')
})

test('file-only control opens one cached capability; terminal acquisition and panel closure remain independent', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  assert.equal((await f.request('capabilities')).result.result.read, true)
  assert.equal((await f.request('list', { path: '/' })).result.result.entries.length, 1)
  assert.deepEqual(f.counts(), { terminals: 0, channels: 1, runtimeClose: 0 })
  assert.equal(f.service.terminalSnapshotOf('target').generation, 0)
  await f.service.connect('target')
  assert.equal(f.counts().terminals, 1)
  assert.equal(f.service.terminalSnapshotOf('target').generation, 1)
  await f.service.fileRequest('target', { action: 'list', path: '/' }, 'next')
  assert.equal(f.counts().channels, 1)
  const caps = await f.unsupported.fileRequest('finos', { action: 'capabilities' }, 'unsupported')
  assert.equal(caps.supported, false)
})

test('admitted binary upload uses ACK backpressure, raw bytes and single-use scoped tickets', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const prepared = (await f.request('prepareUpload', { path: '/', manifest: [{ path: 'binary', type: 'file', size: 5 }] })).result.result
  const ticket = prepared.tickets[0]
  const transfer = await f.open('/plugins/remote-exec/files', `?ticket=${ticket.id}`)
  assert.equal((await transfer.next()).type, 'ready')
  transfer.ws.send(Buffer.from([0, 255, 13, 10, 1]))
  assert.equal((await transfer.next()).type, 'ack')
  transfer.ws.send(JSON.stringify({ type: 'end' }))
  assert.equal((await transfer.next()).type, 'complete')
  assert.deepEqual(f.nodes.get('/binary'), Buffer.from([0, 255, 13, 10, 1]))
  assert.equal(f.counts().terminals, 0)
  await assert.rejects(f.service.fileTransferInfo(ticket.id), /TICKET/)
  const task = (await f.request('task', { taskId: prepared.task.id })).result.result.task
  assert.equal(task.outcome, 'succeeded')
})

test('binary download waits for sink ACK and reports completion through the shared receipt', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const prepared = (await f.request('prepareDownload', { path: '/file' })).result.result
  const transfer = await f.open('/plugins/remote-exec/files', `?ticket=${prepared.tickets[0].id}`)
  assert.equal((await transfer.next()).type, 'ready')
  assert.equal((await transfer.next()).toString(), 'original')
  transfer.ws.send(JSON.stringify({ type: 'ack' }))
  assert.equal((await transfer.next()).type, 'end')
  assert.equal((await f.request('task', { taskId: prepared.task.id })).result.result.task.phase, 'running')
  transfer.ws.send(JSON.stringify({ type: 'complete' }))
  await once(transfer.ws, 'close')
  assert.equal((await f.request('task', { taskId: prepared.task.id })).result.result.task.outcome, 'succeeded')
})

test('download refuses a frame that is not an ack without marking the transfer successful', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  // 首个 binary 后回 error 而不是 ack：下载必须按失败结算，不能留下成功回执。
  const rejected = (await f.request('prepareDownload', { path: '/file' })).result.result
  const stoppedTransfer = await f.open('/plugins/remote-exec/files', `?ticket=${rejected.tickets[0].id}`)
  assert.equal((await stoppedTransfer.next()).type, 'ready')
  assert.equal((await stoppedTransfer.next()).toString(), 'original')
  stoppedTransfer.ws.send(JSON.stringify({ type: 'error', error: 'no ack from sink' }))
  await once(stoppedTransfer.ws, 'close')
  const stopped = (await f.request('task', { taskId: rejected.task.id })).result.result.task
  assert.equal(stopped.outcome, 'failed')
  // error 帧在 Exchange.receive 就被映射为 LOCAL_FILE_FAILED，服务端的 ack 守卫看不到它。
  assert.match(stopped.items[0].error, /LOCAL_FILE_FAILED/)
  // 合法但时序错误的控制帧（complete 冒充 ack）必须由 ack 守卫拒绝。
  const prepared = (await f.request('prepareDownload', { path: '/file' })).result.result
  const transfer = await f.open('/plugins/remote-exec/files', `?ticket=${prepared.tickets[0].id}`)
  assert.equal((await transfer.next()).type, 'ready')
  assert.equal((await transfer.next()).toString(), 'original')
  transfer.ws.send(JSON.stringify({ type: 'complete' }))
  // 去掉守卫的实现会把它当成 ack 并继续发 end；补一个 complete 让其在超时前收敛，红点落在成功态断言上。
  if ((await transfer.next()).type === 'end') transfer.ws.send(JSON.stringify({ type: 'complete' }))
  await once(transfer.ws, 'close')
  const task = (await f.request('task', { taskId: prepared.task.id })).result.result.task
  assert.equal(task.outcome, 'failed')
  assert.match(task.items[0].error, /TRANSFER_PROTOCOL/)
})

test('download requires an explicit complete after end and never settles a save failure as success', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  // 收到 end 后回 error 而不是 complete：必须按失败结算。
  const rejected = (await f.request('prepareDownload', { path: '/file' })).result.result
  const stoppedTransfer = await f.open('/plugins/remote-exec/files', `?ticket=${rejected.tickets[0].id}`)
  assert.equal((await stoppedTransfer.next()).type, 'ready')
  assert.equal((await stoppedTransfer.next()).toString(), 'original')
  stoppedTransfer.ws.send(JSON.stringify({ type: 'ack' }))
  assert.equal((await stoppedTransfer.next()).type, 'end')
  stoppedTransfer.ws.send(JSON.stringify({ type: 'error', error: 'local save failed' }))
  await once(stoppedTransfer.ws, 'close')
  const stopped = (await f.request('task', { taskId: rejected.task.id })).result.result.task
  assert.equal(stopped.outcome, 'failed')
  assert.match(stopped.items[0].error, /LOCAL_FILE_FAILED/)
  // 合法但错误的 ack 不能替代保存确认。
  const prepared = (await f.request('prepareDownload', { path: '/file' })).result.result
  const transfer = await f.open('/plugins/remote-exec/files', `?ticket=${prepared.tickets[0].id}`)
  assert.equal((await transfer.next()).type, 'ready')
  assert.equal((await transfer.next()).toString(), 'original')
  transfer.ws.send(JSON.stringify({ type: 'ack' }))
  assert.equal((await transfer.next()).type, 'end')
  transfer.ws.send(JSON.stringify({ type: 'ack' }))
  await once(transfer.ws, 'close')
  const task = (await f.request('task', { taskId: prepared.task.id })).result.result.task
  assert.equal(task.outcome, 'failed')
  assert.match(task.items[0].error, /TRANSFER_PROTOCOL/)
})

for (const wireVersion of [1, 2]) test(`localFiles control route allows host browsing and blocks local writes when input is disabled (v${wireVersion})`, async t => {
  const f = await fixture(t, { writes: false, wireVersion })
  const data = frame => wireVersion === 1 ? frame.result : frame.result.result
  const roots = data(await f.localRequest('roots'))
  assert.equal(roots.home, homedir())
  assert.equal(roots.computerPath, 'computer://')
  assert.equal(typeof roots.shellSupported, 'boolean')
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-local-route-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(path.join(directory, 'note.txt'), 'hello')
  const listing = data(await f.localRequest('list', { path: directory }))
  assert.equal(listing.path, directory)
  assert.equal(listing.writable, true)
  assert.deepEqual(listing.entries.map(entry => [entry.name, entry.type, entry.size]), [['note.txt', 'file', 5]])
  assert.deepEqual(data(await f.localRequest('icons', { extensions: [] })), { icons: {} })
  const expectError = (frame, code) => {
    if (wireVersion === 1) { assert.equal(frame.type, 'request-error'); assert.match(frame.message, new RegExp(code)) }
    else { assert.equal(frame.ok, false); assert.equal(frame.error.code, code) }
  }
  expectError(await f.localRequest('list', { path: 'relative' }), 'FILE_INVALID_PATH')
  expectError(await f.localRequest('open', { path: directory }), 'FILE_WRITE_DISABLED')
  expectError(await f.localRequest('upload', { serviceId: 'target', paths: [path.join(directory, 'note.txt')], targetDir: '/' }), 'FILE_WRITE_DISABLED')
  assert.deepEqual(f.counts(), { terminals: 0, channels: 0, runtimeClose: 0 })
})

for (const wireVersion of [1, 2]) test(`localFiles pickDirectory stays available in read-only mode and dispatches the current folder (v${wireVersion})`, async t => {
  const calls = []
  const host = {
    async pickDirectory(initial) { calls.push(initial); return { path: 'C:\\picked' } },
    dispose() {},
  }
  const f = await fixture(t, { writes: false, wireVersion, localFilesHost: host })
  const frame = await f.localRequest('pickDirectory', { path: 'C:\\Users\\demo' })
  const value = wireVersion === 1 ? frame.result : frame.result.result
  assert.deepEqual(value, { path: 'C:\\picked' })
  assert.deepEqual(calls, ['C:\\Users\\demo'])
})

test('file route uses anonymous admission and still gates ticket scope', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  // 系统浏览器与工作台共用 anonymous 路由，由 handler 内的双轨准入统一认证。
  const route = f.ctx.upgradeRoutes.get('/plugins/remote-exec/files')
  assert.ok(route)
  assert.equal(route.auth, 'anonymous')
  const prepared = (await f.request('prepareUpload', { path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] })).result.result
  const reject = query => new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${f.ctx.host.address().port}/plugins/remote-exec/files?${query}`)
    ws.on('unexpected-response', (_req, res) => { res.resume(); ws.terminate(); resolve(res.statusCode) }); ws.on('error', () => {})
  })
  assert.equal(await reject(`conversationId=other&ticket=${prepared.tickets[0].id}`), 403)
  assert.equal(await reject('conversationId=main&path=/file'), 403)
})

test('read-only host permits browsing and blocks file mutations before dispatch', { timeout: 5000 }, async t => {
  const f = await fixture(t, { writes: false })
  assert.equal((await f.request('list', { path: '/' })).ok, true)
  const reply = await f.request('mkdir', { path: '/no' })
  assert.equal(reply.ok, false)
  assert.equal(reply.error.code, 'FILE_WRITE_DISABLED')
  assert.equal((await f.service.operationRecords()).length, 0)
})

test('download final sink failure records a failed item and permits a confirmed failed-item retry', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const prepared = (await f.request('prepareDownload', { path: '/file' })).result.result
  const transfer = await f.open('/plugins/remote-exec/files', `?ticket=${prepared.tickets[0].id}`)
  await transfer.next(); await transfer.next()
  transfer.ws.send(JSON.stringify({ type: 'ack' }))
  assert.equal((await transfer.next()).type, 'end')
  transfer.ws.send(JSON.stringify({ type: 'error', error: 'disk full on final close' }))
  await once(transfer.ws, 'close')
  const task = (await f.request('task', { taskId: prepared.task.id })).result.result.task
  assert.equal(task.outcome, 'failed')
  assert.match(task.items[0].error, /LOCAL_FILE_FAILED/)
  assert.equal((await f.request('retry', { taskId: task.id })).result.result.tickets.length, 1)
})

test('cancelling a stalled upload closes its data socket promptly and never commits the staged file', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const prepared = (await f.request('prepareUpload', { path: '/', manifest: [{ path: 'cancelled', type: 'file', size: 2 }] })).result.result
  const transfer = await f.open('/plugins/remote-exec/files', `?ticket=${prepared.tickets[0].id}`)
  await transfer.next(); transfer.ws.send(Buffer.from('x')); await transfer.next()
  const closed = once(transfer.ws, 'close')
  await f.request('cancel', { taskId: prepared.task.id })
  await closed
  assert.equal(f.nodes.has('/cancelled'), false)
  assert.equal((await f.request('task', { taskId: prepared.task.id })).result.result.task.outcome, 'cancelled')
  assert.equal(f.counts().terminals, 0)
})
