import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'

function fixture(t) {
  let connects = 0
  const adapter = { kind: 'precheck', async connect() { connects++; return fakeSession() } }
  const service = new RemoteExecService(createContext(), { adapters: [adapter] })
  service.ensureState({ id: 'a', endpoint: 'mock://a', adapter: 'precheck' })
  t.after(() => service.dispose())
  return { service, connects: () => connects }
}

test('should reject an unterminated quote before creating an operation receipt when exec is called', async t => {
  const { service, connects } = fixture(t)
  await assert.rejects(service.exec('a', 'echo "abc', { source: 'agent' }), /UNSUPPORTED_COMMAND/)
  assert.equal(connects(), 0)
  assert.equal((await service.operationRecords('a')).length, 0)
})

test('should reject a trailing pipe and a trailing && when the command does not parse', async t => {
  const { service } = fixture(t)
  await assert.rejects(service.exec('a', 'ls |', { source: 'agent' }), /remote_terminal start/)
  await assert.rejects(service.exec('a', 'ls &&', { source: 'agent' }), /remote_terminal start/)
})

test('should reject a heredoc when exec is one-shot', async t => {
  const { service } = fixture(t)
  await assert.rejects(service.exec('a', 'cat <<EOF\nx\nEOF', { source: 'agent' }), /标准输入/)
})

test('should reject bare cat and read when they would block on stdin', async t => {
  const { service } = fixture(t)
  await assert.rejects(service.exec('a', 'cat', { source: 'agent' }), /UNSUPPORTED_COMMAND/)
  await assert.rejects(service.exec('a', 'read x', { source: 'agent' }), /UNSUPPORTED_COMMAND/)
})

test('should allow cat with a file argument and allow a single trailing &', async t => {
  const { service, connects } = fixture(t)
  assert.equal((await service.exec('a', 'cat /etc/hostname', { source: 'agent' })).exitCode, 0)
  assert.equal((await service.exec('a', 'sleep 1 &', { source: 'agent' })).exitCode, 0)
  assert.equal(connects(), 1)
})

test('should not apply the check to interactive starts', async t => {
  const { service } = fixture(t)
  const outcome = await service.exec('a', 'cat', { source: 'agent', interactive: true })
  assert.equal(outcome.exitCode, 0)
})

test('should keep allowing heredoc when it is redirected from a file', async t => {
  const { service } = fixture(t)
  assert.equal((await service.exec('a', 'cat <<< "x"', { source: 'agent' })).exitCode, 0)
})

test('should allow quoted shifts, ANSI-C quotes, redirects and batch flags when the agent runs them', async t => {
  const { service } = fixture(t)
  const allowed = [
    'git commit -m "fix << parser"',
    'python3 -c "print(1<<3)"',
    'echo $((1<<3))',
    'read x < file',
    'read -r line < /etc/hostname',
    'read x <<< "hello"',
    "printf '%s\\n' $'it\\'s'",
    'top -b -n 1',
    'less -F file',
    'cat -n /etc/hostname',
  ]
  for (const command of allowed) {
    const outcome = await service.exec('a', command, { source: 'agent' })
    assert.equal(outcome.exitCode, 0, command)
  }
})

test('should still reject cat options, bare screen programs and a dangling heredoc when the agent runs them', async t => {
  const { service } = fixture(t)
  await assert.rejects(service.exec('a', 'cat -n', { source: 'agent' }), /UNSUPPORTED_COMMAND/)
  await assert.rejects(service.exec('a', 'top', { source: 'agent' }), /UNSUPPORTED_COMMAND/)
  await assert.rejects(service.exec('a', 'less file', { source: 'agent' }), /UNSUPPORTED_COMMAND/)
  await assert.rejects(service.exec('a', 'read x', { source: 'agent' }), /UNSUPPORTED_COMMAND/)
  await assert.rejects(service.exec('a', 'cat <<EOF\nx\nEOF', { source: 'agent' }), /heredoc|标准输入/)
})

test('should allow quoted file paths for cat and sort', async t => {
  const { service } = fixture(t)
  const allowed = ['cat "my file.txt"', "cat '/etc/hostname'", 'sort "my file"', "sort 'my file'", 'cat "a b" /etc/hostname']
  for (const command of allowed) {
    assert.equal((await service.exec('a', command, { source: 'agent' })).exitCode, 0, command)
  }
})

test('should reject pipelines and filters that still read the terminal stdin', async t => {
  const { service } = fixture(t)
  for (const command of ['cat | grep foo', 'tee', 'tee -a /tmp/x.log', 'sort']) {
    await assert.rejects(service.exec('a', command, { source: 'agent' }), /UNSUPPORTED_COMMAND/, command)
  }
  for (const command of ['cat /etc/hostname | grep foo', 'echo x | tee /tmp/x.log', 'echo x | sort', 'sort /etc/hostname']) {
    assert.equal((await service.exec('a', command, { source: 'agent' })).exitCode, 0, command)
  }
})

test('should not block a command the user started from the batch panel', async t => {
  const { service } = fixture(t)
  // 批量面板（terminal-batch）用 source:'user' 下发，不能套用一次性 AI 命令的拦截。
  assert.equal((await service.exec('a', 'read x', { source: 'user' })).exitCode, 0)
  assert.equal((await service.exec('a', 'top', { source: 'user' })).exitCode, 0)
})
