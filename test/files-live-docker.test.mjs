import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import ssh2 from 'ssh2'
import { DockerAdapter } from '../src/docker-adapter.ts'
import { SshRemoteAdapter } from '../src/ssh-adapter.ts'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { FileService } from '../src/files/service.ts'
import { OperationStore } from '../src/foundation/operation-store.ts'
import { keyPair } from './helpers/ssh-keys.mjs'

const command = promisify(execFile)
const enabled = process.env.DSH_FILES_LIVE_DOCKER === '1'
async function docker(...args) { return (await command('docker', args, { maxBuffer: 1024 * 1024 })).stdout.trim() }
function argvOf(command) {
  const result = []
  let value = ''
  let quoted = ''
  for (const char of command) {
    if (quoted) { if (char === quoted) quoted = ''; else value += char }
    else if (char === "'" || char === '"') quoted = char
    else if (char === ' ') { if (value) { result.push(value); value = '' } }
    else value += char
  }
  if (value) result.push(value)
  return result
}
async function sshDocker(t, allowedId) {
  const peers = new Set()
  const children = new Set()
  const server = new ssh2.Server({ hostKeys: [keyPair().private] }, peer => {
    peers.add(peer)
    peer.on('error', () => {})
    peer.on('close', () => peers.delete(peer))
    peer.on('authentication', context => context.accept())
    peer.on('ready', () => peer.on('session', accept => {
      const session = accept()
      session.on('exec', (accept, reject, info) => {
        const argv = argvOf(info.command)
        if (argv[0] !== 'docker' || argv[1] !== 'exec' || argv[2] !== '-i' || argv[3] !== '--' || argv[4] !== allowedId) return reject()
        const channel = accept()
        const child = spawn('docker', argv.slice(1))
        children.add(child)
        channel.pipe(child.stdin)
        child.stdout.pipe(channel, { end: false })
        child.stderr.pipe(channel.stderr, { end: false })
        child.stdin.on('error', () => {})
        child.on('error', () => { channel.exit(127); channel.end() })
        child.on('close', code => { children.delete(child); channel.exit(code ?? 1); channel.end() })
        channel.on('close', () => child.kill())
      })
    }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { for (const child of children) child.kill(); for (const peer of peers) peer.end(); await new Promise(resolve => server.close(resolve)) })
  return `docker://127.0.0.1:${server.address().port}/fixture?container=${allowedId}`
}

async function exercise(handle, directory) {
  await handle.mkdir(directory)
  await handle.mkdir(`${directory}/empty`)
  const path = `${directory}/中文 space'\nbytes`
  const bytes = Buffer.alloc(1024 * 1024 + 13)
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 256
  const stage = await handle.beginWrite(path)
  for (let offset = 0; offset < bytes.length; offset += 256 * 1024) await stage.write(bytes.subarray(offset, offset + 256 * 1024))
  await stage.commit(null)
  const before = await handle.stat(path)
  const chunks = []
  for await (const chunk of handle.read(path)) chunks.push(chunk)
  assert.deepEqual(Buffer.concat(chunks), bytes)
  assert.equal((await handle.list(directory)).length, 2)
  const replacement = await handle.beginWrite(path)
  await replacement.write(Buffer.from('edited\r\n中文'))
  await replacement.commit(before.version)
  const conflict = await handle.beginWrite(path)
  await conflict.write(Buffer.from('discard'))
  await assert.rejects(conflict.commit(before.version), /FILE_CONFLICT/)
  await conflict.abort()
  const cancelled = await handle.beginWrite(`${directory}/cancelled`)
  await cancelled.write(Buffer.from('unfinished'))
  await cancelled.abort()
  assert.equal(await handle.stat(`${directory}/cancelled`), null)
  assert.equal((await handle.list(directory)).some(row => row.name.startsWith('.dsh-upload-')), false)
  await handle.rename(path, `${directory}/renamed`)
  assert.equal(await handle.stat(path), null)
  await handle.remove(`${directory}/renamed`, 'file')
  await handle.remove(`${directory}/empty`, 'directory')
  await handle.remove(directory, 'directory')
  await exerciseService(handle, `${directory}-service`)
}

async function exerciseService(handle, directory) {
  const store = new OperationStore(`live-files-${Date.now()}`, { persistent: false })
  await store.load()
  const service = new FileService({ store, resolveTarget: async () => ({ handle, generation: 1, targetRevision: 'isolated-container', isCurrent: () => true }) })
  let index = 0
  const identity = () => ({ actorKey: 'host:user', serviceId: 'isolated', requestKey: `live-${++index}` })
  const request = params => service.request(identity(), params)
  try {
    assert.equal((await request({ action: 'mkdir', path: directory })).task.outcome, 'succeeded')
    const text = Buffer.from('\ufeff中文\r\n')
    const bytes = Buffer.from([0, 255, 13, 10, 2])
    const prepared = await request({ action: 'prepareUpload', path: directory, manifest: [
      { path: 'empty', type: 'directory', size: 0 },
      { path: 'nested', type: 'directory', size: 0 },
      { path: 'text', type: 'file', size: text.length },
      { path: 'nested/binary', type: 'file', size: bytes.length },
    ] })
    for (const ticket of prepared.tickets) {
      const data = ticket.path.endsWith('/text') ? text : bytes
      await service.upload(ticket.id, (async function* () { yield data })(), identity())
    }
    assert.equal(service.task(prepared.task.id, identity()).outcome, 'succeeded')
    const read = await request({ action: 'readText', path: `${directory}/text` })
    assert.equal(read.text, text.toString())
    const saved = await request({ action: 'saveText', path: `${directory}/text`, text: '\ufeff已编辑\r\n', version: read.version, generation: read.generation, targetRevision: read.targetRevision })
    assert.equal(saved.task.outcome, 'succeeded')
    const conflict = await request({ action: 'saveText', path: `${directory}/text`, text: 'discard', version: read.version, generation: read.generation, targetRevision: read.targetRevision })
    assert.equal(conflict.task.outcome, 'failed')
    const downloaded = await request({ action: 'prepareDownload', path: directory })
    assert.equal(downloaded.entries.some(entry => entry.path.endsWith('/empty') && entry.type === 'directory'), true)
    for (const ticket of downloaded.tickets) {
      const chunks = []
      for await (const chunk of service.download(ticket.id, identity())) chunks.push(chunk)
      assert.deepEqual(Buffer.concat(chunks), ticket.path.endsWith('/text') ? Buffer.from('\ufeff已编辑\r\n') : bytes)
    }
    assert.equal(service.task(downloaded.task.id, identity()).outcome, 'succeeded')
    const plan = await request({ action: 'planDelete', path: directory })
    assert.equal((await request({ action: 'delete', path: directory, planId: plan.planId })).task.outcome, 'succeeded')
    assert.equal(await handle.stat(directory), null)
  } finally { await service.close(); await store.close() }
}

async function exerciseCommandJob(t, containerId, connect) {
  const staged = new Map()
  const transitions = []
  const jobs = {
    start(spec) {
      const id = `remote-command-fixture-${staged.size}`
      const hooks = spec.run({ id, updateProgress: line => transitions.push([id, line]) })
      staged.set(id, { spec, hooks })
      return id
    },
  }
  const ctx = { emit() {}, get: name => name === 'jobs' ? jobs : undefined }
  const adapter = { kind: 'test-open-terminal', connect }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: 'terminal-one', endpoint: 'fixture', adapter: adapter.kind })
  // Keep a second terminal present to exercise explicit target selection.
  service.ensureState({ id: 'terminal-two', endpoint: 'fixture', adapter: adapter.kind })
  t.after(() => service.dispose())
  const tools = createToolHandlers(ctx, service, compileCommandPolicy())
  const owner = { id: 'command-owner' }
  const exec = { agent: owner, callId: 'command-call', rootCallId: 'root-call' }

  const success = await tools.remote_exec({
    service: 'terminal-two', purpose: 'isolated terminal verification', command: "printf 'remote-job-ok'", background: true,
  }, exec)
  const successfulJob = staged.get(success.jobId)
  assert.equal(successfulJob.spec.owner, owner.id)
  assert.deepEqual(successfulJob.spec.toolCall, { callId: exec.callId, rootCallId: exec.rootCallId })
  const completed = await successfulJob.hooks.done
  assert.equal(completed.status, 'completed')
  assert.equal(JSON.parse(completed.result).outcome, 'succeeded')
  assert.equal(JSON.parse(completed.result).serviceId, 'terminal-two')
  const history = await tools.remote_history({ service: 'terminal-two', taskId: success.taskId }, { agent: owner })
  assert.ok(JSON.stringify(history).includes('remote-job-ok'))

  const pidPath = '/tmp/dsh-remote-job-test.pid'
  const action = await tools.remote_exec({
    service: 'terminal-one', purpose: 'isolated terminal cancellation',
    command: "sh -c 'echo $$ > /tmp/dsh-remote-job-test.pid; exec sleep 25'", background: true, timeout_ms: 30000,
  }, exec)
  let pid
  for (let attempt = 0; attempt < 25 && pid === undefined; attempt++) {
    const text = await docker('exec', containerId, 'cat', pidPath).catch(() => '')
    if (/^[0-9]+$/.test(text)) pid = text
    else await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(pid, 'the container confirms the command reached a real child process')
  const { hooks } = staged.get(action.jobId)
  hooks.cancel()
  const stopped = await hooks.done
  assert.equal(stopped.status, 'killed')
  assert.ok(JSON.parse(stopped.result).runId, 'cancelled job retains the business execution ID')
  assert.equal(JSON.parse(stopped.result).outcome, 'unknown', 'closing the local execution does not invent a remote exit code')
  let stillRunning = true
  for (let attempt = 0; attempt < 18 && stillRunning; attempt++) {
    const procStat = await docker('exec', containerId, 'cat', `/proc/${pid}/stat`).catch(() => '')
    stillRunning = procStat !== '' && procStat.split(') ')[1]?.[0] !== 'Z'
    if (stillRunning) await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(stillRunning, false, 'the fixture process stopped after job cancellation')
  assert.ok(transitions.some(([id, progress]) => id === action.jobId && progress === '执行中'))
  const recovered = await tools.remote_exec({
    service: 'terminal-one', command: "printf 'terminal-recovered'", purpose: 'isolated terminal recovery',
  }, { agent: { id: 'next-conversation' } })
  assert.equal(recovered.ok, true, 'another conversation can acquire the terminal after cancellation')
  assert.match(recovered.output, /terminal-recovered/)
  await service.close('terminal-one')
  const closedHistory = await tools.remote_history({ taskId: action.taskId }, { agent: owner })
  assert.equal(closedHistory.total, 1)
  assert.equal(closedHistory.operations[0].id, JSON.parse(stopped.result).runId)
  assert.equal(closedHistory.operations[0].outcome, 'unknown')
}

for (const [label, image] of [['GNU', 'mysql:8'], ['BusyBox', 'busybox:1.36']]) {
  test(`LIVE Docker ${label}: common file contract over Engine and isolated SSH`, { skip: enabled ? false : 'NOT_RUN: set DSH_FILES_LIVE_DOCKER=1 for dedicated real-container acceptance', timeout: 120000 }, async t => {
    const name = `dsh-files-test-${process.pid}-${Date.now()}-${label.toLowerCase()}`
    const id = await docker('run', '-d', '--name', name, '--entrypoint', 'sh', image, '-c', 'while :; do sleep 3600; done')
    assert.match(id, /^[a-f0-9]{64}$/)
    t.after(async () => { await docker('rm', '-f', id) })
    const adapter = new DockerAdapter()
    const engine = await adapter.openRuntime(`docker-engine:local?container=${id}`)
    t.after(() => engine.close())
    const files = await engine.openFiles()
    assert.equal(engine.terminalReady, false)
    await exercise(files, '/tmp/dsh-engine-files')
    await files.close()
    if (label === 'GNU') {
      await exerciseCommandJob(t, id, (_endpoint, signal) => adapter.connect(`docker-engine:local?container=${id}`, signal))
    }
    const endpoint = await sshDocker(t, id)
    const remote = await adapter.openRuntime(endpoint, undefined, { password: 'fixture', verifyHostKey: () => true })
    t.after(() => remote.close())
    const sshFiles = await remote.openFiles()
    assert.equal(remote.terminalReady, false)
    await exercise(sshFiles, '/tmp/dsh-ssh-files')
    await sshFiles.close()
  })
}

test('LIVE SSH: real OpenSSH SFTP supports safe replace and concurrent shared PTY', { skip: enabled ? false : 'NOT_RUN: set DSH_FILES_LIVE_DOCKER=1 for isolated OpenSSH acceptance', timeout: 120000 }, async t => {
  const name = `dsh-files-test-${process.pid}-${Date.now()}-openssh`
  const id = await docker('run', '-d', '--name', name, '-p', '127.0.0.1::22', '--entrypoint', 'sh', 'dsh-sshd-docker:local', '-c', 'mkdir -p /run/sshd; ssh-keygen -A >/dev/null 2>&1; exec /usr/sbin/sshd -D -e -f /dev/null -o PasswordAuthentication=no -o PubkeyAuthentication=yes -o PermitRootLogin=yes -o Subsystem="sftp internal-sftp"')
  assert.match(id, /^[a-f0-9]{64}$/)
  t.after(() => docker('rm', '-f', id))
  const keys = keyPair()
  await new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', id, 'sh', '-c', 'mkdir -p /root/.ssh; chmod 700 /root/.ssh; cat > /root/.ssh/authorized_keys; chmod 600 /root/.ssh/authorized_keys'])
    child.stdin.end(keys.public + '\n')
    child.stdout.resume()
    child.stderr.resume()
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(new Error('fixture key provisioning failed')))
  })
  const port = await docker('inspect', '--format', '{{(index (index .NetworkSettings.Ports "22/tcp") 0).HostPort}}', id)
  const endpoint = `ssh://127.0.0.1:${port}/root`
  let runtime
  let failure
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      runtime = await new SshRemoteAdapter().openRuntime(endpoint, undefined, { authKind: 'publickey', privateKeys: [{ path: 'ephemeral-fixture', value: Buffer.from(keys.private) }], verifyHostKey: () => true })
      break
    } catch (error) { failure = error; await new Promise(resolve => setTimeout(resolve, 100)) }
  }
  if (!runtime) throw failure
  t.after(() => runtime.close())
  const files = await runtime.openFiles()
  assert.equal(files.capabilities.safeReplace, true)
  assert.equal(runtime.terminalReady, false)
  await exercise(files, '/tmp/dsh-real-sftp')
  await runtime.ensureTerminal()
  const [outcome, directory] = await Promise.all([runtime.exec("printf 'terminal-ok\\n'"), files.list('/tmp')])
  assert.match(outcome.output, /terminal-ok/)
  assert.ok(Array.isArray(directory))
  await files.close()
  assert.equal((await runtime.exec('printf still-online')).exitCode, 0)
  await exerciseCommandJob(t, id, (_endpoint, signal) => new SshRemoteAdapter().connect(endpoint, signal, {
    authKind: 'publickey', privateKeys: [{ path: 'ephemeral-fixture', value: Buffer.from(keys.private) }], verifyHostKey: () => true,
  }))
})
