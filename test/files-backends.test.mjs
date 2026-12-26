import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import ssh2 from 'ssh2'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { Readable } from 'node:stream'
import { SshRemoteAdapter } from '../src/ssh-adapter.ts'
import { openDockerFiles, parse, shellQuote } from '../src/files/docker.ts'
import { createConnectionRuntime } from '../src/ssh-transport.ts'
import { openEngineFileExec } from '../src/docker-engine.ts'
import { openSshFiles, sshAccess } from '../src/files/ssh.ts'
import { keyPair } from './helpers/ssh-keys.mjs'

async function sftpFixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'remote-files-'))
  const peers = new Set()
  let shells = 0
  const server = new ssh2.Server({ hostKeys: [keyPair().private] }, peer => {
    peers.add(peer)
    peer.on('error', () => {})
    peer.on('close', () => peers.delete(peer))
    peer.on('authentication', context => context.accept())
    peer.on('ready', () => peer.on('session', accept => {
      const session = accept()
      session.on('pty', accept => accept())
      session.on('shell', accept => { shells++; const stream = accept(); stream.on('data', data => stream.write(data)) })
      session.on('sftp', accept => {
        const stream = accept()
        const handles = new Map()
        let next = 1
        const local = path => { assert.ok(path.startsWith('/') && !path.includes('..')); return join(root, path.slice(1)) }
        const result = (id, error) => stream.status(id, error ? error.code === 'ENOENT' ? 2 : error.code === 'EEXIST' ? 4 : 3 : 0)
        const attrs = stat => ({ mode: stat.mode, uid: stat.uid, gid: stat.gid, size: stat.size, atime: Math.floor(stat.atimeMs / 1000), mtime: Math.floor(stat.mtimeMs / 1000) })
        for (const operation of ['STAT', 'LSTAT']) stream.on(operation, (id, path) => fs.lstat(local(path), (error, stat) => error ? result(id, error) : stream.attrs(id, attrs(stat))))
        stream.on('OPEN', (id, path, flags, attributes) => {
          const mode = (flags & 8) ? (flags & 32) ? 'wx' : 'w' : 'r'
          fs.open(local(path), mode, attributes.mode, (error, fd) => {
            if (error) return result(id, error)
            const key = String(next++)
            handles.set(key, { fd })
            stream.handle(id, Buffer.from(key))
          })
        })
        stream.on('FSTAT', (id, handle) => fs.fstat(handles.get(handle.toString()).fd, (error, stat) => error ? result(id, error) : stream.attrs(id, attrs(stat))))
        stream.on('WRITE', (id, handle, offset, data) => fs.write(handles.get(handle.toString()).fd, data, 0, data.length, offset, error => result(id, error)))
        stream.on('READ', (id, handle, offset, length) => {
          const buffer = Buffer.alloc(length)
          fs.read(handles.get(handle.toString()).fd, buffer, 0, length, offset, (error, count) => error ? result(id, error) : count ? stream.data(id, buffer.subarray(0, count)) : stream.status(id, 1))
        })
        stream.on('OPENDIR', (id, path) => fs.readdir(local(path), (error, names) => {
          if (error) return result(id, error)
          const key = String(next++)
          handles.set(key, { path, names })
          stream.handle(id, Buffer.from(key))
        }))
        stream.on('READDIR', (id, handle) => {
          const directory = handles.get(handle.toString())
          if (!directory.names) return stream.status(id, 1)
          const names = directory.names.map(name => ({ filename: name, longname: name, attrs: attrs(fs.lstatSync(local(`${directory.path}/${name}`))) }))
          directory.names = null
          stream.name(id, names)
        })
        stream.on('CLOSE', (id, handle) => {
          const value = handles.get(handle.toString())
          handles.delete(handle.toString())
          if (value?.fd !== undefined) fs.close(value.fd, error => result(id, error)); else result(id)
        })
        stream.on('MKDIR', (id, path) => fs.mkdir(local(path), error => result(id, error)))
        stream.on('RMDIR', (id, path) => fs.rmdir(local(path), error => result(id, error)))
        stream.on('REMOVE', (id, path) => fs.unlink(local(path), error => result(id, error)))
        stream.on('RENAME', (id, from, to) => fs.lstat(local(to), error => error?.code === 'ENOENT' ? fs.rename(local(from), local(to), failure => result(id, failure)) : stream.status(id, 4)))
        stream.on('SETSTAT', (id, path, attributes) => fs.chmod(local(path), attributes.mode, error => result(id, error)))
      })
    }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { for (const peer of peers) peer.end(); await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }) })
  return { root, endpoint: `ssh://127.0.0.1:${server.address().port}/tester`, get shells() { return shells } }
}

test('SSH files use real SFTP bytes, lazy PTY and independent capability close', { timeout: 15000 }, async t => {
  const fixture = await sftpFixture(t)
  const runtime = await new SshRemoteAdapter().openRuntime(fixture.endpoint, undefined, { password: 'fixture', verifyHostKey: () => true })
  t.after(() => runtime.close())
  const files = await runtime.openFiles()
  assert.equal(fixture.shells, 0)
  assert.equal(runtime.terminalReady, false)
  await files.mkdir('/目录')
  const name = process.platform === 'win32' ? "空 格quote'二进制" : "空 格\nquote'二进制"
  const path = `/目录/${name}`
  const bytes = Buffer.from([0, 255, 13, 10, 128])
  // ssh2's test SFTP server cannot advertise OpenSSH extensions. Seed the file
  // directly so this test still exercises real SFTP reads and lazy PTY setup.
  fs.writeFileSync(join(fixture.root, '目录', name), bytes)
  assert.equal(files.capabilities.write, true)
  const chunks = []
  for await (const chunk of files.read(path)) chunks.push(chunk)
  assert.deepEqual(Buffer.concat(chunks), bytes)
  assert.equal((await files.list('/目录'))[0].name, name)
  // 未协商任何 OpenSSH 扩展的服务器仍可新建与覆盖：提交只依赖标准 SFTP RENAME。
  const created = await files.beginWrite('/目录/upload.txt')
  await created.write(Buffer.from('first'))
  await created.commit(null)
  const readBack = async target => { const parts = []; for await (const chunk of files.read(target)) parts.push(chunk); return Buffer.concat(parts).toString() }
  assert.equal(await readBack('/目录/upload.txt'), 'first')
  const before = await files.stat('/目录/upload.txt')
  const replaced = await files.beginWrite('/目录/upload.txt')
  await replaced.write(Buffer.from('second'))
  await replaced.commit(before.version)
  assert.equal(await readBack('/目录/upload.txt'), 'second')
  assert.deepEqual((await files.list('/目录')).map(entry => entry.name).sort(), [name, 'upload.txt'].sort())
  await files.close()
  await runtime.ensureTerminal()
  assert.equal(fixture.shells, 1)
  assert.equal(runtime.terminalReady, true)
  await runtime.ensureTerminal()
  assert.equal(fixture.shells, 1)
  const second = await runtime.openFiles()
  assert.equal((await second.stat(path)).size, bytes.length)
  await runtime.close()
  await assert.rejects(second.stat(path), /CONNECTION_LOST/)
})

test('runtime close during delayed PTY setup closes the late channel', async () => {
  let finish
  let terminalClosed = 0
  let ownerClosed = 0
  const runtime = createConnectionRuntime(() => new Promise(resolve => { finish = resolve }), async () => { throw Error('unused') }, () => ownerClosed++)
  const pending = runtime.ensureTerminal()
  await runtime.close()
  finish({ close: async () => terminalClosed++, resize() {} })
  await assert.rejects(pending, /CONNECTION_LOST/)
  assert.equal(terminalClosed, 1)
  assert.equal(ownerClosed, 1)
})

test('Docker shell path encoding preserves quotes and never interpolates commands', () => {
  assert.equal(shellQuote("/a'b\n$(touch /tmp/x)"), "'/a'\"'\"'b\n$(touch /tmp/x)'")
})

test('Engine file exec decodes fragmented binary stdout and separates stderr without PTY', { timeout: 8000 }, async t => {
  const requests = []
  const sockets = new Set()
  const binary = Buffer.from([0, 255, 10, 13, 128])
  const frame = (stream, bytes) => { const header = Buffer.alloc(8); header[0] = stream; header.writeUInt32BE(bytes.length, 4); return Buffer.concat([header, bytes]) }
  const server = http.createServer((req, res) => {
    if (req.url === '/_ping') return res.end('OK')
    if (req.url === '/exec/test-exec/json') return res.end(JSON.stringify({ Running: false, ExitCode: 0 }))
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => { requests.push(JSON.parse(Buffer.concat(chunks).toString())); res.statusCode = 201; res.end(JSON.stringify({ Id: 'test-exec' })) })
  })
  server.on('upgrade', (req, socket, head) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n')
    const bytes = Buffer.concat([frame(2, Buffer.from('diagnostic')), frame(1, binary)])
    socket.write(bytes.subarray(0, 3))
    socket.end(bytes.subarray(3))
  })
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\files-exec-${process.pid}-${Date.now()}` : `/tmp/files-exec-${process.pid}-${Date.now()}.sock`
  await new Promise(resolve => server.listen(pipe, resolve))
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)) })
  const channel = await openEngineFileExec('a'.repeat(64), ['cat', '/binary'], undefined, [pipe])
  const chunks = []
  for await (const chunk of channel.stdout) chunks.push(chunk)
  assert.equal(await channel.completion, 0)
  assert.deepEqual(Buffer.concat(chunks), binary)
  assert.equal(requests[0].Tty, false)
  assert.deepEqual(requests[0].Cmd, ['cat', '/binary'])
  channel.close()
})

test('Docker filesystem primitives share one executor and preserve binary streams', { skip: process.platform === 'win32' ? 'POSIX controlled executor unavailable on Windows; real Docker acceptance is separate' : false }, async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'docker-files-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const files = await openDockerFiles(async argv => {
    const child = spawn(argv[0], argv.slice(1))
    const completion = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve(code)) })
    child.stderr.resume()
    return { stdin: child.stdin, stdout: child.stdout, completion, close() { child.kill() } }
  })
  t.after(() => files.close())
  const path = join(root, "quote'\n中文")
  const stage = await files.beginWrite(path)
  await stage.write(Buffer.from([0, 255, 13, 10]))
  await stage.commit(null)
  const chunks = []
  for await (const chunk of files.read(path)) chunks.push(chunk)
  assert.deepEqual(Buffer.concat(chunks), Buffer.from([0, 255, 13, 10]))
  assert.equal((await files.list(root))[0].path, path)
})

test('SSH access follows owner, group and other bits for the current remote user', () => {
  assert.deepEqual(sshAccess('directory', 0o40700, 0, 0, { uid: 1000, gid: 1000 }), { denied: true, readonly: true })
  assert.deepEqual(sshAccess('directory', 0o40750, 1000, 1000, { uid: 1000, gid: 1000 }), {})
  assert.deepEqual(sshAccess('file', 0o100444, 1000, 1000, { uid: 1000, gid: 1000 }), { readonly: true })
  assert.deepEqual(sshAccess('file', 0o100644, 1000, 1000, { uid: 1000, gid: 1000 }), {})
  assert.deepEqual(sshAccess('directory', 0o40700, 0, 0, { uid: 0, gid: 0 }), {})
})

test('container metadata parsing maps POSIX modes without touching Docker', () => {
  const directory = parse('/tree', '41ed 4096 1700000000 0 0 1 1')
  assert.deepEqual({ type: directory.type, size: directory.size, mtimeMs: directory.mtimeMs, name: directory.name }, { type: 'directory', size: 4096, mtimeMs: 1700000000000, name: 'tree' })
  assert.equal(parse('/file', '81a4 12 1700000000 0 0 1 1').type, 'file')
  assert.equal(parse('/link', 'a1ff 4 1700000000 0 0 1 1').type, 'symlink')
  assert.equal(parse('/pipe', '11a4 0 1700000000 0 0 1 1').type, 'other')
  assert.throws(() => parse('/bad', 'zz 1 1 0 0 1 1'), /FILE_PROTOCOL/)
})

test('container directory listing emits atomic path/metadata pairs and skips vanished entries', async () => {
  // 真实 sh 的两种输出字节流：正常条目成对出现；条目在 [ -e ] 与 stat 之间消失时整条不出现。
  const listWith = async output => {
    const scripts = []
    const exec = async argv => {
      const script = argv[2]
      scripts.push(script)
      const bytes = script.startsWith('for c in sh stat') ? ''
        : script.startsWith('[ -r "$1" ]') ? output
          : '41ed 4096 1700000000 0 0 1 1'
      return { stdin: { end() {} }, stdout: Readable.from(bytes ? [Buffer.from(bytes)] : []), completion: Promise.resolve(0), close() {} }
    }
    const files = await openDockerFiles(exec)
    return { entries: await files.list('/tree'), scripts }
  }
  const metadata = '81a4 12 1700000000 0 0 1 1\0'
  const normal = await listWith(['/tree/a\0', metadata, '/tree/b\0', metadata].join(''))
  assert.deepEqual(normal.entries.map(entry => entry.name), ['a', 'b'])
  const vanished = await listWith(['/tree/a\0', metadata, '/tree/c\0', metadata].join(''))
  assert.deepEqual(vanished.entries.map(entry => entry.name), ['a', 'c'])
  // 上轮 continue 造成的错位形态（pathA\0pathB\0…）必须被拒绝，而不是被解析成错误条目。
  await assert.rejects(listWith('/tree/a\0/tree/b\0'), /FILE_PROTOCOL/)
  // 能力探测脚本里也有 printf，必须按 list 脚本的前缀取，别取到探测。
  const listing = normal.scripts.find(script => script.startsWith('[ -r "$1" ]'))
  assert.ok(listing, 'listing script missing')
  assert.match(listing, /\[ -r "\$1" \] && \[ -x "\$1" \] \|\| exit 4; /)
  assert.match(listing, /\$\(stat -c .*-- "\$p"\) \|\| continue; printf '%s\\0%s\\0'/)
})

test('Docker files report FILES_UNSUPPORTED with the missing primitives instead of FILE_IO', async () => {
  const calls = []
  const exec = async argv => {
    const script = argv[2]
    calls.push(script)
    const probe = script.startsWith('for c in sh stat')
    return {
      stdin: { end() {} },
      stdout: Readable.from(probe ? [Buffer.from(' mv-T ln-T\n')] : []),
      completion: Promise.resolve(probe ? 1 : 0),
      close() {},
    }
  }
  await assert.rejects(openDockerFiles(exec), error => {
    assert.equal(error.code, 'FILES_UNSUPPORTED')
    assert.match(error.message, /FILES_UNSUPPORTED/)
    assert.match(error.message, /mv-T/)
    assert.match(error.message, /ln-T/)
    assert.match(error.message, /Alpine\/BusyBox/)
    return true
  })
  // 探测失败必须立刻收口，不能重试或继续按「可用」走下去。
  assert.equal(calls.length, 1)
})

function memorySftp(initial = {}) {
  const files = new Map(Object.entries(initial))
  const attrs = value => {
    const bytes = Buffer.from(value)
    return { mode: 0o100644, size: bytes.length, mtime: 1700000000, uid: 0, gid: 0, isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true }
  }
  const missing = () => Object.assign(new Error('missing'), { code: 2 })
  const conflict = () => Object.assign(new Error('exists'), { code: 4 })
  return {
    files,
    on() {}, end() {},
    lstat(path, done) { done(files.has(path) ? null : missing(), files.has(path) ? attrs(files.get(path)) : undefined) },
    open(path, _flags, _mode, done) { files.set(path, ''); done(null, Buffer.from(path)) },
    write(fd, buffer, offset, length, _position, done) { files.set(fd.toString(), buffer.subarray(offset, offset + length).toString()); done(null) },
    close(_handle, done) { done(null) },
    chmod(_path, _mode, done) { done(null) },
    rename(from, to, done) {
      if (!files.has(from)) return done(missing())
      if (files.has(to)) return done(conflict())
      files.set(to, files.get(from)); files.delete(from); done(null)
    },
    unlink(path, done) { if (!files.delete(path)) return done(missing()); done(null) },
    ext_openssh_hardlink() { throw new Error('hardlink extension must not be used') },
    ext_openssh_rename() { throw new Error('overwriting rename must not run') },
  }
}

test('SFTP commit replaces an existing file with standard rename', async () => {
  const sftp = memorySftp({ '/target': 'old' })
  const files = await openSshFiles({ sftp: done => done(null, sftp) })
  const before = await files.stat('/target')
  const stage = await files.beginWrite('/target')
  await stage.write(Buffer.from('hello'))
  await stage.commit(before.version)
  assert.equal(sftp.files.get('/target'), 'hello')
  assert.deepEqual([...sftp.files.keys()], ['/target'])
  await files.close()
})

test('SFTP commit never overwrites a target created after the existence check', async () => {
  const sftp = memorySftp()
  const files = await openSshFiles({ sftp: done => done(null, sftp) })
  const stage = await files.beginWrite('/target')
  await stage.write(Buffer.from('hello'))
  sftp.files.set('/target', 'racer')
  await assert.rejects(stage.commit(null), /FILE_CONFLICT/)
  assert.equal(sftp.files.get('/target'), 'racer')
  await stage.abort()
  await files.close()
})

test('SFTP commit restores the saved original when installation fails', async () => {
  const sftp = memorySftp({ '/target': 'old' })
  const files = await openSshFiles({ sftp: done => done(null, sftp) })
  const before = await files.stat('/target')
  const stage = await files.beginWrite('/target')
  await stage.write(Buffer.from('hello'))
  const rename = sftp.rename
  let failed = false
  sftp.rename = (from, to, done) => {
    if (to === '/target' && !failed) { failed = true; done(Object.assign(new Error('failed'), { code: 3 })) }
    else rename(from, to, done)
  }
  await assert.rejects(stage.commit(before.version), /failed/)
  assert.equal(sftp.files.get('/target'), 'old')
  await stage.abort()
  await files.close()
})

test('SFTP commit preserves the original backup when a racer blocks restoration', async () => {
  const sftp = memorySftp({ '/target': 'old' })
  const files = await openSshFiles({ sftp: done => done(null, sftp) })
  const before = await files.stat('/target')
  const stage = await files.beginWrite('/target')
  await stage.write(Buffer.from('hello'))
  const rename = sftp.rename
  sftp.rename = (from, to, done) => {
    if (to === '/target') {
      if (!sftp.files.has('/target')) sftp.files.set('/target', 'racer')
      return done(Object.assign(new Error('exists'), { code: 4 }))
    }
    rename(from, to, done)
  }
  await assert.rejects(stage.commit(before.version), error => {
    assert.match(error.message, /original retained at \/\.dsh-upload-backup-/)
    return true
  })
  assert.equal(sftp.files.get('/target'), 'racer')
  assert.ok([...sftp.files].some(([path, value]) => path.startsWith('/.dsh-upload-backup-') && value === 'old'))
  await files.close()
})

/** 只实现 openSshFiles 用到的钩子的假 SFTP 通道。 */
function stuckSftp() {
  const sftp = new EventEmitter()
  sftp.lstat = () => {}
  sftp.end = () => {}
  return sftp
}

test('SFTP identity probing caps and destroys oversized command output', async () => {
  const sftp = stuckSftp()
  const stream = new EventEmitter()
  let destroyed = false
  stream.destroy = () => { destroyed = true }
  const client = {
    sftp: done => done(null, sftp),
    exec(_command, done) {
      done(null, stream)
      queueMicrotask(() => {
        stream.emit('data', Buffer.alloc(1024, 65))
        stream.emit('close')
      })
    },
  }
  const files = await openSshFiles(client)
  assert.equal(destroyed, true)
  await files.close()
})

test('an SFTP call that never answers fails with a timeout instead of hanging', async () => {
  const sftp = stuckSftp()
  const files = await openSshFiles({ sftp: done => done(null, sftp) }, { callTimeoutMs: 20 })
  const started = Date.now()
  await assert.rejects(files.stat('/never'), /SFTP_TIMEOUT/)
  assert.ok(Date.now() - started < 2000, '超时必须及时拒绝')
  await files.close()
})

for (const [name, invoke] of [
  ['mkdir', files => files.mkdir('/never')],
  ['file removal', files => files.remove('/never', 'file')],
  ['directory removal', files => files.remove('/never', 'directory')],
  ['rename', files => files.rename('/from', '/to')],
]) {
  test(`SFTP ${name} timeout is uncertain instead of a known failure`, async () => {
    const sftp = stuckSftp()
    sftp.lstat = (_path, done) => done(Object.assign(new Error('missing'), { code: 2 }))
    sftp.mkdir = () => {}
    sftp.rmdir = () => {}
    sftp.unlink = () => {}
    sftp.rename = () => {}
    const files = await openSshFiles({ sftp: done => done(null, sftp) }, { callTimeoutMs: 20 })
    await assert.rejects(invoke(files), error => {
      assert.match(error.message, /^FILE_UNKNOWN: SFTP_TIMEOUT:/)
      assert.doesNotMatch(error.message, /FILE_RENAME_BLOCKED/)
      return true
    })
    await files.close()
  })
}

test('SFTP mutation cancellation and connection loss keep their original semantics', async () => {
  const sftp = stuckSftp()
  sftp.lstat = (_path, done) => done(Object.assign(new Error('missing'), { code: 2 }))
  let entered
  const renaming = new Promise(resolve => { entered = resolve })
  sftp.rename = () => { entered() }
  const files = await openSshFiles({ sftp: done => done(null, sftp) }, { callTimeoutMs: 1000 })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(files.mkdir('/never', controller.signal), { name: 'AbortError' })
  const pending = files.rename('/from', '/to')
  await renaming
  sftp.emit('close')
  await assert.rejects(pending, /CONNECTION_LOST: SFTP channel closed/)
})

test('closing the SFTP channel rejects in-flight calls with a lost-connection error', async () => {
  const sftp = stuckSftp()
  const files = await openSshFiles({ sftp: done => done(null, sftp) })
  const pending = files.stat('/in-flight')
  sftp.emit('close')
  await assert.rejects(pending, /CONNECTION_LOST: SFTP channel closed/)
})

test('an SFTP channel error is distinguishable from a timeout', async () => {
  const sftp = stuckSftp()
  const files = await openSshFiles({ sftp: done => done(null, sftp) })
  const pending = files.stat('/in-flight')
  sftp.emit('error', new Error('socket hang up'))
  await assert.rejects(pending, /CONNECTION_LOST: SFTP channel error/)
})
