import assert from 'node:assert/strict'
import test from 'node:test'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'
import { RemoteExecService } from '../src/service.ts'

function streamAdapter(onExec) {
  let created
  return {
    created: () => created,
    kind: 'stream',
    async connect() { created = fakeSession(onExec); return created },
  }
}

test('idle PTY output lands in the transcript before any exec', async () => {
  const ctx = createContext()
  const adapter = streamAdapter()
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'term', endpoint: 'ws://x', adapter: 'stream' })
  await service.connect('term')

  adapter.created().push('/app # ')

  const events = ctx.events.filter(event => event.name === 'remote-exec/terminal')
  assert.equal(events.length, 1)
  assert.equal(events[0].payload.serviceId, 'term')
  assert.equal(events[0].payload.text, '/app # ')
  assert.equal(service.terminalTailOf('term'), '/app # ')
})

test('buffered startup output is replayed synchronously when the handler is registered', async t => {
  const ctx = createContext()
  const adapter = streamAdapter()
  const connect = adapter.connect
  adapter.connect = async () => {
    const created = await connect()
    const register = created.setOutputHandler
    created.setOutputHandler = handler => {
      register(handler)
      created.push('Welcome\r\n')
      created.push('/app # ')
    }
    return created
  }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  t.after(() => service.dispose())
  service.ensureState({ id: 'term', endpoint: 'ws://x', adapter: 'stream' })
  await service.connect('term')
  assert.equal(service.terminalTailOf('term'), 'Welcome\r\n/app # ')
  assert.deepEqual(ctx.events.filter(e => e.name === 'remote-exec/terminal').map(e => e.payload.text), ['Welcome\r\n', '/app # '])
})

test('exec output feeds both the execution result and the terminal transcript', async () => {
  const ctx = createContext()
  const adapter = streamAdapter(async () => {
    adapter.created().push('bin   etc   app\n')
    return { output: 'bin   etc   app', exitCode: 0 }
  })
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'term', endpoint: 'ws://x', adapter: 'stream' })
  const outcome = await service.exec('term', 'ls', { source: 'agent' })

  assert.match(outcome.output, /bin\s+etc\s+app/)
  assert.match(service.terminalTailOf('term'), /bin\s+etc\s+app/)
})

test('output arriving after an exec keeps flowing to the transcript', async () => {
  const ctx = createContext()
  const adapter = streamAdapter()
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'term', endpoint: 'ws://x', adapter: 'stream' })
  await service.exec('term', 'pwd', { source: 'agent' })

  adapter.created().push('/app # ')

  assert.equal(service.terminalTailOf('term'), '/app # ')
})

test('a dead session stops contributing to the transcript', async () => {
  const ctx = createContext()
  const adapter = streamAdapter()
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'term', endpoint: 'ws://x', adapter: 'stream' })
  await service.connect('term')
  const dead = adapter.created()
  dead.push('before\n')
  dead.emitLifecycle({ type: 'closed', error: new Error('lost') })
  dead.push('after\n')

  const texts = ctx.events.filter(e => e.name === 'remote-exec/terminal').map(e => e.payload.text)
  assert.deepEqual(texts, ['before\n'])
})

test('terminalTailOf returns the tail when the transcript exceeds the budget', async () => {
  const ctx = createContext()
  const adapter = streamAdapter()
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'term', endpoint: 'ws://x', adapter: 'stream' })
  await service.connect('term')
  adapter.created().push('0123456789')
  assert.equal(service.terminalTailOf('term', 4), '6789')
})

