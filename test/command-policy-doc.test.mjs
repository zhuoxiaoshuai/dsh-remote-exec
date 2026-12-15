import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileCommandPolicy, decideCommand } from '../src/command-policy.ts'

const policy = compileCommandPolicy()
const doc = readFileSync(new URL('../docs/command-policy.md', import.meta.url), 'utf8')
const block = doc.split('```policy-matrix')[1]?.split('```')[0]

test('docs/command-policy.md should carry a policy matrix', () => {
  assert.ok(block, '缺少 ```policy-matrix 代码块')
  assert.ok(block.split('\n').filter(line => /^(?:run|deny)\s*=>/.test(line)).length >= 20)
})

test('every row of the documented policy matrix should match the implementation', () => {
  const rows = (block ?? '').split('\n').filter(line => /^(?:run|deny)\s*=>/.test(line))
  for (const row of rows) {
    const [verdict, raw] = row.split(/\s*=>\s*/, 2)
    // 文档里用 \n 表示真正的换行，避免把多行命令写成多行表格；其余反斜杠原样保留。
    const command = raw.replace(/\\n/g, '\n')
    assert.equal(decideCommand(command, policy), verdict.trim(), row)
  }
})