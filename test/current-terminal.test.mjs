import test from 'node:test'
import assert from 'node:assert/strict'
import { createToolHandlers } from '../src/tools.ts'

test('omitted or current targets follow the visible terminal, then a single row, then stay ambiguous', async () => {
  let rows = [{ id: 'older', lastUsed: 9, status: 'online' }, { id: 'visible', lastUsed: 1, status: 'online' }]
  let visible = 'visible'
  const handlers = createToolHandlers({}, { list: () => rows, historyOf: id => id, activeService: () => visible }, {})
  for (const name of ['current', '当前', '当前终端', '这个终端']) {
    assert.equal(await handlers.remote_history({ service: name }, { agent: {} }), 'visible')
  }
  // 显式 id 优先于可见终端
  assert.equal(await handlers.remote_history({ serviceId: 'older', service: '当前终端' }, { agent: {} }), 'older')
  // 可见终端不在当前列表时不做「隐藏回落」
  visible = 'ghost'
  await assert.rejects(handlers.remote_history({ service: 'current' }, { agent: {} }), /unambiguous/)
  rows = [{ id: 'only', status: 'online' }]
  visible = undefined
  assert.equal(await handlers.remote_history({ service: '当前终端' }, { agent: {} }), 'only')
})

test('should resolve to the online terminal when another row is offline and no terminal is visible', async () => {
  const rows = [{ id: 'online-one', lastUsed: 2, status: 'online' }, { id: 'offline-one', lastUsed: 9, status: 'offline' }]
  const handlers = createToolHandlers({}, { list: () => rows, historyOf: id => id, activeService: () => undefined }, {})
  assert.equal(await handlers.remote_history({ service: 'current' }, { agent: {} }), 'online-one')
})

test('task id history reads persisted records without a live terminal', async () => {
  let asked
  const record = { id: 'op-1', taskId: 'task-20261202-aaaa', serviceId: 'ssh-a', phase: 'settled', outcome: 'succeeded', outputPreview: 'server ok' }
  const handlers = createToolHandlers({}, {
    list: () => [],
    operationRecords: async (serviceId, taskId) => { asked = [serviceId, taskId]; return [record] },
  }, {})
  const result = await handlers.remote_history({ taskId: 'task-20261202-aaaa' }, { agent: {} })
  assert.deepEqual(asked, [undefined, 'task-20261202-aaaa'])
  assert.equal(result.total, 1)
  assert.equal(result.operations[0].outputPreview, 'server ok')
})

