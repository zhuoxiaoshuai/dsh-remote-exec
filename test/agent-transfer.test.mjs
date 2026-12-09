import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import fs from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentTransferManager } from '../src/files/agent-transfer.ts'
import { OperationStore } from '../src/foundation/operation-store.ts'
import { FileScheduler } from '../src/files/scheduler.ts'

function remoteFixture() {
  const nodes = new Map()
  let writes = 0
  let reads = 0
  const handle = {
    capabilities: { read: true, write: true, mkdir: true, rename: true, remove: true, safeReplace: true },
    async stat(path) {
      const node = nodes.get(path)
      return node ? { name: path, path, type: node.type, size: node.data.length, mtimeMs: 0, version: node.version } : null
    },
    async *read(path) {
      reads++
      yield nodes.get(path).data
    },
    async beginWrite(path) {
      writes++
      const chunks = []
      return {
        async write(chunk) { chunks.push(Buffer.from(chunk)) },
        async commit(expected) {
          if ((nodes.get(path)?.version ?? null) !== expected) throw new Error('FILE_CONFLICT')
          nodes.set(path, { type: 'file', data: Buffer.concat(chunks), version: String(writes) })
        },
        async abort() {},
      }
    },
    async list() { return [] },
    async mkdir() {},
    async rename() {},
    async remove() {},
    close() {},
  }
  return { nodes, target: { handle, generation: 1, targetRevision: 't', isCurrent: () => true }, counts: () => ({ writes, reads }) }
}

async function wait(manager, id, actorKey = 'agent') {
  for (let i = 0; i < 200; i++) {
    const status = await manager.status(id, actorKey)
    if (status.status !== 'running') return status
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('transfer did not settle')
}

test('should upload a host file to the remote target', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'hello world')
  const remote = remoteFixture()
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  const started = await manager.start({ actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote.txt', approve: async () => {} })
  assert.equal(started.status, 'succeeded')
  const status = await wait(manager, started.transferId)
  assert.equal(status.status, 'succeeded')
  assert.equal(remote.nodes.get('/remote.txt').data.toString(), 'hello world')
})

test('should download a remote file to the host target', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const remote = remoteFixture()
  remote.nodes.set('/remote.txt', { type: 'file', data: Buffer.from('download me'), version: 'v1' })
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  const localPath = join(root, 'saved.txt')
  const started = await manager.start({ actorKey: 'agent', serviceId: 's', direction: 'download', localPath, remotePath: '/remote.txt', approve: async () => {} })
  const status = await wait(manager, started.transferId)
  assert.equal(status.status, 'succeeded')
  assert.equal(await readFile(localPath, 'utf8'), 'download me')
})

test('download rechecks cancellation after the final file close before installing the destination', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const remote = remoteFixture()
  remote.nodes.set('/remote.txt', { type: 'file', data: Buffer.from('download me'), version: 'v1' })
  const localPath = join(root, 'saved.txt')
  const controller = new AbortController()
  const originalOpen = fs.promises.open
  t.mock.method(fs.promises, 'open', async (...args) => {
    const file = await originalOpen(...args)
    const close = file.close.bind(file)
    file.close = async () => {
      controller.abort(new Error('cancelled while closing'))
      return close()
    }
    return file
  })
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  const started = await manager.start({ actorKey: 'agent', serviceId: 's', direction: 'download', localPath, remotePath: '/remote.txt', signal: controller.signal, approve: async () => {} })
  const status = await wait(manager, started.transferId)
  assert.equal(status.status, 'failed')
  assert.match(status.error, /cancelled while closing/)
  assert.equal(fs.existsSync(localPath), false)
  assert.equal((await readdir(root)).length, 0)
})

test('should not touch either side when approval is rejected', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'data')
  const remote = remoteFixture()
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  await assert.rejects(
    manager.start({ actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote.txt', approve: async () => { throw new Error('FILE_APPROVAL_REJECTED') } }),
    /FILE_APPROVAL_REJECTED/,
  )
  assert.deepEqual(remote.counts(), { writes: 0, reads: 0 })
})

for (const direction of ['upload', 'download']) {
  test(`should stop waiting for ${direction} approval when the execution is cancelled`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const localPath = join(root, 'source.txt')
    const remote = remoteFixture()
    if (direction === 'upload') await writeFile(localPath, 'data')
    else remote.nodes.set('/remote.txt', { type: 'file', data: Buffer.from('data'), version: 'v1' })
    const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
    const controller = new AbortController()
    const reason = new Error('execution cancelled')
    let entered, release
    const approving = new Promise(resolve => { entered = resolve })
    const approval = new Promise(resolve => { release = resolve })
    const starting = manager.start({
      actorKey: 'agent', serviceId: 's', direction, localPath, remotePath: '/remote.txt', signal: controller.signal,
      approve: async () => { entered(); await approval },
    })
    await approving
    controller.abort(reason)
    await assert.rejects(starting, error => error === reason)
    release()
    assert.deepEqual(remote.counts(), { writes: 0, reads: 0 })
    assert.equal(remote.nodes.has('/remote.txt'), direction === 'download')
    assert.equal((await readdir(root)).length, direction === 'upload' ? 1 : 0)
    assert.equal(manager.states.size, 0)
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  })
}

test('should bridge execution cancellation into an active transfer and prevent commit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'data')
  const remote = remoteFixture()
  let entered, release, commits = 0
  const writing = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const beginWrite = remote.target.handle.beginWrite
  remote.target.handle.beginWrite = async path => {
    const stage = await beginWrite(path)
    return {
      write: async chunk => { entered(); await gate; await stage.write(chunk) },
      commit: async expected => { commits++; await stage.commit(expected) },
      abort: () => stage.abort(),
    }
  }
  const controller = new AbortController()
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target, inlineWaitMs: 5 })
  const started = await manager.start({
    actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote.txt',
    signal: controller.signal, approve: async () => {},
  })
  assert.equal(started.status, 'running')
  await writing
  controller.abort()
  release()
  const status = await wait(manager, started.transferId)
  assert.equal(status.status, 'failed')
  assert.equal(commits, 0)
  assert.equal(remote.nodes.has('/remote.txt'), false)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('should reject a relative host path without touching either side', async () => {
  const remote = remoteFixture()
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  await assert.rejects(
    manager.start({ actorKey: 'agent', serviceId: 's', direction: 'upload', localPath: 'relative.txt', remotePath: '/remote.txt', approve: async () => {} }),
    /FILE_HOST_PATH_DENIED/,
  )
  assert.deepEqual(remote.counts(), { writes: 0, reads: 0 })
})

test('should notify the agent once when a transfer outlives the inline wait', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'notify me')
  const remote = remoteFixture()
  let release
  const gate = new Promise(resolve => { release = resolve })
  const beginWrite = remote.target.handle.beginWrite
  remote.target.handle.beginWrite = async path => {
    const stage = await beginWrite(path)
    return { write: stage.write, commit: async expected => { await gate; await stage.commit(expected) }, abort: () => stage.abort() }
  }
  let notify
  const notified = new Promise(resolve => { notify = resolve })
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target, inlineWaitMs: 5 })
  const started = await manager.start({
    actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote.txt',
    approve: async () => {}, notify: status => notify(status),
  })
  assert.equal(started.status, 'running')
  release()
  const status = await notified
  assert.equal(status.status, 'succeeded')
  assert.equal(status.bytes, 9)
  assert.equal(remote.nodes.get('/remote.txt').data.toString(), 'notify me')
})

test('should reject an unknown transfer id', async () => {
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => { throw new Error('unused') } })
  await assert.rejects(manager.status('missing', 'agent'), /FILE_TRANSFER_NOT_FOUND/)
})

for (const code of ['EEXIST', 'EPERM']) {
  test(`should preserve the original when Windows reports ${code} and replacement fails`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const localPath = join(root, 'saved.txt')
    await writeFile(localPath, 'original')
    const remote = remoteFixture()
    remote.nodes.set('/remote.txt', { type: 'file', data: Buffer.from('replacement'), version: 'v1' })
    const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
    const rename = fs.promises.rename
    let installs = 0
    t.mock.method(fs.promises, 'rename', async (from, to) => {
      if (from.includes('.dsh-ai-download-') && to === localPath && ++installs === 1) {
        throw Object.assign(new Error('windows rename refusal'), { code })
      }
      if (from.includes('.dsh-ai-download-') && to === localPath) {
        throw Object.assign(new Error('replacement failed'), { code: 'EIO' })
      }
      return rename(from, to)
    })
    const started = await manager.start({ actorKey: 'agent', serviceId: 's', direction: 'download', localPath, remotePath: '/remote.txt', overwrite: true, approve: async () => {} })
    assert.equal(started.status, 'failed')
    assert.equal(await readFile(localPath, 'utf8'), 'original')
    assert.equal((await readdir(root)).length, 1)
  })
}

test('should retain both copies if restoring the original also fails', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'saved.txt')
  await writeFile(localPath, 'original')
  const remote = remoteFixture()
  remote.nodes.set('/remote.txt', { type: 'file', data: Buffer.from('replacement'), version: 'v1' })
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  const rename = fs.promises.rename
  let installs = 0
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (from.includes('.dsh-ai-download-') && to === localPath) {
      if (++installs === 1) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      throw Object.assign(new Error('failed'), { code: 'EIO' })
    }
    return rename(from, to)
  })
  t.mock.method(fs.promises, 'link', async () => { throw Object.assign(new Error('unsupported'), { code: 'EPERM' }) })
  t.mock.method(fs.promises, 'copyFile', async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) })
  const started = await manager.start({ actorKey: 'agent', serviceId: 's', direction: 'download', localPath, remotePath: '/remote.txt', overwrite: true, approve: async () => {} })
  assert.equal(started.status, 'unknown')
  assert.match(started.error, /FILE_REPLACE_FAILED/)
  const names = await readdir(root)
  assert.equal(names.length, 2)
  assert.ok(names.some(name => name.startsWith('.dsh-ai-backup-')))
  assert.ok(names.some(name => name.startsWith('.dsh-ai-download-')))
})

test('should serialize agent writes per service through the shared scheduler policy', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'hello')
  const remote = remoteFixture()
  let active = 0
  let maximum = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  const beginWrite = remote.target.handle.beginWrite
  remote.target.handle.beginWrite = async path => {
    active++
    maximum = Math.max(maximum, active)
    const stage = await beginWrite(path)
    return { write: stage.write, commit: async expected => { await gate; active--; await stage.commit(expected) }, abort: () => stage.abort() }
  }
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target, inlineWaitMs: 5, scheduler: new FileScheduler(4, 2) })
  const first = await manager.start({ actorKey: 'agent', serviceId: 'same', direction: 'upload', localPath, remotePath: '/one', approve: async () => {} })
  const second = await manager.start({ actorKey: 'agent', serviceId: 'same', direction: 'upload', localPath, remotePath: '/two', approve: async () => {} })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(maximum, 1)
  assert.equal((await manager.status(first.transferId, 'agent')).status, 'running')
  assert.equal((await manager.status(second.transferId, 'agent')).status, 'running')
  release()
  assert.equal((await wait(manager, first.transferId)).status, 'succeeded')
  assert.equal((await wait(manager, second.transferId)).status, 'succeeded')
})

test('should enforce the scheduler global concurrency across services', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'hello')
  const remote = remoteFixture()
  let active = 0
  let maximum = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  const beginWrite = remote.target.handle.beginWrite
  remote.target.handle.beginWrite = async path => {
    active++
    maximum = Math.max(maximum, active)
    const stage = await beginWrite(path)
    return { write: stage.write, commit: async expected => { await gate; active--; await stage.commit(expected) }, abort: () => stage.abort() }
  }
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target, inlineWaitMs: 5, scheduler: new FileScheduler(1, 2) })
  const first = await manager.start({ actorKey: 'agent', serviceId: 'one', direction: 'upload', localPath, remotePath: '/one', approve: async () => {} })
  const second = await manager.start({ actorKey: 'agent', serviceId: 'two', direction: 'upload', localPath, remotePath: '/two', approve: async () => {} })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(maximum, 1)
  release()
  assert.equal((await wait(manager, first.transferId)).status, 'succeeded')
  assert.equal((await wait(manager, second.transferId)).status, 'succeeded')
})

test('should reject same-length source changes detected while streaming an upload', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.bin')
  const original = Buffer.alloc(256 * 1024 + 64, 'a')
  await writeFile(localPath, original)
  const remote = remoteFixture()
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  const started = await manager.start({
    actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote',
    approve: async () => { await writeFile(localPath, Buffer.alloc(original.length, 'b')) },
  })
  assert.equal(started.status, 'failed')
  assert.match(started.error, /FILE_CONFLICT/)
  assert.equal(remote.nodes.has('/remote'), false)
})

test('should recheck target identity immediately before committing an AI upload', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'data')
  const remote = remoteFixture()
  const beginWrite = remote.target.handle.beginWrite
  let commits = 0
  remote.target.handle.beginWrite = async path => {
    const stage = await beginWrite(path)
    return {
      write: async chunk => { await stage.write(chunk); remote.target.isCurrent = () => false },
      commit: async expected => { commits++; await stage.commit(expected) },
      abort: () => stage.abort(),
    }
  }
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  const started = await manager.start({ actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote', approve: async () => {} })
  assert.equal(started.status, 'failed')
  assert.match(started.error, /FILE_TARGET_CHANGED/)
  assert.equal(commits, 0)
  assert.equal(remote.nodes.has('/remote'), false)
})

test('should share concurrent and sequential AI transfers by request key without repeating approval', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'data')
  const remote = remoteFixture()
  let release, approvals = 0
  const gate = new Promise(resolve => { release = resolve })
  const beginWrite = remote.target.handle.beginWrite
  remote.target.handle.beginWrite = async path => {
    const stage = await beginWrite(path)
    return { write: stage.write, commit: async expected => { await gate; await stage.commit(expected) }, abort: () => stage.abort() }
  }
  const manager = new AgentTransferManager({ persistent: false, inlineWaitMs: 5, fileTarget: async () => remote.target })
  const input = { actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote', approve: async () => { approvals++ } }
  const first = await manager.start(input)
  assert.equal(first.status, 'running')
  const second = await manager.start(input)
  assert.equal(second.transferId, first.transferId)
  assert.equal(second.requestKey, first.requestKey)
  assert.equal(approvals, 1)
  release()
  assert.equal((await wait(manager, first.transferId)).status, 'succeeded')
  const replay = await manager.start(input)
  assert.equal(replay.transferId, first.transferId)
  assert.equal(replay.status, 'succeeded')
  assert.equal(approvals, 1)
  assert.equal(remote.counts().writes, 1)
})

test('should reject a reused explicit request key when transfer arguments change', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'data')
  const remote = remoteFixture()
  let approvals = 0
  const manager = new AgentTransferManager({ persistent: false, fileTarget: async () => remote.target })
  const input = { actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/one', requestKey: 'explicit', approve: async () => { approvals++ } }
  const first = await manager.start(input)
  assert.equal(first.status, 'succeeded')
  await assert.rejects(manager.start({ ...input, remotePath: '/two' }), /REQUEST_CONFLICT/)
  assert.equal(approvals, 1)
  assert.equal(remote.counts().writes, 1)
})

test('should persist terminal AI receipts across restart and deduplicate before target preflight', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  const directory = await mkdtemp(join(tmpdir(), 'agent-transfer-store-'))
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(directory, { recursive: true, force: true }) })
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'persisted')
  const remote = remoteFixture()
  const firstStore = new OperationStore('agent-transfer-restart', { directory })
  const first = new AgentTransferManager({ store: firstStore, fileTarget: async () => remote.target })
  const input = { actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote', approve: async () => {} }
  const started = await first.start(input)
  assert.equal(started.status, 'succeeded')
  await firstStore.close()

  const secondStore = new OperationStore('agent-transfer-restart', { directory })
  t.after(() => secondStore.close())
  let approvals = 0
  const second = new AgentTransferManager({ store: secondStore, fileTarget: async () => { throw new Error('target preflight must not run for a receipt replay') } })
  assert.equal((await second.status(started.transferId, 'agent')).status, 'succeeded')
  const replay = await second.start({ ...input, approve: async () => { approvals++ } })
  assert.equal(replay.transferId, started.transferId)
  assert.equal(replay.status, 'succeeded')
  assert.equal(approvals, 0)
  assert.equal(remote.counts().writes, 1)
})

test('should persist unknown commit outcomes and recover them without replay', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  const directory = await mkdtemp(join(tmpdir(), 'agent-transfer-store-'))
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(directory, { recursive: true, force: true }) })
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'ambiguous')
  const remote = remoteFixture()
  const beginWrite = remote.target.handle.beginWrite
  remote.target.handle.beginWrite = async path => {
    const stage = await beginWrite(path)
    return { write: stage.write, commit: async expected => { await stage.commit(expected); throw new Error('FILE_UNKNOWN: connection lost after commit') }, abort: () => stage.abort() }
  }
  const firstStore = new OperationStore('agent-transfer-unknown', { directory })
  const first = new AgentTransferManager({ store: firstStore, fileTarget: async () => remote.target })
  const input = { actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote', approve: async () => {} }
  const started = await first.start(input)
  assert.equal(started.status, 'unknown')
  assert.equal(firstStore.get(started.transferId).outcome, 'unknown')
  await firstStore.close()

  const secondStore = new OperationStore('agent-transfer-unknown', { directory })
  t.after(() => secondStore.close())
  const second = new AgentTransferManager({ store: secondStore, fileTarget: async () => { throw new Error('must not replay') } })
  assert.equal((await second.status(started.transferId, 'agent')).status, 'unknown')
  assert.equal((await second.start(input)).transferId, started.transferId)
  assert.equal(remote.counts().writes, 1)
})

test('should recover an interrupted AI transfer as unknown instead of running it again', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-transfer-'))
  const directory = await mkdtemp(join(tmpdir(), 'agent-transfer-store-'))
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(directory, { recursive: true, force: true }) })
  const localPath = join(root, 'source.txt')
  await writeFile(localPath, 'data')
  const remote = remoteFixture()
  let release
  const gate = new Promise(resolve => { release = resolve })
  const beginWrite = remote.target.handle.beginWrite
  remote.target.handle.beginWrite = async path => {
    const stage = await beginWrite(path)
    return { write: stage.write, commit: async expected => { await gate; await stage.commit(expected) }, abort: () => stage.abort() }
  }
  const firstStore = new OperationStore('agent-transfer-crash', { directory })
  const first = new AgentTransferManager({ store: firstStore, inlineWaitMs: 5, fileTarget: async () => remote.target })
  const started = await first.start({ actorKey: 'agent', serviceId: 's', direction: 'upload', localPath, remotePath: '/remote', approve: async () => {} })
  assert.equal(started.status, 'running')
  await firstStore.close()
  const warn = t.mock.method(console, 'warn')
  const secondStore = new OperationStore('agent-transfer-crash', { directory })
  t.after(() => secondStore.close())
  const second = new AgentTransferManager({ store: secondStore, fileTarget: async () => { throw new Error('must not replay') } })
  assert.equal((await second.status(started.transferId, 'agent')).status, 'unknown')
  release()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(remote.counts().writes, 1)
  assert.ok(warn.mock.calls.length >= 1)
})
