import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { PtyMarker, closeShellCommand } from '../src/pty-marker.ts'
import { TRUNCATED_MARKER } from '../src/adapter.ts'

test('closeShellCommand keeps ordinary commands and their quoting untouched', () => {
  for (const command of ['ls -la', "grep '#x' file", 'echo "a # b"', 'echo $#', 'echo ${#name}', 'echo a#b', 'find . -exec ls {} \\;', 'echo \\#x']) {
    assert.deepEqual(closeShellCommand(command), { body: command, separator: ' ; ' }, command)
  }
})

test('closeShellCommand removes what would swallow or break the end marker', () => {
  assert.deepEqual(closeShellCommand('ls # list files'), { body: 'ls', separator: ' ; ' })
  assert.deepEqual(closeShellCommand('ls;# trailing'), { body: 'ls', separator: ' ; ' })
  assert.deepEqual(closeShellCommand('ls ; ;'.replace(' ;', '')), { body: 'ls', separator: ' ; ' })
  assert.deepEqual(closeShellCommand('ls;  '), { body: 'ls', separator: ' ; ' })
  assert.deepEqual(closeShellCommand('# only a comment'), { body: ':', separator: ' ; ' })
  assert.deepEqual(closeShellCommand('sleep 1 &'), { body: 'sleep 1 &', separator: ' ' })
  // Multiline bodies start the marker on a fresh line so comments/heredocs cannot swallow it.
  assert.deepEqual(closeShellCommand('echo a # one\necho b'), { body: 'echo a # one\necho b', separator: '\n' })
  assert.deepEqual(closeShellCommand('echo a\necho b # two'), { body: 'echo a\necho b', separator: '\n' })
  // An unterminated quote is not rewritten.
  assert.deepEqual(closeShellCommand("echo 'x # y"), { body: "echo 'x # y", separator: ' ; ' })
})

test('markers are unpredictable, fixed-length and never collide with the echoed wrapper', async () => {
  const seen = new Set()
  for (let round = 0; round < 50; round++) {
    let wrapper = ''
    const marker = new PtyMarker(data => { wrapper = data })
    const pending = marker.exec('true')
    const id = /__DSH_BEG_%s__\\n' ([0-9a-f]{16});/.exec(wrapper)?.[1]
    assert.ok(id, wrapper)
    seen.add(id)
    // The echo of the wrapper itself must not complete the execution.
    marker.feed(wrapper.replace(/\r$/, '\r\n'))
    marker.feed(`__DSH_BEG_${id}__\r\nok\r\n__DSH_END_${id}__0__\r\n`)
    assert.deepEqual(await pending, { output: 'ok', exitCode: 0, truncated: false })
  }
  assert.equal(seen.size, 50)
})

test('a truncated window that lost the begin marker keeps its whole tail', async () => {
  let wrapper = ''
  const marker = new PtyMarker(data => { wrapper = data })
  const pending = marker.exec('yes', { maxOutputChars: 100 })
  const id = /__DSH_BEG_%s__\\n' (\w+);/.exec(wrapper)[1]
  marker.feed(`__DSH_BEG_${id}__\n`)
  marker.feed('x'.repeat(5000))
  marker.feed(`\nTAIL-0123456789-0123456789-END\n__DSH_END_${id}__7__\n`)
  const outcome = await pending
  assert.equal(outcome.exitCode, 7)
  assert.equal(outcome.truncated, true)
  assert.ok(outcome.output.length <= 100)
  assert.match(outcome.output, /^x+/)
})

test('a truncated window keeps the newest lines at the tail', async () => {
  let wrapper = ''
  const marker = new PtyMarker(data => { wrapper = data })
  const pending = marker.exec('yes', { maxOutputChars: 100 })
  const id = /__DSH_BEG_%s__\\n' (\w+);/.exec(wrapper)[1]
  marker.feed(`__DSH_BEG_${id}__\n`)
  marker.feed('x'.repeat(5000))
  marker.feed(`\nFINAL-ERROR-LINE\n__DSH_END_${id}__2__\n`)
  const outcome = await pending
  assert.equal(outcome.exitCode, 2)
  assert.ok(outcome.output.endsWith('FINAL-ERROR-LINE'))
  assert.equal(outcome.output.split(TRUNCATED_MARKER).length, 2)
})

test('the end marker is handled before a large trailing output burst is truncated', async () => {
  let wrapper = ''
  const marker = new PtyMarker(data => { wrapper = data })
  const pending = marker.exec('yes', { maxOutputChars: 100 })
  const id = /__DSH_BEG_%s__\\n' (\w+);/.exec(wrapper)[1]
  marker.feed(`__DSH_BEG_${id}__\n${'x'.repeat(5000)}\n__DSH_END_${id}__7__\n${'z'.repeat(100_000)}`)
  const outcome = await pending
  assert.equal(outcome.exitCode, 7)
  assert.equal(outcome.truncated, true)
  assert.ok(outcome.output.length <= 100)
})

test('a real shell prints the end marker after comments, semicolons and background jobs', { skip: process.platform === 'win32' }, async () => {
  const shell = spawn('bash', ['--norc', '--noprofile'], { stdio: ['pipe', 'pipe', 'pipe'] })
  try {
    const marker = new PtyMarker(data => shell.stdin.write(data.replace(/\r/g, '\n')))
    shell.stdout.on('data', chunk => marker.feed(chunk.toString()))
    shell.stderr.on('data', chunk => marker.feed(chunk.toString()))
    const run = command => marker.exec(command, { timeoutMs: 5000 })
    assert.deepEqual(await run('echo hi # explain'), { output: 'hi', exitCode: 0, truncated: false })
    assert.deepEqual(await run('echo one;'), { output: 'one', exitCode: 0, truncated: false })
    assert.equal((await run('# nothing to do')).exitCode, 0)
    assert.equal((await run('sleep 0 &')).exitCode, 0)
    assert.deepEqual(await run("echo 'a # b' \"c # d\""), { output: 'a # b c # d', exitCode: 0, truncated: false })
    assert.deepEqual(await run('false # failing'), { output: '', exitCode: 1, truncated: false })
    assert.deepEqual(await run('echo a # one\necho b # two'), { output: 'a\nb', exitCode: 0, truncated: false })
    assert.deepEqual(await run("cat <<'EOF'\nheredoc body\nEOF"), { output: 'heredoc body', exitCode: 0, truncated: false })
  } finally {
    shell.kill()
  }
})

test('long output carries line and error counts in the outcome', async () => {
  let wrapper = ''
  const marker = new PtyMarker(data => { wrapper = data })
  const pending = marker.exec('make')
  const id = /__DSH_BEG_%s__\\n' (\w+);/.exec(wrapper)[1]
  marker.feed(`__DSH_BEG_${id}__\n`)
  marker.feed('start\n')
  marker.feed('Error: disk full\n')
  marker.feed('tail\n')
  marker.feed('filler\n'.repeat(30))
  marker.feed(`__DSH_END_${id}__1__\n`)
  const outcome = await pending
  assert.equal(outcome.exitCode, 1)
  assert.equal(outcome.stats.lines, 33)
  assert.equal(outcome.stats.errorHits, 1)
  assert.deepEqual(outcome.stats.errorSamples, ['Error: disk full'])
})

test('short output omits statistics', async () => {
  let wrapper = ''
  const marker = new PtyMarker(data => { wrapper = data })
  const pending = marker.exec('echo')
  const id = /__DSH_BEG_%s__\\n' (\w+);/.exec(wrapper)[1]
  marker.feed(`__DSH_BEG_${id}__\n`)
  marker.feed('a\nb\n')
  marker.feed(`__DSH_END_${id}__0__\n`)
  const outcome = await pending
  assert.equal(outcome.stats, undefined)
})

test('a truncated failure keeps its error lines after the discarded middle', async () => {
  let wrapper = ''
  const marker = new PtyMarker(data => { wrapper = data })
  const pending = marker.exec('make', { maxOutputChars: 600 })
  const id = /__DSH_BEG_%s__\\n' (\w+);/.exec(wrapper)[1]
  marker.feed(`__DSH_BEG_${id}__\n`)
  // 错误行在开头，窗口滑动后会从保留区消失，只能靠统计样本带回来。
  marker.feed('Error: boom happened\n')
  marker.feed('filler line\n'.repeat(400))
  marker.feed('done\n')
  marker.feed(`__DSH_END_${id}__2__\n`)
  const outcome = await pending
  assert.equal(outcome.truncated, true)
  assert.match(outcome.output, /\[error lines\]/)
  assert.match(outcome.output, /Error: boom happened/)
})

test('a zero-error summary line is not counted as an error', async () => {
  let wrapper = ''
  const marker = new PtyMarker(data => { wrapper = data })
  const pending = marker.exec('check')
  const id = /__DSH_BEG_%s__\\n' (\w+);/.exec(wrapper)[1]
  marker.feed(`__DSH_BEG_${id}__\n`)
  marker.feed('ok\n'.repeat(25))
  marker.feed('all checks passed, 0 errors\n')
  marker.feed(`__DSH_END_${id}__0__\n`)
  const outcome = await pending
  assert.equal(outcome.stats.errorHits, 0)
  assert.deepEqual(outcome.stats.errorSamples, [])
})
