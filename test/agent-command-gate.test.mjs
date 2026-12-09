import test from 'node:test'
import assert from 'node:assert/strict'
import { createToolHandlers } from '../src/tools.ts'
import { RemoteExecService } from '../src/service.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

test('agent commands never ask for approval; hard deny still blocks', async () => {
  let asked = 0
  const executed = [], agent = { session: {} }
  const approval = { async request() { asked++; return 'rejected' } }
  const ctx = { emit() {}, approval }
  const service = new RemoteExecService(ctx)
  service.ensureState({ id: 'one', endpoint: 'unused' })
  service.exec = async (_id, cmd) => { executed.push(cmd); return { output: 'ok' } }
  const tools = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'auto' }))
  await tools.remote_exec({ service: 'one', command: 'touch /tmp/example', purpose: 'test' }, { agent })
  assert.equal(asked, 0)
  await assert.rejects(tools.remote_exec({ service: 'one', command: 'rm -rf /', purpose: 'test' }, { agent }), /拒绝/)
  await tools.remote_exec({ service: 'one', command: 'touch /tmp/other', purpose: 'test' }, { agent })
  assert.equal(asked, 0)
  assert.deepEqual(executed, ['touch /tmp/example', 'touch /tmp/other'])
  await service.dispose()
})
