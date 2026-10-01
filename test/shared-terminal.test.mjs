import assert from 'node:assert/strict'
import test from 'node:test'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers, registerTools } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'

function fixture(t, policy = 'allow-all', approval = { async request() { return 'allowed-once' } }) {
  const events = [], sessions = new Map()
  const ctx = { emit(name, payload) { events.push({ name, payload }) }, get() { return approval }, tools: { register() {} } }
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
  assert.deepEqual(names, ['remote_help', 'remote_services', 'remote_connect', 'docker_list_containers', 'docker_create_terminal', 'remote_remember_password', 'remote_history', 'remote_trace_summary', 'remote_exec', 'remote_exec_many', 'remote_terminal'])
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
  const first = f.service.exec('a', 'read x', { source: 'agent', lease })
  const second = f.service.exec('a', 'id', { source: 'agent', lease })
  const failures = Promise.all([assert.rejects(first, /taken over/), assert.rejects(second, /taken over/)])
  await new Promise(r => setImmediate(r))
  f.service.takeover('a')
  await failures
  const s = f.sessions.get('a')
  assert.equal(s.closed, false); assert.deepEqual(s.calls, ['read x']); assert.deepEqual(s.inputs, [])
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

test('takeover invalidates approval even if approval resolves allowed afterward', async t => {
  let approve, requested
  const asked = new Promise(r => { requested = r })
  const f = fixture(t, 'approve-all', { request() { requested(); return new Promise(r => { approve = r }) } })
  const operation = f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test' }, { agent })
  const rejected = assert.rejects(operation, /taken over/)
  await asked
  f.service.takeover('a'); approve('allowed-once')
  await rejected
  assert.equal(f.sessions.size, 0)
})

test('raw interactive input cannot bypass approval and another agent cannot write', async t => {
  const f = fixture(t, 'auto', { async request() { return 'rejected' } })
  await f.service.connect('a'); f.service.acquire('a', agent)
  await assert.rejects(f.tools.remote_terminal({ action: 'input', service: 'a', text: 'pwd', enter: true }, { agent }), /not approved/)
  await assert.rejects(f.tools.remote_terminal({ action: 'input', service: 'a', text: 'x' }, { agent: {} }), /another agent/)
  assert.deepEqual(f.sessions.get('a').inputs, [])
})

test('takeover immediately ends a pending approval even when the provider ignores cancellation', async t => {
  let asked
  const requested = new Promise(resolve => { asked = resolve })
  const f = fixture(t, 'approve-all', { request() { asked(); return new Promise(() => {}) } })
  const operation = f.tools.remote_exec({ service: 'a', command: 'pwd', purpose: 'test' }, { agent })
  await requested
  f.service.takeover('a')
  await assert.rejects(operation, /taken over/)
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

test('closing a terminal cancels pending approval and output waits', async t => {
  let asked
  const requested = new Promise(resolve => { asked = resolve })
  const f = fixture(t, 'approve-all', { request() { asked(); return new Promise(() => {}) } })
  f.service.ensureState({ id: 'term', endpoint: 'mock://term', adapter: 'test' })
  const operation = f.tools.remote_exec({ service: 'term', command: 'pwd', purpose: 'test' }, { agent })
  const read = f.service.readTerminal('term', agent, 0, 10000)
  const failures = Promise.all([assert.rejects(operation, /closed/), assert.rejects(read, /aborted/i)])
  await requested
  await f.service.closeService('term')
  await failures
  assert.equal(f.service.list().some(row => row.id === 'term'), false)
})

test('incremental read reports overflow and does not consume shared transcript', async t => {
  const f = fixture(t)
  await f.service.connect('a'); const s = f.sessions.get('a')
  s.push('x'.repeat(210000))
  const result = await f.service.readTerminal('a', agent, 0)
  assert.equal(result.gap, true); assert.equal(result.output.length, 40000)
  assert.equal(result.cursor, 50000)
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
  assert.equal((await f.tools.remote_terminal({ action: 'open' }, { agent })).serviceId, 'b')
  assert.equal((await f.tools.remote_terminal({ action: 'open', service: 'a' }, { agent })).serviceId, 'a')
  assert.equal(f.service.list().length, 2)
  f.service.takeover('b')
  await assert.rejects(f.tools.remote_exec({ command: 'df -h', purpose: 'test' }, { agent }), /taken over/)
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
  const first = registered.remote_exec.execute({ service: 'a', command: 'read x', purpose: 'test' }, { agent })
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
  assert.deepEqual(f.sessions.get('a').calls, ['read x'])
  const history = JSON.parse(await registered.remote_history.execute({ serviceId: 'a' }, { agent }))
  assert.equal(history.entries[0].text, 'read x')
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


test('AI batch approves frozen targets once and validates shorthand', async t => {
  let approvals=0, approvedReason=''
  const f=fixture(t,'auto',{async request(request){approvals++;approvedReason=request.reason;return 'allowed-once'}})
  await Promise.all(['a','b'].map(id=>f.service.connect(id)))
  for(const session of f.sessions.values()) session.exec=async command=>({output:command,exitCode:0})
  const result=await f.tools.remote_exec_many({serviceIds:['a','b'],command:'touch marker',risk:'high',purpose:'test'},{agent})
  assert.equal(approvals,1);assert.match(approvedReason,/touch marker/);assert.match(approvedReason,/"a"/);assert.match(approvedReason,/"b"/)
  assert.deepEqual(result.map(row=>row.exitCode),[0,0])
  await assert.rejects(f.tools.remote_exec_many({serviceIds:'a',command:'pwd'},{agent}),/terminal IDs/)
  await assert.rejects(f.tools.remote_exec_many({serviceIds:['a'],commands:[],command:'pwd'},{agent}),/不能混用/)
})

test('terminal actions resolve serviceId and current through the same target rules', async t => {
  const f = fixture(t)
  f.service.setActiveViewer({}, 'b')
  const started = await f.tools.remote_terminal({ action: 'start', serviceId: 'a', command: 'read x', purpose: 'test' }, { agent })
  assert.equal(started.serviceId, 'a')
  const visible = await f.tools.remote_terminal({ action: 'read', service: 'current' }, { agent })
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
  assert.deepEqual(keys(registered.remote_exec), ['command', 'purpose', 'risk', 'service', 'timeout_ms'])
  assert.deepEqual(keys(registered.remote_exec_many), ['commands'])
  assert.equal(registered.remote_history.parameters.properties.serviceId, undefined)
  assert.equal(registered.remote_terminal.parameters.properties.serviceId, undefined)
  assert.ok(registered.remote_terminal.parameters.properties.service)
})
