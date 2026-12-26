// DSH 双面包构建规范符合性检查 —— **定版（发布/安装进 profile）前必须通过**。
// 本次事故（Web GUI "Failed to load plugins"、桌面端降级安全模式）的根因就是
// lib/client.js 以裸 ESM（顶层 export）产出，客户端模块加载器只接受
// __ModuleLoader__.load 的 CJS factory 体。
//
// 检查项：
//   1) lib/index.js、lib/invariant.js、lib/client.js 都存在；
//   2) lib/client.js 是 __ModuleLoader__.load({ id, factory: (require) => ... }) 形式；
//   3) lib/client.js 不含顶层 export/import 关键字（必须为 CJS factory 体）；
//   4) host 文件是 ESM（含 import）而不是把 client 的 factory 形式误用到 host；
//   5) 浏览器入口、xterm window bundle 与 JS/声明 source map 均存在。
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const errors = []

for (const f of [
  'lib/index.js',
  'lib/invariant.js',
  'lib/client.js',
  'lib/client.js.map',
  'lib/index.js.map',
  'lib/invariant.js.map',
  'lib/window/page.js',
  'lib/window/page.js.map',
  'lib/types/index.d.ts',
  'lib/types/index.d.ts.map',
  'lib/types/invariant.d.ts',
  'lib/types/invariant.d.ts.map',
  'lib/types/client/index.d.ts',
  'lib/types/client/index.d.ts.map',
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
  for (const marker of ['remote-exec.chat.conversation', 'sidebar.right.pane.tab', 'assistant-memory']) {
    if (!client.includes(marker)) errors.push(`lib/client.js: missing embedded assistant marker ${marker}`)
  }
}

function sourceMapSources(entry) {
  const sources = []
  const visited = new Set()
  const visit = relative => {
    if (visited.has(relative)) return
    visited.add(relative)
    const file = path.join(root, relative)
    const mapPath = `${file}.map`
    if (fs.existsSync(mapPath)) {
      const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'))
      if (Array.isArray(map.sources)) sources.push(...map.sources)
    }
    if (!fs.existsSync(file)) return
    const source = fs.readFileSync(file, 'utf8')
    for (const match of source.matchAll(/\b(?:import\s*\(\s*|from\s*)['"](\.\.?\/[^'"]+)['"]/g)) {
      visit(path.posix.normalize(path.posix.join(path.posix.dirname(relative), match[1])))
    }
  }
  visit(entry)
  return sources
}

for (const [file, requiredSources] of [
  ['lib/client.js', ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-search']],
  ['lib/window/page.js', ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-search', 'react-dom']],
]) {
  try {
    const sources = sourceMapSources(file)
    for (const source of requiredSources) {
      if (!sources.some(entry => entry.includes(source))) {
        errors.push(`${file}: missing inlined source ${source}`)
      }
    }
  } catch (error) {
    errors.push(`${file}: invalid source map (${error.message})`)
  }
}

// 窗口页只有 `/plugins/remote-exec/window/page.js` 一个可访问路由，同目录兄弟 chunk
// 既没有路由也不能带 token；构建一旦代码分割出 `../react-xxx.js`，浏览器里必然 404，
// 表现为窗口页「Failed to fetch dynamically imported module」。必须整包自包含。
// 只认行首的模块语句：React 运行时错误文案里也含 `import('./MyComponent')` 这类示例文本。
const windowPagePath = path.join(root, 'lib', 'window', 'page.js')
if (fs.existsSync(windowPagePath)) {
  const page = fs.readFileSync(windowPagePath, 'utf8')
  const relative = []
  for (const line of page.split('\n')) {
    if (!/^import\b/.test(line)) continue
    const match = /^(?:import\s*\(\s*|import\s+(?:[^'"]*?\bfrom\s+)?|import\s*)['"](\.[^'"]*)['"]/.exec(line)
    if (match) relative.push(match[1])
  }
  if (relative.length > 0) {
    errors.push(`lib/window/page.js: references sibling chunks (${relative.slice(0, 3).join(' | ')}) — window bundle must be self-contained`)
  }
  if (/^import[^\n]*['"]lucide-react['"]/m.test(page)) {
    errors.push('lib/window/page.js: lucide-react must be inlined, not imported at runtime')
  }
}

const indexPath = path.join(root, 'lib', 'index.js')
if (fs.existsSync(indexPath)) {
  const index = fs.readFileSync(indexPath, 'utf8')
  const looksFactory = index.includes('factory: (require)') || index.includes('return module.exports;')
  if (looksFactory) {
    errors.push('lib/index.js: looks like a client factory bundle — host half must be ESM')
  }
  // schemastery 必须内联：外置会让安装依赖宿主 node_modules，并和宿主自带的
  // @deepseek-ai/schemastery 形成两套 schema 实例。
  if (/from\s*['"]schemastery['"]/.test(index) || /require\(\s*['"]schemastery['"]\s*\)/.test(index)) {
    errors.push('lib/index.js: schemastery must be bundled into the host half, not externalised')
  }
  for (const marker of ['assistant-memory', '/chat/session', 'dsh-agent']) {
    if (!index.includes(marker)) errors.push(`lib/index.js: missing embedded assistant marker ${marker}`)
  }
}

if (errors.length > 0) {
  console.error('[check-build] DSH spec conformance FAILED:\n  - ' + errors.join('\n  - '))
  process.exit(1)
}
console.log('[check-build] DSH spec conformance OK (host=ESM, client=__ModuleLoader__ CJS factory)')
