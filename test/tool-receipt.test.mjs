/**
 * 回执形状：成功、非零退出、未执行、被拒绝四条路径以前字段集合各不相同，
 * 调用方每次都要重新理解「这次到底跑没跑」。这里把四条放在一起断言。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { shellCommandProblem } from '../src/pty-marker.ts'
import { toolFailure } from '../src/receipt.ts'
import { searchServices } from '../src/service-search.ts'
import { toExecResult } from '../src/tools.ts'

test('heredoc 给出可直接执行的替代写法', () => {
  const problem = shellCommandProblem('cat <<EOF\nline one\nline two\nEOF')
  assert.equal(problem.code, 'UNSUPPORTED_COMMAND')
  assert.equal(problem.reason, 'heredoc')
  assert.equal(problem.alternative.kind, 'command')
  assert.equal(problem.alternative.command, "printf '%s\\n' 'line one' 'line two'")
  // 文案前缀保持不变：日志与既有断言依赖它。
  assert.match(problem.message, /^UNSUPPORTED_COMMAND: /)
})

test('less/top 给出等价非交互写法，vi 只能开终端', () => {
  assert.equal(shellCommandProblem('less file').alternative.command, 'less -F file')
  assert.equal(shellCommandProblem('top').alternative.command, 'top -b -n 1')
  const editor = shellCommandProblem('vi x')
  assert.equal(editor.reason, 'screen-program')
  assert.equal(editor.alternative.kind, 'terminal')
})

test('尾部管道给出截断后的命令，未闭合引号必须开终端', () => {
  const pipe = shellCommandProblem('ls |')
  assert.equal(pipe.reason, 'trailing-operator')
  assert.equal(pipe.alternative.command, 'ls')

  const quote = shellCommandProblem('echo "abc')
  assert.equal(quote.reason, 'unterminated-quote')
  assert.equal(quote.alternative.kind, 'terminal')
  assert.deepEqual(quote.alternative.args, { action: 'start', command: 'echo "abc' })
})

test('exec 结果带 ok/code/sent/layer', () => {
  const success = toExecResult('svc', { output: 'done', exitCode: 0 })
  assert.equal(success.ok, true)
  assert.equal(success.sent, true)
  assert.equal(success.layer, 'upstream')
  assert.equal(success.code, undefined)

  const failed = toExecResult('svc', { output: '', exitCode: 1 })
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'EXIT_NONZERO')
  assert.equal(failed.sent, true)
})

test('未派发的失败不能谎报 sent', () => {
  // 批量路径会把「连接失败」这类根本没下发的错误送进 toExecResult。
  const refused = Object.assign(new Error('connect ECONNREFUSED'), {})
  const result = toExecResult('svc', refused)
  assert.equal(result.ok, false)
  assert.equal(result.sent, false)
  assert.equal(result.layer, 'transport')
  assert.match(result.instruction, /未下发/)
})

test('已派发但没拿到终态：sent 为 true，提示可能部分执行', () => {
  const timeout = Object.assign(new Error('timed out'), { partialOutput: 'partial output' })
  const result = toExecResult('svc', timeout)
  assert.equal(result.sent, true)
  assert.equal(result.layer, 'transport')
  assert.match(result.instruction, /部分执行/)
})

test('兜底失败回执不再只有 error', () => {
  const receipt = toolFailure(
    Object.assign(new Error('boom'), {
      code: 'UNSUPPORTED_COMMAND',
      reason: 'heredoc',
      alternative: { kind: 'terminal', args: { action: 'start', command: 'cat' }, note: 'x' },
    }),
    { service: 'svc' },
  )
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'UNSUPPORTED_COMMAND')
  assert.equal(receipt.sent, false)
  assert.equal(receipt.serviceId, 'svc')
  assert.equal(receipt.reason, 'heredoc')
  assert.ok(receipt.alternative)
  assert.match(receipt.instruction, /alternative/)
})

test('remote_services 摘要带 writable 并去掉大字段', () => {
  const rows = [
    {
      id: 'a',
      status: 'online',
      control: { mode: 'human', version: 1, needsRead: false },
      log: { text: 'x'.repeat(1000) },
      forwards: [{ localPort: 1 }],
      trustChallenge: { challengeId: 'c' },
    },
    { id: 'b', status: 'online', control: { mode: 'idle', version: 1, needsRead: true } },
  ]
  const found = searchServices(rows)
  assert.equal(found.total, 2)
  assert.equal(found.truncated, false)
  // 用户正在操作的终端不能直接被下命令，这一位要显式给出来。
  assert.equal(found.services[0].writable, false)
  assert.equal(found.services[1].writable, true)
  assert.equal(found.services[0].log, undefined)
  assert.equal(found.services[0].forwards, undefined)
  assert.equal(found.services[0].trustChallenge, undefined)
})

test('remote_services 超过上限时标截断', () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({ id: `s${index}`, status: 'online' }))
  const found = searchServices(rows)
  assert.equal(found.total, 25)
  assert.equal(found.truncated, true)
  assert.equal(found.services.length, 20)
})
