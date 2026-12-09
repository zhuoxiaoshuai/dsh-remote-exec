import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OperationStore, TOMBSTONE_TTL_MS } from '../src/foundation/operation-store.ts'

const draft = (requestKey = 'request', payload = { command: 'pwd' }) => ({
  actorKey: 'host-user:agent', entrypoint: 'remote_exec', requestKey,
  serviceId: 'service', generation: 1, targetRevision: 'revision-1', kind: 'exec', payload,
})
async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'remote-operations-'))
  const store = new OperationStore('conversation', { directory, ...options })
  await store.load()
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }) })
  return { store, directory }
}

test('concurrent identical requests share one durable receipt; changed parameters conflict', async t => {
  const { store } = await fixture(t)
  const receipts = await Promise.all(Array.from({ length: 10 }, () => store.create(draft())))
  assert.equal(new Set(receipts.map(row => row.record.id)).size, 1)
  assert.equal(receipts.filter(row => !row.duplicate).length, 1)
  await assert.rejects(store.create(draft('request', { command: 'touch file' })), /REQUEST_CONFLICT/)
  const canonical = await store.create(draft('other', { b: 1, a: 2 }))
  assert.equal((await store.create(draft('other', { a: 2, b: 1 }))).record.id, canonical.record.id)
  const file = await readFile(store.path, 'utf8')
  assert.equal(file.includes('touch file'), false)
  assert.equal(file.includes('pwd'), false)
})

test('dispatch attempt is persisted before caller can perform I/O; crash recovery prohibits replay', async t => {
  const { store, directory } = await fixture(t)
  const { record } = await store.create(draft())
  await store.transition(record.id, 'checking')
  await store.transition(record.id, 'awaitingApproval')
  await assert.rejects(store.beginDispatch(record.id), /INVALID_TRANSITION/)
  await store.transition(record.id, 'checking')
  await store.beginDispatch(record.id)
  const disk = JSON.parse(await readFile(store.path, 'utf8')).records[0]
  assert.equal(disk.dispatch, 'attempted')
  assert.equal(disk.phase, 'running')
  await store.close()
  const restart = new OperationStore('conversation', { directory })
  await restart.load()
  assert.equal(restart.get(record.id).outcome, 'unknown')
  assert.equal((await restart.create(draft())).duplicate, true)
  await assert.rejects(restart.beginDispatch(record.id), /INVALID_TRANSITION/)
  await assert.rejects(restart.settle(record.id, { outcome: 'succeeded' }), /ALREADY_SETTLED/)
  await restart.close()
})

test('undispatched recovered work becomes not-run and does not resume approval', async t => {
  const { store, directory } = await fixture(t)
  const { record } = await store.create(draft())
  await store.transition(record.id, 'checking')
  await store.transition(record.id, 'awaitingApproval')
  await store.close()
  const restart = new OperationStore('conversation', { directory })
  await restart.load()
  assert.equal(restart.get(record.id).outcome, 'not-run')
  assert.equal(restart.get(record.id).dispatch, 'not-started')
  await restart.close()
})

test('task id and output preview survive restart and filter', async t => {
  const { store, directory } = await fixture(t)
  const taskId = 'task-20261202-abcd1234'
  const { record } = await store.create({ ...draft('task-request'), taskId })
  await store.transition(record.id, 'checking')
  await store.beginDispatch(record.id)
  await store.settle(record.id, { outcome: 'succeeded', exitCode: 0, outputPreview: 'server ok' })
  assert.equal(store.list(undefined, taskId).length, 1)
  assert.equal(store.list(undefined, taskId)[0].outputPreview, 'server ok')
  assert.equal(store.list(undefined, 'task-other').length, 0)
  await store.close()
  const restart = new OperationStore('conversation', { directory })
  await restart.load()
  assert.equal(restart.list(undefined, taskId).length, 1)
  assert.equal(restart.list(undefined, taskId)[0].taskId, taskId)
  await restart.close()
})

test('invalid task id is rejected before work is recorded', async t => {
  const { store } = await fixture(t)
  await assert.rejects(store.create({ ...draft('bad-task'), taskId: 'not a task id' }), /OPERATION_INVALID/)
})

test('failed attempted persistence leaves dispatch blocked', async t => {
  let fail = false
  const { store } = await fixture(t, { writer: async (path, contents) => {
    if (fail) throw new Error('controlled disk failure')
    await writeFile(path, contents)
  } })
  const { record } = await store.create(draft())
  await store.transition(record.id, 'checking')
  fail = true
  await assert.rejects(store.beginDispatch(record.id), /controlled disk failure/)
  assert.equal(store.get(record.id).dispatch, 'not-started')
  assert.equal(store.get(record.id).phase, 'checking')
})

test('a failed create rolls back so the same request can be admitted again', async t => {
  let fail = true
  const { store } = await fixture(t, { writer: async (path, contents) => {
    if (fail) throw new Error('controlled disk failure')
    await writeFile(path, contents)
  } })
  await assert.rejects(store.create(draft()), /controlled disk failure/)
  assert.deepEqual(store.list(), [])
  fail = false
  const retried = await store.create(draft())
  assert.equal(retried.duplicate, false)
})

test('final persistence failure retains known evidence; retry performs saving only', async t => {
  let fail = false, writes = 0
  const { store, directory } = await fixture(t, { writer: async (path, contents) => {
    writes++
    if (fail) throw new Error('controlled disk failure')
    await writeFile(path, contents)
  } })
  const { record } = await store.create(draft())
  await store.transition(record.id, 'checking')
  await store.beginDispatch(record.id)
  fail = true
  const final = await store.settle(record.id, { outcome: 'succeeded', exitCode: 0, outputStart: 1, outputEnd: 5 })
  assert.equal(final.persistence, 'pending')
  assert.equal(store.get(record.id).outcome, 'succeeded')
  assert.equal(JSON.parse(await readFile(store.path, 'utf8')).records[0].dispatch, 'attempted')
  const crashDirectory = await mkdtemp(join(tmpdir(), 'remote-operation-crash-'))
  const restart = new OperationStore('conversation', { directory: crashDirectory })
  await copyFile(store.path, restart.path)
  await restart.load()
  t.after(async () => { await restart.close(); await rm(crashDirectory, { recursive: true, force: true }) })
  assert.equal(restart.get(record.id).outcome, 'unknown')
  fail = false
  const before = writes
  await store.retryPersistence()
  assert.equal(writes, before + 1)
  assert.equal(store.get(record.id).persistence, 'saved')
  assert.equal(JSON.parse(await readFile(store.path, 'utf8')).records[0].outcome, 'succeeded')
})

test('receipt capacity evicts the oldest settled row and keeps its deduplication key', async t => {
  const { store } = await fixture(t, { maxRecords: 1 })
  const { record } = await store.create(draft())
  await store.settle(record.id, { outcome: 'cancelled' })
  const next = await store.create(draft('new'))
  assert.equal(next.duplicate, false)
  assert.deepEqual(store.list().map(row => row.requestKey), ['new'])
  // 被淘汰的回执不再出现在列表里，但同一 requestKey 仍然按重复处理而不重新执行。
  const replay = await store.create(draft())
  assert.equal(replay.duplicate, true)
  assert.equal(replay.record.id, record.id)
  assert.equal(replay.record.outcome, 'cancelled')
  const snapshot = store.list()
  snapshot[0].phase = 'running'
  assert.equal(store.get(next.record.id).phase, 'queued')
})

test('capacity never evicts an unsettled receipt', async t => {
  const { store } = await fixture(t, { maxRecords: 1 })
  const { record } = await store.create(draft())
  await assert.rejects(store.create(draft('new')), /RESOURCE_LIMIT: operation receipts are all in flight/)
  assert.equal(store.get(record.id).phase, 'queued')
  assert.deepEqual(store.list().map(row => row.requestKey), ['request'])
})

test('evicted receipts survive a restart in the deduplication ledger', async t => {
  const { store, directory } = await fixture(t, { maxRecords: 1 })
  const first = await store.create(draft('first'))
  await store.settle(first.record.id, { outcome: 'cancelled' })
  const second = await store.create(draft('second'))
  await store.settle(second.record.id, { outcome: 'cancelled' })
  await store.close()
  const restartDirectory = await mkdtemp(join(tmpdir(), 'remote-operation-restart-'))
  await copyFile(store.path, join(restartDirectory, store.path.split(/[\\/]/).at(-1)))
  const restart = new OperationStore('conversation', { directory: restartDirectory })
  await restart.load()
  t.after(async () => { await restart.close(); await rm(restartDirectory, { recursive: true, force: true }) })
  assert.deepEqual(restart.list().map(row => row.requestKey), ['second'])
  const replay = await restart.create(draft('first'))
  assert.equal(replay.duplicate, true)
  assert.equal(replay.record.id, first.record.id)
  assert.equal(replay.record.outcome, 'cancelled')
  // 同一 requestKey 换了参数仍然必须拒绝，防止被淘汰的旧请求被顶替重放。
  await assert.rejects(restart.create(draft('first', { command: 'rm -rf /' })), /REQUEST_CONFLICT/)
})

test('evicted tombstones preserve complete caller receipts before and after restart', async t => {
  const { store } = await fixture(t, { maxRecords: 1 })
  const { record } = await store.create(draft('resource'))
  await store.transition(record.id, 'checking')
  await store.beginDispatch(record.id)
  const result = {
    outcome: 'succeeded', exitCode: 0, reason: 'created', outputStart: 2, outputEnd: 9,
    resourceId: 'ssh-created', fileDetails: { localPort: 12345, targetHost: 'internal.test' },
  }
  await store.settle(record.id, result)
  await store.create(draft('next'))
  const duplicate = await store.create(draft('resource'))
  assert.equal(duplicate.duplicate, true)
  const replay = duplicate.record
  for (const field of Object.keys(result)) assert.deepEqual(replay[field], result[field])

  await store.close()
  const restartDirectory = await mkdtemp(join(tmpdir(), 'remote-operation-receipt-'))
  await copyFile(store.path, join(restartDirectory, store.path.split(/[\\/]/).at(-1)))
  const restart = new OperationStore('conversation', { directory: restartDirectory })
  await restart.load()
  t.after(async () => { await restart.close(); await rm(restartDirectory, { recursive: true, force: true }) })
  const restoredDuplicate = await restart.create(draft('resource'))
  assert.equal(restoredDuplicate.duplicate, true)
  const restored = restoredDuplicate.record
  for (const field of Object.keys(result)) assert.deepEqual(restored[field], result[field])
})

test('legacy tombstones without receipt details still replay', async t => {
  const { store, directory } = await fixture(t, { maxRecords: 1 })
  const { record } = await store.create(draft())
  await store.settle(record.id, { outcome: 'cancelled' })
  await store.create(draft('next'))
  await store.close()
  const file = JSON.parse(await readFile(store.path, 'utf8'))
  for (const field of ['exitCode', 'reason', 'outputStart', 'outputEnd', 'resourceId', 'fileDetails']) delete file.tombstones[0][field]
  await writeFile(store.path, JSON.stringify(file))
  const restart = new OperationStore('conversation', { directory })
  await restart.load()
  t.after(() => restart.close())
  const replay = await restart.create(draft())
  assert.equal(replay.duplicate, true)
  assert.equal(replay.record.id, record.id)
  assert.equal(replay.record.outcome, 'cancelled')
  assert.equal(replay.record.resourceId, undefined)
})

test('a full deduplication ledger evicts its oldest key instead of refusing new work', async t => {
  const { store } = await fixture(t, { maxRecords: 1, maxTombstones: 4 })
  // 连续 20 个不同 requestKey 都必须成功；旧实现从第 6 个开始永久 RESOURCE_LIMIT。
  for (let index = 1; index <= 20; index++) {
    const created = await store.create(draft(`k${index}`))
    assert.equal(created.duplicate, false)
    await store.settle(created.record.id, { outcome: 'cancelled' })
  }
  assert.deepEqual(store.list().map(row => row.requestKey), ['k20'])
  // 运行时淘汰必须让账本停留在容量上限内，而不是无限增长。
  assert.ok(store.tombstones.size <= 4)
  // 账本容量为 4：最近淘汰的键仍然防重放，最早的键已被容量兜底挤掉。
  assert.equal((await store.create(draft('k19'))).duplicate, true)
  assert.equal((await store.create(draft('k1'))).duplicate, false)
})

test('a deduplication key older than the replay window no longer blocks the same request', async t => {
  const { store } = await fixture(t, { maxRecords: 1 })
  const first = await store.create(draft('first'))
  await store.settle(first.record.id, { outcome: 'cancelled' })
  await store.create(draft('second'))
  await store.close()
  const file = JSON.parse(await readFile(store.path, 'utf8'))
  const expired = new Date(Date.now() - TOMBSTONE_TTL_MS - 60000).toISOString()
  file.tombstones = file.tombstones.map(row => ({ ...row, settledAt: expired }))
  const expiredDirectory = await mkdtemp(join(tmpdir(), 'remote-operation-expired-'))
  await writeFile(join(expiredDirectory, store.path.split(/[\\/]/).at(-1)), JSON.stringify(file))
  const reopened = new OperationStore('conversation', { directory: expiredDirectory })
  await reopened.load()
  t.after(async () => { await reopened.close(); await rm(expiredDirectory, { recursive: true, force: true }) })
  // 超过时间窗的键按新请求处理；墓碑账本不能变成永久拒绝。
  assert.equal((await reopened.create(draft('first'))).duplicate, false)
})

test('a version 1 receipt file loads and upgrades without losing deduplication', async t => {
  const { store } = await fixture(t)
  const { record } = await store.create(draft())
  await store.settle(record.id, { outcome: 'cancelled' })
  const legacy = JSON.parse(await readFile(store.path, 'utf8'))
  const legacyDirectory = await mkdtemp(join(tmpdir(), 'remote-operation-legacy-'))
  const legacyPath = join(legacyDirectory, store.path.split(/[\\/]/).at(-1))
  await writeFile(legacyPath, JSON.stringify({ version: 1, conversationId: 'conversation', records: legacy.records }))
  const reopened = new OperationStore('conversation', { directory: legacyDirectory })
  await reopened.load()
  t.after(async () => { await reopened.close(); await rm(legacyDirectory, { recursive: true, force: true }) })
  assert.equal(reopened.get(record.id).outcome, 'cancelled')
  assert.equal((await reopened.create(draft())).duplicate, true)
  await reopened.create(draft('new'))
  const upgraded = JSON.parse(await readFile(reopened.path, 'utf8'))
  assert.equal(upgraded.version, 2)
  assert.ok(Array.isArray(upgraded.tombstones))
})

test('corrupt receipts degrade to an empty ledger and preserve original bytes', async t => {
  const { store, directory } = await fixture(t)
  const corrupt = '{broken'
  await writeFile(store.path, corrupt)
  await store.close()
  const restart = new OperationStore('conversation', { directory })
  await restart.load()
  assert.deepEqual(restart.list(), [])
  assert.equal(restart.degradation().code, 'OPERATION_STORE_CORRUPT')
  assert.match(restart.degradation().message, /损坏/)
  // 降级态不能派发没有持久化证据的新工作，也绝不能覆盖用户原文件。
  await assert.rejects(restart.create(draft()), /OPERATION_STORE_CORRUPT/)
  assert.deepEqual(restart.list(), [])
  assert.equal(await readFile(store.path, 'utf8'), corrupt)
  await restart.close()
})

test('conversation and authenticated actor scopes isolate identical request keys', async t => {
  const { store, directory } = await fixture(t)
  const first = await store.create(draft())
  const otherActor = await store.create({ ...draft(), actorKey: 'host-user:human' })
  const other = new OperationStore('other-conversation', { directory })
  await other.load()
  const otherConversation = await other.create(draft())
  assert.notEqual(first.record.id, otherActor.record.id)
  assert.notEqual(first.record.id, otherConversation.record.id)
  assert.notEqual(store.path, other.path)
  await other.close()
})

test('same conversation has one writer; close releases ownership and stale crashed owner is recovered', async t => {
  const { store, directory } = await fixture(t)
  const contender = new OperationStore('conversation', { directory })
  await contender.load()
  assert.equal(contender.degradation().code, 'OPERATION_STORE_LOCKED')
  assert.deepEqual(contender.list(), [])
  await store.close()
  // 降级后重试读盘即可接管，无需重启宿主。
  await contender.load()
  assert.equal(contender.degradation(), undefined)
  await contender.create(draft())
  await contender.close()
  // An exited PID models a crashed writer; no remote task is restarted.
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise(resolve => child.once('exit', resolve))
  await writeFile(`${store.path}.lock`, JSON.stringify({ pid: child.pid, token: 'crashed-owner' }))
  await store.load()
  assert.equal(store.list()[0].outcome, 'not-run')
})

test('fresh unreadable locks fail closed while stale lock and recovery metadata can be reclaimed', async t => {
  const { store, directory } = await fixture(t)
  await store.close()
  const lockPath = `${store.path}.lock`
  const recoveryPath = `${lockPath}.recovery`
  await writeFile(lockPath, '{broken')
  const blocked = new OperationStore('conversation', { directory })
  await blocked.load()
  assert.equal(blocked.degradation().code, 'OPERATION_STORE_LOCKED')
  await blocked.close()
  const old = new Date(Date.now() - 60_000)
  await utimes(lockPath, old, old)
  const recovered = new OperationStore('conversation', { directory })
  await recovered.load()
  assert.equal(recovered.degradation(), undefined)
  await recovered.create(draft())
  await recovered.close()

  await writeFile(lockPath, '{broken')
  await writeFile(recoveryPath, '{broken')
  await utimes(lockPath, old, old)
  await utimes(recoveryPath, old, old)
  const recoveredBoth = new OperationStore('conversation', { directory })
  await recoveredBoth.load()
  assert.equal(recoveredBoth.degradation(), undefined)
  assert.equal(recoveredBoth.list().length, 1)
  await recoveredBoth.close()
})

test('memory mode keeps the same lifecycle without any writer or filesystem access', async () => {
  const store = new OperationStore('ephemeral', { persistent: false, directory: 'Z:/never-created', writer: async () => { assert.fail('memory mode must not write') } })
  await store.load()
  const { record } = await store.create(draft())
  await store.transition(record.id, 'checking')
  await store.beginDispatch(record.id)
  assert.equal((await store.settle(record.id, { outcome: 'succeeded', exitCode: 0 })).persistence, 'saved')
  assert.equal((await store.create(draft())).duplicate, true)
  await store.close()
})

test('a second process cannot obtain a live conversation writer lock', async t => {
  const { store, directory } = await fixture(t)
  const { spawn } = await import('node:child_process')
  const moduleUrl = new URL('../src/foundation/operation-store.ts', import.meta.url).href
  const code = `import {OperationStore} from ${JSON.stringify(moduleUrl)}; const store = new OperationStore('conversation', {directory: process.argv[1]}); await store.load(); process.exitCode = store.degradation()?.code === 'OPERATION_STORE_LOCKED' ? 0 : 3; await store.close()`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, directory])
  const exit = await new Promise(resolve => child.once('exit', resolve))
  assert.equal(exit, 0)
  assert.equal(store.list().length, 0)
})

test('failed recovery saving keeps the ledger usable without replaying attempted work', async t => {
  const { store, directory } = await fixture(t)
  const { record } = await store.create(draft())
  await store.transition(record.id, 'checking')
  await store.beginDispatch(record.id)
  await store.close()
  const failed = new OperationStore('conversation', { directory, writer: async () => { throw new Error('recovery disk failure') } })
  await failed.load()
  // 写盘失败只影响持久化，不影响本次可用性；已派发的工作在内存里收敛为 unknown，不重放。
  assert.equal(failed.degradation(), undefined)
  assert.equal(failed.get(record.id).outcome, 'unknown')
  assert.equal(JSON.parse(await readFile(store.path, 'utf8')).records[0].dispatch, 'attempted')
  await failed.close()
  await store.load()
  assert.equal(store.get(record.id).outcome, 'unknown')
})

test('stale recovery marker from an exited process is reclaimed instead of blocking startup', async t => {
  const { store } = await fixture(t)
  const { record } = await store.create(draft())
  await store.close()
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise(resolve => child.once('exit', resolve))
  await writeFile(`${store.path}.lock`, JSON.stringify({ pid: child.pid, token: 'crashed-owner' }))
  await writeFile(`${store.path}.lock.recovery`, JSON.stringify({ pid: child.pid, token: 'crashed-recovery', at: Date.now() }))
  await store.load()
  assert.equal(store.get(record.id).outcome, 'not-run')
  await assert.rejects(readFile(`${store.path}.lock.recovery`, 'utf8'), /ENOENT/)
  await store.close()
})

test('a recovery marker replaced between read and claim is handed back', async t => {
  const { store, directory } = await fixture(t)
  await store.close()
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise(resolve => child.once('exit', resolve))
  await writeFile(`${store.path}.lock`, JSON.stringify({ pid: child.pid, token: 'crashed-owner' }))
  await writeFile(`${store.path}.lock.recovery`, JSON.stringify({ pid: child.pid, token: 'crashed-recovery', at: Date.now() }))
  const contender = new OperationStore('conversation', { directory, recoveryHook: async (stage, path) => {
    if (stage === 'beforeClaim') await writeFile(path, JSON.stringify({ pid: child.pid, token: 'replacement', at: Date.now() }))
  } })
  // The claimed marker no longer matches the holder that was checked for liveness.
  await contender.load()
  assert.equal(contender.degradation().code, 'OPERATION_STORE_LOCKED')
  assert.equal(JSON.parse(await readFile(`${store.path}.lock.recovery`, 'utf8')).token, 'replacement')
  await contender.close()
  await rm(`${store.path}.lock.recovery`, { force: true })
})

test('a recovery marker replaced while recovery runs is not deleted by finally', async t => {
  const { store, directory } = await fixture(t)
  await store.close()
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise(resolve => child.once('exit', resolve))
  await writeFile(`${store.path}.lock`, JSON.stringify({ pid: child.pid, token: 'crashed-owner' }))
  await writeFile(`${store.path}.lock.recovery`, JSON.stringify({ pid: child.pid, token: 'crashed-recovery', at: Date.now() }))
  const contender = new OperationStore('conversation', { directory, recoveryHook: async (stage, path) => {
    if (stage === 'claimed') await writeFile(path, JSON.stringify({ pid: process.pid, token: 'replacement', at: Date.now() }))
  } })
  await contender.load()
  // The finally block must not remove a marker that now belongs to another contender.
  assert.equal(JSON.parse(await readFile(`${store.path}.lock.recovery`, 'utf8')).token, 'replacement')
  await contender.close()
  await rm(`${store.path}.lock.recovery`, { force: true })
})

test('a recovery marker owned by a live process still blocks startup', async t => {
  const { store } = await fixture(t)
  const { record } = await store.create(draft())
  await store.close()
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise(resolve => child.once('exit', resolve))
  await writeFile(`${store.path}.lock`, JSON.stringify({ pid: child.pid, token: 'crashed-owner' }))
  await writeFile(`${store.path}.lock.recovery`, JSON.stringify({ pid: process.pid, token: 'live-recovery', at: Date.now() }))
  await store.load()
  assert.equal(store.degradation().code, 'OPERATION_STORE_LOCKED')
  assert.deepEqual(store.list(), [])
  await rm(`${store.path}.lock.recovery`, { force: true })
  await store.load()
  assert.equal(store.degradation(), undefined)
  assert.equal(store.get(record.id).outcome, 'not-run')
})

test('a replacement lock written during stale recovery is not deleted and startup fails closed', async t => {
  const { store, directory } = await fixture(t)
  await store.close()
  const { spawn } = await import('node:child_process')
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise(resolve => child.once('exit', resolve))
  await writeFile(`${store.path}.lock`, JSON.stringify({ pid: child.pid, token: 'crashed-owner' }))
  const contender = new OperationStore('conversation', { directory, recoveryHook: async (stage, path) => {
    // 'claimed' 在本进程拿到 recovery 标记之后、重新读取 .lock 之前执行：模拟竞争者此刻换上了新锁。
    if (stage === 'claimed') await writeFile(path.replace(/\.recovery$/, ''), JSON.stringify({ pid: process.pid, token: 'replacement-owner' }))
  } })
  // owner 已退出，但锁文件已被新 owner 替换，token 复核必须让它 fail closed。
  await contender.load()
  assert.equal(contender.degradation().code, 'OPERATION_STORE_LOCKED')
  assert.equal(JSON.parse(await readFile(`${store.path}.lock`, 'utf8')).token, 'replacement-owner')
  await contender.close()
  await rm(`${store.path}.lock`, { force: true })
})

test('a lock whose pid was reused by an unrelated live process degrades instead of stealing it', async t => {
  const { store, directory } = await fixture(t)
  await store.close()
  const lockPath = `${store.path}.lock`
  await writeFile(lockPath, JSON.stringify({ pid: 424242, token: 'unrelated-owner', at: Date.now() }))
  const reused = new OperationStore('conversation', { directory, isProcessAlive: pid => pid === 424242 })
  await reused.load()
  assert.equal(reused.degradation().code, 'OPERATION_STORE_LOCKED')
  assert.match(reused.degradation().message, /被其他进程占用/)
  assert.deepEqual(reused.list(), [])
  await reused.close()
  // 关闭不能顺手删掉别人的锁。
  assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).token, 'unrelated-owner')
})

test('an unreadable receipt file degrades to an empty ledger with a queryable reason', async t => {
  const { store, directory } = await fixture(t)
  await store.close()
  const busy = new OperationStore('conversation', { directory, reader: async () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }) } })
  await busy.load()
  assert.equal(busy.degradation().code, 'OPERATION_STORE_UNREADABLE')
  assert.match(busy.degradation().message, /无法读取/)
  assert.deepEqual(busy.list(), [])
  await busy.close()
})

test('a same-instance degraded store retries after releasing its own lock', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-operations-'))
  let reads = 0
  const store = new OperationStore('conversation', {
    directory,
    reader: async () => {
      reads++
      if (reads === 1) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      return JSON.stringify({ version: 2, conversationId: 'conversation', records: [], tombstones: [] })
    },
  })
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }) })
  await store.load()
  assert.equal(store.degradation().code, 'OPERATION_STORE_UNREADABLE')
  await store.retryPersistence()
  assert.equal(store.degradation(), undefined, '同实例重试必须真正恢复，而不是撞上自己留下的锁')
  assert.equal(reads, 2, '重试必须重新读盘')
  assert.deepEqual(store.list(), [])
})

test('retrying while the receipt file is still corrupt reports failure', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-operations-'))
  const store = new OperationStore('conversation', { directory, reader: async () => JSON.stringify({ version: 2, conversationId: 'conversation', records: [{ bad: true }] }) })
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }) })
  await store.load()
  assert.equal(store.degradation().code, 'OPERATION_STORE_CORRUPT')
  await assert.rejects(store.retryPersistence(), /OPERATION_STORE_CORRUPT/)
  assert.equal(store.degradation().code, 'OPERATION_STORE_CORRUPT', '失败后仍保持降级，不能谎报恢复')
})

test('request-key and id indexes resolve receipts and evicted tombstones without changing replay semantics', async t => {
  const { store } = await fixture(t, { maxRecords: 1 })
  const first = await store.create(draft('indexed'))
  await store.transition(first.record.id, 'checking')
  await store.beginDispatch(first.record.id)
  await store.settle(first.record.id, { outcome: 'succeeded', fileDetails: { value: 1 } })
  assert.equal(store.findByRequestKey(draft().actorKey, draft().entrypoint, 'indexed')?.id, first.record.id)
  assert.equal(store.findById(first.record.id)?.outcome, 'succeeded')
  await store.create(draft('next'))
  assert.equal(store.requestKeys.has(JSON.stringify([draft().actorKey, draft().entrypoint, 'indexed'])), false)
  const tombstone = store.findById(first.record.id)
  assert.equal(tombstone?.outcome, 'succeeded')
  assert.deepEqual(tombstone?.fileDetails, { value: 1 })
  assert.equal(store.findByRequestKey(draft().actorKey, draft().entrypoint, 'indexed')?.id, first.record.id)
  await assert.rejects(store.create(draft('indexed', { command: 'changed' })), /REQUEST_CONFLICT/)
})

test('detail updates are immediately visible and coalesce into one persisted ledger write', async t => {
  let writes = 0
  const { store } = await fixture(t, { detailFlushMs: 60_000, writer: async (path, contents) => { writes++; await writeFile(path, contents) } })
  const created = await store.create(draft())
  assert.equal(writes, 1)
  await store.updateDetails(created.record.id, { progress: 1 })
  await store.updateDetails(created.record.id, { progress: 2 })
  assert.deepEqual(store.get(created.record.id).fileDetails, { progress: 2 })
  assert.equal(writes, 1)
  await store.flushDetails()
  assert.equal(writes, 2)
  const disk = JSON.parse(await readFile(store.path, 'utf8'))
  assert.deepEqual(disk.records[0].fileDetails, { progress: 2 })
  assert.equal(disk.records[0].persistence, 'saved')
})

test('close flushes pending details before releasing the conversation lock', async t => {
  const { store, directory } = await fixture(t, { detailFlushMs: 60_000 })
  const created = await store.create(draft())
  await store.updateDetails(created.record.id, { progress: 3 })
  await store.close()
  const restarted = new OperationStore('conversation', { directory })
  await restarted.load()
  t.after(() => restarted.close())
  assert.deepEqual(restarted.get(created.record.id).fileDetails, { progress: 3 })
})

test('should admit a whole batch with one ledger write and leave every fresh receipt checking', async t => {
  let writes = 0
  const { store } = await fixture(t, { writer: async (path, contents) => { writes++; await writeFile(path, contents) } })
  const results = await store.prepareMany([draft('batch-a'), draft('batch-b'), draft('batch-c')])
  assert.equal(writes, 1)
  assert.deepEqual(results.map(row => row.duplicate), [false, false, false])
  for (const row of results) {
    assert.equal(row.record.phase, 'checking')
    assert.equal(store.get(row.record.id).phase, 'checking')
    assert.equal(store.get(row.record.id).revision, 2)
  }
  const disk = JSON.parse(await readFile(store.path, 'utf8'))
  assert.deepEqual(disk.records.map(row => row.phase), ['checking', 'checking', 'checking'])
})

test('should keep per-item duplicate, conflict and capacity results while admitting the rest', async t => {
  const { store } = await fixture(t, { maxRecords: 2 })
  const first = await store.create(draft('existing'))
  await store.transition(first.record.id, 'checking')
  const settled = await store.create(draft('settled'))
  await store.settle(settled.record.id, { outcome: 'cancelled' })
  const results = await store.prepareMany([
    draft('fresh'),
    draft('existing'),
    draft('existing', { command: 'changed' }),
    draft('overflow'),
  ])
  assert.equal(results[0].duplicate, false)
  assert.equal(results[1].duplicate, true)
  assert.equal(results[1].record.id, first.record.id)
  assert.ok('error' in results[2])
  assert.match(results[2].error.message, /REQUEST_CONFLICT/)
  // 容量已满且没有可淘汰的 settled 回执：只让这一条失败，不连坐已准入的条目。
  assert.ok('error' in results[3])
  assert.match(results[3].error.message, /RESOURCE_LIMIT/)
  assert.equal(store.get(results[0].record.id).phase, 'checking')
})

test('should roll back fresh receipts but keep existing duplicates when the batch write fails', async t => {
  let fail = false, writes = 0
  const { store } = await fixture(t, { writer: async (path, contents) => {
    writes++
    if (fail) throw new Error('controlled batch failure')
    await writeFile(path, contents)
  } })
  const existing = await store.create(draft('existing'))
  await store.transition(existing.record.id, 'checking')
  const before = writes
  fail = true
  const failed = await store.prepareMany([draft('batch-a'), draft('batch-b'), draft('existing')])
  assert.equal(writes, before + 1)
  assert.ok('error' in failed[0] && /controlled batch failure/.test(failed[0].error.message))
  assert.ok('error' in failed[1])
  // 已有回执的重复请求不需要写盘，不能被同批写盘失败连坐。
  assert.equal(failed[2].duplicate, true)
  assert.equal(failed[2].record.id, existing.record.id)
  assert.deepEqual(store.list().map(row => row.requestKey), ['existing'])
  assert.equal(store.findByRequestKey(draft().actorKey, draft().entrypoint, 'batch-a'), undefined)
  fail = false
  const retried = await store.prepareMany([draft('batch-a'), draft('batch-b')])
  assert.deepEqual(retried.map(row => row.duplicate), [false, false])
  assert.equal(store.list().length, 3)
})
