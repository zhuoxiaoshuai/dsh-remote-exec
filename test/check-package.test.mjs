import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 跑真实发布闸门：把脚本原样复制进夹具，root 会按 __dirname/.. 指向夹具目录。
const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-package.cjs')
const inject = [
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-api-session-controller',
]
const baseExports = {
  '.': { types: './lib/types/index.d.ts', default: './lib/index.js' },
  './client': { types: './lib/types/client/index.d.ts', default: './lib/client.js' },
  './src/*': './src/*',
  './locale/*.json': './locale/*.json',
  './package.json': './package.json',
}
const baseFiles = [
  'icon.svg', 'locale',
  'lib/index.js', 'lib/index.js.map', 'lib/invariant.js', 'lib/invariant.js.map',
  'lib/client.js', 'lib/client.js.map', 'lib/client-chunk.js', 'lib/client-chunk.js.map',
  'lib/window/page.js', 'lib/window/page.js.map',
  'lib/types/index.d.ts', 'lib/types/index.d.ts.map',
  'lib/types/invariant.d.ts', 'lib/types/invariant.d.ts.map',
  'lib/types/client/index.d.ts', 'lib/types/client/index.d.ts.map',
  'src', 'cordis.patch.yml',
]

const write = (root, relative, content = '') => {
  mkdirSync(dirname(join(root, relative)), { recursive: true })
  writeFileSync(join(root, relative), content)
}

function fixture(t, { exports: exportMap = baseExports, files = baseFiles, missingChunk = false, patch = '- insert:\n    - id: remote-exec\n' } = {}, extra = []) {
  const root = mkdtempSync(join(tmpdir(), 'check-package-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, 'package.json', JSON.stringify({
    name: 'fixture', version: '0.0.0', type: 'module', files,
    exports: { ...exportMap, './locale/*.json': './locale/*.json' },
    engines: { node: '>=22.19.0' },
    dsh: { manifestVersion: 1, client: { inject }, bundle: { patch: './cordis.patch.yml' } },
  }))
  write(root, 'locale/en.json', JSON.stringify({ meta: { title: 'Fixture', description: 'fixture package' } }))
  write(root, 'locale/zh.json', JSON.stringify({ meta: { title: '夹具', description: '夹具包' } }))
  write(root, 'icon.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"></svg>')
  write(root, '.gitignore', 'private/\nlib/\ndocs/01_最终系统方案与一个月实施计划.md\n')
  write(root, 'cordis.patch.yml', patch)
  write(root, 'lib/index.js', 'import "@deepseek-ai/dsh-tools"\n')
  write(root, 'lib/index.js.map', '{}')
  write(root, 'lib/invariant.js', 'export {}\n')
  write(root, 'lib/invariant.js.map', '{}')
  write(root, 'lib/client.js', 'import "./client-chunk.js"\nexport {}\n')
  write(root, 'lib/client.js.map', '{}')
  write(root, 'lib/window/page.js', 'console.log("window")\n')
  write(root, 'lib/window/page.js.map', '{}')
  if (!missingChunk) {
    write(root, 'lib/client-chunk.js', 'export {}\n')
    write(root, 'lib/client-chunk.js.map', '{}')
  }
  write(root, 'lib/types/index.d.ts')
  write(root, 'lib/types/index.d.ts.map', '{}')
  write(root, 'lib/types/invariant.d.ts')
  write(root, 'lib/types/invariant.d.ts.map', '{}')
  write(root, 'lib/types/client/index.d.ts')
  write(root, 'lib/types/client/index.d.ts.map', '{}')
  write(root, 'src/main.ts')
  for (const relative of extra) write(root, relative)
  mkdirSync(join(root, 'scripts'))
  copyFileSync(script, join(root, 'scripts', 'check-package.cjs'))
  return root
}

const run = root => spawnSync(process.execPath, [join(root, 'scripts', 'check-package.cjs')], { encoding: 'utf8' })

test('a package whose exports targets exist and are covered by files passes', t => {
  const result = run(fixture(t))
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /exports, DSH patch and externals OK/)
})

test('string exports and single-level conditional exports are both validated', t => {
  const result = run(fixture(t, {
    exports: { './flat': './lib/index.js', './conditional': { default: './lib/client.js' } },
    files: baseFiles,
  }))
  assert.equal(result.status, 0, result.stderr)
})

test('an exports target that does not exist fails with the target path', t => {
  const result = run(fixture(t, { exports: { './missing': './lib/missing.js' }, files: ['lib/missing.js'] }))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /exports\[\.\/missing\] target is missing: \.\/lib\/missing\.js/)
})

test('an existing exports target outside the files whitelist fails', t => {
  const result = run(fixture(t, { exports: { './extra': './lib/extra.js' }, files: ['lib/index.js', 'lib/client.js'] }, ['lib/extra.js']))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /files does not cover exports\[\.\/extra\]: \.\/lib\/extra\.js/)
})

test('a directory entry in files covers its whole subtree', t => {
  const result = run(fixture(t, { exports: { './deep': './src/deep/file.ts' }, files: baseFiles }, ['src/deep/file.ts']))
  assert.equal(result.status, 0, result.stderr)
})

test('single star does not cross directories while double star does', t => {
  const rootJsPattern = files => files.map((entry) => {
    if (/^lib\/[^/]+\.js$/.test(entry)) return 'lib/*.js'
    if (/^lib\/[^/]+\.js\.map$/.test(entry)) return 'lib/*.js.map'
    if (/^lib\/types\/.+\.d\.ts\.map$/.test(entry)) return 'lib/types/**/*.d.ts.map'
    return entry
  })
  const recursiveJsPattern = files => files.map((entry) => {
    if (/^lib\/[^/]+\.js$/.test(entry)) return 'lib/**/*.js'
    if (/^lib\/[^/]+\.js\.map$/.test(entry)) return 'lib/**/*.js.map'
    if (/^lib\/types\/.+\.d\.ts\.map$/.test(entry)) return 'lib/types/**/*.d.ts.map'
    return entry
  })
  const strict = run(fixture(t, { exports: { './nested': './lib/nested/index.js' }, files: rootJsPattern(baseFiles) }, ['lib/nested/index.js']))
  assert.notEqual(strict.status, 0)
  assert.match(strict.stderr, /files does not cover exports\[\.\/nested\]/)
  const deep = run(fixture(t, { exports: { './nested': './lib/nested/index.js' }, files: recursiveJsPattern(baseFiles) }, ['lib/nested/index.js']))
  assert.equal(deep.status, 0, deep.stderr)
  const zero = run(fixture(t, { exports: { './root-type': './lib/types/index.d.ts' }, files: [...baseFiles.filter(entry => !entry.endsWith('.d.ts')), 'lib/types/**/*.d.ts'] }))
  assert.equal(zero.status, 0, zero.stderr)
})

test('a referenced client chunk must exist and ship', t => {
  const result = run(fixture(t, { missingChunk: true }))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /required build asset is missing: lib\/client-chunk\.js/)
})

test('source and declaration maps must be covered by files', t => {
  const result = run(fixture(t, { files: baseFiles.filter(entry => !['lib/client.js.map', 'lib/types/index.d.ts.map'].includes(entry)) }))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /files does not cover source map: lib\/client\.js\.map/)
  assert.match(result.stderr, /files does not cover declaration map: lib\/types\/index\.d\.ts\.map/)
})

test('the canonical patch stays generic and the obsolete patch chain is rejected', t => {
  const configured = run(fixture(t, { patch: '- insert:\n    - id: remote-exec\n      config:\n        platformUrl: https://private.invalid\n        logDebug: true\n' }))
  assert.notEqual(configured.status, 0)
  assert.match(configured.stderr, /must not embed service URLs/)
  assert.match(configured.stderr, /must not enable private debug logging/)
  const generated = run(fixture(t, {}, ['cordis.generated.yml']))
  assert.notEqual(generated.status, 0)
  assert.match(generated.stderr, /obsolete patch-chain file remains: cordis\.generated\.yml/)
})

test('private overlay files require a declarative manifest', t => {
  const result = run(fixture(t, {}, ['private/host.ts']))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /private overlay is missing private\/overlay\.json/)
})

test('private overlay identity is validated through its manifest instead of FinOS markers', t => {
  const root = fixture(t, {}, [
    'private/host.ts', 'private/client.ts',
    'private/overlay.json',
  ])
  write(root, 'private/overlay.json', JSON.stringify({ kind: 'custom', host: 'private/host.ts', client: 'private/client.ts', hostMarker: 'CUSTOM_HOST_MARKER', clientMarker: 'CUSTOM_CLIENT_MARKER' }))
  write(root, 'lib/index.js', 'import "@deepseek-ai/dsh-tools"\nconst CUSTOM_HOST_MARKER = true\n')
  write(root, 'lib/client.js', 'const CUSTOM_CLIENT_MARKER = true\n')
  const result = run(root)
  assert.equal(result.status, 0, result.stderr)
})

test('DSH 0.2.x manifest metadata is enforced', t => {
  const root = fixture(t)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  manifest.engines = { node: '^22.19.0 || >=24.0.0', dsh: '>=0.2.2-rc.2' }
  delete manifest.dsh.manifestVersion
  write(root, 'package.json', JSON.stringify(manifest))
  const result = run(root)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /engines\.node must declare the broad >=22\.19\.0 lower bound/)
  assert.match(result.stderr, /engines\.dsh must not be declared/)
  assert.match(result.stderr, /dsh\.manifestVersion must be 1/)
})
