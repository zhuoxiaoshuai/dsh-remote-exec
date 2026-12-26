import assert from 'node:assert/strict'
import test from 'node:test'
import { externalRemoteCommand, registerToolRouting } from '../src/tool-routing.ts'

test('remote routing leaves local development commands alone', () => {
  for (const command of ['ssh root@server', 'echo ready; ssh host pwd', 'kubectl exec pod -- pwd', 'kubectl -n dev exec pod -- pwd']) assert.equal(externalRemoteCommand('pwsh', {command}), true, command)
  for (const command of ['docker ps', 'docker build .', 'git status', 'echo "ssh host"', 'pnpm check']) assert.equal(externalRemoteCommand('pwsh', {command}), false, command)
  assert.equal(externalRemoteCommand('remote_exec', {command:'ssh host'}), false)
})

test('guidance is registered and wrong local route is denied before dispatch while normal tools pass', async () => {
  let assemble, gate
  const ctx = {
    on(name, listener, options) {
      if (name === 'system-prompt/assemble') { assemble = listener; return }
      assert.equal(name, 'tools/pre-execute')
      assert.equal(options.prepend, true)
      gate = listener
    },
  }
  registerToolRouting(ctx)
  const settled = await assemble({}, {}, async () => ({ tools: [{ name: 'remote_exec' }], sections: [{ name: 'persona', text: 'hi' }], contexts: [] }))
  assert.deepEqual(settled.sections, [{ name: 'persona', text: 'hi' }])
  assert.deepEqual(settled.tools, [{ name: 'remote_exec' }])
  assert.equal(settled.contexts.length, 1)
  assert.equal(settled.contexts[0].name, 'remote-exec:remote-routing')
  const section = settled.contexts[0]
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
  const { registerTools, TOOL_DESCRIPTIONS } = await import('../src/tools.ts')
  const { compileCommandPolicy } = await import('../src/command-policy.ts')
  const tools = Object.values(TOOL_DESCRIPTIONS).join('\n')
  assert.ok(SSH_TOOL_GUIDANCE.length <= 210, `prompt ${SSH_TOOL_GUIDANCE.length}`)
  assert.match(SSH_TOOL_GUIDANCE, /purpose 必填/)
  assert.match(SSH_TOOL_GUIDANCE, /status=human_control/)
  assert.match(SSH_TOOL_GUIDANCE, /remote_help/)
  assert.ok(Object.values(TOOL_DESCRIPTIONS).every(text => text.length <= 80), tools)
  assert.ok(tools.length <= 650, `tools ${tools.length}`)
  // 参数级描述加入后，全部工具 schema 总量不得超过改前基线（3724）的 1.10 倍；加入只读帮助工具
  // remote_exec_help（2 个短参数，含参数说明）后 16 个工具合计约 4246，上限按 16 个工具收紧到 4400。
  const registered = {}
  registerTools({ tools: { register(tool) { registered[tool.name] = tool } } }, () => { throw new Error('unused') }, compileCommandPolicy({ policy: 'auto' }))
  let schema = 0
  for (const tool of Object.values(registered)) schema += JSON.stringify(tool.parameters).length
  assert.ok(schema <= 4400, `schema 合计 ${schema} 超过 16 个工具的预算上限 4400（15 工具基线 3724）`)
  for (const [name, keys] of [['remote_exec', ['service', 'purpose', 'timeout_ms', 'background']], ['remote_exec_many', ['commands', 'serviceIds', 'folders']], ['remote_terminal', ['action', 'service', 'text', 'cursor', 'wait_ms']]]) {
    for (const key of keys) {
      const text = registered[name].parameters.properties[key].description ?? ''
      assert.ok(text.length > 0 && text.length <= 40, `${name}.${key} 描述缺失或超过 40 字`)
    }
  }
})
