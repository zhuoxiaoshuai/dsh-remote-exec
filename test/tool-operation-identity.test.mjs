import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

test('AI batch preserves timeout identity and duplicate requests remain readable under human control', async t => {
  let calls = 0
  const ctx = createContext(), agent = { id: 'host-agent' }
  const service = new RemoteExecService(ctx, { adapters: [{ kind: 'fake', async connect() { return fakeSession(async () => { calls++; return { output: 'ok', exitCode: 0 } }) } }] })
  service.ensureState({ id: 'one', adapter: 'fake', endpoint: 'fixture://one' })
  t.after(() => service.dispose())
  const tools = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'auto' }))
  const command = { service: 'one', command: 'pwd', purpose: 'check current directory', timeout_ms: 3000, requestKey: 'same-timeout' }
  const first = await tools.remote_exec_many({ commands: [command] }, { agent })
  assert.equal(first[0].outcome, 'succeeded')
  service.takeover('one')
  const second = await tools.remote_exec_many({ commands: [command] }, { agent })
  assert.equal(second[0].runId, first[0].runId)
  assert.equal(second[0].duplicate, true)
  assert.equal(calls, 1)
})

test('invalid batch purpose is rejected before leaving any prepared receipts', async t => {
  const ctx = createContext(), service = new RemoteExecService(ctx)
  service.ensureState({ id: 'one', endpoint: 'fixture://one' })
  t.after(() => service.dispose())
  const tools = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'auto' }))
  await assert.rejects(tools.remote_exec_many({ commands: [{ service: 'one', command: 'pwd', purpose: 'check' }, { service: 'one', command: 'pwd' }] }, { agent: { id: 'agent' } }), /purpose/)
  assert.deepEqual(await service.operationRecords(), [])
})
