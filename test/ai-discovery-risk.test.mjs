import test from 'node:test'
import assert from 'node:assert/strict'
import { searchServices } from '../src/service-search.ts'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

test('project fragments return multiple terminal candidates with matching evidence', () => {
  const rows = [{ id: 'one', name: 'web-api-dev', namespace: 'dev' }, { id: 'two', name: 'WEB-prod' }, { id: 'three', name: 'redis' }]
  assert.equal(searchServices(rows), rows)
  const result = searchServices(rows, 'OPS_WEB')
  assert.deepEqual(result.map(r => r.id), ['one', 'two'])
  assert.deepEqual(result[0].matches, [{ field: 'name', value: 'web-api-dev', tokens: ['web'] }])
  assert.deepEqual(searchServices(rows, 'unrelated'), [])
})

test('read-only skips approval; code and AI can each require approval, never lower risk', async () => {
  const events = [], executed = [], requests = []
  let verdict = 'rejected'
  const ctx = { emit(name, value) { events.push({ name, value }) }, get() { return { async request(req) { requests.push(req); return verdict } } } }
  const service = new RemoteExecService(ctx)
  service.ensureState({ id: 'one', endpoint: 'unused' })
  service.exec = async (_id, command) => { executed.push(command); return { output: 'done' } }
  // Even an older allow-all configuration cannot bypass current tool safeguards.
  const tools = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'allow-all', readOnlyPatterns: ['.*'] }))
  const exec = { agent: {} }
  await tools.remote_exec({ serviceId: 'one', command: 'ls -la', risk: 'read-only', purpose: 'test' }, exec)
  assert.equal(requests.length, 0)
  for (const command of ['rm /tmp/example', 'sed -i s/a/b/ example', 'touch example']) {
    await assert.rejects(tools.remote_exec({ serviceId: 'one', command, risk: 'read-only', purpose: 'test' }, exec), /not approved/)
    assert.equal(service.list()[0].commandRisk.state, 'blocked')
  }
  await assert.rejects(tools.remote_exec({ serviceId: 'one', command: 'pwd', risk: 'high', purpose: 'test' }, exec), /not approved/)
  assert.deepEqual(executed, ['ls -la'])
  verdict = 'allowed-once'
  await tools.remote_exec({ serviceId: 'one', command: 'touch example', risk: 'high', purpose: 'test' }, exec)
  assert.deepEqual(executed, ['ls -la', 'touch example'])
  assert.equal(service.list()[0].commandRisk.state, 'approved')
  assert.ok(events.some(e => e.name === 'remote-exec/command-risk' && e.value.notice.state === 'pending'))
  await service.dispose()
})
