import assert from 'node:assert/strict'
import test from 'node:test'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers, registerTools, REMOTE_EXEC_AI_TOOL_NAMES } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { TERMINAL_READ_CHARS } from '../src/exec-engine.ts'

function fixture(t, policy = 'allow-all', approval = { async request() { return 'allowed-once' } }) {
  const events = [], sessions = new Map()
  const ctx = { emit(name, payload) { events.push({ name, payload }) }, approval, get(name) { return name === 'approval' ? approval : undefined }, tools: { register() {} } }
  const service = new RemoteExecService(ctx, { adapters: [{ kind: 'test', async connect(id) {
    let output, reject, resolve
    const session = {
      calls: [], inputs: [], closed: false,
      setOutputHandler(fn) { output = fn },
      push(text) { output?.({ stream: 'stdout', text }) },
      exec(command) { this.calls.push(command); this.push('prompt\n'); return new Promise((yes, no) => { resolve = yes; reject = no }) },
      finish(output = 'ok', exitCode = 0) { resolve?.({ output, exitCode }) },
      detachExec(error) { reject?.(error ?? new Error('detached')) },
      input(data) { this.inputs.push(data); this.push(data) }, resize() {},
      async close() { this.closed = true; reject?.(new Error('closed')) },
    }
    sessions.set(id, session); return session
  } }] })
  for (const id of ['a', 'b']) service.ensureState({ id, endpoint: id, adapter: 'test' })
  t.after(() => service.dispose())
  return { service, sessions, events, ctx, tools: createToolHandlers(ctx, service, compileCommandPolicy({ policy })) }
}
const agent = { id: 'host-agent' }

test('registered tools include array schema and interactive actions', t => {
  const f = fixture(t)
  const names = []
  f.ctx.tools.register = tool => names.push(tool.name)
  registerTools(f.ctx, f.service, compileCommandPolicy({ policy: 'auto' }))
  assert.deepEqual([...REMOTE_EXEC_AI_TOOL_NAMES], ['remote_help', 'remote_exec_help', 'remote_services', 'remote_connect', 'docker_list_containers', 'docker_create_terminal', 'remote_remember_password', 'remote_history', 'remote_trace_summary', 'remote_exec', 'remote_log', 'remote_exec_many', 'remote_terminal', 'remote_file_upload', 'remote_file_download', 'remote_file_transfer_status'])
  assert.deepEqual(names, [...REMOTE_EXEC_AI_TOOL_NAMES], 'assistant allowlist must match the tools actually registered')
})

test('interactive run yields, accepts input, preserves result and incremental cursors', async t => {
  const f = fixture(t)
  const started = await f.tools.remote_terminal({ action: 'start', service: 'a', command: 'read x', purpose: 'test' }, { agent })
  assert.equal(started.status, 'running')
  assert.ok(started.runId)
  const s = f.sessions.get('a')
  const input = await f.tools.remote_terminal({ action: 'input', service: 'a', text: 'hello', enter: true, cursor: started.cursor }, { agent })
  assert.deepEqual(s.inputs, ['hello\r'])
  assert.equal(input.output, 'hello\r')
  s.finish('hello', 7)
  await new Promise(r => setImmediate(r))
  const done = await f.tools.remote_terminal({ action: 'read', service: 'a', cursor: input.cursor }, { agent })
  assert.equal(done.status, 'completed'); assert.equal(done.exitCode, 7); assert.equal(done.output, '')
})

test('takeover revokes queued and active AI writes without closing or interrupting shell', async t => {
  const f = fixture(t)
  await f.service.connect('a')
  const lease = f.service.acquire('a', agent)
  const first = f.service.exec('a', 'sleep 60', { source: 'agent', lease })
  const second = f.service.exec('a', 'id', { source: 'agent', lease })
  const failures = Promise.all([assert.rejects(first, /taken over/), assert.rejects(second, /taken over/)])
  await new Promise(r => setImmediate(r))
  f.service.takeover('a')
  await failures
  const s = f.sessions.get('a')
  assert.equal(s.closed, false); assert.deepEqual(s.calls, ['sleep 60']); assert.deepEqual(s.inputs, [])
  f.service.input('a', 'human\r')
  assert.deepEqual(s.inputs, ['human\r'])
  f.service.handBack('a')
  const newLease = f.service.acquire('a', agent)
  await assert.rejects(f.service.agentInput('a', newLease, 'unsafe'), /Read terminal/)
  await f.service.readTerminal('a', agent)
  f.service.historyOf('a', agent)
  await f.service.agentInput('a', newLease, 'continue')
  assert.equal(s.inputs.at(-1), 'continue')
  await assert.rejects(f.service.agentInput('a', lease, 'late'), /taken over/)
})

test('a taken-over terminal rejects raw input instead of writing to the shell', { timeout: 5000 }, async t => {
  const f = fixture(t)
  await f.service.connect('a')
  f.service.takeover('a')
  await assert.rejects(f.tools.remote_terminal({ action: 'input', service: 'a', text: 'pwd', enter: true }, { agent }), /taken over/)
  assert.deepEqual(f.sessions.get('a').inputs, [])
})

test('raw interactive input still obeys the command policy and another agent cannot write', { timeout: 5000 }, async t => {
  const f = fixture(t)
  await f.service.connect('a'); f.service.acquire('a', agent)
  await assert.rejects(f.tools.remote_terminal({ action: 'input', service: 'a', text: 'rm -rf /', enter: true }, { agent }), /硬性拒绝/)
  await assert.rejects(f.tools.remote_terminal({ action: 'input', service: 'a', text: 'x' }, { agent: {} }), /another agent/)
  assert.deepEqual(f.sessions.get('a').inputs, [])
})

test('split interactive input is judged as one pending line before enter is sent', { timeout: 5000 }, async t => {
  const f = fixture(t)
  await f.service.connect('a'); f.service.acquire('a', agent)
  // 普通未提交行跨两次输入拼完仍放行
  await f.tools.remote_terminal({ action: 'input', service: 'a', text: 'echo ', enter: false }, { agent })
  await f.tools.remote_terminal({ action: 'input', service: 'a', text: 'ok', enter: true }, { agent })
  assert.equal(f.sessions.get('a').inputs.at(-1), 'ok\r')
  // 拆开的危险命令：回车时整行复判并拒绝，后半段不写入
  await f.tools.remote_terminal({ action: 'input', service: 'a', text: 'rm -rf ', enter: false }, { agent })
  const before = f.sessions.get('a').inputs.length
  await assert.rejects(f.tools.remote_terminal({ action: 'input', service: 'a', text: '/', enter: true }, { agent }), /硬性拒绝/)
  assert.equal(f.sessions.get('a').inputs.length, before)
  // 文本里的换行也拆成完整行逐行判定
  await assert.rejects(f.tools.remote_terminal({ action: 'input', service: 'a', text: 'echo hi\nrm -rf /', enter: true }, { agent }), /硬性拒绝/)
  assert.equal(f.sessions.get('a').inputs.length, before)
})

test('human input clears the pending agent line so later input starts fresh', { timeout: 5000 }, async t => {
  const f = fixture(t)
  await f.service.connect('a'); f.service.acquire('a', agent)
  await f.tools.remote_terminal({ action: 'input', service: 'a', text: 'rm -rf ', enter: false }, { agent })
  f.service.takeover('a')
  f.service.input('a', 'human\r')
  f.service.handBack('a')
  await f.service.readTerminal('a', agent)
  f.service.historyOf('a', agent)
  // 缓冲已清零：`/tmp/x` 是新行，而不是 `rm -rf ` + `/tmp/x`
  await f.tools.remote_terminal({ action: 'input', service: 'a', text: '/tmp/x', enter: true }, { agent })
  assert.equal(f.sessions.get('a').inputs.at(-1), '/tmp/x\r')
})

test('takeover ends a pending output wait instead of waiting out the timeout', { timeout: 5000 }, async t => {
  const f = fixture(t)
  await f.service.connect('a')
  const started = Date.now()
  const read = f.service.readTerminal('a', agent, 0, 10000)
  f.service.takeover('a')
  const result = await read
  assert.ok(Date.now() - started < 2000, 'read must return as soon as control changes')
  assert.equal(result.control.mode, 'human')
})

test('takeover during connection rejects waiting and queued writes while preserving the eventual shell', async t => {
  let connected
  const calls = []
  const session = { exec(command) { calls.push(command) }, input(data) { calls.push(data) }, async close() {} }
  const service = new RemoteExecService({ emit() {} }, { adapters: [{ kind: 'test', connect() { return new Promise(resolve => { connected = () => resolve(session) }) } }] })
  t.after(() => service.dispose())
  service.ensureState({ id: 'a', endpoint: 'a', adapter: 'test' })
  const lease = service.acquire('a', agent)
  const first = service.exec('a', 'pwd', { source: 'agent', lease })
  const second = service.exec('a', 'id', { source: 'agent', lease })
  await new Promise(resolve => setImmediate(resolve))
  service.takeover('a')
  await Promise.all([assert.rejects(first, /taken over/), assert.rejects(second, /taken over/)])
  connected()
  await service.connect('a')
  service.input('a', 'human\r')
  assert.deepEqual(calls, ['human\r'])
  assert.equal(service.statusOf('a'), 'online')
})

test('closing a terminal cancels a pending output wait', { timeout: 5000 }, async t => {
  const f = fixture(t)
  f.service.ensureState({ id: 'term', endpoint: 'mock://term', adapter: 'test' })
  const read = f.service.readTerminal('term', agent, 0, 10000)
  const failures = assert.rejects(read, /aborted|closed/i)
  await new Promise(resolve => setImmediate(resolve))
  await f.service.closeService('term')
  await failures
  assert.equal(f.service.list().some(row => row.id === 'term'), false)
})

test('incremental read reports overflow and does not consume shared transcript', async t => {
  const f = fixture(t)
  await f.service.connect('a'); const s = f.sessions.get('a')
  s.push('x'.repeat(210000))
  const result = await f.service.readTerminal('a', agent, 0)
  assert.equal(result.gap, true); assert.equal(result.output.length, TERMINAL_READ_CHARS)
  // 缓冲区保留 200000 字符，210000 输入后起点为 10000；本次只推进实际返回的字节数。
  assert.equal(result.cursor, 26000)
  assert.equal((await f.service.readTerminal('a', agent, 0)).output, result.output)
  assert.equal(f.service.terminalTailOf('a', Infinity).length, 200000)
})

test('batch queries overlap across services, serialize each service and focus once', async t => {
  const f = fixture(t)
  await Promise.all(['a', 'b'].map(id => f.service.connect(id)))
  let active = 0, max = 0
  for (const s of f.sessions.values()) {
    let local = 0
    s.exec = async command => {
      assert.equal(local++, 0); max = Math.max(max, ++active)
      await new Promise(r => setTimeout(r, 20)); local--; active--
      if (command === 'uname') throw new Error('one service failed')
      return { output: command, exitCode: 0 }
    }
  }
  const result = await f.tools.remote_exec_many({ commands: [{ service: 'a', command: 'pwd', purpose: 'test' }, { service: 'b', command: 'uname', purpose: 'test' }, { service: 'a', command: 'id', purpose: 'test' }] }, { agent })
  assert.equal(max, 2); assert.equal(result[0].exitCode, 0); assert.match(result[1].error, /failed/); assert.equal(result[2].exitCode, 0)
  assert.equal(f.events.filter(e => e.name === 'remote-exec/run-started').length, 1)
})


test('automatic terminal selection prioritizes the displayed terminal and preserves human control', async t => {
  const f = fixture(t)
  const viewer = {}
  f.service.setActiveViewer(viewer, 'b')
  // 用户正看着 b：省略 service 就落到 b，不再要求显式指定。
  assert.equal((await f.tools.remote_terminal({ action: 'open' }, { agent })).serviceId, 'b')
  assert.equal((await f.tools.remote_terminal({ action: 'open', service: 'a' }, { agent })).serviceId, 'a')
  assert.equal(f.service.list().length, 2)
  f.service.takeover('b')
  await assert.rejects(f.tools.remote_exec({ serviceId: 'b', command: 'df -h', purpose: 'test' }, { agent }), /taken over/)
  assert.equal(f.service.list().length, 2)
  f.service.setActiveViewer(viewer)
  await assert.rejects(f.tools.remote_terminal({ action: 'open' }, { agent }), /unambiguous/)
})

test('latest visible viewer wins and disconnect restores previous viewer', t => {
  const f = fixture(t), first = {}, second = {}
  f.service.setActiveViewer(first, 'a')
  f.service.setActiveViewer(second, 'b')
  assert.equal(f.service.activeService(), 'b')
  f.service.setActiveViewer(second)
  assert.equal(f.service.activeService(), 'a')
})


test('registered tools return human_control during takeover and never retry or send queued commands', async t => {
  const f = fixture(t)
  const registered = {}
  f.ctx.tools.register = tool => { registered[tool.name] = tool }
  registerTools(f.ctx, f.service, compileCommandPolicy({ policy: 'allow-all' }))
  await f.service.connect('a')
  const first = registered.remote_exec.execute({ service: 'a', command: 'sleep 60', purpose: 'test' }, { agent })
  // Wait until the first command passes approval before asserting queue order.
  await new Promise(r => setImmediate(r))
  const queued = registered.remote_exec.execute({ service: 'a', command: 'pwd', purpose: 'test' }, { agent })
  await new Promise(r => setImmediate(r))
  f.service.takeover('a')
  for (const response of await Promise.all([first, queued, registered.remote_exec.execute({ service: 'a', command: 'id', purpose: 'test' }, { agent })])) {
    const result = JSON.parse(response)
    assert.equal(result.status, 'human_control')
    assert.equal(result.serviceId, 'a')
    assert.equal(result.retryAfter, 'human_release')
    assert.match(result.instruction, /不要自动重试/)
  }
  assert.deepEqual(f.sessions.get('a').calls, ['sleep 60'])
  const history = JSON.parse(await registered.remote_history.execute({ serviceId: 'a' }, { agent }))
  assert.equal(history.entries[0].text, 'sleep 60')
  assert.equal(f.sessions.get('a').closed, false)
})

test('human command history uses visible echo, not hidden input, and hand-back requires both reads', async t => {
  const f = fixture(t)
  await f.service.connect('a')
  const s = f.sessions.get('a')
  s.input = () => {}
  f.service.input('a', 'cd /tmx')
  s.push('cd /tmx')
  f.service.input('a', '\x7fp')
  s.push('\b \bp')
  f.service.input('a', '\r')
  const history = f.service.historyOf('a', agent)
  assert.equal(history.entries[0].text, 'cd /tmp')
  assert.equal(history.entries[0].status, 'unknown')
  f.service.input('a', 'hidden-password\r')
  assert.ok(!JSON.stringify(f.service.historyOf('a', agent)).includes('hidden-password'))
  f.service.handBack('a')
  const lease = f.service.acquire('a', agent)
  await assert.rejects(f.service.agentInput('a', lease, 'pwd'), /Read terminal/)
  await f.service.readTerminal('a', agent)
  f.service.historyOf('a', agent)
  await f.service.agentInput('a', lease, 'pwd')
})


test('AI batch runs frozen targets once and validates shorthand', async t => {
  let approvals=0
  const f=fixture(t,'auto',{async request(){approvals++;return 'allowed-once'}})
  await Promise.all(['a','b'].map(id=>f.service.connect(id)))
  for(const session of f.sessions.values()) session.exec=async command=>({output:command,exitCode:0})
  const result=await f.tools.remote_exec_many({serviceIds:['a','b'],command:'touch marker',purpose:'test'},{agent})
  assert.equal(approvals,0)
  assert.deepEqual(result.map(row=>row.exitCode),[0,0])
  await assert.rejects(f.tools.remote_exec_many({serviceIds:'a',command:'pwd'},{agent}),/serviceIds\/folders/)
  await assert.rejects(f.tools.remote_exec_many({serviceIds:['a'],commands:[],command:'pwd'},{agent}),/不能混用/)
})

test('terminal actions resolve serviceId and current through the same target rules', async t => {
  const f = fixture(t)
  f.service.setActiveViewer({}, 'b')
  const started = await f.tools.remote_terminal({ action: 'start', serviceId: 'a', command: 'read x', purpose: 'test' }, { agent })
  assert.equal(started.serviceId, 'a')
  const visible = await f.tools.remote_terminal({ action: 'read', serviceId: 'b' }, { agent })
  assert.equal(visible.serviceId, 'b')
  await assert.rejects(f.tools.remote_terminal({ action: 'read', serviceId: 'missing' }, { agent }), /Unknown service/)
})

test('interactive start aborts when the caller signal aborts', async t => {
  const f = fixture(t)
  const controller = new AbortController()
  const started = await f.tools.remote_terminal({ action: 'start', service: 'a', command: 'read x', purpose: 'test' }, { agent, signal: controller.signal })
  assert.equal(started.status, 'running')
  controller.abort(new Error('cancelled'))
  await new Promise(r => setImmediate(r))
  const done = await f.tools.remote_terminal({ action: 'read', service: 'a' }, { agent })
  assert.equal(done.status, 'failed')
  assert.match(done.error, /cancelled/)
})

test('model-facing schemas advertise service and commands, not the alias shapes', t => {
  const f = fixture(t)
  const registered = {}
  f.ctx.tools.register = tool => { registered[tool.name] = tool }
  registerTools(f.ctx, f.service, compileCommandPolicy({ policy: 'blacklist' }))
  const keys = tool => Object.keys(tool.parameters.properties).sort()
  assert.deepEqual(keys(registered.remote_exec), ['background', 'command', 'purpose', 'requestKey', 'service', 'taskId', 'timeout_ms'])
  assert.deepEqual(keys(registered.remote_exec_many), ['command', 'commands', 'folders', 'purpose', 'serviceIds', 'taskId'])
  assert.equal(registered.remote_history.parameters.properties.serviceId, undefined)
  assert.equal(registered.remote_terminal.parameters.properties.serviceId, undefined)
  assert.ok(registered.remote_terminal.parameters.properties.service)
})
