/**
 * 日志聚合查询：命令构造必须可安全拼接用户输入，解析必须给出「命中多少」而不只是几行样本。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLogCommand, parseLogOutput, shellQuote, LOG_MISSING_MARKER } from '../src/log-query.ts'

test('should never terminate the shared interactive shell when the log is missing or present', () => {
  // 这条命令跑在用户的常驻 shell 里：任何 exit 都会把人正在用的终端一起关掉。
  const command = buildLogCommand({ path: '/var/log/a.log', grep: 'x' }).command
  assert.equal(/\bexit\b/.test(command), false)
  assert.match(command, /if \[ ! -f "\$f" \]; then/)
})

test('should single-quote user input when the watch expression contains a quote', () => {
  assert.equal(shellQuote("a'b"), `'a'\\''b'`)
})

test('should reject newline in path or grep when the input could break out of the command', () => {
  assert.throws(() => buildLogCommand({ path: '/var/log/a.log\nrm -rf /' }), /换行/)
  assert.throws(() => buildLogCommand({ path: '/var/log/a.log', grep: 'x\ny' }), /换行/)
})

test('should cap scan lines and samples when the caller asks for huge values', () => {
  const built = buildLogCommand({ path: '/var/log/a.log', scanLines: 9_999_999, maxSamples: 999 })
  assert.equal(built.scanLines, 200_000)
  assert.equal(built.maxSamples, 50)
  assert.match(built.command, /tail -n 200000/)
  assert.match(built.command, /tail -n 50/)
})

test('should OR grep and level together when both are provided', () => {
  const built = buildLogCommand({ path: '/var/log/a.log', grep: 'apply', level: 'ERROR' })
  assert.ok(built.command.includes(`'apply|\\bERROR\\b'`))
})

test('should report a missing log file instead of pretending zero matches', () => {
  assert.deepEqual(parseLogOutput(`${LOG_MISSING_MARKER}\n`, 5), { missing: true })
})

test('should return the match count and at most maxSamples samples when the log has many hits', () => {
  const output = ['__DSH_LOGMETA__42__', 'line-1', 'line-2', 'line-3'].join('\n')
  const parsed = parseLogOutput(output, 2)
  assert.equal(parsed.matches, 42)
  assert.deepEqual(parsed.samples, ['line-1', 'line-2'])
  assert.equal(parsed.samplesTruncated, true)
})

test('should reject output without the count marker when the remote command did not run', () => {
  assert.throws(() => parseLogOutput('grep: command not found', 5), /LOG_OUTPUT_UNRECOGNIZED/)
})

test('should clamp an over-long sample by bytes so one stack trace cannot fill the context', () => {
  const output = ['__DSH_LOGMETA__1__', 'x'.repeat(1000)].join('\n')
  const parsed = parseLogOutput(output, 5)
  assert.ok(Buffer.byteLength(parsed.samples[0], 'utf8') <= 200)
  assert.match(parsed.samples[0], /…$/)
})

test('should keep the whole receipt under 2 KB when five samples are 300 Chinese characters', () => {
  const line = '数据库写入失败：连接中断，结果未知'.repeat(18).slice(0, 300)
  const output = ['__DSH_LOGMETA__5__', ...Array.from({ length: 5 }, () => line)].join('\n')
  const parsed = parseLogOutput(output, 5)
  assert.equal(parsed.samples.length, 5)
  for (const sample of parsed.samples) {
    assert.ok(Buffer.byteLength(sample, 'utf8') <= 200, `sample ${Buffer.byteLength(sample, 'utf8')}`)
    // 按字节裁剪不能切断中文字符，否则会解码出替换字符。
    assert.equal(sample.includes('\uFFFD'), false)
  }
  const receipt = JSON.stringify({ serviceId: 'npl-dev', matches: parsed.matches, samples: parsed.samples, scanLines: 5000, samplesTruncated: true })
  assert.ok(Buffer.byteLength(receipt, 'utf8') <= 2_048, `receipt ${Buffer.byteLength(receipt, 'utf8')}`)
})
