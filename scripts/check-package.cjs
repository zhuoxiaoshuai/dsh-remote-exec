'use strict'
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const errors = []

// 安装版本不强制：engines.node 只声明宽松下限，测试基准由 CI 的 Node 24（DSH 要求）承担。
if (pkg.engines?.node !== '>=22.19.0') errors.push('engines.node must declare the broad >=22.19.0 lower bound (installation is not version-gated)')
// 安装不做 DSH 版本门禁：不写 engines.dsh，也不对 @deepseek-ai/dsh-* 声明版本范围。
if (pkg.engines && Object.hasOwn(pkg.engines, 'dsh')) errors.push('engines.dsh must not be declared (installation is not version-gated)')
for (const name of Object.keys(pkg.peerDependencies ?? {})) {
  if (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) {
    if (pkg.peerDependencies[name] !== '*') errors.push(`peerDependencies must not constrain ${name} (installation is not version-gated)`)
  }
}
if (pkg.dsh?.manifestVersion !== 1) errors.push('dsh.manifestVersion must be 1')

const clientInject = pkg.dsh?.client?.inject ?? []
// These are the DSH 0.2.x client packages whose services this plugin reads.
// Renderer supplies slots; the slots core itself does not ship a client bundle.
for (const dependency of [
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-api-session-controller',
]) {
  if (!clientInject.includes(dependency)) errors.push(`dsh.client.inject is missing ${dependency}`)
}
if (clientInject.includes('@deepseek-ai/dsh-client-ui-slots')) errors.push('slots core has no client bundle in the supported Harness')

/**
 * files 白名单匹配：目录条目覆盖其下所有文件；`**` 可匹配零个或多个路径段。
 */
const globMatcher = pattern => {
  let source = '^'
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index++
        if (pattern[index + 1] === '/') { source += '(?:.*/)?'; index++ }
        else source += '.*'
      } else source += '[^/]*'
    } else source += /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char
  }
  return new RegExp(`${source}$`)
}
const isDirectory = relative => {
  try { return fs.statSync(path.join(root, relative)).isDirectory() } catch { return false }
}
// npm 始终打包 package.json 与 README/LICENSE，无需出现在 files 中。
const alwaysIncluded = new Set(['package.json', 'readme.md', 'license', 'licence'])
const files = Array.isArray(pkg.files) ? pkg.files : []
const covered = target => alwaysIncluded.has(target.toLowerCase()) || files.some(entry => {
  const pattern = entry.replace(/^\.\//, '').replace(/\/$/, '')
  if (pattern === target) return true
  if (!pattern.includes('*')) return isDirectory(pattern) && target.startsWith(`${pattern}/`)
  return globMatcher(pattern).test(target)
})

/** Read relative module specifiers without matching import() text inside runtime error messages. */
function localReferences(source) {
  const references = []
  const quoted = (start) => {
    const quote = source[start]
    let end = start + 1
    while (end < source.length) {
      if (source[end] === '\\') { end += 2; continue }
      if (source[end++] === quote) break
    }
    return source.slice(start + 1, end - 1)
  }
  for (let index = 0; index < source.length;) {
    if (source.startsWith('//', index)) {
      const end = source.indexOf('\n', index + 2); index = end < 0 ? source.length : end + 1; continue
    }
    if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2); index = end < 0 ? source.length : end + 2; continue
    }
    if (source[index] === '"' || source[index] === "'" || source[index] === '`') {
      index += quoted(index).length + 2; continue
    }
    const match = /^(import|require|from)\b/.exec(source.slice(index))
    if (!match) { index++; continue }
    let cursor = index + match[0].length
    while (/\s/.test(source[cursor] ?? '')) cursor++
    if (match[1] === 'import' && source[cursor] === '(') {
      cursor++
      while (/\s/.test(source[cursor] ?? '')) cursor++
    } else if (match[1] === 'require' && source[cursor] !== '(') {
      index++; continue
    } else if (match[1] === 'from' && source[cursor] !== '"' && source[cursor] !== "'") {
      index++; continue
    }
    if (source[cursor] === '"' || source[cursor] === "'") {
      const specifier = quoted(cursor)
      if (specifier.startsWith('./') || specifier.startsWith('../')) references.push(specifier)
      index = cursor + specifier.length + 2
    } else index++
  }
  return references
}

/** Validate the shipped entry assets and every statically referenced local chunk. */
const requiredAssets = [
  'lib/index.js', 'lib/invariant.js', 'lib/client.js', 'lib/window/page.js',
  'lib/types/index.d.ts', 'lib/types/invariant.d.ts', 'lib/types/client/index.d.ts',
]
const checkedChunks = new Set()
function checkChunk(relative) {
  if (checkedChunks.has(relative)) return
  checkedChunks.add(relative)
  if (!fs.existsSync(path.join(root, relative))) errors.push(`required build asset is missing: ${relative}`)
  if (!covered(relative)) errors.push(`files does not cover required build asset: ${relative}`)
  if (!relative.endsWith('.js')) return
  const map = `${relative}.map`
  if (requiredAssets.includes(relative) && !fs.existsSync(path.join(root, map))) errors.push(`source map is missing: ${map}`)
  if (fs.existsSync(path.join(root, map)) && !covered(map)) errors.push(`files does not cover source map: ${map}`)
  if (!fs.existsSync(path.join(root, relative))) return
  const source = fs.readFileSync(path.join(root, relative), 'utf8')
  for (const specifier of localReferences(source)) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(relative), specifier))
    const resolved = path.posix.extname(target) ? target : `${target}.js`
    checkChunk(resolved)
  }
}
for (const asset of requiredAssets) checkChunk(asset)
for (const type of ['lib/types/index.d.ts', 'lib/types/invariant.d.ts', 'lib/types/client/index.d.ts']) {
  const map = `${type}.map`
  if (!fs.existsSync(path.join(root, map))) errors.push(`declaration map is missing: ${map}`)
  if (!covered(map)) errors.push(`files does not cover declaration map: ${map}`)
}

const exportTargets = []
for (const [key, entry] of Object.entries(pkg.exports ?? {})) {
  if (typeof entry === 'string') exportTargets.push([key, entry])
  else if (entry && typeof entry === 'object') {
    for (const [field, value] of Object.entries(entry)) if (typeof value === 'string') exportTargets.push([`${key}.${field}`, value])
  }
}
for (const [key, target] of exportTargets) {
  const relative = target.replace(/^\.\//, '')
  const prefix = relative.includes('*') ? relative.slice(0, relative.indexOf('*')).replace(/\/$/, '') : relative
  const exists = relative.includes('*') ? fs.existsSync(path.join(root, prefix)) : fs.existsSync(path.join(root, relative))
  if (!exists) errors.push(`exports[${key}] target is missing: ${target}`)
  if (!covered(prefix)) errors.push(`files does not cover exports[${key}]: ${target}`)
}

// 发布元数据：与 dsh-db-suite 等已发布插件一致——locale/{en,zh}.json 提供 meta，根目录 icon.svg。
if (!Object.hasOwn(pkg.exports ?? {}, './locale/*.json')) errors.push('exports must expose ./locale/*.json')
for (const locale of ['locale/en.json', 'locale/zh.json']) {
  if (!fs.existsSync(path.join(root, locale))) { errors.push(`release metadata is missing: ${locale}`); continue }
  if (!covered(locale)) errors.push(`files does not cover release metadata: ${locale}`)
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(root, locale), 'utf8')).meta
    if (typeof meta?.title !== 'string' || !meta.title.trim()) errors.push(`${locale} must declare meta.title`)
    if (typeof meta?.description !== 'string' || !meta.description.trim()) errors.push(`${locale} must declare meta.description`)
  } catch { errors.push(`${locale} is not valid JSON`) }
}
if (!fs.existsSync(path.join(root, 'icon.svg'))) errors.push('release metadata is missing: icon.svg')
else if (!covered('icon.svg')) errors.push('files does not cover release metadata: icon.svg')

const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8')
if (!/^private\/?$/m.test(ignore)) errors.push('.gitignore must exclude private/')
if (!/^lib\/?$/m.test(ignore)) errors.push('.gitignore must exclude lib/')
if (!ignore.includes('docs/01_最终系统方案与一个月实施计划.md')) errors.push('.gitignore must exclude the local plan doc')

const validInsertPatch = source => /^- insert:\s*$/m.test(source) && /^\s+- id: remote-exec\s*$/m.test(source)
const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
if (!validInsertPatch(patch)) errors.push('cordis.patch.yml is not the expected DSH insert patch')
if (/:\/\//.test(patch)) errors.push('cordis.patch.yml must not embed service URLs')
if (/logDebug\s*:\s*true/.test(patch)) errors.push('cordis.patch.yml must not enable private debug logging')

if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') errors.push('dsh.bundle.patch must point at the canonical cordis.patch.yml')
if (pkg.files?.some(entry => /generated|private.*cordis/.test(entry))) errors.push('files must not include a generated/private patch')
if (/\bcompose-patch\b/.test(pkg.scripts?.build ?? '')) errors.push('build must not compose a generated patch')
for (const obsolete of ['cordis.generated.yml', 'private/cordis.patch.yml', 'scripts/compose-patch.cjs']) {
  if (fs.existsSync(path.join(root, obsolete))) errors.push(`obsolete patch-chain file remains: ${obsolete}`)
}

const manifestPath = path.join(root, 'private', 'overlay.json')
let overlayManifest
if (fs.existsSync(manifestPath)) {
  try {
    const value = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (!value || typeof value !== 'object' || !['kind', 'host', 'client', 'hostMarker', 'clientMarker'].every(key => typeof value[key] === 'string' && value[key].trim())) throw new Error()
    if (!value.host.startsWith('private/') || !value.client.startsWith('private/')) throw new Error()
    overlayManifest = value
  } catch { errors.push('private/overlay.json is invalid') }
}
const hasPrivate = Boolean(overlayManifest) || fs.existsSync(path.join(root, 'private', 'host.ts')) || fs.existsSync(path.join(root, 'private', 'client.ts'))
const host = fs.existsSync(path.join(root, 'lib', 'index.js')) ? fs.readFileSync(path.join(root, 'lib', 'index.js'), 'utf8') : ''
const client = fs.existsSync(path.join(root, 'lib', 'client.js')) ? fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8') : ''
const mapSources = relative => {
  try {
    const map = JSON.parse(fs.readFileSync(path.join(root, `${relative}.map`), 'utf8'))
    return Array.isArray(map.sources) ? map.sources.filter(source => typeof source === 'string') : []
  } catch { return [] }
}
const hostSources = mapSources('lib/index.js')
const clientSources = mapSources('lib/client.js')
const overlayHost = overlayManifest ? host.includes(overlayManifest.hostMarker) : hostSources.some(source => source.includes('/private/'))
const overlayClient = overlayManifest ? client.includes(overlayManifest.clientMarker) : clientSources.some(source => source.includes('/private/'))
if (hasPrivate && !overlayManifest) errors.push('private overlay is missing private/overlay.json')
if (overlayManifest) {
  if (!fs.existsSync(path.join(root, overlayManifest.host))) errors.push('private overlay host entry is missing')
  if (!fs.existsSync(path.join(root, overlayManifest.client))) errors.push('private overlay client entry is missing')
  if (!overlayHost) errors.push('build is missing the private host overlay')
  if (!overlayClient) errors.push('build is missing the private client overlay')
} else if (overlayHost || overlayClient) {
  errors.push('build embeds a private overlay that is not on disk')
}
if (!host.includes('@deepseek-ai/dsh-tools')) errors.push('host bundle no longer externalizes DSH tools')
if (host.includes('class ToolRuntime') || host.includes('function defineTool(options)')) errors.push('host bundle appears to contain DSH runtime code')

if (errors.length) {
  console.error('[check-package] FAILED:\n  - ' + errors.join('\n  - '))
  process.exit(1)
}
console.log('[check-package] exports, DSH patch and externals OK')
