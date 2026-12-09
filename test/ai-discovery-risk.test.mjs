import test from 'node:test'
import assert from 'node:assert/strict'
import { searchServices } from '../src/service-search.ts'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

test('project fragments return multiple terminal candidates with matching evidence', () => {
  const rows = [{ id: 'one', name: 'web-api-dev', namespace: 'dev' }, { id: 'two', name: 'WEB-prod' }, { id: 'three', name: 'redis' }]
  const all = searchServices(rows)
  assert.equal(all.total, 3)
  assert.deepEqual(all.services.map(row => row.id), ['one', 'two', 'three'])
  const result = searchServices(rows, 'OPS_WEB')
  assert.equal(result.total, 2)
  assert.deepEqual(result.services.map(row => row.id), ['one', 'two'])
  assert.deepEqual(result.services[0].matches, [{ field: 'name', value: 'web-api-dev', tokens: ['web'] }])
  assert.deepEqual(searchServices(rows, 'unrelated').services, [])
})

test('normal commands run without approval; catastrophic commands are rejected', async () => {
  const events = [], executed = [], requests = []
  const ctx = { emit(name, value) { events.push({ name, value }) }, get() { return { async request(req) { requests.push(req); return 'rejected' } } } }
  const service = new RemoteExecService(ctx)
  service.ensureState({ id: 'one', endpoint: 'unused' })
  service.exec = async (_id, command) => { executed.push(command); return { output: 'done' } }
  const tools = createToolHandlers(ctx, service, compileCommandPolicy())
  const exec = { agent: {} }
  await tools.remote_exec({ serviceId: 'one', command: 'ls -la', risk: 'read-only', purpose: 'test' }, exec)
  assert.equal(requests.length, 0)
  await assert.rejects(tools.remote_exec({ serviceId: 'one', command: 'rm -rf /', purpose: 'test' }, exec), /硬性拒绝/)
  assert.equal(requests.length, 0)
  assert.deepEqual(executed, ['ls -la'])
  await service.dispose()
})
