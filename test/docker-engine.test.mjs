import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { DockerAdapter } from '../src/docker-adapter.ts'
import { listLocalEngine, openEngineFileExec, pingLocalEngine } from '../src/docker-engine.ts'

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
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    if (req.url === '/_ping') {
      if (mode === 'aborted') { res.writeHead(200); res.write('O'); setTimeout(() => res.destroy(), 10); return }
      if (mode === 'oversized') { res.end(Buffer.alloc(16 * 1024 * 1024 + 1, 65)); return }
      if (mode === 'hanging') { res.writeHead(200); res.write('OK'); return }
      res.end('OK'); return
    }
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
    if (req.method === 'GET' && req.url === '/exec/exec-1/json') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ Running: false, ExitCode: 0 }))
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
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    seen.push(`UPGRADE ${req.url}`)
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n')
    if (mode === 'stay') socket.write('$\r\n')
    if (mode === 'file') {
      const bytes = Buffer.from('abc')
      const header = Buffer.alloc(8)
      header[0] = 1
      header.writeUInt32BE(bytes.length, 4)
      socket.write(Buffer.concat([header, bytes]))
    }
  })
  const path = pipePath(`dsh-engine-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, resolve)
  })
  t.after(() => new Promise(resolve => {
    for (const socket of sockets) socket.destroy()
    server.closeAllConnections?.()
    server.close(() => resolve())
    setTimeout(resolve, 300)
  }))
  return { seen, path, sockets }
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

test('engine discovery rejects an aborted HTTP response', { timeout: 5000 }, async t => {
  const engine = await fakeEngine(t, 'aborted')
  await assert.rejects(pingLocalEngine(undefined, [engine.path]), /CONNECTION_LOST/)
})

test('engine discovery rejects an oversized HTTP response', { timeout: 5000 }, async t => {
  const engine = await fakeEngine(t, 'oversized')
  await assert.rejects(pingLocalEngine(undefined, [engine.path]), /response exceeds/)
})

test('aborting engine discovery cancels a hanging response', { timeout: 5000 }, async t => {
  const engine = await fakeEngine(t, 'hanging')
  const controller = new AbortController()
  const pending = pingLocalEngine(controller.signal, [engine.path])
  setTimeout(() => controller.abort(), 20)
  await assert.rejects(pending, /aborted/)
})

test('cancelling file exec output settles completion and closes the engine socket', { timeout: 5000 }, async t => {
  const engine = await fakeEngine(t, 'file')
  const channel = await openEngineFileExec(containerId, ['cat'], undefined, [engine.path])
  channel.stdout.destroy()
  await assert.rejects(channel.completion, /CONNECTION_LOST/)
  if (engine.sockets.size) await new Promise(resolve => [...engine.sockets][0].once('close', resolve))
  assert.equal(engine.sockets.size, 0)
})

test('desktop engine pipe lists containers when Docker is running', async t => {
  try { await pingLocalEngine() }
  catch { t.skip('NOT_RUN: local docker engine pipe is not available'); return }
  const rows = await listLocalEngine()
  assert.ok(Array.isArray(rows))
  for (const row of rows) assert.match(row.id, /^[a-f0-9]{12,64}$/)
})
