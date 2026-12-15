import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ssh2 from 'ssh2'
import { SshRemoteAdapter } from '../src/ssh-adapter.ts'
import { SshHostTrust } from '../src/ssh-host-trust.ts'
import { readPrivateKey } from '../src/ssh-transport.ts'
import { RemoteExecService } from '../src/service.ts'
import { createContext } from './helpers/context.mjs'
import { keyPair } from './helpers/ssh-keys.mjs'

function fingerprintOf(pem) {
  const parsed = ssh2.utils.parseKey(pem)
  return 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '')
}

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

function startSsh(t, hostKey, onPeer) {
  const peers = new Set()
  const server = new ssh2.Server({ hostKeys: [hostKey] }, peer => {
    peers.add(peer)
    peer.on('error', () => {})
    peer.on('close', () => peers.delete(peer))
    onPeer(peer)
  })
  t.after(async () => {
    for (const peer of peers) peer.end()
    await new Promise(resolve => server.close(resolve))
  })
  return listen(server).then(port => ({ server, port }))
}

test('private key passphrase errors are not reported as an SSH password failure', () => {
  const enc = keyPair('ed25519', { passphrase: 'ssh', cipher: 'aes256-cbc' })
  const dir = mkdtempSync(join(tmpdir(), 'ssh-key-'))
  const file = join(dir, 'id_ed25519')
  writeFileSync(file, enc.private, { mode: 0o600 })
  try {
    assert.equal(readPrivateKey(file, 'ssh', 'target').type, 'ssh-ed25519')
    assert.throws(() => readPrivateKey(file, 'wrong', 'jump'), /KEY_PASSPHRASE: Jump/)
    assert.throws(() => readPrivateKey(file, undefined, 'target'), /KEY_PASSPHRASE: Target/)
    assert.throws(() => readPrivateKey(join(dir, 'missing'), undefined, 'target'), /KEY_UNREADABLE: Target/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('public key login does not send a password', { timeout: 8000 }, async t => {
  const pair = keyPair()
  const methods = []
  const { port } = await startSsh(t, pair.private, peer => {
    peer.on('authentication', ctx => { methods.push(ctx.method); ctx.method === 'publickey' ? ctx.accept() : ctx.reject() })
    peer.on('ready', () => peer.on('session', accept => {
      const session = accept()
      session.on('pty', acceptPty => acceptPty())
      session.on('shell', acceptShell => acceptShell())
    }))
  })
  const dir = mkdtempSync(join(tmpdir(), 'ssh-key-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'id_ed25519')
  writeFileSync(file, pair.private, { mode: 0o600 })
  const session = await new SshRemoteAdapter().connect(`ssh://127.0.0.1:${port}/root`, undefined, {
    authKind: 'publickey', privateKeys: [{ path: file, value: readPrivateKey(file, undefined, 'target') }], verifyHostKey: () => true,
  })
  assert.ok(methods.includes('publickey'))
  assert.equal(methods.includes('password'), false)
  await session.close()
})

test('keyboard-interactive is not password authentication', { timeout: 8000 }, async t => {
  const hostKey = keyPair().private
  const methods = []
  const { port } = await startSsh(t, hostKey, peer => {
    peer.on('authentication', ctx => {
      methods.push(ctx.method)
      if (ctx.method !== 'keyboard-interactive') { ctx.reject(['keyboard-interactive']); return }
      ctx.prompt([{ prompt: 'Password: ', echo: false }], answers => answers.length === 1 && answers[0] === 'ssh' ? ctx.accept() : ctx.reject())
    })
    peer.on('ready', () => peer.on('session', accept => {
      const session = accept()
      session.on('pty', acceptPty => acceptPty())
      session.on('shell', acceptShell => acceptShell())
    }))
  })
  const session = await new SshRemoteAdapter().connect(`ssh://127.0.0.1:${port}/root`, undefined, {
    authKind: 'keyboard-interactive', keyboardInteractive: 'ssh', verifyHostKey: () => true,
  })
  assert.deepEqual(methods, ['keyboard-interactive'])
  await session.close()
  const two = await startSsh(t, hostKey, peer => {
    peer.on('authentication', ctx => {
      if (ctx.method !== 'keyboard-interactive') { ctx.reject(); return }
      ctx.prompt(['one', 'two'], () => ctx.reject())
    })
    peer.on('ready', () => {})
  })
  await assert.rejects(new SshRemoteAdapter().connect(`ssh://127.0.0.1:${two.port}/root`, undefined, {
    authKind: 'keyboard-interactive', keyboardInteractive: 'ssh', verifyHostKey: () => true,
  }), /KBDINT_FAILED: Target/)
})

test('one jump opens the target shell over forwardOut and keeps host keys apart', { timeout: 8000 }, async t => {
  const jumpKey = keyPair().private
  const targetKey = keyPair().private
  let targetShells = 0
  let jumpShells = 0
  const target = await startSsh(t, targetKey, peer => {
    peer.on('authentication', ctx => { ctx.method === 'publickey' ? ctx.accept() : ctx.reject() })
    peer.on('ready', () => peer.on('session', accept => {
      const session = accept()
      session.on('pty', acceptPty => acceptPty())
      session.on('shell', acceptShell => { targetShells += 1; acceptShell() })
    }))
  })
  const jump = await startSsh(t, jumpKey, peer => {
    peer.on('authentication', ctx => { ctx.method === 'password' && ctx.password === 'ssh' ? ctx.accept() : ctx.reject() })
    peer.on('ready', () => {
      peer.on('session', accept => {
        const session = accept()
        session.on('shell', acceptShell => { jumpShells += 1; acceptShell() })
      })
      peer.on('tcpip', (accept, reject, info) => {
        assert.equal(info.destIP, 'sshd-target')
        assert.equal(info.destPort, 22)
        const socket = net.connect(target.port, '127.0.0.1')
        socket.on('error', () => reject())
        socket.once('connect', () => {
          const channel = accept()
          channel.pipe(socket).pipe(channel)
        })
      })
    })
  })
  const dir = mkdtempSync(join(tmpdir(), 'ssh-trust-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const trust = new SshHostTrust(join(dir, 'hosts.json'), { knownHostsPath: false })
  const keyFile = join(dir, 'id_ed25519')
  const targetPair = keyPair()
  writeFileSync(keyFile, targetPair.private, { mode: 0o600 })
  const jumpTrust = `127.0.0.1\u0000${jump.port}\u0000ssh`
  const targetTrust = `sshd-target\u000022\u0000ssh`
  const options = {
    authKind: 'publickey',
    privateKeys: [{ path: keyFile, value: readPrivateKey(keyFile) }],
    verifyHostKey: fingerprint => trust.verify(targetTrust, fingerprint),
    jump: {
      endpoint: `ssh://127.0.0.1:${jump.port}/ssh`,
      options: { authKind: 'password', password: 'ssh', verifyHostKey: fingerprint => trust.verify(jumpTrust, fingerprint) },
    },
  }
  // The target server above accepts any public key, but its host key is targetKey, not targetPair.
  const session = await new SshRemoteAdapter().connect('ssh://sshd-target:22/ssh', undefined, options)
  assert.equal(targetShells, 1)
  assert.equal(jumpShells, 0)
  await session.close()
  assert.equal(trust.isChanged(jumpTrust), false)
  assert.equal(trust.isChanged(targetTrust), false)
  const replaced = keyPair().private
  const nextJump = await startSsh(t, replaced, peer => {
    peer.on('authentication', ctx => ctx.accept())
    peer.on('ready', () => peer.on('tcpip', (accept, reject) => {
      const socket = net.connect(target.port, '127.0.0.1')
      socket.on('error', () => reject())
      socket.once('connect', () => { const channel = accept(); channel.pipe(socket).pipe(channel) })
    }))
  })
  const again = {
    ...options,
    jump: { endpoint: `ssh://127.0.0.1:${nextJump.port}/ssh`, options: { ...options.jump.options, verifyHostKey: fingerprint => trust.verify(`127.0.0.1\u0000${nextJump.port}\u0000ssh`, fingerprint) } },
  }
  // Same jump trust key only if the port matches. Use the original port's trust by restarting is hard.
  // Confirm the original jump key changed by presenting the new key on a fresh trust key would not.
  // Instead, point the verifier at the original jump trust key while the server key changed.
  again.jump.options.verifyHostKey = fingerprint => trust.verify(jumpTrust, fingerprint)
  again.jump.endpoint = `ssh://127.0.0.1:${nextJump.port}/ssh`
  await assert.rejects(new SshRemoteAdapter().connect('ssh://sshd-target:22/ssh', undefined, again), /HOST_KEY_UNTRUSTED: Jump/)
  assert.equal(trust.isChanged(jumpTrust), true)
  assert.equal(trust.isChanged(targetTrust), false)
  trust.confirm(jumpTrust, fingerprintOf(replaced))
  const restored = await new SshRemoteAdapter().connect('ssh://sshd-target:22/ssh', undefined, again)
  assert.equal(trust.isChanged(targetTrust), false)
  await restored.close()
})

test('local forward uses the remote name and dies with the SSH session', { timeout: 8000 }, async t => {
  const hostKey = keyPair().private
  const httpServer = http.createServer((_req, res) => res.end('pong'))
  t.after(() => httpServer.close())
  const httpPort = await listen(httpServer)
  const { port } = await startSsh(t, hostKey, peer => {
    peer.on('authentication', ctx => ctx.accept())
    peer.on('ready', () => {
      peer.on('session', accept => {
        const session = accept()
        session.on('pty', acceptPty => acceptPty())
        session.on('shell', acceptShell => acceptShell())
      })
      peer.on('tcpip', (accept, reject, info) => {
        assert.equal(info.destIP, 'internal-http')
        assert.equal(info.destPort, 8080)
        const socket = net.connect(httpPort, '127.0.0.1')
        socket.on('error', () => reject())
        socket.once('connect', () => { const channel = accept(); channel.pipe(socket).pipe(channel) })
      })
    })
  })
  const service = new RemoteExecService(createContext(), {
    adapters: [new SshRemoteAdapter()],
    sshTrust: new SshHostTrust(join(mkdtempSync(join(tmpdir(), 'remote-exec-jump-')), 'hosts.json'), { knownHostsPath: false }),
  })
  t.after(() => service.dispose())
  const probe = net.createServer()
  const localPort = await listen(probe)
  await new Promise(resolve => probe.close(resolve))
  const created = await service.createSsh({ host: '127.0.0.1', port, user: 'root', password: 'ssh' })
  const forwards = await service.startSshForward(created.id, { localPort, targetHost: 'internal-http', targetPort: 8080 })
  assert.equal(forwards[0].localPort, localPort)
  const body = await new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${localPort}/`, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve(Buffer.concat(chunks).toString()))
    }).on('error', reject)
  })
  assert.equal(body, 'pong')
  await service.closeService(created.id)
  await assert.rejects(new Promise((resolve, reject) => {
    const socket = net.connect(localPort, '127.0.0.1', () => { socket.end(); resolve() })
    socket.on('error', reject)
  }))
})
