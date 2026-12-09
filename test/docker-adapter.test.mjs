import assert from 'node:assert/strict'
import test from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import ssh2 from 'ssh2'
import { EventEmitter } from 'node:events'
import { DockerAdapter, assertContainerId, confirmDockerExec, dockerExecCommand, parseDockerPs, resolveContainer } from '../src/docker-adapter.ts'

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
const containerId = 'a'.repeat(64)

async function fixture(t, mode) {
  const peers = new Set()
  const seen = []
  const server = new ssh2.Server({ hostKeys: [key] }, peer => {
    peers.add(peer)
    peer.on('error', () => {})
    peer.on('authentication', ctx => ctx.accept())
    peer.on('ready', () => peer.on('session', accept => {
      const session = accept()
      session.on('pty', acceptPty => acceptPty())
      session.on('exec', (acceptExec, _reject, info) => {
        seen.push(info.command)
        const stream = acceptExec()
        if (info.command.startsWith('docker ps')) {
          if (mode === 'unavailable') {
            stream.stderr.write('docker: not found\n')
            stream.exit(127)
            stream.close()
            return
          }
          stream.write(JSON.stringify({ ID: containerId, Names: '/redis,other', Image: 'redis:alpine', Status: 'Up 3 seconds' }) + '\n')
          stream.write('not-json-but-empty-skipped\n'.trim() ? '' : '')
          stream.exit(0)
          stream.close()
          return
        }
        if (mode === 'gone') {
          stream.stderr.write('Error response from daemon: No such container: ' + containerId + '\n')
          stream.exit(1)
          stream.close()
          return
        }
        stream.write('$\r\n')
      })
    }))
  })
  t.after(async () => {
    for (const peer of peers) peer.end()
    await new Promise(resolve => server.close(resolve))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    ssh: `ssh://127.0.0.1:${port}/root`,
    docker: `docker://127.0.0.1:${port}/root?container=${containerId}`,
    seen,
  }
}

const options = { password: 'test', verifyHostKey: () => true }

test('container commands accept only a hex id', () => {
  assert.equal(assertContainerId(containerId), containerId)
  assert.throws(() => dockerExecCommand('redis'), /CONTAINER_NOT_RUNNING/)
  assert.throws(() => dockerExecCommand('$(id)'), /CONTAINER_NOT_RUNNING/)
  assert.match(dockerExecCommand(containerId), new RegExp(`docker exec -i -t .* -- ${containerId} `))
  assert.equal(resolveContainer([{ id: containerId, name: 'redis', image: 'redis', status: 'Up' }], containerId.slice(0, 12)).id, containerId)
  assert.throws(() => resolveContainer([
    { id: 'ab' + 'c'.repeat(62), name: 'a', image: '', status: '' },
    { id: 'ab' + 'd'.repeat(62), name: 'b', image: '', status: '' },
  ], 'ab'), /CONTAINER_NOT_RUNNING/)
})

test('docker ps JSON lines become containers and reject garbage', () => {
  const rows = parseDockerPs(JSON.stringify({ ID: containerId, Names: '/app', Image: 'app:1', Status: 'Up' }) + '\n\n')
  assert.deepEqual(rows, [{ id: containerId, name: 'app', image: 'app:1', status: 'Up' }])
  assert.throws(() => parseDockerPs('permission denied'), /DOCKER_UNAVAILABLE/)
})

test('list and exec use the validated container id', { timeout: 8000 }, async t => {
  const server = await fixture(t, 'ok')
  const adapter = new DockerAdapter()
  const listed = await adapter.listContainers(server.ssh, undefined, options)
  assert.deepEqual(listed, [{ id: containerId, name: 'redis', image: 'redis:alpine', status: 'Up 3 seconds' }])
  const session = await adapter.connect(server.docker, undefined, options)
  assert.ok(server.seen.some(command => command.includes(`-- ${containerId} `)))
  assert.equal(server.seen.some(command => command.includes('redis')), false)
  await session.close()
})

test('a missing container fails before the shell is shared', { timeout: 8000 }, async t => {
  const server = await fixture(t, 'gone')
  await assert.rejects(new DockerAdapter().connect(server.docker, undefined, options), /CONTAINER_NOT_RUNNING/)
})

test('an illegal container id never opens SSH', async () => {
  await assert.rejects(new DockerAdapter().connect('docker://127.0.0.1:22/root?container=redis', undefined, options), /CONTAINER_NOT_RUNNING/)
})

test('docker ps failure is DOCKER_UNAVAILABLE', { timeout: 8000 }, async t => {
  const server = await fixture(t, 'unavailable')
  await assert.rejects(new DockerAdapter().listContainers(server.ssh, undefined, options), /DOCKER_UNAVAILABLE/)
})

/** 假 SSH 通道：只要 stdout/stderr 两个 EventEmitter。 */
function fakeChannel() {
  const channel = new EventEmitter()
  channel.stderr = new EventEmitter()
  return channel
}

test('a confirmed docker exec releases both output listeners and may settle twice', { timeout: 5000 }, async () => {
  const channel = fakeChannel()
  const pending = confirmDockerExec(channel)
  channel.emit('data', Buffer.from('$ '.repeat(4096)))
  channel.emit('data', Buffer.from('ok'))
  assert.equal(channel.listenerCount('data'), 1)
  assert.equal(channel.stderr.listenerCount('data'), 1)
  await pending
  // 收尾后监听必须全部摘除，否则会话输出会按 1:1 永久累积。
  assert.equal(channel.listenerCount('data'), 0)
  assert.equal(channel.stderr.listenerCount('data'), 0)
  // 重复触发 exit/close/data 不能抛，也不能再排定时器。
  channel.emit('data', Buffer.from('after settle'))
  channel.emit('exit', 1)
  channel.emit('close')
  assert.equal(channel.listenerCount('data'), 0)
})

test('an aborted docker exec rejects and stops consuming output at once', { timeout: 5000 }, async () => {
  const channel = fakeChannel()
  const controller = new AbortController()
  const pending = confirmDockerExec(channel, controller.signal)
  channel.emit('data', Buffer.from('docker: permission denied'))
  controller.abort()
  await assert.rejects(pending, /aborted/)
  assert.equal(channel.listenerCount('data'), 0)
  assert.equal(channel.stderr.listenerCount('data'), 0)
  channel.emit('data', Buffer.from('late chunk'))
})

test('docker exec confirmation has a total timeout even while output continues', { timeout: 5000 }, async () => {
  const channel = fakeChannel()
  const pending = confirmDockerExec(channel, undefined, 20)
  const noise = setInterval(() => channel.emit('data', Buffer.from('$')), 2)
  try { await assert.rejects(pending, /CONNECTION_TIMEOUT/) }
  finally { clearInterval(noise) }
  assert.equal(channel.listenerCount('data'), 0)
  assert.equal(channel.listenerCount('exit'), 0)
  assert.equal(channel.listenerCount('close'), 0)
})

test('docker exec closing without an exit is not reported as a live shell', { timeout: 5000 }, async () => {
  const channel = fakeChannel()
  const pending = confirmDockerExec(channel)
  channel.emit('close')
  await assert.rejects(pending, /CONTAINER_NOT_RUNNING/)
  assert.equal(channel.listenerCount('data'), 0)
  assert.equal(channel.stderr.listenerCount('data'), 0)
  assert.equal(channel.listenerCount('exit'), 0)
  assert.equal(channel.listenerCount('close'), 0)
})

test('docker exec channel errors reject confirmation and remove listeners', { timeout: 5000 }, async () => {
  const channel = fakeChannel()
  const pending = confirmDockerExec(channel)
  channel.emit('error', new Error('socket hang up'))
  await assert.rejects(pending, /CONNECTION_LOST/)
  assert.equal(channel.listenerCount('data'), 0)
  assert.equal(channel.stderr.listenerCount('data'), 0)
  assert.equal(channel.listenerCount('exit'), 0)
  assert.equal(channel.listenerCount('close'), 0)
  assert.equal(channel.listenerCount('error'), 0)
})

test('a pre-aborted docker exec installs no confirmation listeners', async () => {
  const channel = fakeChannel()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(confirmDockerExec(channel, controller.signal), /aborted/)
  assert.equal(channel.listenerCount('data'), 0)
  assert.equal(channel.listenerCount('exit'), 0)
  assert.equal(channel.listenerCount('close'), 0)
})
