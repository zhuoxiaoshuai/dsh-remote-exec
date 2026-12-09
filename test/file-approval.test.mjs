import assert from 'node:assert/strict'
import test from 'node:test'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

const agent = { id: 'agent', session: { id: 'conversation' } }

function fixture(approval) {
  const starts = []
  let dispatched = false
  const ctx = { approval }
  const service = {
    list: () => [{ id: 's', lastUsed: 1, status: 'online' }],
    actorKeyFor: () => 'agent',
  }
  const transfers = {
    async start(input) {
      starts.push(input)
      await input.approve({
        direction: input.direction,
        localPath: input.localPath,
        remotePath: input.remotePath,
        size: 4,
      })
      dispatched = true
      return { transferId: 'transfer', status: 'succeeded' }
    },
  }
  const tools = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'allow-all' }), undefined, transfers)
  return { starts, tools, dispatched: () => dispatched }
}

for (const direction of ['upload', 'download']) {
  const tool = direction === 'upload' ? 'remote_file_upload' : 'remote_file_download'
  const localPath = direction === 'upload' ? 'C:\\tmp\\source.txt' : 'C:\\tmp\\saved.txt'
  const remotePath = direction === 'upload' ? '/remote/source.txt' : '/remote/source.txt'
  const args = { service: 's', localPath, remotePath, overwrite: true }

  test(`${direction} requires allowed-once and sends a reviewable reason`, async () => {
    let request
    const f = fixture({ async request(input) { request = input; return 'allowed-once' } })
    const result = await f.tools[tool](args, { agent })
    assert.equal(result.status, 'succeeded')
    assert.equal(f.dispatched(), true)
    assert.equal(request.agent, agent)
    assert.equal(request.toolName, tool)
    assert.match(request.reason, new RegExp(direction === 'upload' ? '上传' : '下载'))
    assert.match(request.reason, /C:\\tmp\\/)
    assert.match(request.reason, /\/remote\/source\.txt/)
    assert.match(request.reason, /4 字节/)
    assert.match(request.reason, /覆盖已有目标：是/)
    assert.equal(request.signal, undefined)
    assert.equal(f.starts[0].overwrite, true)
  })

  for (const [verdict, error] of [
    ['rejected', /FILE_APPROVAL_REJECTED/],
    ['cancelled', /FILE_APPROVAL_CANCELLED/],
    ['unavailable', /FILE_APPROVAL_UNAVAILABLE/],
  ]) {
    test(`${direction} does not dispatch when approval is ${verdict}`, async () => {
      const f = fixture({ async request() { return verdict } })
      await assert.rejects(f.tools[tool](args, { agent }), error)
      assert.equal(f.dispatched(), false)
    })
  }
}

test('missing approval service fails closed', async () => {
  const f = fixture(undefined)
  await assert.rejects(f.tools.remote_file_upload({ service: 's', localPath: 'C:\\tmp\\a', remotePath: '/a' }, { agent }), /FILE_APPROVAL_UNAVAILABLE/)
  assert.equal(f.dispatched(), false)
})

test('abort after approval still prevents dispatch', async () => {
  const controller = new AbortController()
  let requested
  const asked = new Promise(resolve => { requested = resolve })
  const f = fixture({ async request() { requested(); return 'allowed-once' } })
  const operation = f.tools.remote_file_upload({ service: 's', localPath: 'C:\\tmp\\a', remotePath: '/a' }, { agent, signal: controller.signal })
  await asked
  controller.abort(new Error('cancelled by caller'))
  await assert.rejects(operation, /cancelled by caller/)
  assert.equal(f.dispatched(), false)
})
