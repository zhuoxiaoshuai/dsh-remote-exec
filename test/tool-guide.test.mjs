import assert from 'node:assert/strict'
import test from 'node:test'
import { readToolGuide, TOOL_GUIDE_TOPICS, toolGuideIndex } from '../src/tool-guide.ts'
import { createToolHandlers, registerTools } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

test('omitted or unknown topic returns the catalog instead of a full dump', () => {
  const index = toolGuideIndex()
  assert.match(index, /remote_help\(\{topic\}\)/)
  assert.match(index, /插件版本 /)
  assert.ok(index.length <= 400, index.length)
  assert.equal(readToolGuide(), index)
  assert.equal(readToolGuide('  '), index)
  assert.equal(readToolGuide('version'), 'dev')
  assert.match(readToolGuide('nope'), /未知 topic/)
  for (const topic of TOOL_GUIDE_TOPICS) assert.match(index, new RegExp(`^${topic} — `, 'm'))
})

test('tool names alias to the matching how-to', () => {
  const exec = readToolGuide('remote_exec')
  assert.equal(exec, readToolGuide('exec'))
  assert.match(exec, /不要新建/)
  assert.match(exec, /purpose 必填/)
  assert.match(exec, /灾难命令/)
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
  assert.match(readToolGuide('many'), /serviceIds/)
  assert.match(readToolGuide('many'), /跨终端批量/)
  for (const topic of TOOL_GUIDE_TOPICS) assert.ok(readToolGuide(topic).length <= 700, topic)
})

test('guides state result semantics, target aliases and policy rules consistently', () => {
  const history = readToolGuide('history')
  assert.match(history, /completed/)
  assert.match(history, /exitCode/)
  // 两个游标必须分开回传，指南里要写清。
  assert.match(history, /cursor/)
  assert.match(history, /revision/)
  const terminal = readToolGuide('terminal')
  // input 不再走人工审批，只保留灾难性命令的硬拒绝。
  assert.match(terminal, /灾难性命令会被硬性拒绝/)
  assert.doesNotMatch(terminal, /人工审批/)
  // release 在同 owner 交互任务运行中只减计数，真正归还靠 UI handBack。
  assert.match(terminal, /handBack/)
  assert.doesNotMatch(terminal, /只有批量或递归删除才审批/)
  const index = readToolGuide()
  assert.doesNotMatch(index, /serviceId 时优先/)
  assert.match(index, /serviceId 仅为兼容别名/)
  assert.match(readToolGuide('exec'), /ok=false/)
})

test('workset records only successfully registered tools that accept a service', () => {
  const registered = new Map()
  const workset = registerTools(
    { tools: { register(tool) { registered.set(tool.name, tool) } } },
    () => { throw new Error('should not open a service') },
    compileCommandPolicy({ policy: 'auto' }),
  )
  assert.ok(workset.includes('remote_exec'))
  assert.ok(!workset.includes('remote_services'))
  assert.deepEqual(workset, [...registered.values()]
    .filter(tool => Object.hasOwn(tool.parameters.properties ?? {}, 'service'))
    .map(tool => tool.name))
})
