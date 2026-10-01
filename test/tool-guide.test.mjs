import assert from 'node:assert/strict'
import test from 'node:test'
import { readToolGuide, TOOL_GUIDE_TOPICS, toolGuideIndex } from '../src/tool-guide.ts'
import { createToolHandlers, registerTools } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

test('omitted or unknown topic returns the catalog instead of a full dump', () => {
  const index = toolGuideIndex()
  assert.match(index, /remote_help\(\{topic\}\)/)
  assert.ok(index.length <= 400, index.length)
  assert.equal(readToolGuide(), index)
  assert.equal(readToolGuide('  '), index)
  assert.match(readToolGuide('nope'), /未知 topic/)
  for (const topic of TOOL_GUIDE_TOPICS) assert.match(index, new RegExp(`^${topic} — `, 'm'))
})

test('tool names alias to the matching how-to', () => {
  const exec = readToolGuide('remote_exec')
  assert.equal(exec, readToolGuide('exec'))
  assert.match(exec, /不要新建/)
  assert.match(exec, /purpose 必填/)
  assert.match(exec, /blacklist/)
  assert.doesNotMatch(exec, /human_control/)
  assert.doesNotMatch(exec, /risk=read-only/)
  assert.ok(exec.length <= 700, exec.length)
  assert.ok(exec.length > readToolGuide().length)

  const sshGuide = readToolGuide('ssh')
  assert.match(sshGuide, /插件会重连/)
  assert.match(readToolGuide('terminal'), /不要新建/)
})

test('remote_help is registered and does not need a live conversation', async () => {
  const registered = {}
  registerTools({ tools: { register(tool) { registered[tool.name] = tool } } }, () => { throw new Error('should not open a service') }, compileCommandPolicy({ policy: 'auto' }))
  assert.equal(await registered.remote_help.execute({}, {}), readToolGuide())
  assert.equal(await registered.remote_help.execute({ topic: 'ssh' }, {}), readToolGuide('ssh'))
  const tools = createToolHandlers({}, {}, compileCommandPolicy({ policy: 'auto' }))
  assert.match(await tools.remote_help({ topic: 'control' }), /先 remote_history/)
  assert.match(readToolGuide('control'), /remote_terminal read/)
  assert.doesNotMatch(readToolGuide('control'), /不要另开终端绕过/)
  const summary = readToolGuide('remote_trace_summary')
  assert.equal(summary, readToolGuide('summary'))
  assert.match(summary, /可选/)
  assert.doesNotMatch(readToolGuide('many'), /serviceIds/)
  assert.doesNotMatch(readToolGuide('many'), /不要混用/)
  for (const topic of TOOL_GUIDE_TOPICS) assert.ok(readToolGuide(topic).length <= 700, topic)
})
