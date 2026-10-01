/** Real SSH transport backed by disposable Bash PTY; no existing sessions touched. */
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import ssh2 from 'ssh2'
import { SshRemoteAdapter } from '../src/ssh-adapter.ts'
const backend = await readFile(new URL('./ssh-echo-pty.py', import.meta.url), 'utf8')
const name = `dsh-echo-test-${randomUUID()}`
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
let docker, peer, session, output = ''
const report = { checks: [], realUserSsh: 'NOT_RUN', liveDshRestart: 'NOT_RUN' }
const server = new ssh2.Server({ hostKeys: [key] }, client => {
  peer = client; client.on('error', () => {})
  client.on('authentication', auth => auth.accept())
  client.on('ready', () => client.on('session', accept => {
    const channel = accept(); let cols = 80, rows = 24
    const send = frame => docker?.stdin.write(JSON.stringify(frame) + '\n')
    channel.on('pty', (accept, _reject, info) => { cols = info.cols; rows = info.rows; accept() })
    channel.on('window-change', (accept, _reject, info) => { send({ type: 'resize', cols: info.cols, rows: info.rows }); accept?.() })
    channel.on('shell', accept => {
      const shell = accept()
      docker = spawn('docker', ['run', '--rm', '-i', '--network', 'none', '--name', name, 'python:3.12.11-slim-bookworm', 'python', '-u', '-c', backend], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      docker.on('error', () => shell.close())
      docker.stdin.on('error', () => {})
      createInterface({ input: docker.stdout }).on('line', line => shell.write(Buffer.from(line, 'base64')))
      docker.on('exit', () => shell.close())
      send({ type: 'resize', cols, rows })
      shell.on('data', data => send({ type: 'input', data: data.toString('base64') }))
    })
  }))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
try {
  session = await new SshRemoteAdapter().connect(`ssh://127.0.0.1:${server.address().port}/fixture`, undefined, { password: 'isolated-test' })
  session.setOutputHandler(frame => { output += frame.text })
  const deadline = Date.now() + 15000
  while (!output.includes('fixture$ ')) { if (Date.now() > deadline) throw Error('PTY startup timed out'); await new Promise(r => setTimeout(r, 50)) }
  for (const cols of [20, 32, 80]) {
    session.resize(cols, 24)
    for (const command of ['ls -la', "printf '中文结果\\n'", 'cd /tmp', 'pwd', "printf 'printf DSH ordinary output\\n'; false"]) {
      output = ''
      const result = await session.exec(command, { timeoutMs: 5000 })
      assert.doesNotMatch(output, /__DSH_BEG_|__DSH_END_|�/)
      assert.equal(output.split(command + '\r\n').length - 1, 1)
      if (command === 'pwd') assert.equal(result.output, '/tmp')
      if (command.includes('中文')) assert.equal(result.output, '中文结果')
      if (command.endsWith('false')) assert.equal(result.exitCode, 1)
      report.checks.push({ cols, command, status: 'PASS' })
    }
  }
  console.log(`PASS: ${report.checks.length} real SSH/Bash checks`)
  await mkdir('artifacts/ssh-echo', { recursive: true })
  await writeFile('artifacts/ssh-echo/report.json', JSON.stringify(report, null, 2))
} finally {
  await session?.close(); peer?.end()
  docker?.stdin.end()
  try { execFileSync('docker', ['rm', '-f', name], { windowsHide: true, stdio: 'ignore' }) } catch { /* --rm may have already removed it */ }
  docker?.kill()
  await new Promise(r => server.close(r))
}
