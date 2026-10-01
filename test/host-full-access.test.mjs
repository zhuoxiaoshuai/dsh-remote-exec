import test from 'node:test'
import assert from 'node:assert/strict'
import { hostFullAccess, createToolHandlers } from '../src/tools.ts'
import { RemoteExecService } from '../src/service.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

test('only full sandbox access plus never approval on the exact session grants full access', () => {
  const session = {}, agent = { session }
  let mode = 'workspace-write', policy = 'never'
  const ctx = { get(name) { assert.equal(name, 'sandboxPolicy'); return { resolve(req) { assert.equal(req.session, session); return { mode } } } } }
  const approval = { effectivePolicy(s) { assert.equal(s, session); return policy } }
  assert.equal(hostFullAccess(ctx, agent, approval), false)
  mode = 'danger-full-access'
  assert.equal(hostFullAccess(ctx, agent, approval), true)
  policy = 'ask'
  assert.equal(hostFullAccess(ctx, agent, approval), false)
  assert.equal(hostFullAccess(ctx, {}, approval), false)
  assert.equal(hostFullAccess({ get() { throw Error('missing') } }, agent, approval), false)
})

test('full access runs approval-gated commands without asking, still respects hard deny and mode changes', async () => {
  let mode = 'danger-full-access', asked = 0
  const executed = [], agent = { session: {} }
  const approval = { effectivePolicy: () => 'never', async request() { asked++; return 'rejected' } }
  const ctx = { emit() {}, get(name) { return name === 'approval' ? approval : { resolve: () => ({ mode }) } } }
  const service = new RemoteExecService(ctx)
  service.ensureState({ id: 'one', endpoint: 'unused' })
  service.exec = async (_id, cmd) => { executed.push(cmd); return { output: 'ok' } }
  const tools = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'auto' }))
  await tools.remote_exec({ service: 'one', command: 'touch /tmp/example', purpose: 'test' }, { agent })
  assert.equal(asked, 0)
  assert.equal(service.list()[0].commandRisk.state, 'full-access')
  await assert.rejects(tools.remote_exec({ service: 'one', command: 'rm -rf /', purpose: 'test' }, { agent }), /拒绝/)
  mode = 'workspace-write'
  await assert.rejects(tools.remote_exec({ service: 'one', command: 'touch /tmp/other', purpose: 'test' }, { agent }), /not approved/)
  assert.equal(asked, 1)
  assert.deepEqual(executed, ['touch /tmp/example'])
  await service.dispose()
})
