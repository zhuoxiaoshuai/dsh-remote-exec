import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OperationStore } from '../src/foundation/operation-store.ts'
import { FileService } from '../src/files/service.ts'
import { FileScheduler } from '../src/files/scheduler.ts'

async function fixture(t, initial = {}, options = {}, storeOptions = {}) {
  const nodes = new Map([['/', { type: 'directory', data: Buffer.alloc(0), v: 1 }], ...Object.entries(initial).map(([path, value]) => [path, { type: ['directory', 'symlink'].includes(value) ? value : 'file', data: Buffer.from(['directory', 'symlink'].includes(value) ? '' : value), v: 1 }])])
  let stages = 0, aborts = 0, current = true, lost = false
  const entry = (path, node) => node ? { name: path.split('/').at(-1), path, type: node.type, size: node.data.length, mtimeMs: node.v, version: String(node.v) } : null
  const handle = {
    capabilities: { read: true, write: true, mkdir: true, rename: true, remove: true },
    async stat(path) { return entry(path, nodes.get(path)) },
    async list(path) { return [...nodes].filter(([key]) => key !== path && key.slice(0, key.lastIndexOf('/')) === (path === '/' ? '' : path)).map(([key, node]) => entry(key, node)) },
    async *read(path) { const data = nodes.get(path).data; for (let i = 0; i < data.length; i += 3) yield data.subarray(i, i + 3) },
    async beginWrite(path) {
      stages++; const chunks = []; let committed = false
      return {
        async write(chunk) { chunks.push(Buffer.from(chunk)) },
        async commit(version) {
          if ((nodes.get(path) ? String(nodes.get(path).v) : null) !== version) throw new Error('FILE_CONFLICT')
          nodes.set(path, { type: 'file', data: Buffer.concat(chunks), v: (nodes.get(path)?.v ?? 0) + 1 }); committed = true
          if (lost) throw new Error('FILE_UNKNOWN')
        },
        async abort() { if (!committed) aborts++ },
      }
    },
    async mkdir(path) { if (nodes.has(path)) throw new Error('FILE_EXISTS'); nodes.set(path, { type: 'directory', data: Buffer.alloc(0), v: 1 }) },
    async rename(from, to) { nodes.set(to, nodes.get(from)); nodes.delete(from) },
    async remove(path) { nodes.delete(path) },
    close() {},
  }
  const directory = await mkdtemp(join(tmpdir(), 'files-test-'))
  const store = new OperationStore('files-test', { persistent: false, directory, ...storeOptions })
  await store.load()
  const service = new FileService({ store, resolveTarget: async () => ({ handle, generation: 1, targetRevision: 'target', isCurrent: () => current, signal: options.signal }), ...options })
  t.after(async () => { await service.close(); await store.close(); await rm(directory, { recursive: true, force: true }) })
  const identity = { actorKey: 'host:user', serviceId: 'service', requestKey: 'initial' }
  let index = 0
  const request = input => service.request({ ...identity, requestKey: String(++index) }, input)
  return { service, handle, nodes, store, identity, request, invalidate: () => { current = false }, lose: () => { lost = true }, counts: () => ({ stages, aborts }) }
}
async function* data(value) { yield Buffer.from(value) }
const tick = () => new Promise(resolve => setImmediate(resolve))

test('a finish failure leaves a trace and marks the task outcome unknown', async t => {
  const f = await fixture(t)
  // 收据写盘被占用：finish() 自身失败，不能被静默吞掉。
  const settle = f.store.settle.bind(f.store)
  f.store.settle = async () => { throw new Error('OPERATION_STORE_LOCKED: lock held by a live process') }
  const error = t.mock.method(console, 'error')
  const created = await f.request({ action: 'mkdir', path: '/newdir' })
  await tick()
  const task = f.service.task(created.task.id, f.identity)
  assert.equal(task.items[0].status, 'unknown')
  assert.match(task.items[0].error, /FILE_FINISH_FAILED: OPERATION_STORE_LOCKED/)
  assert.ok(error.mock.calls.some(call => String(call.arguments[0]).includes(created.task.id)))
  // 恢复写盘能力，让夹具的 close() 收尾走正常路径。
  f.store.settle = settle
})

test('entry/depth preflight limits reject whole operations before any remote mutation', async t => {
  const f = await fixture(t, { '/tree': 'directory', '/tree/a': 'a', '/tree/deep': 'directory', '/tree/deep/data': 'x' }, { maxEntries: 3, maxDepth: 1 })
  await assert.rejects(f.request({ action: 'planDelete', path: '/tree' }), /FILE_(ENTRY|DEPTH)_LIMIT/)
  await assert.rejects(f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'new/a/b', type: 'file', size: 1 }] }), /FILE_INVALID_MANIFEST/)
  assert.equal(f.nodes.size, 5)
  assert.equal(f.counts().stages, 0)
  assert.equal(f.store.list().length, 0)
})

test('remote read-only and disk-full failures preserve original data, cleanup and settle known failures', async t => {
  const f = await fixture(t, { '/existing': 'original' })
  const original = f.handle.beginWrite.bind(f.handle)
  f.handle.beginWrite = async path => {
    if (path === '/readonly') throw new Error('EACCES: read-only directory')
    const stage = await original(path)
    return { ...stage, async write() { throw new Error('ENOSPC: disk full') } }
  }
  const prepared = await f.request({ action: 'prepareUpload', path: '/', overwrite: 'replace', manifest: [{ path: 'readonly', type: 'file', size: 1 }, { path: 'existing', type: 'file', size: 1 }] })
  for (const ticket of prepared.tickets) await assert.rejects(f.service.upload(ticket.id, data('x'), f.identity), /EACCES|ENOSPC/)
  const task = f.service.task(prepared.task.id, f.identity)
  assert.equal(task.outcome, 'failed')
  assert.equal(task.items.every(item => item.status === 'failed'), true)
  assert.equal(f.nodes.get('/existing').data.toString(), 'original')
  assert.equal(f.nodes.has('/readonly'), false)
  assert.equal(f.counts().aborts, 1)
})

test('expired upload ticket cannot dispatch and settles its pending item without a stage', async t => {
  const f = await fixture(t)
  const prepared = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'expired', type: 'file', size: 1 }] })
  prepared.tickets[0].expiresAt = 0
  assert.throws(() => f.service.ticketMetadata(prepared.tickets[0].id), /TICKET_EXPIRED/)
  await f.service.expire()
  assert.equal(f.service.task(prepared.task.id, f.identity).outcome, 'failed')
  assert.equal(f.counts().stages, 0)
})

test('rename observes the selected source version and directory browsing never follows a symlink', async t => {
  const f = await fixture(t, { '/file': 'original', '/link': 'symlink' })
  f.nodes.get('/file').v++
  const renamed = await f.request({ action: 'rename', path: '/file', to: '/new', version: '1' })
  assert.equal(renamed.task.outcome, 'failed')
  assert.equal(f.nodes.has('/new'), false)
  await assert.rejects(f.request({ action: 'list', path: '/link' }), /FILE_NOT_DIRECTORY/)
})

test('cleanup failure remains visible alongside a known failed upload receipt', async t => {
  const f = await fixture(t)
  f.handle.beginWrite = async () => ({ async write() { throw new Error('ENOSPC') }, async commit() {}, async abort() { throw new Error('EACCES removing temporary file') } })
  const prepared = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] })
  await assert.rejects(f.service.upload(prepared.tickets[0].id, data('x'), f.identity), /ENOSPC/)
  const task = f.service.task(prepared.task.id, f.identity)
  assert.equal(task.outcome, 'failed')
  assert.match(task.items[0].error, /ENOSPC.*FILE_CLEANUP_FAILED/)
})

test('UTF8 text preserves BOM and CRLF, rejects stale save without replacing original', async t => {
  const f = await fixture(t, { '/text': '\ufeff中文\r\n' })
  const read = await f.request({ action: 'readText', path: '/text' })
  assert.equal(read.text, '\ufeff中文\r\n')
  f.nodes.get('/text').v++
  const saved = await f.request({ action: 'saveText', path: '/text', text: 'changed', version: read.version, generation: read.generation, targetRevision: read.targetRevision })
  assert.equal(saved.task.outcome, 'failed')
  assert.equal(f.nodes.get('/text').data.toString(), read.text)
  assert.equal(f.counts().stages, 0)
})

test('text hash detects same-size edits when metadata version is unchanged', async t => {
  const f = await fixture(t, { '/text': 'one' })
  const read = await f.request({ action: 'readText', path: '/text' })
  f.nodes.get('/text').data = Buffer.from('two')
  const result = await f.request({ action: 'saveText', path: '/text', text: 'new', version: read.version, generation: read.generation, targetRevision: read.targetRevision })
  assert.equal(result.task.outcome, 'failed')
  assert.equal(f.nodes.get('/text').data.toString(), 'two')
  assert.equal(f.counts().stages, 0)
})

test('text save uses staged commit and keeps a terminal authoritative receipt', async t => {
  const f = await fixture(t, { '/text': 'one' })
  const read = await f.request({ action: 'readText', path: '/text' })
  const result = await f.request({ action: 'saveText', path: '/text', text: 'new\r\n', version: read.version, generation: read.generation, targetRevision: read.targetRevision })
  assert.equal(result.task.outcome, 'succeeded')
  assert.equal(f.nodes.get('/text').data.toString(), 'new\r\n')
  assert.equal(f.store.get(result.task.id).outcome, 'succeeded')
})

test('oversized text is rejected before any receipt creation or payload hashing', async t => {
  const f = await fixture(t)
  let created = 0
  const create = f.store.create.bind(f.store)
  f.store.create = async draft => { created++; return create(draft) }
  const text = 'x'.repeat(2 * 1024 * 1024 + 1)
  await assert.rejects(
    f.request({ action: 'saveText', path: '/text', text, version: '1:sha256:00', generation: 1, targetRevision: 'target' }),
    /FILE_TEXT_LIMIT/,
  )
  assert.equal(created, 0, '超限文本不得先进入深拷贝与回执哈希')
  assert.equal(f.store.list().length, 0)
  await assert.rejects(f.request({ action: 'saveText', path: '/text', text: 42, version: '1:sha256:00', generation: 1, targetRevision: 'target' }), /FILE_INVALID_REQUEST/)
})

test('recursive download retains empty directories and skips links without traversal', async t => {
  const f = await fixture(t, { '/tree': 'directory', '/tree/空': 'directory', '/tree/data': 'binary', '/tree/link': 'symlink' })
  const result = await f.request({ action: 'prepareDownload', path: '/tree' })
  assert.equal(result.entries.length, 4)
  assert.equal(result.tickets.length, 1)
  const chunks = []; for await (const chunk of f.service.download(result.tickets[0].id, f.identity)) chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).toString(), 'binary')
  const task = f.service.task(result.task.id, f.identity)
  assert.equal(task.outcome, 'succeeded')
  assert.equal(task.items.find(item => item.path.endsWith('/link')).status, 'skipped')
  assert.equal(f.store.get(task.id).fileDetails.items.length, 4)
})

test('ticket overflow fails the whole task without evicting another task tickets', async t => {
  const f = await fixture(t, { '/first': 'first', '/dir': 'directory', '/dir/a': 'a', '/dir/b': 'b' }, { maxTickets: 2 })
  const kept = await f.request({ action: 'prepareDownload', path: '/first' })
  assert.equal(kept.tickets.length, 1)
  await assert.rejects(f.request({ action: 'prepareDownload', path: '/dir', acknowledgeDirectories: true }), /FILE_TICKET_LIMIT/)
  assert.equal(f.service.tickets.size, 1, '超限任务不能淘汰其他任务未领取的票据')
  const failedId = [...f.service.tasks.keys()].find(id => id !== kept.task.id)
  const failed = f.service.task(failedId, f.identity).items
  assert.ok(failed.length > 0 && failed.every(item => item.status === 'failed' && /FILE_TICKET_LIMIT/.test(item.error)), '整任务以 FILE_TICKET_LIMIT 失败，而不是票据过期')
  const chunks = []
  for await (const chunk of f.service.download(kept.tickets[0].id, f.identity)) chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).toString(), 'first', '其他任务未领取的票据仍然有效')
})

test('manifest traversal and file ancestor conflicts fail before any remote writes', async t => {
  const f = await fixture(t)
  await assert.rejects(f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: '../escape', type: 'file', size: 1 }] }), /INVALID_PATH/)
  await assert.rejects(f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }, { path: 'a/b', type: 'file', size: 1 }] }), /INVALID_MANIFEST/)
  assert.equal(f.counts().stages, 0)
})

test('upload preflight stats manifest entries concurrently under a fixed bound', async t => {
  const f = await fixture(t)
  const seen = new Set()
  let inflight = 0, peak = 0
  const stat = f.handle.stat.bind(f.handle)
  f.handle.stat = async path => {
    seen.add(path); inflight++; peak = Math.max(peak, inflight)
    await new Promise(resolve => setTimeout(resolve, 5))
    try { return await stat(path) } finally { inflight-- }
  }
  const manifest = Array.from({ length: 20 }, (_, i) => ({ path: `f${i}`, type: 'file', size: 1 }))
  const prepared = await f.request({ action: 'prepareUpload', path: '/', manifest })
  assert.equal(prepared.tickets.length, 20)
  for (const row of manifest) assert.equal(seen.has(`/${row.path}`), true, `stat 必须覆盖 ${row.path}`)
  assert.ok(peak > 1, `目录上传的预检必须并发，peak=${peak}`)
  assert.ok(peak <= 8, `并发必须封顶 8，peak=${peak}`)
})

test('a failing preflight stat aborts prepareUpload before any task or ticket is created', async t => {
  const f = await fixture(t)
  const stat = f.handle.stat.bind(f.handle)
  f.handle.stat = async path => {
    if (path === '/boom') throw new Error('FILE_IO: stat exploded')
    return stat(path)
  }
  const manifest = [...Array.from({ length: 12 }, (_, i) => ({ path: `f${i}`, type: 'file', size: 1 })), { path: 'boom', type: 'file', size: 1 }]
  await assert.rejects(f.request({ action: 'prepareUpload', path: '/', manifest }), /stat exploded/)
  assert.equal(f.store.list().length, 0, '预检失败不能留下任务收据')
  assert.equal(f.counts().stages, 0)
  assert.equal(f.nodes.size, 1, '预检失败不能改动远端')
})

test('ticket owner, direction and target generation are checked before consuming upload', async t => {
  const f = await fixture(t)
  const result = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] })
  const ticket = result.tickets[0].id
  await assert.rejects(f.service.upload(ticket, data('x'), { ...f.identity, actorKey: 'other' }), /ACCESS_DENIED/)
  await assert.rejects(async () => { for await (const chunk of f.service.download(ticket, f.identity)) void chunk }, /ACCESS_DENIED/)
  f.invalidate()
  await assert.rejects(f.service.upload(ticket, data('x'), f.identity), /TARGET_CHANGED/)
  assert.equal(f.counts().stages, 0)
})

test('short uploads clean staging and unknown commit receipts cannot retry', async t => {
  const f = await fixture(t)
  const result = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 2 }] })
  await assert.rejects(f.service.upload(result.tickets[0].id, data('x'), f.identity), /TRANSFER_SIZE/)
  assert.equal(f.nodes.has('/a'), false)
  assert.equal(f.counts().aborts, 1)
  f.lose()
  const second = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'b', type: 'file', size: 1 }] })
  await assert.rejects(f.service.upload(second.tickets[0].id, data('x'), f.identity), /UNKNOWN/)
  assert.equal(f.service.task(second.task.id, f.identity).outcome, 'unknown')
  await assert.rejects(f.request({ action: 'retry', taskId: second.task.id }), /RETRY_UNSAFE/)
})

test('recursive delete rejects changed membership and root before removing entries', async t => {
  const f = await fixture(t, { '/tree': 'directory', '/tree/a': 'a' })
  await assert.rejects(f.request({ action: 'planDelete', path: '/' }), /ROOT_PROTECTED/)
  const plan = await f.request({ action: 'planDelete', path: '/tree' })
  f.nodes.set('/tree/new', { type: 'file', data: Buffer.from('new'), v: 1 })
  const result = await f.request({ action: 'delete', path: '/tree', planId: plan.planId })
  assert.equal(result.task.outcome, 'failed')
  assert.equal(f.nodes.has('/tree/a'), true)
})

test('SFTP mutation timeouts settle as unknown and cannot be retried blindly', async t => {
  const f = await fixture(t, { '/source': 'data', '/tree': 'directory', '/tree/a': 'a' })
  const timeout = () => { throw new Error('FILE_UNKNOWN: SFTP_TIMEOUT') }
  f.handle.mkdir = timeout
  const made = await f.request({ action: 'mkdir', path: '/new' })
  assert.equal(made.task.outcome, 'unknown')
  f.handle.rename = timeout
  const renamed = await f.request({ action: 'rename', path: '/source', to: '/renamed' })
  assert.equal(renamed.task.outcome, 'unknown')
  const plan = await f.request({ action: 'planDelete', path: '/tree' })
  f.handle.remove = timeout
  const removed = await f.request({ action: 'delete', path: '/tree', planId: plan.planId })
  assert.equal(removed.task.outcome, 'unknown')
  assert.equal(removed.task.items.find(item => item.path === '/tree/a').status, 'unknown')
  await assert.rejects(f.request({ action: 'retry', taskId: removed.task.id }), /FILE_RETRY_UNSAFE/)
})

test('delete plan capacity is reserved before traversal and expires cleanly', async t => {
  const f = await fixture(t, { '/tree': 'directory', '/tree/a': 'a' }, { maxPlans: 1 })
  const list = f.handle.list.bind(f.handle)
  let entered, release
  const listing = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  t.after(() => release())
  f.handle.list = async path => { entered(); await gate; return list(path) }
  const first = f.request({ action: 'planDelete', path: '/tree' })
  await listing
  await assert.rejects(f.request({ action: 'planDelete', path: '/tree' }), /FILE_PLAN_LIMIT/)
  assert.equal(f.service.planReservations.size, 1)
  release()
  const planned = await first
  assert.equal(f.service.plans.size, 1)
  assert.equal(f.service.planReservations.size, 0)
  f.service.plans.get(planned.planId).expires = 0
  await f.service.expire()
  assert.equal(f.service.plans.size, 0)
  assert.equal((await f.request({ action: 'planDelete', path: '/tree' })).entries, 2)
})

test('failed and oversized delete plans release capacity without retaining metadata', async t => {
  const failed = await fixture(t, { '/tree': 'directory', '/tree/a': 'a' }, { maxPlans: 1 })
  const list = failed.handle.list.bind(failed.handle)
  failed.handle.list = async () => { throw new Error('LIST_FAILED') }
  await assert.rejects(failed.request({ action: 'planDelete', path: '/tree' }), /LIST_FAILED/)
  assert.equal(failed.service.plans.size, 0)
  assert.equal(failed.service.planReservations.size, 0)
  failed.handle.list = list
  assert.equal((await failed.request({ action: 'planDelete', path: '/tree' })).entries, 2)

  const oversized = await fixture(t, { '/tree': 'directory' }, { maxPlanBytes: 1 })
  await assert.rejects(oversized.request({ action: 'planDelete', path: '/tree' }), /FILE_PLAN_LIMIT/)
  assert.equal(oversized.service.plans.size, 0)
  assert.equal(oversized.service.planReservations.size, 0)
})

test('delete blocks ancestors of a failed child without blocking siblings', async t => {
  const f = await fixture(t, { '/tree': 'directory', '/tree/a': 'directory', '/tree/a/b': 'blocked', '/tree/c': 'sibling' })
  const plan = await f.request({ action: 'planDelete', path: '/tree' })
  const remove = f.handle.remove.bind(f.handle)
  const removals = []
  f.handle.remove = async path => {
    removals.push(path)
    if (path === '/tree/a/b') throw new Error('EACCES: denied')
    return remove(path)
  }
  const result = await f.request({ action: 'delete', path: '/tree', planId: plan.planId })
  assert.equal(result.task.outcome, 'failed')
  assert.deepEqual(new Set(removals), new Set(['/tree/a/b', '/tree/c']))
  assert.equal(removals.length, 2)
  const items = new Map(result.task.items.map(item => [item.path, item]))
  assert.equal(items.get('/tree/a/b').status, 'failed')
  assert.equal(items.get('/tree/c').status, 'succeeded')
  assert.equal(items.get('/tree/a').status, 'failed')
  assert.match(items.get('/tree/a').error, /FILE_CONFLICT/)
  assert.equal(items.get('/tree').status, 'failed')
  assert.match(items.get('/tree').error, /FILE_CONFLICT/)
  assert.equal(f.nodes.has('/tree/c'), false)
  assert.equal(f.nodes.has('/tree/a/b'), true)
})

test('writes are serial per service while separate service and reads share bounded permits', async () => {
  const scheduler = new FileScheduler(4, 2)
  let active = 0, peak = 0
  const job = () => scheduler.schedule('one', true, undefined, async () => { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 5)); active-- })
  await Promise.all([job(), job(), job()])
  assert.equal(peak, 1)
})

test('scheduler admits one reader per service and queues the rest in order', async () => {
  const scheduler = new FileScheduler(2, 1)
  const started = [], releases = []
  const run = label => scheduler.schedule('svc', false, undefined, () => new Promise(resolve => { started.push(label); releases.push(() => resolve(label)) }))
  const first = run('first'), second = run('second'), third = run('third')
  await tick()
  assert.deepEqual(started, ['first'])
  releases[0]()
  assert.equal(await first, 'first')
  await tick()
  assert.deepEqual(started, ['first', 'second'])
  releases[1]()
  assert.equal(await second, 'second')
  await tick()
  assert.deepEqual(started, ['first', 'second', 'third'])
  releases[2]()
  assert.equal(await third, 'third')
})

test('scheduler rejects an already aborted request without running it', async () => {
  const scheduler = new FileScheduler(2, 1)
  const controller = new AbortController(); controller.abort()
  let ran = 0
  await assert.rejects(scheduler.schedule('svc', false, controller.signal, async () => { ran++ }), /FILE_CANCELLED/)
  assert.equal(ran, 0)
})

test('cancelling a queued read removes it without holding the service slot', async () => {
  const scheduler = new FileScheduler(2, 1)
  let release, ran = 0
  const first = scheduler.schedule('svc', false, undefined, () => new Promise(resolve => { release = resolve }))
  const controller = new AbortController()
  const cancelled = scheduler.schedule('svc', false, controller.signal, async () => { ran++ })
  await tick()
  controller.abort()
  await assert.rejects(cancelled, /FILE_CANCELLED/)
  const third = scheduler.schedule('svc', false, undefined, async () => 'third')
  await tick()
  assert.equal(ran, 0)
  release('first')
  assert.equal(await first, 'first')
  assert.equal(await third, 'third')
  assert.equal(ran, 0)
})

test('a settled receipt write failure does not downgrade a finished mkdir', async t => {
  const f = await fixture(t, {}, {}, { persistent: true, writer: async (path, contents) => { if (contents.includes('"outcome":"succeeded"')) throw new Error('disk full') } })
  const result = await f.request({ action: 'mkdir', path: '/made' })
  assert.equal(f.nodes.has('/made'), true)
  assert.equal(result.task.outcome, 'succeeded')
  assert.equal(result.task.items[0].status, 'succeeded')
  assert.equal(result.task.items[0].error, undefined)
})

test('file paths reject traversal and overlong values before any mutation', async t => {
  const f = await fixture(t, { '/b': 'x' })
  await assert.rejects(f.request({ action: 'list', path: '/a/../b' }), /FILE_INVALID_PATH/)
  await assert.rejects(f.request({ action: 'list', path: `/${'a'.repeat(16384)}` }), /FILE_INVALID_PATH/)
  assert.equal(f.store.list().length, 0)
})

test('trailing slashes resolve to the same canonical directory', async t => {
  const f = await fixture(t, { '/b': 'directory', '/b/a': 'x' })
  const listing = await f.request({ action: 'list', path: '/b/' })
  assert.deepEqual(listing.entries.map(entry => entry.path), ['/b/a'])
  const upload = await f.request({ action: 'prepareUpload', path: '/b/', manifest: [{ path: 'c', type: 'file', size: 1 }] })
  assert.equal(upload.task.items[0].path, '/b/c')
})

test('download settles only after local sink completion and records local failure', async t => {
  const f = await fixture(t, { '/a': 'data' })
  const result = await f.request({ action: 'prepareDownload', path: '/a' })
  for await (const chunk of f.service.download(result.tickets[0].id, f.identity, true)) void chunk
  assert.equal(f.service.task(result.task.id, f.identity).phase, 'running')
  await f.service.finishDownload(result.tickets[0].id, f.identity, false, 'local disk full')
  assert.equal(f.service.task(result.task.id, f.identity).outcome, 'failed')
  assert.equal(f.service.task(result.task.id, f.identity).items[0].error, 'local disk full')
})

test('local transfer rejection settles unclaimed ticket and prevents replay', async t => {
  const f = await fixture(t)
  const result = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] })
  const rejected = await f.request({ action: 'rejectTransfer', ticketId: result.tickets[0].id, error: 'cannot read local file' })
  assert.equal(rejected.task.outcome, 'failed')
  await assert.rejects(f.service.upload(result.tickets[0].id, data('x'), f.identity), /TICKET_EXPIRED/)
  assert.equal(f.counts().stages, 0)
})

test('old editor generation cannot write even when content and version still match', async t => {
  const f = await fixture(t, { '/a': 'data' })
  const read = await f.request({ action: 'readText', path: '/a' })
  const result = await f.request({ action: 'saveText', path: '/a', text: 'changed', version: read.version, generation: 0, targetRevision: read.targetRevision })
  assert.equal(result.task.outcome, 'failed')
  assert.equal(f.nodes.get('/a').data.toString(), 'data')
  assert.equal(f.counts().stages, 0)
})

test('simultaneous successful uploads settle one parent without duplicate terminal transitions', async t => {
  const f = await fixture(t)
  const result = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }, { path: 'b', type: 'file', size: 1 }] })
  await Promise.all(result.tickets.map(ticket => f.service.upload(ticket.id, data('x'), f.identity)))
  assert.equal(f.service.task(result.task.id, f.identity).outcome, 'succeeded')
  assert.equal(f.store.get(result.task.id).fileDetails.items.length, 2)
})

test('deferred consumer return preserves running until local sink failure is recorded', async t => {
  const f = await fixture(t, { '/a': 'longer than one chunk' })
  const result = await f.request({ action: 'prepareDownload', path: '/a' })
  const iterator = f.service.download(result.tickets[0].id, f.identity, true)[Symbol.asyncIterator]()
  await iterator.next()
  await iterator.return()
  assert.equal(f.service.task(result.task.id, f.identity).items[0].status, 'running')
  await f.service.finishDownload(result.tickets[0].id, f.identity, false, 'local write failed')
  assert.equal(f.service.task(result.task.id, f.identity).outcome, 'failed')
  assert.equal(f.service.task(result.task.id, f.identity).items[0].error, 'local write failed')
})

test('deferred completion calls are idempotent and cancelled transfer reaches terminal state', async t => {
  const f = await fixture(t, { '/a': 'abcdef' })
  const result = await f.request({ action: 'prepareDownload', path: '/a' })
  const iterator = f.service.download(result.tickets[0].id, f.identity, true)[Symbol.asyncIterator]()
  await iterator.next()
  await f.service.cancel(result.task.id, f.identity)
  await iterator.return()
  await Promise.all([f.service.finishDownload(result.tickets[0].id, f.identity, false, 'cancelled'), f.service.finishDownload(result.tickets[0].id, f.identity, false, 'cancelled')])
  assert.equal(f.service.task(result.task.id, f.identity).outcome, 'cancelled')
  const pending = await f.request({ action: 'prepareDownload', path: '/a' })
  await f.service.cancel(pending.task.id, f.identity)
  assert.equal(f.service.task(pending.task.id, f.identity).outcome, 'cancelled')
})

test('empty directory download waits for local directory acknowledgement', async t => {
  const f = await fixture(t, { '/empty': 'directory' })
  const result = await f.request({ action: 'prepareDownload', path: '/empty', acknowledgeDirectories: true })
  assert.equal(result.tickets.length, 0)
  assert.equal(result.task.phase, 'running')
  assert.equal(result.task.items[0].status, 'pending')
  const completed = await f.request({ action: 'completeEntry', taskId: result.task.id, path: '/empty', status: 'succeeded' })
  assert.equal(completed.task.outcome, 'succeeded')
})

test('prepareDownloadSet merges selected roots once and rejects conflicting or empty selections', async t => {
  const f = await fixture(t, { '/a': 'abc', '/dir': 'directory', '/dir/b': 'de' })
  const result = await f.request({ action: 'prepareDownloadSet', paths: ['/dir', '/a', '/a', '/dir/b'], acknowledgeDirectories: true })
  assert.deepEqual(result.entries.map(entry => [entry.path, entry.type]), [['/a', 'file'], ['/dir', 'directory'], ['/dir/b', 'file']])
  assert.deepEqual(result.tickets.map(ticket => ticket.path).sort(), ['/a', '/dir/b'])
  assert.equal(result.task.totalItems, 3)
  assert.equal(result.task.items.find(item => item.path === '/dir').status, 'pending')
  await assert.rejects(f.request({ action: 'completeEntry', taskId: result.task.id, path: '/a', status: 'succeeded' }), /FILE_INVALID_ENTRY_COMPLETION/)
  const acknowledged = await f.request({ action: 'completeEntry', taskId: result.task.id, path: '/dir', status: 'succeeded' })
  assert.equal(acknowledged.task.items.find(item => item.path === '/dir').status, 'succeeded')
  await assert.rejects(f.request({ action: 'prepareDownloadSet', paths: [] }), /FILE_INVALID_REQUEST: invalid paths/)
  await assert.rejects(f.request({ action: 'prepareDownloadSet', paths: ['/a', '/a/child'] }), /FILE_INVALID_REQUEST: conflicting paths/)
  await assert.rejects(f.request({ action: 'prepareDownloadSet', paths: ['/missing'] }), /FILE_NOT_FOUND/)
  await assert.rejects(f.request({ action: 'prepareDownloadSet', paths: Array.from({ length: 1001 }, (_, index) => `/f${index}`) }), /FILE_INVALID_REQUEST: invalid paths/)
})

test('skipDownload settles existing targets without reading bytes and keeps remaining entries running', async t => {
  const f = await fixture(t, { '/a': 'abc', '/b': 'de' })
  const result = await f.request({ action: 'prepareDownloadSet', paths: ['/a', '/b'], overwrite: 'skip' })
  const [first, second] = result.tickets
  await assert.rejects(f.service.skipDownload(first.id, { ...f.identity, actorKey: 'other' }), /FILE_ACCESS_DENIED/)
  await f.service.skipDownload(first.id, f.identity)
  let task = f.service.task(result.task.id, f.identity)
  assert.equal(task.items.find(item => item.path === '/a').status, 'skipped')
  assert.equal(task.items.find(item => item.path === '/b').status, 'pending')
  assert.equal(task.items.find(item => item.path === '/a').bytes, 0)
  assert.equal(task.phase, 'running')
  await f.service.skipDownload(first.id, f.identity)
  await f.service.finishDownload(first.id, f.identity)
  assert.equal(f.service.task(result.task.id, f.identity).items.find(item => item.path === '/a').status, 'skipped')
  await f.service.skipDownload(second.id, f.identity)
  task = f.service.task(result.task.id, f.identity)
  assert.equal(task.outcome, 'succeeded')
  assert.equal(task.bytes, 0)
  const upload = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'c', type: 'file', size: 1 }] })
  await assert.rejects(f.service.skipDownload(upload.tickets[0].id, f.identity), /FILE_ACCESS_DENIED/)
})

test('directory download failure is authoritative and retry includes only failed directory', async t => {
  const f = await fixture(t, { '/tree': 'directory', '/tree/empty': 'directory' })
  const result = await f.request({ action: 'prepareDownload', path: '/tree', acknowledgeDirectories: true })
  await f.request({ action: 'completeEntry', taskId: result.task.id, path: '/tree', status: 'succeeded' })
  const failed = await f.request({ action: 'completeEntry', taskId: result.task.id, path: '/tree/empty', status: 'failed', error: 'local directory permission denied' })
  assert.equal(failed.task.outcome, 'failed')
  assert.equal(f.store.get(result.task.id).fileDetails.items[1].error, 'local directory permission denied')
  const retry = await f.request({ action: 'retry', taskId: result.task.id })
  assert.equal(retry.entries.length, 1)
  assert.equal(retry.entries[0].path, '/tree/empty')
  assert.equal(retry.tickets.length, 0)
  assert.equal(retry.task.items[0].status, 'pending')
  await f.request({ action: 'completeEntry', taskId: retry.task.id, path: '/tree/empty', status: 'succeeded' })
  assert.equal(f.service.task(retry.task.id, f.identity).outcome, 'succeeded')
})

test('directory completion checks actor and exact entry path and preserves prior failure', async t => {
  const f = await fixture(t, { '/empty': 'directory' })
  const result = await f.request({ action: 'prepareDownload', path: '/empty', acknowledgeDirectories: true })
  await assert.rejects(f.service.request({ ...f.identity, actorKey: 'other' }, { action: 'completeEntry', taskId: result.task.id, path: '/empty', status: 'succeeded' }), /ACCESS_DENIED/)
  await assert.rejects(f.request({ action: 'completeEntry', taskId: result.task.id, path: '/different', status: 'succeeded' }), /INVALID_ENTRY_COMPLETION/)
  await f.request({ action: 'completeEntry', taskId: result.task.id, path: '/empty', status: 'failed', error: 'disk full' })
  const unchanged = await f.request({ action: 'completeEntry', taskId: result.task.id, path: '/empty', status: 'succeeded' })
  assert.equal(unchanged.task.outcome, 'failed')
  assert.equal(unchanged.task.items[0].error, 'disk full')
})

test('settled tasks past the retention bound are evicted while their receipt stays readable', async t => {
  const f = await fixture(t, {}, { maxTasks: 2 })
  const ids = []
  for (const name of ['a', 'b', 'c']) ids.push((await f.request({ action: 'mkdir', path: `/${name}` })).task.id)
  assert.equal(f.service.tasks.size, 2)
  const evicted = f.service.task(ids[0], f.identity)
  assert.equal(evicted.outcome, 'succeeded')
  assert.deepEqual(evicted.items.map(item => item.path), ['/a'])
  assert.equal(evicted.totalItems, 1)
  await f.service.cancel(ids[0], f.identity)
})

test('active tasks cannot grow past the retention bound', async t => {
  const f = await fixture(t, {}, { maxTasks: 1 })
  await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] })
  assert.equal(f.service.tasks.size, 1)
  await assert.rejects(f.request({ action: 'mkdir', path: '/blocked' }), /FILE_QUEUE_FULL/)
  assert.equal(f.nodes.has('/blocked'), false)
  assert.equal(f.store.list().length, 1)
})

test('a rejected download permit fails the item before any remote read', async t => {
  const f = await fixture(t, { '/a': 'data' }, { scheduler: { schedule: async () => { throw new Error('FILE_QUEUE_FULL') } } })
  const result = await f.request({ action: 'prepareDownload', path: '/a' })
  let reads = 0
  const original = f.handle.read.bind(f.handle)
  f.handle.read = async function* (...args) { reads++; yield* original(...args) }
  await assert.rejects(async () => { for await (const chunk of f.service.download(result.tickets[0].id, f.identity)) void chunk }, /FILE_QUEUE_FULL/)
  assert.equal(reads, 0)
  const task = f.service.task(result.task.id, f.identity)
  assert.equal(task.items[0].status, 'failed')
  assert.match(task.items[0].error, /FILE_QUEUE_FULL/)
  assert.equal(task.outcome, 'failed')
})

test('large item receipts are truncated before persistence and keep the true total', async t => {
  let saved = ''
  const f = await fixture(t, {}, {}, { persistent: true, writer: async (_path, contents) => { saved = contents } })
  const manifest = Array.from({ length: 600 }, (_, index) => ({ path: `f${index}`, type: 'file', size: 1 }))
  const result = await f.request({ action: 'prepareUpload', path: '/', manifest })
  const details = f.store.get(result.task.id).fileDetails
  assert.equal(details.items.length, 200)
  assert.equal(details.totalItems, 600)
  const persisted = JSON.parse(saved).records.find(record => record.id === result.task.id).fileDetails
  assert.equal(persisted.items.length, 200)
  assert.equal(persisted.totalItems, 600)
  assert.ok(saved.length < 65536, `persisted receipt should stay bounded, got ${saved.length} bytes`)
  // Every interactive reply carries only one page; each of these sites used to clone all 600 items.
  assert.equal(result.task.items.length, 200)
  assert.equal(result.task.totalItems, 600)
  const replayInput = { action: 'prepareUpload', path: '/', manifest }
  const first = await f.service.request({ ...f.identity, requestKey: 'dup' }, replayInput)
  const replay = await f.service.request({ ...f.identity, requestKey: 'dup' }, replayInput)
  assert.equal(replay.task.id, first.task.id)
  assert.equal(replay.task.items.length, 200)
  assert.equal(replay.task.totalItems, 600)
  const rejected = await f.request({ action: 'rejectTransfer', ticketId: result.tickets[0].id, error: 'local read failed' })
  assert.equal(rejected.task.items.length, 200)
  assert.equal(rejected.task.totalItems, 600)
  const cancelled = await f.request({ action: 'cancel', taskId: result.task.id })
  assert.equal(cancelled.task.items.length, 200)
  assert.equal(cancelled.task.totalItems, 600)
})

test('recursive delete emits progress independently of the entry count', async t => {
  const initial = { '/tree': 'directory' }
  for (let index = 0; index < 20; index++) initial[`/tree/f${index}`] = 'x'
  const events = []
  const f = await fixture(t, initial, { onChange: task => events.push(task) })
  const remove = f.handle.remove.bind(f.handle)
  // Long enough to cross several throttle windows: per-entry publishing would now emit extra updates.
  f.handle.remove = async path => { await new Promise(resolve => setTimeout(resolve, 30)); await remove(path) }
  const plan = await f.request({ action: 'planDelete', path: '/tree' })
  await f.request({ action: 'delete', path: '/tree', planId: plan.planId })
  assert.equal(f.nodes.has('/tree'), false)
  assert.ok(events.length <= 3, `expected a bounded number of updates, got ${events.length}`)
  assert.equal(events.at(-1).phase, 'settled')
})

test('progress updates inside one throttle window collapse into a single onChange', async t => {
  const events = []
  const f = await fixture(t, {}, { onChange: task => events.push(task) })
  const size = 96 * 1024
  const prepared = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'big', type: 'file', size }] })
  // 三个 32KB 分块总共 96KB，全部落在 250ms/256KB 的节流窗口内，只允许首个进度回执发出。
  const parts = async function* () { for (let index = 0; index < 3; index++) yield Buffer.alloc(32 * 1024, index) }
  await f.service.upload(prepared.tickets[0].id, parts(), f.identity)
  const progress = events.filter(task => task.phase !== 'settled')
  assert.equal(progress.length, 1)
  assert.equal(events.at(-1).outcome, 'succeeded')
})

test('delete responses keep only a page of the expanded plan', async t => {
  const initial = { '/tree': 'directory' }
  for (let index = 0; index < 209; index++) initial[`/tree/f${index}`] = 'x'
  const f = await fixture(t, initial)
  const plan = await f.request({ action: 'planDelete', path: '/tree' })
  const result = await f.request({ action: 'delete', path: '/tree', planId: plan.planId })
  assert.equal(result.task.outcome, 'succeeded')
  assert.equal(result.task.items.length, 200)
  assert.equal(result.task.totalItems, 210)
})

test('a truncated settled receipt refuses retry instead of silently retrying a subset', async t => {
  const f = await fixture(t)
  const manifest = Array.from({ length: 300 }, (_, index) => ({ path: `f${index}`, type: 'file', size: 1 }))
  const original = f.handle.beginWrite.bind(f.handle)
  f.handle.beginWrite = async path => { if (path === '/f249') throw new Error('EACCES: denied'); return original(path) }
  const prepared = await f.request({ action: 'prepareUpload', path: '/', manifest })
  for (const ticket of prepared.tickets) {
    if (ticket.path === '/f249') await assert.rejects(f.service.upload(ticket.id, data('x'), f.identity), /EACCES/)
    else await f.service.upload(ticket.id, data('x'), f.identity)
  }
  const record = f.store.get(prepared.task.id)
  assert.equal(record.outcome, 'failed')
  assert.equal(record.fileDetails.items.length, 200)
  assert.equal(record.fileDetails.totalItems, 300)
  assert.equal(record.fileDetails.itemsTruncated, true)
  assert.equal(record.fileDetails.items.some(item => item.status === 'failed'), false)
  // While the task is still in memory every item is known, so the 250th failure is retried.
  const retried = await f.service.request({ ...f.identity, requestKey: 'retry-live' }, { action: 'retry', taskId: prepared.task.id })
  assert.equal(retried.task.items.length, 1)
  assert.equal(retried.task.items[0].path, '/f249')
  // An evicted task only has its stored page; a retry could silently skip failed items.
  f.service.tasks.delete(prepared.task.id)
  await assert.rejects(f.service.request({ ...f.identity, requestKey: 'retry-evicted' }, { action: 'retry', taskId: prepared.task.id }), /FILE_RETRY_REQUIRES_NEW_CONFIRMATION/)
  // Receipts written before 0.2.58 store itemsTruncated:false; page/total counts must still block a partial retry.
  await f.store.updateDetails(prepared.task.id, { ...record.fileDetails, itemsTruncated: false })
  await assert.rejects(f.service.request({ ...f.identity, requestKey: 'retry-old-receipt' }, { action: 'retry', taskId: prepared.task.id }), /FILE_RETRY_REQUIRES_NEW_CONFIRMATION/)
})

test('a failed receipt write leaves no task state behind', async t => {
  const controller = new AbortController()
  const f = await fixture(t, {}, { maxTasks: 1, signal: controller.signal })
  const transition = f.store.transition.bind(f.store)
  f.store.transition = async () => { throw new Error('OPERATION_STORE_UNREADABLE') }
  await assert.rejects(f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] }), /OPERATION_STORE_UNREADABLE/)
  const failed = f.store.list()[0]
  assert.equal(failed.phase, 'settled')
  assert.equal(failed.outcome, 'not-run')
  assert.equal(f.service.task(failed.id, f.identity).items[0].status, 'failed')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  f.store.transition = transition
  const publish = f.service.publish
  f.service.publish = async () => { throw new Error('PUBLISH_FAILED') }
  await assert.rejects(f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'b', type: 'file', size: 1 }] }), /PUBLISH_FAILED/)
  const unpublished = f.store.list()[1]
  assert.equal(unpublished.phase, 'settled')
  assert.equal(f.service.task(unpublished.id, f.identity).outcome, 'not-run')
  f.service.publish = publish
  // The queue slot was released, so the next request is admitted instead of FILE_QUEUE_FULL.
  const ok = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'c', type: 'file', size: 1 }] })
  assert.equal(ok.task.items.length, 1)
})

test('settled transfers release every ticket and clear the item handle', async t => {
  const f = await fixture(t, { '/a': 'data', '/b': 'data' })
  // success
  const uploaded = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'u', type: 'file', size: 1 }] })
  assert.equal(f.service.tickets.size, 1)
  await f.service.upload(uploaded.tickets[0].id, data('x'), f.identity)
  assert.equal(f.service.tickets.size, 0)
  assert.equal(f.service.task(uploaded.task.id, f.identity).items[0].ticket, undefined)
  // failure
  const failed = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'v', type: 'file', size: 2 }] })
  await assert.rejects(f.service.upload(failed.tickets[0].id, data('x'), f.identity), /TRANSFER_SIZE/)
  assert.equal(f.service.tickets.size, 0)
  // cancellation
  const cancelled = await f.request({ action: 'prepareDownload', path: '/b' })
  await f.service.cancel(cancelled.task.id, f.identity)
  assert.equal(f.service.tickets.size, 0)
  // deferred completion, including a duplicate transport callback
  const deferred = await f.request({ action: 'prepareDownload', path: '/a' })
  for await (const chunk of f.service.download(deferred.tickets[0].id, f.identity, true)) void chunk
  await f.service.finishDownload(deferred.tickets[0].id, f.identity, true)
  assert.equal(f.service.tickets.size, 0)
  assert.equal(f.service.task(deferred.task.id, f.identity).items[0].ticket, undefined)
  await f.service.finishDownload(deferred.tickets[0].id, f.identity, true)
})

test('an evicted task reports its stored total and marks the stored page as truncated', async t => {
  const f = await fixture(t, {}, { maxTasks: 1 })
  const manifest = Array.from({ length: 600 }, (_, index) => ({ path: `d${index}`, type: 'directory', size: 0 }))
  const large = await f.request({ action: 'prepareUpload', path: '/', manifest })
  await f.request({ action: 'mkdir', path: '/next' })
  assert.equal(f.service.tasks.has(large.task.id), false)
  const evicted = f.service.task(large.task.id, f.identity)
  assert.equal(evicted.items.length, 200)
  assert.equal(evicted.totalItems, 600)
  assert.equal(evicted.itemsTruncated, true)
})

test('queue-full rejections are failures so the retry list can see them', async t => {
  const f = await fixture(t, {}, { scheduler: { schedule: async () => { throw new Error('FILE_QUEUE_FULL') } } })
  const upload = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] })
  assert.equal(upload.task.items[0].status, 'failed')
  assert.equal(upload.task.outcome, 'failed')
  const single = await f.request({ action: 'mkdir', path: '/blocked' })
  assert.equal(single.task.items[0].status, 'failed')
  assert.equal(single.task.outcome, 'not-run')
})

test('a duplicate request reaches its receipt before the capacity check', async t => {
  const f = await fixture(t, {}, { maxTasks: 1 })
  const input = { action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] }
  const identity = { ...f.identity, requestKey: 'same' }
  const first = await f.service.request(identity, input)
  const replay = await f.service.request(identity, input)
  assert.equal(replay.task.id, first.task.id)
  assert.equal(replay.tickets[0].id, first.tickets[0].id)
})

test('a receipt write failure does not rewrite confirmed deletions as failures', async t => {
  let fail = false, failedWrites = 0
  const initial = { '/tree': 'directory' }
  for (let index = 0; index < 29; index++) initial[`/tree/f${index}`] = 'x'
  const f = await fixture(t, initial, {}, { persistent: true, writer: async () => { if (fail) { failedWrites++; throw new Error('disk full') } } })
  const remove = f.handle.remove.bind(f.handle)
  // 30 removals × 40ms cross the 1s persist throttle, so the trailing progress publish really writes.
  f.handle.remove = async path => { await new Promise(resolve => setTimeout(resolve, 40)); await remove(path); fail = true }
  const plan = await f.request({ action: 'planDelete', path: '/tree' })
  const result = await f.request({ action: 'delete', path: '/tree', planId: plan.planId })
  assert.equal(f.nodes.has('/tree'), false)
  assert.equal(result.task.outcome, 'succeeded')
  // The injected failure must actually have fired inside the delete, or the outcome assertion proves nothing.
  assert.ok(failedWrites > 0)
})

test('task pagination clones only the requested page', async t => {
  const f = await fixture(t, {}, { maxTasks: 2 })
  const manifest = Array.from({ length: 600 }, (_, index) => ({ path: `d${index}`, type: 'directory', size: 0 }))
  const large = await f.request({ action: 'prepareUpload', path: '/', manifest })
  const state = f.service.tasks.get(large.task.id)
  let reads = 0
  // Count item accesses during the snapshot clone; a full clone would read all 600 entries.
  state.items = state.items.map(item => Object.defineProperty({ ...item }, 'path', { enumerable: true, get() { reads++; return item.path } }))
  const page = await f.request({ action: 'task', taskId: large.task.id, offset: 2, limit: 3 })
  assert.equal(reads, 3)
  assert.equal(page.task.items.length, 3)
  assert.equal(page.task.totalItems, 600)
  assert.equal(page.task.items[0].path, state.items[2].path)
})

test('directory completion returns only the first page of a large task', async t => {
  const initial = { '/big': 'directory' }
  for (let index = 0; index < 599; index++) initial[`/big/d${index}`] = 'directory'
  const f = await fixture(t, initial)
  const prepared = await f.request({ action: 'prepareDownload', path: '/big', acknowledgeDirectories: true })
  assert.equal(prepared.task.items.length, 200)
  assert.equal(prepared.task.totalItems, 600)
  // The browser calls completeEntry once per directory; it must not clone the whole item list.
  const completed = await f.request({ action: 'completeEntry', taskId: prepared.task.id, path: '/big/d0', status: 'succeeded' })
  assert.equal(completed.task.items.length, 200)
  assert.equal(completed.task.totalItems, 600)
})

test('cancelling or reading a task whose state vanished reports a missing task', async t => {
  const f = await fixture(t)
  const running = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] })
  f.service.tasks.delete(running.task.id)
  await assert.rejects(f.service.cancel(running.task.id, f.identity), /FILE_TASK_NOT_FOUND/)
  assert.throws(() => f.service.task('missing-task', f.identity), /FILE_TASK_NOT_FOUND/)
  // Only a genuinely missing record is rewritten; storage faults must stay diagnosable.
  const get = f.store.get.bind(f.store)
  f.store.get = () => { throw new Error('OPERATION_STORE_LOCKED: busy') }
  assert.throws(() => f.service.task('missing-task', f.identity), /OPERATION_STORE_LOCKED/)
  // The code must be anchored: a longer prefix-looking code keeps its original message.
  f.store.get = () => { throw new Error('OPERATION_NOT_FOUNDED') }
  assert.throws(() => f.service.task('missing-task', f.identity), /OPERATION_NOT_FOUNDED/)
  f.store.get = get
})

test('retry rebuilds an evicted task from its stored request and failed items', async t => {
  const f = await fixture(t, {}, { maxTasks: 1 })
  const first = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'retry.txt', type: 'file', size: 1 }] })
  await f.request({ action: 'rejectTransfer', ticketId: first.tickets[0].id, error: 'local read failed' })
  assert.equal(f.store.get(first.task.id).outcome, 'failed')
  await f.request({ action: 'mkdir', path: '/next' })
  assert.equal(f.service.tasks.has(first.task.id), false)
  const retry = await f.request({ action: 'retry', taskId: first.task.id })
  assert.equal(retry.task.items[0].path, '/retry.txt')
  assert.equal(retry.tickets.length, 1)
  assert.notEqual(retry.task.id, first.task.id)
  // The evicted record has no live state, so the receipt's actor must still gate a rebuild.
  await assert.rejects(f.service.request({ ...f.identity, actorKey: 'host:other', requestKey: 'other-retry' }, { action: 'retry', taskId: first.task.id }), /FILE_ACCESS_DENIED/)
})

test('an existing file is skipped without overwrite and stays out of retry', async t => {
  const f = await fixture(t, { '/existing.txt': 'original' })
  const prepared = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'existing.txt', type: 'file', size: 3 }] })
  assert.equal(prepared.task.items[0].status, 'skipped')
  assert.equal(prepared.tickets.length, 0)
  assert.equal(f.nodes.get('/existing.txt').data.toString(), 'original')
  await assert.rejects(f.request({ action: 'retry', taskId: prepared.task.id }), /FILE_NO_FAILED_ITEMS/)
})

test('upload retry keeps replace so an existing target is not silently skipped', async t => {
  const f = await fixture(t, { '/fail.txt': 'original-fail' })
  const original = f.handle.beginWrite.bind(f.handle)
  let fail = true
  f.handle.beginWrite = async path => {
    if (fail) { fail = false; throw new Error('EACCES: permission denied') }
    return original(path)
  }
  const prepared = await f.request({ action: 'prepareUpload', path: '/', overwrite: 'replace', manifest: [{ path: 'fail.txt', type: 'file', size: 3 }] })
  await assert.rejects(f.service.upload(prepared.tickets[0].id, data('NEW'), f.identity), /EACCES/)
  assert.equal(f.nodes.get('/fail.txt').data.toString(), 'original-fail')
  const retried = await f.service.retry(prepared.task.id, f.identity)
  // replace 必须随重试透传：降级为 skip 会让票据数为 0，原有内容永远无法更新。
  assert.equal(retried.tickets.length, 1)
  await f.service.upload(retried.tickets[0].id, data('NEW'), f.identity)
  assert.equal(f.nodes.get('/fail.txt').data.toString(), 'NEW')
})

test('a new task still succeeds after a settled receipt was evicted', async t => {
  const f = await fixture(t, {}, { maxTasks: 2 }, { maxRecords: 1 })
  const first = await f.request({ action: 'mkdir', path: '/first' })
  await f.request({ action: 'mkdir', path: '/second' })
  // 第二条回执把第一条挤出 store，但第一条 task state 仍被保留。
  assert.equal(f.store.list().length, 1)
  assert.equal(f.service.tasks.has(first.task.id), true)
  const third = await f.request({ action: 'mkdir', path: '/third' })
  assert.equal(third.task.outcome, 'succeeded')
  // pruneTasks 必须丢掉已无回执的 state 再继续，而不是整体失败。
  assert.equal(f.service.tasks.has(first.task.id), false)
  assert.equal(f.nodes.has('/third'), true)
})

test('cancelling a service after receipt eviction releases the retained task without throwing', async t => {
  const f = await fixture(t, {}, { maxTasks: 2 }, { maxRecords: 1 })
  const first = await f.request({ action: 'mkdir', path: '/first' })
  await f.request({ action: 'mkdir', path: '/second' })
  assert.equal(f.service.tasks.has(first.task.id), true)
  // 旧实现在这里的 store.get 上抛 OPERATION_NOT_FOUND，close(id) 整条链路失败。
  await f.service.cancelService('service')
  assert.equal(f.service.tasks.has(first.task.id), false)
})

test('close releases every ticket and the expiry timer even when a receipt was evicted', async t => {
  const f = await fixture(t, {}, {}, { maxRecords: 1 })
  const settled = await f.request({ action: 'mkdir', path: '/settled' })
  await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'pending.txt', type: 'file', size: 1 }] })
  // 上传任务持有未领取票据；第一条回执被挤出后仍留着 task state。
  assert.equal(f.service.tickets.size, 1)
  assert.equal(f.service.tasks.has(settled.task.id), true)
  await f.service.close()
  assert.equal(f.service.tickets.size, 0)
  assert.equal(f.service.tasks.size, 0)
  assert.equal(f.service.plans.size, 0)
  // clearInterval 之后 Node 的 Timeout 标记为已销毁，30 秒定时器不会再触发。
  assert.equal(f.service.expiryTimer._destroyed, true)
})

test('an expired confirmation settles even when another task receipt was evicted', async t => {
  const f = await fixture(t, { '/dir': 'directory' }, {}, { maxRecords: 1 })
  const settled = await f.request({ action: 'mkdir', path: '/settled' })
  const pending = await f.request({ action: 'prepareDownload', path: '/dir', acknowledgeDirectories: true })
  assert.equal(f.service.tasks.has(settled.task.id), true)
  // 回执年龄越过目录确认超时；另一条回执已在上一步被挤出 store。
  f.store.records.get(pending.task.id).createdAt = new Date(Date.now() - 700000).toISOString()
  await f.service.expire()
  const task = f.service.task(pending.task.id, f.identity)
  assert.equal(task.items[0].status, 'failed')
  assert.equal(task.items[0].error, 'FILE_CONFIRMATION_EXPIRED')
  // 读不到回执的 task 被清理，而不是中断整轮过期结算。
  assert.equal(f.service.tasks.has(settled.task.id), false)
})

test('a committed upload stays succeeded when the target changes before the post-commit guard', async t => {
  const f = await fixture(t)
  const prepared = await f.request({ action: 'prepareUpload', path: '/', manifest: [{ path: 'committed', type: 'file', size: 2 }] })
  const beginWrite = f.handle.beginWrite.bind(f.handle)
  f.handle.beginWrite = async path => {
    const stage = await beginWrite(path)
    return { ...stage, commit: async version => { await stage.commit(version); f.invalidate() } }
  }
  await f.service.upload(prepared.tickets[0].id, data('ok'), f.identity)
  const task = f.service.task(prepared.task.id, f.identity)
  assert.equal(task.outcome, 'succeeded')
  assert.equal(task.items[0].status, 'succeeded')
  assert.match(task.items[0].error, /FILE_COMMITTED_WARNING: FILE_TARGET_CHANGED/)
  assert.equal(f.nodes.get('/committed').data.toString(), 'ok')
})

for (const action of ['prepareUpload', 'prepareDownload']) {
  test(`${action} cancels pending work when the target changes while dispatch is persisted`, async t => {
    const controller = new AbortController()
    const initial = action === 'prepareDownload' ? { '/a': 'data' } : {}
    const f = await fixture(t, initial, { signal: controller.signal })
    const beginDispatch = f.store.beginDispatch.bind(f.store)
    f.store.beginDispatch = async id => { const record = await beginDispatch(id); f.invalidate(); return record }
    const input = action === 'prepareUpload'
      ? { action, path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] }
      : { action, path: '/a' }
    await assert.rejects(f.request(input), /FILE_TARGET_CHANGED/)
    const record = f.store.list()[0]
    assert.equal(record.phase, 'settled')
    assert.equal(record.outcome, 'cancelled')
    assert.equal(f.service.task(record.id, f.identity).items.every(item => item.status === 'cancelled'), true)
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  })

  test(`${action} settles and releases its listener when dispatch preparation throws`, async t => {
    const controller = new AbortController()
    const initial = action === 'prepareDownload' ? { '/a': 'data' } : {}
    const f = await fixture(t, initial, { maxTasks: 1, signal: controller.signal })
    const beginDispatch = f.store.beginDispatch.bind(f.store)
    f.store.beginDispatch = async () => { throw new Error('OPERATION_STORE_UNREADABLE') }
    const input = action === 'prepareUpload'
      ? { action, path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] }
      : { action, path: '/a' }
    await assert.rejects(f.request(input), /OPERATION_STORE_UNREADABLE/)
    const record = f.store.list()[0]
    assert.equal(record.phase, 'settled')
    assert.equal(record.outcome, 'not-run')
    assert.equal(f.service.task(record.id, f.identity).items.every(item => item.status === 'failed'), true)
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
    f.store.beginDispatch = beginDispatch
    const next = await f.request({ action: 'mkdir', path: '/next' })
    assert.equal(next.task.outcome, 'succeeded')
  })
}

test('concurrent identical file requests share creation before task state is published', async t => {
  const f = await fixture(t)
  const input = { action: 'prepareUpload', path: '/', manifest: [{ path: 'a', type: 'file', size: 1 }] }
  const identity = { ...f.identity, requestKey: 'concurrent-create' }
  const create = f.store.create.bind(f.store)
  let entered, release
  const writing = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  f.store.create = async draft => { const result = await create(draft); entered(); await gate; return result }
  const first = f.service.request(identity, input)
  await writing
  const second = f.service.request(identity, input)
  await tick()
  release()
  const [one, two] = await Promise.all([first, second])
  assert.equal(one.task.id, two.task.id)
  assert.equal(one.tickets[0].id, two.tickets[0].id)
  assert.equal(f.store.list().length, 1)
  await assert.rejects(f.service.request({ ...identity, requestKey: 'concurrent-create' }, { action: 'prepareUpload', path: '/', manifest: [{ path: 'b', type: 'file', size: 1 }] }), /REQUEST_CONFLICT/)
})


