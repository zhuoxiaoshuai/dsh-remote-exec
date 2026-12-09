import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { fakeSession } from './helpers/session.mjs'

const agent = { id: 'host-agent' }
const settle = () => new Promise(resolve => setImmediate(resolve))

function fixture(t) {
  let finish
  const ctx = {
    emit() {},
    get() { return { async request() { return 'allowed-once' } } },
    tools: { register() {} },
  }
  const adapter = {
    kind: 'cursor',
    async connect() {
      return fakeSession(() => new Promise(resolve => { finish = resolve }))
    },
  }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'a', endpoint: 'a', adapter: 'cursor' })
  t.after(() => service.dispose())
  return { finish: outcome => finish(outcome), tools: createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'allow-all' })) }
}

test('should return an in-place failure to a reader whose cursor already passed the row', async t => {
  const f = fixture(t)
  const running = f.tools.remote_exec({ service: 'a', command: 'sleep 60', purpose: 'test' }, { agent })
  await settle()
  const first = await f.tools.remote_history({ service: 'a' }, { agent })
  const row = first.entries.find(entry => entry.kind === 'command')
  assert.equal(row.status, 'running')
  // 响应必须给出两个独立游标，续读时原样回传。
  assert.equal(Number.isSafeInteger(first.cursor), true)
  assert.equal(Number.isSafeInteger(first.revision), true)
  f.finish({ output: 'boom', exitCode: 2 })
  const result = await running
  assert.equal(result.ok, false)
  const again = await f.tools.remote_history({ service: 'a', cursor: first.cursor, revision: first.revision }, { agent })
  assert.ok(again.revision > first.revision)
  const updated = again.entries.filter(entry => entry.runId === row.runId)
  assert.equal(updated.length, 1)
  assert.equal(updated[0].status, 'failed')
  assert.equal(updated[0].exitCode, 2)
})
