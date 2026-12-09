/**
 * 文档与源码的单源守卫。
 *
 * 只做两件可机械判定的事：
 *  1. `src/tools.ts` 注册的每个工具都必须出现在两份 README 的工具表里，反向多余项也算失败；
 *  2. README 的「限制」章节不能声明某个能力「没有」，而源码里该能力已经存在。
 *
 * 纯文本比对，不依赖宿主与渲染，因此可以和 `pnpm test` 一起跑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const readSource = file => readFileSync(join(ROOT, file), 'utf8')
const readReadme = file => readFileSync(join(ROOT, file), 'utf8')

/** 注册表里真实存在的工具名。 */
const registered = [...readSource('src/tools.ts').matchAll(/register\('([a-z][a-z0-9_]*)'/g)].map(match => match[1])

/** 取出 README 工具表里的 `| \`tool\` |` 行。 */
function tabulated(readme) {
  const text = readReadme(readme)
  const start = Math.max(text.indexOf('## 工具'), text.indexOf('## Tools'))
  if (start < 0) throw new Error(`${readme}: 找不到工具表章节`)
  const end = text.indexOf('\n## ', start + 1)
  const section = end < 0 ? text.slice(start) : text.slice(start, end)
  return [...section.matchAll(/^\| `([a-z][a-z0-9_]*)`/gm)].map(match => match[1])
}

test('两份 README 的工具表与 register 调用一一对应', () => {
  for (const readme of ['README.md', 'README.zh.md']) {
    const listed = tabulated(readme)
    assert.deepEqual(registered.filter(name => !listed.includes(name)), [], `${readme} 缺工具`)
    assert.deepEqual(listed.filter(name => !registered.includes(name)), [], `${readme} 列了未注册的工具`)
  }
})

/**
 * README 说「没有 X」时，源码里 X 的能力必须真的不存在。
 * implemented() 返回 true 表示该能力已实现，此时 README 出现对应否定句即失败。
 */
const NEGATED_CLAIMS = [
  {
    label: 'SFTP',
    claim: /没有\s*SFTP|No SFTP/i,
    implemented: () => readSource('src/files/ssh.ts').includes('createReadStream'),
  },
  {
    label: '跳板机',
    claim: /没有跳板机|no jump host|No jump host/i,
    implemented: () => /jump\.host|jumpHost/.test(readSource('src/service.ts')),
  },
  {
    label: '带口令私钥',
    claim: /不能解开加密私钥|cannot unlock encrypted keys/i,
    implemented: () => /passphrase/.test(readSource('src/service.ts')) && /privateKeys/.test(readSource('src/service.ts')),
  },
]

test('README 的限制清单不否认已实现的能力', () => {
  for (const readme of ['README.md', 'README.zh.md']) {
    const text = readReadme(readme)
    const start = Math.max(text.indexOf('## 限制'), text.indexOf('## Limits'))
    assert.notEqual(start, -1, `${readme}: 找不到限制章节`)
    const end = text.indexOf('\n## ', start + 1)
    const section = end < 0 ? text.slice(start) : text.slice(start, end)
    const offenders = NEGATED_CLAIMS
      .filter(item => item.implemented() && item.claim.test(section))
      .map(item => `${readme}: 声明没有 ${item.label}，但源码已实现`)
    assert.deepEqual(offenders, [])
  }
})

test('上下文预算文档覆盖全部注册工具', () => {
  const doc = readReadme('docs/context-budget.md')
  const missing = registered.filter(name => !doc.includes(`\`${name}\``))
  assert.deepEqual(missing, [], `docs/context-budget.md 缺工具: ${missing.join(', ')}`)
})
