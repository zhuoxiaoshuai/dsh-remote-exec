// DSH 双面包构建规范符合性检查 —— **定版（发布/安装进 profile）前必须通过**。
// 本次事故（Web GUI "Failed to load plugins"、桌面端降级安全模式）的根因就是
// lib/client.js 以裸 ESM（顶层 export）产出，客户端模块加载器只接受
// __ModuleLoader__.load 的 CJS factory 体。
//
// 检查项：
//   1) lib/index.js、lib/invariant.js、lib/client.js 都存在；
//   2) lib/client.js 是 __ModuleLoader__.load({ id, factory: (require) => ... }) 形式；
//   3) lib/client.js 不含顶层 export/import 关键字（必须为 CJS factory 体）；
//   4) host 文件是 ESM（含 import）而不是把 client 的 factory 形式误用到 host。
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const errors = []

for (const f of [
  'lib/index.js',
  'lib/invariant.js',
  'lib/client.js',
  'lib/types/index.d.ts',
  'lib/types/invariant.d.ts',
  'lib/types/client/index.d.ts',
]) {
  if (!fs.existsSync(path.join(root, f))) errors.push(`missing ${f} (run: pnpm build)`)
}

const clientPath = path.join(root, 'lib', 'client.js')
if (fs.existsSync(clientPath)) {
  const client = fs.readFileSync(clientPath, 'utf8')
  if (!client.includes('window.__ModuleLoader__.load({')) {
    errors.push('lib/client.js: missing `window.__ModuleLoader__.load({` wrapper')
  }
  if (!client.includes('factory: (require)')) {
    errors.push('lib/client.js: missing `factory: (require)`')
  }
  if (!/return module\.exports;\s*$/.test(client) && !client.includes('return module.exports;')) {
    errors.push('lib/client.js: missing `return module.exports;` at factory end')
  }
  const esm = client.match(/(^|[\n;{}])\s*(export\s+\{|export\s+(default\s+)?(const|let|var|function|class|async)|import\s+[{\w*'"])/g)
  if (esm) {
    errors.push(`lib/client.js: top-level ESM statements found (${esm.slice(0, 3).map(s => s.trim()).join(' | ')}) — client must be a CJS factory body`)
  }
}

const indexPath = path.join(root, 'lib', 'index.js')
if (fs.existsSync(indexPath)) {
  const index = fs.readFileSync(indexPath, 'utf8')
  const looksFactory = index.includes('factory: (require)') || index.includes('return module.exports;')
  if (looksFactory) {
    errors.push('lib/index.js: looks like a client factory bundle — host half must be ESM')
  }
}

if (errors.length > 0) {
  console.error('[check-build] DSH spec conformance FAILED:\n  - ' + errors.join('\n  - '))
  process.exit(1)
}
console.log('[check-build] DSH spec conformance OK (host=ESM, client=__ModuleLoader__ CJS factory)')
