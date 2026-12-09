/**
 * 架构规则的可执行版本。
 *
 * 这里不测行为，只测「依赖方向」。规则写进测试而不是文档，
 * 是因为文档不会在 PR 里失败，测试会。
 *
 * 规则：
 *  A. foundation / files / client 不得值导入 service.ts（编排层只能被应用层依赖）。
 *  B. client 半不得引入 host 专属运行时依赖（node:/ssh2/ws）。
 *  C. contracts.ts 必须保持零运行时导入（否则契约层会重新长出依赖边）。
 *  D. service.ts 不得依赖 client 半（宿主不得引用浏览器实现）。
 *  E. 除对外面（入口/工具面/可视化/宿主路由/覆盖层 API）外，连 `import type` 也不得引用 service.ts。
 *  F. 执行辅助与文件传输层不得出现 RemoteExecService（必须用自己的 port）。
 *  G. service.ts 不超过 1200 行：它只做装配，领域逻辑住在 connections/ 与 foundation/。
 *
 * 判定方式：先把 `import type` / `export type ... from` 整条语句剥掉，
 * 剩下的任何 *value* 导入都会保留下来，从而不会被多行 import 骗过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))

const stripTypeOnly = text => text.replace(/^(?:import|export)\s+type\s+[\s\S]*?from\s+'[^']+'\s*/gm, '')

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    // `__` 前缀是临时探针/夹具约定：它们本来就要故意违反规则，不能算进工作区真实依赖。
    if (entry.name.startsWith('__')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return walk(path)
    return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [path] : []
  })
}

const files = walk(SRC)
const rel = path => relative(SRC, path).replace(/\\/g, '/')
const runtimeOf = path => stripTypeOnly(readFileSync(path, 'utf8'))

/**
 * 返回命中的导入语句（多行也完整抓出）；默认剥掉类型导入，includeTypeOnly 时保留。
 * predicate 收到原始说明符与解析后的仓库内路径——只看说明符字符串会把
 * `./service.ts`（同目录的另一个 service）误判成顶层 service.ts。
 */
function importsOf(path, predicate, includeTypeOnly = false) {
  const text = includeTypeOnly ? readFileSync(path, 'utf8') : runtimeOf(path)
  const hits = []
  const statement = /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{},\s$]+?\s+from\s+)?'([^']+)'/g
  for (const match of text.matchAll(statement)) {
    const spec = match[1]
    const resolved = spec.startsWith('.') ? relative(SRC, resolve(dirname(path), spec)).replace(/\\/g, '/') : spec
    if (!predicate(spec, resolved)) continue
    hits.push(match[0].replace(/\s+/g, ' ').slice(0, 160))
  }
  return hits
}

const SERVICE_SPEC = (spec, resolved) => resolved === 'service.ts'

test('foundation / files / client 只允许类型依赖 service.ts', () => {
  const offenders = []
  for (const path of files) {
    const name = rel(path)
    if (!/^(foundation|files|client)\//.test(name)) continue
    for (const hit of importsOf(path, SERVICE_SPEC)) offenders.push(`${name}: ${hit}`)
  }
  assert.deepEqual(offenders, [], '这些文件值导入了编排层：改为 import type，或改用 contracts.ts')
})

test('client 半不引入 host 专属运行时依赖', () => {
  const offenders = []
  for (const path of files) {
    const name = rel(path)
    if (!name.startsWith('client/')) continue
    for (const hit of importsOf(path, spec => /^node:|^ssh2$|^ws$/.test(spec))) offenders.push(`${name}: ${hit}`)
  }
  assert.deepEqual(offenders, [], '浏览器半会被打进 CJS factory，不能引用 node 内置模块或 host 运行时依赖')
})

test('contracts.ts 保持零运行时导入', () => {
  const runtime = runtimeOf(join(SRC, 'contracts.ts'))
  const hits = [...runtime.matchAll(/\bimport\s+(?:[\w*{},\s$]+?\s+from\s+)?'([^']+)'/g)].map(m => m[0].replace(/\s+/g, ' '))
  assert.deepEqual(hits, [], '契约层一旦出现值导入，就会重新与实现层形成运行图依赖')
})

test('宿主编排层不依赖浏览器半', () => {
  const offenders = importsOf(join(SRC, 'service.ts'), spec => spec.startsWith('./client/'))
  assert.deepEqual(offenders, [], 'service.ts 不应依赖 client/ 下的实现')
})

/**
 * 规则 E：编排层只能被「对外面」引用，且类型引用也算。
 *
 * 之前的规则会先剥掉 `import type`，于是 exec-engine / batch-execution 以
 * `import type { ExecOptions } from './service.ts'` 反向依赖编排层时测试仍然通过。
 * 白名单是真正需要完整编排 API 的模块：入口、工具面、可视化、宿主路由与覆盖层 API。
 */
const SERVICE_IMPORTERS = ['index.ts', 'tools.ts', 'visualization.ts', 'overlay-api.ts']

test('只有对外面可以引用 service.ts（类型引用同样禁止）', () => {
  const offenders = []
  for (const path of files) {
    const name = rel(path)
    if (name === 'service.ts') continue
    if (SERVICE_IMPORTERS.includes(name) || name.startsWith('host/') || name.startsWith('client/') || name.startsWith('window/')) continue
    for (const hit of importsOf(path, SERVICE_SPEC, true)) offenders.push(`${name}: ${hit}`)
  }
  assert.deepEqual(offenders, [], '执行/传输/基础设施层不得引用编排层：改用 contracts.ts 或声明自己的 port')
})

/** 规则 G：编排层只做装配；超过上限说明又有领域逻辑堆回来了。 */
test('service.ts 保持装配层体量（不超过 1200 行）', () => {
  const lines = readFileSync(join(SRC, 'service.ts'), 'utf8').trimEnd().split('\n').length
  assert.ok(lines <= 1200, `service.ts 现有 ${lines} 行：把新的领域逻辑放进 connections/ 或 foundation/，不要在编排层继续堆`)
})

/** 规则 F：这些模块必须只认识自己的 port，出现编排层类名即失败。 */
test('执行辅助与文件传输层不认识 RemoteExecService', () => {
  const offenders = []
  for (const name of ['exec-engine.ts', 'batch-execution.ts', 'terminal-batch.ts', 'files/transport.ts', 'files/scheduler.ts', 'files/facade.ts', 'foundation/provider-registry.ts', 'foundation/creation-flow.ts', 'ssh-connect.ts', 'ssh-trust-flow.ts', 'docker-targets.ts', 'connections/admin.ts', 'connections/credentials.ts', 'connections/creation.ts', 'connections/lifecycle.ts', 'connections/tree-ops.ts']) {
    // 注释里提到编排层类名是说明文档，不算依赖；只看代码。
    const text = readFileSync(join(SRC, name), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    if (/RemoteExecService\b/.test(text)) offenders.push(name)
  }
  assert.deepEqual(offenders, [], '用 port 或 contract 形状替代 RemoteExecService')
})
