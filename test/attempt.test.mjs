import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ATTEMPT_PREVIEW_LIMIT, EMPTY_PAYLOAD_PREVIEW, buildAttempt, canonicalPayload } from '../src/attempt.ts'

const contract = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', 'contracts', 'attempt.contract.json'), 'utf8'),
)

const sample = buildAttempt({
  method: 'SHELL',
  target: 'root@10.56.208.137:22',
  body: 'ls -al /tmp',
  sent: true,
  layer: 'upstream',
})

test('attempt 形状与根契约一致', () => {
  assert.deepEqual(Object.keys(sample).sort(), [...contract.keys].sort())
  assert.ok(contract.layers.includes(sample.layer))
  assert.match(sample.digest, new RegExp(contract.digestPattern))
  assert.ok(contract.legal.some(item => item.sent === sample.sent && item.layer === sample.layer))
  assert.ok(sample.preview.length <= contract.previewMax)
  assert.equal(contract.previewMax, ATTEMPT_PREVIEW_LIMIT)
  assert.equal(contract.emptyPreview, EMPTY_PAYLOAD_PREVIEW)
})

test('空载荷使用固定占位且字节数为 0', () => {
  const empty = buildAttempt({ method: 'SHELL', target: 'root@h:22', body: null, sent: false, layer: 'validate' })
  assert.equal(empty.preview, contract.emptyPreview)
  assert.equal(empty.bytes, 0)
})

test('digest 稳定且与 header 顺序无关', () => {
  const first = canonicalPayload({ method: 'SHELL', target: 'h', headers: { b: '2', a: '1' }, body: 'z' })
  const second = canonicalPayload({ method: 'SHELL', target: 'h', headers: { a: '1', b: '2' }, body: 'z' })
  assert.equal(first, second)
})

test('bytes 按 UTF-8 计算，不受 preview 截断影响', () => {
  const chinese = buildAttempt({ method: 'SHELL', target: 'h', body: '中文', sent: true, layer: 'upstream' })
  assert.equal(chinese.bytes, 6)
  const long = buildAttempt({ method: 'SHELL', target: 'h', body: 'x'.repeat(4096), sent: true, layer: 'upstream' })
  assert.equal(long.bytes, 4096)
  assert.equal(long.preview.length, ATTEMPT_PREVIEW_LIMIT)
})

test('preview 不回显命令行口令', () => {
  const attempt = buildAttempt({
    method: 'SHELL',
    target: 'h',
    body: 'mysql -uroot -psecret123 -e "select 1"',
    sent: true,
    layer: 'upstream',
  })
  assert.ok(!attempt.preview.includes('secret123'))
})
