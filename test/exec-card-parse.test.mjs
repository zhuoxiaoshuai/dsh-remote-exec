import test from 'node:test'
import assert from 'node:assert/strict'
import { argumentsOf, folded, metaOf, receiptOf, resultTextOf } from '../src/client/exec-card-parse.ts'

test('argumentsOf prefers the settled node args field the host actually uses', () => {
  // 宿主 tool-call-model 的读法是 block.args，不是 block.arguments。
  assert.deepEqual(argumentsOf({ phase: 'result', args: { command: 'ls -la /', purpose: '看根目录' } }), { command: 'ls -la /', purpose: '看根目录' })
  assert.deepEqual(argumentsOf({ phase: 'start', args: { command: 'uptime' } }), { command: 'uptime' })
})

test('argumentsOf still reads a streaming JSON fragment and declines partial ones', () => {
  assert.deepEqual(argumentsOf({ call: { argsRaw: '{"command":"df -h"}' } }), { command: 'df -h' })
  assert.equal(argumentsOf({ argsRaw: '{"command":"ls' }), undefined)
  assert.deepEqual(argumentsOf({ arguments: { command: 'ls' } }), { command: 'ls' })
  assert.equal(argumentsOf(null), undefined)
})

test('metaOf reads the durable presentation meta and ignores an empty projection', () => {
  assert.deepEqual(metaOf({ meta: { ok: false, exitCode: 1, output: 'boom' } }), { ok: false, exitCode: 1, output: 'boom' })
  assert.deepEqual(metaOf({ meta: { ok: true, exitCode: 0 } }), { ok: true, exitCode: 0 })
  // remote_services 这类没有输出的工具，投影是 {ok:false}：不足以画卡片，回退到正文解析。
  assert.equal(metaOf({ meta: { ok: false } }), undefined)
  assert.equal(metaOf({}), undefined)
  assert.equal(metaOf(null), undefined)
})

test('resultTextOf accepts every settled-node shape a replay may carry', () => {
  assert.equal(resultTextOf({ content: [{ type: 'text', text: 'ok' }] }), 'ok')
  assert.equal(resultTextOf({ result: { content: [{ type: 'text', text: 'nested' }] } }), 'nested')
  assert.equal(resultTextOf({ text: 'plain' }), 'plain')
  assert.equal(resultTextOf({ content: [] }), '')
  assert.equal(resultTextOf(undefined), '')
})

test('receiptOf only accepts the receipt object, never a help document', () => {
  assert.deepEqual(receiptOf('{"ok":true,"exitCode":0}'), { ok: true, exitCode: 0 })
  assert.equal(receiptOf('# remote_exec\n调用细则'), undefined)
  assert.equal(receiptOf('{"ok":true'), undefined)
  assert.equal(receiptOf('[1,2,3]'), undefined)
})

test('folded keeps short output intact and reports how much it hid', () => {
  assert.deepEqual(folded('a\nb', 6, 8_000), { text: 'a\nb', hidden: 0 })
  const long = folded('1\n2\n3\n4\n5\n6\n7\n8', 6, 8_000)
  assert.equal(long.text, '1\n2\n3\n4\n5\n6')
  assert.equal(long.hidden, 2)
})

test('folded caps a single oversized line without splitting it', () => {
  const result = folded('x'.repeat(100), 6, 20)
  assert.equal(result.text.length, 20)
  assert.equal(result.hidden, 0)
})
