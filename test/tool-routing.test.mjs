import assert from 'node:assert/strict'
import test from 'node:test'
import { externalRemoteCommand, registerToolRouting } from '../src/tool-routing.ts'

test('remote routing leaves local development commands alone', () => {
  for (const command of ['ssh root@server', 'echo ready; ssh host pwd', 'kubectl exec pod -- pwd', 'kubectl -n dev exec pod -- pwd']) assert.equal(externalRemoteCommand('pwsh', {command}), true, command)
  for (const command of ['docker ps', 'docker build .', 'git status', 'echo "ssh host"', 'pnpm check']) assert.equal(externalRemoteCommand('pwsh', {command}), false, command)
  assert.equal(externalRemoteCommand('remote_exec', {command:'ssh host'}), false)
})

test('guidance is registered and wrong local route is denied before dispatch while normal tools pass', async () => {
  let section, gate
  const ctx = { inject(_names, callback) { callback({ get() { return { section(value) { section = value } } } }) }, on(name, listener, options) { assert.equal(name, 'tools/pre-execute'); assert.equal(options.prepend, true); gate = listener } }
  registerToolRouting(ctx)
  assert.match(section.text, /remote_exec/)
  assert.match(section.text, /remote_help/)
  assert.match(section.text, /human_control/)
  assert.doesNotMatch(section.text, /tools\.remote_exec/)
  assert.doesNotMatch(section.text, /risk=read-only/)
  assert.doesNotMatch(section.text, /remote_trace_summary/)
  let dispatches = 0
  const next = async () => { dispatches++; return { kind: 'allow' } }
  const blocked = await gate({ name: 'pwsh', arguments: { command: 'ssh host ls -la' } }, next)
  assert.equal(blocked.kind, 'deny')
  assert.match(blocked.reason, /Do not retry/)
  assert.equal(dispatches, 0)
  await gate({ name: 'remote_exec', arguments: { serviceId: 'ssh-one', command: 'pwd' } }, next)
  assert.equal(dispatches, 1)
})

test('resident prompt and tool descriptions stay compact', async () => {
  const { SSH_TOOL_GUIDANCE } = await import('../src/tool-routing.ts')
  const { TOOL_DESCRIPTIONS } = await import('../src/tools.ts')
  const tools = Object.values(TOOL_DESCRIPTIONS).join('\n')
  assert.ok(SSH_TOOL_GUIDANCE.length <= 500, `prompt ${SSH_TOOL_GUIDANCE.length}`)
  assert.ok(Object.values(TOOL_DESCRIPTIONS).every(text => text.length <= 80), tools)
  assert.ok(tools.length <= 550, `tools ${tools.length}`)
})
