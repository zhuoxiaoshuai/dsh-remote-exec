import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  REMOTE_EXEC_HELP_TOPICS,
  REMOTE_EXEC_HELP_TOPIC_IDS,
  REMOTE_EXEC_TOOL_SUMMARIES,
  buildRemoteExecHelpReceipt,
  buildRemoteExecHelpToolCatalog,
  findRemoteExecHelpTopic,
  searchRemoteExecHelp,
} from '../src/ai-help.ts'
import { REMOTE_EXEC_AI_TOOL_NAMES, REMOTE_EXEC_HELP_TOOL_NAMES, REMOTE_EXEC_MEMORY_TOOL_NAME, createToolHandlers, registerTools } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

const TOOLS = REMOTE_EXEC_HELP_TOOL_NAMES

test('help topics have unique stable ids and non-empty content', () => {
  const ids = REMOTE_EXEC_HELP_TOPICS.map(topic => topic.id)

  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(REMOTE_EXEC_HELP_TOPIC_IDS, ids)
  for (const id of ids) assert.match(id, /^[a-z][a-z-]*$/)
  for (const topic of REMOTE_EXEC_HELP_TOPICS) {
    assert.ok(topic.title.length > 0, topic.id)
    assert.ok(topic.summary.length > 0, topic.id)
    assert.ok(topic.details.length > 0, topic.id)
    assert.ok(topic.keywords.length > 0, topic.id)
  }
})

test('help covers every user-facing feature area documented in the operations manual', () => {
  assert.deepEqual(REMOTE_EXEC_HELP_TOPIC_IDS, [
    'capabilities',
    'getting-started',
    'panel',
    'ssh',
    'host-key',
    'docker',
    'connection-tree',
    'terminal',
    'files',
    'batch',
    'records',
    'host-overview',
    'ai-chat',
    'ai-tools',
    'security',
    'workset',
    'limits',
    'faq',
  ])
  for (const topic of REMOTE_EXEC_HELP_TOPICS) {
    assert.ok(topic.details.length >= 3, `${topic.id} 至少要有 3 条可照做的说明`)
    for (const detail of topic.details) assert.ok(detail.trim().length > 0, topic.id)
  }
})

test('operations manual stays in sync with help topics and names the tool', () => {
  const manual = readFileSync(fileURLToPath(new URL('../docs/操作手册.md', import.meta.url)), 'utf8')
  for (const topic of REMOTE_EXEC_HELP_TOPICS) assert.ok(manual.includes(topic.title), `操作手册缺少主题「${topic.title}」`)
  assert.ok(manual.includes('remote_exec_help'))
  assert.ok(manual.includes('docs/操作手册.md'))
})

test('common customer questions hit the expected help topics by keyword', () => {
  const cases = [
    ['插件是什么', 'capabilities'],
    ['怎么新建 SSH 终端', 'ssh'],
    ['服务器指纹变化', 'host-key'],
    ['docker 获取容器', 'docker'],
    ['上传文件', 'files'],
    ['批量 命令片段', 'batch'],
    ['执行记录', 'records'],
    ['主机 执行健康', 'host-overview'],
    ['助手 记忆', 'ai-chat'],
    ['remote_exec 用法', 'ai-tools'],
    ['哪些命令会被拒绝', 'security'],
    ['工作集 默认参数', 'workset'],
    ['上限 多少', 'limits'],
    ['ssh 连不上', 'faq'],
    ['在浏览器打开', 'panel'],
    ['批量执行', 'batch'],
    ['新建连接 入口', 'getting-started'],
    ['连接树 分组', 'connection-tree'],
    ['接管终端', 'terminal'],
  ]
  for (const [query, expected] of cases) {
    assert.ok(searchRemoteExecHelp(query).some(topic => topic.id === expected), `query「${query}」应命中 ${expected}`)
  }
})

test('topic lookup accepts id or Chinese title and ignores case and padding', () => {
  assert.equal(findRemoteExecHelpTopic('FILES')?.id, 'files')
  assert.equal(findRemoteExecHelpTopic('  host-key  ')?.id, 'host-key')
  assert.equal(findRemoteExecHelpTopic('主机资产与健康总览')?.id, 'host-overview')
  assert.equal(findRemoteExecHelpTopic(''), undefined)
  assert.equal(findRemoteExecHelpTopic('no-such-topic'), undefined)
})

test('query search requires every token, tolerates question wording and returns empty for blank input', () => {
  const files = searchRemoteExecHelp('上传 审批')
  assert.ok(files.some(topic => topic.id === 'files'))
  assert.ok(searchRemoteExecHelp('怎么上传文件').some(topic => topic.id === 'files'))
  assert.equal(searchRemoteExecHelp('新建ssh终端').some(topic => topic.id === 'ssh'), true)
  assert.equal(searchRemoteExecHelp('上限是多少').some(topic => topic.id === 'limits'), true)
  assert.equal(searchRemoteExecHelp('怎么连接服务器').some(topic => topic.id === 'ssh'), true)
  assert.equal(searchRemoteExecHelp('docker 容器进不去').some(topic => topic.id === 'docker'), true)
  assert.equal(searchRemoteExecHelp('助手记不住').some(topic => topic.id === 'ai-chat'), true)
  assert.equal(searchRemoteExecHelp('文件传不上去').some(topic => topic.id === 'files'), true)

  assert.deepEqual(searchRemoteExecHelp('   '), [])
  assert.deepEqual(searchRemoteExecHelp('？'), [])
  assert.deepEqual(searchRemoteExecHelp('不可能命中的关键词zzz'), [])
})

test('tool catalog lists only existing tools and keeps their summaries', () => {
  const catalog = buildRemoteExecHelpToolCatalog(['remote_exec_help', 'remote_exec', 'remote_exec_help', 'unknown_tool'])

  assert.deepEqual(catalog.map(item => item.name), ['remote_exec_help', 'remote_exec', 'unknown_tool'])
  assert.equal(catalog[0].summary, REMOTE_EXEC_TOOL_SUMMARIES.remote_exec_help)
  assert.equal(catalog[2].summary.includes('unknown_tool'), false, '未知工具不编造说明')
  assert.ok(catalog.every(item => item.summary.length > 0))
})

test('empty help input returns an overview with tool catalog and topic list', () => {
  const receipt = buildRemoteExecHelpReceipt({ toolNames: TOOLS })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.topic, 'capabilities')
  assert.equal(receipt.title, '能力概览')
  assert.deepEqual(receipt.tools.map(item => item.name), [...TOOLS])
  assert.deepEqual(receipt.topics.map(item => item.id), [...REMOTE_EXEC_HELP_TOPIC_IDS])
  assert.equal(typeof receipt.help, 'string')
})

test('topic help returns that topic and includes the tool catalog only for capabilities', () => {
  const ssh = buildRemoteExecHelpReceipt({ topic: 'ssh', toolNames: TOOLS })
  assert.equal(ssh.ok, true)
  assert.equal(ssh.topic, 'ssh')
  assert.equal(ssh.title, 'SSH 连接与认证')
  assert.equal('tools' in ssh, false)
  assert.ok(Array.isArray(ssh.details) && ssh.details.length > 0)

  const overview = buildRemoteExecHelpReceipt({ topic: 'capabilities', toolNames: TOOLS })
  assert.equal(overview.ok, true)
  assert.ok(Array.isArray(overview.tools))
})

test('unknown topic returns a retryable validation receipt with the topic list', () => {
  const receipt = buildRemoteExecHelpReceipt({ topic: 'nope', toolNames: TOOLS })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'validation')
  assert.equal(receipt.code, 'UNKNOWN_TOPIC')
  assert.equal(receipt.retryable, true)
  assert.match(receipt.error, /nope/)
  assert.deepEqual(receipt.topics, [...REMOTE_EXEC_HELP_TOPIC_IDS])
})

test('query help returns matches, and a miss falls back to tools and topics', () => {
  const hit = buildRemoteExecHelpReceipt({ query: '指纹变化', toolNames: TOOLS })
  assert.equal(hit.ok, true)
  assert.equal(hit.matched, true)
  assert.ok(hit.matches.some(topic => topic.topic === 'host-key'))
  assert.equal('tools' in hit, false)

  const miss = buildRemoteExecHelpReceipt({ query: 'zzz-no-such-thing', toolNames: TOOLS })
  assert.equal(miss.ok, true)
  assert.equal(miss.matched, false)
  assert.deepEqual(miss.matches, [])
  assert.deepEqual(miss.tools.map(item => item.name), [...TOOLS])
  assert.match(miss.help, /没有命中/)
})

test('remote_exec_help is registered on the assistant allowlist and works without a service', async () => {
  assert.ok(REMOTE_EXEC_AI_TOOL_NAMES.includes('remote_exec_help'))
  assert.ok(REMOTE_EXEC_HELP_TOOL_NAMES.includes(REMOTE_EXEC_MEMORY_TOOL_NAME))

  const registered = {}
  registerTools({ tools: { register(tool) { registered[tool.name] = tool } } }, () => { throw new Error('should not open a service') }, compileCommandPolicy({ policy: 'auto' }))
  assert.ok(registered.remote_exec_help)
  const receipt = JSON.parse(await registered.remote_exec_help.execute({}, {}))
  assert.equal(receipt.ok, true)
  assert.equal(receipt.topic, 'capabilities')
  assert.ok(receipt.tools.some(item => item.name === 'remote_exec_help'))
  assert.ok(receipt.tools.some(item => item.name === REMOTE_EXEC_MEMORY_TOOL_NAME))

  const topics = Object.keys(registered.remote_exec_help.parameters.properties)
  assert.deepEqual(topics, ['topic', 'query'])
})

test('tool handler validates argument types and treats blank strings as omitted', async () => {
  const tools = createToolHandlers({}, {}, compileCommandPolicy({ policy: 'auto' }))

  const overview = await tools.remote_exec_help({})
  assert.equal(overview.ok, true)
  assert.equal(overview.topic, 'capabilities')

  const blank = await tools.remote_exec_help({ topic: '  ', query: '' })
  assert.equal(blank.topic, 'capabilities')

  const topic = await tools.remote_exec_help({ topic: ' files ' })
  assert.equal(topic.topic, 'files')

  const byQuery = await tools.remote_exec_help({ query: '上传 审批' })
  assert.equal(byQuery.matched, true)

  const invalid = await tools.remote_exec_help({ topic: 123 })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'INVALID_ARGUMENTS')
  assert.equal(invalid.retryable, true)
})