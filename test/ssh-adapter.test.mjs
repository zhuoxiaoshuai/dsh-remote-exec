import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash, generateKeyPairSync } from 'node:crypto'
import ssh2 from 'ssh2'
import { SshRemoteAdapter } from '../src/ssh-adapter.ts'
import { paintInjectedCommand } from '../src/terminal-display.ts'
import { captureSshCommand, openForwardChannel, resolveSshAgent } from '../src/ssh-transport.ts'

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
const fingerprint = 'SHA256:' + createHash('sha256').update(ssh2.utils.parseKey(key).getPublicSSH()).digest('base64').replace(/=+$/, '')

async function fixture(t, mode) {
  let peerClosed
  const closed = new Promise(resolve => { peerClosed = resolve })
  let channel
  let shellRequested
  const requested = new Promise(resolve => { shellRequested = resolve })
  const peers = new Set()
  const server = new ssh2.Server({ hostKeys: [key] }, peer => {
    peers.add(peer)
    peer.on('error', () => {})
    peer.on('close', () => { peers.delete(peer); peerClosed() })
    peer.on('authentication', ctx => ctx.accept())
    peer.on('ready', () => peer.on('session', (accept, reject) => {
      if (mode === 'reject-session') { reject(); return }
      const session = accept()
      session.on('pty', (accept, reject) => mode === 'reject-pty' ? reject() : accept())
      session.on('shell', accept => {
        shellRequested()
        if (mode === 'stall') return
        channel = accept()
      })
      if (mode === 'capture') session.on('exec', (accept, _reject, info) => {
        const stream = accept()
        if (info.command === 'large') {
          stream.write(Buffer.alloc(4 * 1024 * 1024 + 1, 97), () => stream.end())
        } else {
          stream.write('out')
          stream.stderr.write('err')
          stream.exit(7)
          stream.close()
        }
      })
    }))
  })
  t.after(async () => {
    for (const peer of peers) peer.end()
    await new Promise(resolve => server.close(resolve))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { endpoint: `ssh://127.0.0.1:${server.address().port}/root`, closed, requested, get channel() { return channel } }
}

async function within(promise, ms = 2000) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out waiting for SSH peer to close')), ms)
    })])
  } finally { clearTimeout(timer) }
}

for (const mode of ['reject-session', 'reject-pty']) {
  test(`SSH ${mode} closes the authenticated transport`, { timeout: 5000 }, async t => {
    const server = await fixture(t, mode)
    await assert.rejects(new SshRemoteAdapter().connect(server.endpoint, undefined, { password: 'test', verifyHostKey: () => true }))
    await within(server.closed)
  })
}

test('cancellation while waiting for a shell closes the transport', { timeout: 5000 }, async t => {
  const server = await fixture(t, 'stall')
  const controller = new AbortController()
  const connecting = new SshRemoteAdapter().connect(server.endpoint, controller.signal, { password: 'test', verifyHostKey: () => true })
  const rejected = assert.rejects(connecting, { name: 'AbortError' })
  await within(server.requested)
  controller.abort()
  await rejected
  await within(server.closed)
})

test('SSH verifier receives the standard SHA256 fingerprint and successful sessions still open', { timeout: 5000 }, async t => {
  const server = await fixture(t, 'success')
  let received
  const session = await new SshRemoteAdapter().connect(server.endpoint, undefined, {
    password: 'test', verifyHostKey: value => { received = value; return value === fingerprint },
  })
  assert.equal(received, fingerprint)
  await session.close()
  await within(server.closed)
})

test('an untrusted key rejects with the standard fingerprint and closes', { timeout: 5000 }, async t => {
  const server = await fixture(t, 'success')
  await assert.rejects(new SshRemoteAdapter().connect(server.endpoint, undefined, {
    password: 'test', verifyHostKey: () => false,
  }), { message: `HOST_KEY_UNTRUSTED: Target ${fingerprint}` })
  await within(server.closed)
})

test('remote shell exit closes the underlying SSH transport and reports lifecycle once', { timeout: 5000 }, async t => {
  const server = await fixture(t, 'success')
  const session = await new SshRemoteAdapter().connect(server.endpoint, undefined, { password: 'test', verifyHostKey: () => true })
  t.after(() => session.close())
  const events = []
  session.setLifecycleHandler(event => events.push(event))
  server.channel.exit(0)
  server.channel.end()
  server.channel.close()
  await within(server.closed)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'closed')
})

test('SSH streams split UTF-8 intact and hides wrapper markers while retaining command and output', { timeout: 5000 }, async t => {
  const server = await fixture(t, 'success')
  const session = await new SshRemoteAdapter().connect(server.endpoint, undefined, { password: 'test', verifyHostKey: () => true })
  t.after(() => session.close())
  let display = ''
  session.setOutputHandler(chunk => { display += chunk.text })
  server.channel.once('data', async data => {
    const wrapper = data.toString()
    const token = wrapper.match(/__\\n' ([a-z0-9]+);/)[1]
    const response = Buffer.from(wrapper.replace(/\r$/, '\r\n') + `__DSH_BEG_${token}__\r\n中文结果\r\n__DSH_END_${token}__0__\r\n`)
    for (const byte of response) server.channel.write(Buffer.from([byte]))
  })
  const result = await session.exec('printf example', { timeoutMs: 2000 })
  assert.equal(result.output, '中文结果')
  assert.equal(result.exitCode, 0)
  assert.equal(display, `${paintInjectedCommand('printf example')}\r\n中文结果\r\n`)
  assert.doesNotMatch(display, /__DSH_|�/)
})

test('a fingerprint persistence exception rejects normally and closes transport', { timeout: 5000 }, async t => {
  const server = await fixture(t, 'success')
  await assert.rejects(new SshRemoteAdapter().connect(server.endpoint, undefined, {
    password: 'test', verifyHostKey() { throw new Error('fixture write failure') },
  }), /HOST_KEY_STORE_FAILED/)
  await within(server.closed)
})

test('SSH agent resolution honors explicit options and SSH_AUTH_SOCK', t => {
  const previous = process.env.SSH_AUTH_SOCK
  t.after(() => { if (previous === undefined) delete process.env.SSH_AUTH_SOCK; else process.env.SSH_AUTH_SOCK = previous })
  process.env.SSH_AUTH_SOCK = '/tmp/agent.sock'
  process.env.DSH_TEST_AGENT = '/tmp/custom.sock'
  assert.equal(resolveSshAgent({}), '/tmp/agent.sock')
  assert.equal(resolveSshAgent({ identityAgent: '/tmp/explicit.sock' }), '/tmp/explicit.sock')
  assert.equal(resolveSshAgent({ identityAgent: 'SSH_AUTH_SOCK' }), '/tmp/agent.sock')
  assert.equal(resolveSshAgent({ identityAgent: '$DSH_TEST_AGENT' }), '/tmp/custom.sock')
})

test('forwardOut times out and closes a late channel', { timeout: 5000 }, async () => {
  let callback
  let closed = 0
  const client = { forwardOut(_host, _port, _destHost, _destPort, done) { callback = done } }
  const pending = openForwardChannel(client, 'target', 22, undefined, 10)
  await assert.rejects(pending, /CONNECTION_TIMEOUT/)
  callback(undefined, { close() { closed++ } })
  assert.equal(closed, 1)
})

test('SSH command capture enforces a real byte limit', { timeout: 8000 }, async t => {
  const server = await fixture(t, 'capture')
  await assert.rejects(async () => {
    const result = await captureSshCommand(server.endpoint, undefined, { password: 'test', verifyHostKey: () => true }, 'large')
    throw new Error(`capture returned ${result.stdout.length + result.stderr.length} bytes`)
  }, /COMMAND_OUTPUT_LIMIT/)
  await within(server.closed)
})

test('SSH command capture retains bounded stdout, stderr and exit status', { timeout: 5000 }, async t => {
  const server = await fixture(t, 'capture')
  assert.deepEqual(await captureSshCommand(server.endpoint, undefined, { password: 'test', verifyHostKey: () => true }, 'small'), { stdout: 'out', stderr: 'err', code: 7 })
})
