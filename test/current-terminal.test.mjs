import test from 'node:test'
import assert from 'node:assert/strict'
import { createToolHandlers } from '../src/tools.ts'

test('explicit current aliases use the visible terminal and never fall back to a hidden connection', async () => {
  let rows = [{id:'older',lastUsed:9},{id:'visible',active:true,lastUsed:1}]
  const handlers = createToolHandlers({}, {list:()=>rows,historyOf:id=>id}, {})
  for (const name of ['current','当前','当前终端','这个终端']) {
    assert.equal(await handlers.remote_history({service:name},{agent:{}}),'visible')
  }
  rows = [{id:'hidden'}]
  await assert.rejects(handlers.remote_history({service:'当前终端'},{agent:{}}),/没有可见终端/)
  assert.equal(await handlers.remote_history({serviceId:'hidden',service:'当前终端'},{agent:{}}),'hidden')
})
