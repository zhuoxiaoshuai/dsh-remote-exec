import assert from 'node:assert/strict'
import test from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import ssh2 from 'ssh2'
import { DockerAdapter, assertContainerId, dockerExecCommand, parseDockerPs, resolveContainer } from '../src/docker-adapter.ts'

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
