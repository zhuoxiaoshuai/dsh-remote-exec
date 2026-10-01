import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { DockerAdapter } from '../src/docker-adapter.ts'
import { listLocalEngine, pingLocalEngine } from '../src/docker-engine.ts'

const containerId = 'b'.repeat(64)

function pipePath(name) {
  return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : `/tmp/${name}.sock`
}

function withSocket(path, container) {
  const socket = encodeURIComponent(path)
  return container ? `docker-engine:local?container=${container}&socket=${socket}` : `docker-engine:local?socket=${socket}`
}

async function fakeEngine(t, mode = 'ok') {
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    if (req.url === '/_ping') { res.end('OK'); return }
    if (req.url?.startsWith('/containers/json')) {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify([{ Id: containerId, Names: ['/redis'], Image: 'redis:alpine', Status: 'Up', State: 'running' }]))
      return
    }
    if (req.method === 'POST' && req.url === `/containers/${containerId}/exec`) {
      res.statusCode = 201
      res.end(JSON.stringify({ Id: 'exec-1' }))
      return
    }
    if (req.method === 'POST' && req.url?.startsWith('/containers/')) {
      res.statusCode = 404
      res.end('No such container')
      return
    }
    if (req.method === 'POST' && req.url?.includes('/resize')) { res.end(); return }
    res.statusCode = 500
    res.end('unexpected')
  })
  server.on('upgrade', (req, socket) => {
    seen.push(`UPGRADE ${req.url}`)
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n')
    if (mode === 'stay') socket.write('$\r\n')
  })
  const path = pipePath(`dsh-engine-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, resolve)
  })
  t.after(() => new Promise(resolve => {
    server.closeAllConnections?.()
    server.close(() => resolve())
    setTimeout(resolve, 300)
  }))
  return { seen, path }
}

test('engine discovery rejects TCP and a missing pipe', async () => {
  await assert.rejects(pingLocalEngine(undefined, ['tcp://127.0.0.1:2375']), /DOCKER_UNAVAILABLE/)
  await assert.rejects(pingLocalEngine(undefined, [pipePath(`dsh-missing-${process.pid}`)]), /DOCKER_UNAVAILABLE/)
})

test('local engine lists running containers and opens a PTY for a hex id', { timeout: 8000 }, async t => {
  const engine = await fakeEngine(t, 'stay')
  const adapter = new DockerAdapter()
  assert.deepEqual(await adapter.listContainers(withSocket(engine.path)), [{ id: containerId, name: 'redis', image: 'redis:alpine', status: 'Up' }])
  const session = await adapter.connect(withSocket(engine.path, containerId))
  session.resize(40, 12)
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.ok(engine.seen.some(line => line.includes('/resize?h=12&w=40')))
  await session.close()
})

test('an illegal engine container id never opens a socket', async () => {
  await assert.rejects(new DockerAdapter().connect('docker-engine:local?container=redis'), /CONTAINER_NOT_RUNNING/)
})

test('a missing engine container fails before a shell is shared', { timeout: 8000 }, async t => {
  const engine = await fakeEngine(t)
  const missing = 'c'.repeat(64)
  await assert.rejects(new DockerAdapter().connect(withSocket(engine.path, missing)), /CONTAINER_NOT_RUNNING/)
})

test('desktop engine pipe lists containers when Docker is running', async t => {
  try { await pingLocalEngine() }
  catch { t.skip('NOT_RUN: local docker engine pipe is not available'); return }
  const rows = await listLocalEngine()
  assert.ok(Array.isArray(rows))
  for (const row of rows) assert.match(row.id, /^[a-f0-9]{12,64}$/)
})
