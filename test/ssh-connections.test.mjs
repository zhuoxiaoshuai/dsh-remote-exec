import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ssh2 from 'ssh2'
import { RemoteExecService } from '../src/service.ts'
import { SshRemoteAdapter } from '../src/ssh-adapter.ts'
import { SshHostTrust } from '../src/ssh-host-trust.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { createContext } from './helpers/context.mjs'

const { Server } = ssh2

test('real SSH login: tests close their shell, duplicate AI adds stay independent and wake before login', async t => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  const clients = new Set()
  let shells = 0
  let closedShells = 0
  const server = new Server({ hostKeys: [privateKey] }, client => {
    clients.add(client)
    client.on('error', () => {})
    client.on('close', () => clients.delete(client))
    client.on('authentication', auth => auth.method === 'password' && auth.password === 'test-password' ? auth.accept() : auth.reject())
    client.on('ready', () => client.on('session', accept => {
      const session = accept()
      session.on('pty', accept => accept())
      session.on('shell', accept => {
        const channel = accept()
        shells++
        channel.on('close', () => closedShells++)
        channel.on('data', data => channel.write(data))
      })
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const ctx = createContext()
  const trustDir = mkdtempSync(join(tmpdir(), 'dsh-ssh-test-'))
  const service = new RemoteExecService(ctx, { adapters: [new SshRemoteAdapter()], sshTrust: new SshHostTrust(join(trustDir, 'hosts.json'), { knownHostsPath: false }) })
  t.after(async () => {
    await service.dispose()
    for (const client of clients) client.end()
    await new Promise(resolve => server.close(resolve))
    rmSync(trustDir, { recursive: true, force: true })
  })
  const target = { host: '127.0.0.1', port: server.address().port, user: 'tester', password: 'test-password' }
  await service.testSsh(target)
  assert.equal(service.list().length, 0)
  assert.equal(shells, 1)
  await assert.rejects(service.testSsh({ ...target, password: 'wrong' }), /AUTH_FAILED/)
  assert.equal(service.list().length, 0)
  const wakes = []
  ctx.on('remote-exec/run-started', event => wakes.push({ id: event.serviceId, status: service.statusOf(event.serviceId) }))
  const handlers = createToolHandlers(ctx, service, compileCommandPolicy({ policy: 'auto' }))
  const a = await handlers.remote_connect(target, { agent: {} })
  const b = await handlers.remote_connect(target, { agent: {} })
  assert.notEqual(a.id, b.id)
  assert.equal(a.reused, false)
  assert.equal(b.reused, false)
  assert.deepEqual(wakes.map(w => w.id), [a.id, b.id])
  assert.ok(wakes.every(w => w.status === 'online'))
  assert.equal(shells, 3)
  await service.closeService(a.id)
  // 只关其中一个：b 不受影响；a 退成离线占位，而不是从列表消失。
  assert.equal(service.statusOf(b.id), 'online')
  assert.deepEqual(service.list().map(row => row.id).sort(), [a.id, b.id].sort())
  assert.equal(service.statusOf(a.id), 'offline')
  // 再次打开 a 复用同一条记录，不新增第三条；关闭时清掉的密码需按恢复流程补回。
  const beforeReopen = service.list().length
  service.supplyConnection(a.id, { password: 'test-password' })
  await service.connect(a.id)
  assert.equal(service.statusOf(a.id), 'online')
  assert.equal(service.list().length, beforeReopen)
  assert.deepEqual(service.list().map(row => row.id).sort(), [a.id, b.id].sort())
  // Wait for the server to observe close frames, without relying on a fixed delay.
  const deadline = Date.now() + 2000
  while (closedShells < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(closedShells >= 2)
})
