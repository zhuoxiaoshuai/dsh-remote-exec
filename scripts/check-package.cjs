'use strict'
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const errors = []

const clientInject = pkg.dsh?.client?.inject ?? []
// Only require packages that actually exist in the DSH runtime and ship a
// client.js bundle. In Harness 0.1.2-alpha.1, layout and sidebar own our
// native seats. The slots core has no client half: renderer provides ctx.slots.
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

for (const [key, entry] of Object.entries(pkg.exports ?? {})) {
  if (typeof entry !== 'object') continue
  for (const field of ['types', 'default']) {
    const relative = entry[field]
    if (relative && !fs.existsSync(path.join(root, relative))) errors.push(`exports[${key}].${field} is missing: ${relative}`)
  }
}

const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8')
if (!/^private\/?$/m.test(ignore)) errors.push('.gitignore must exclude private/')
if (!/^lib\/?$/m.test(ignore)) errors.push('.gitignore must exclude lib/')
if (!/cordis\.generated\.yml/.test(ignore)) errors.push('.gitignore must exclude cordis.generated.yml')

const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
if (!/^- insert:\s*$/m.test(patch) || !/^\s+- id: remote-exec\s*$/m.test(patch)) {
  errors.push('cordis.patch.yml is not the expected DSH insert patch')
}
if (/:\/\//.test(patch)) errors.push('cordis.patch.yml must not embed service URLs')

const generated = path.join(root, 'cordis.generated.yml')
if (!fs.existsSync(generated)) errors.push('cordis.generated.yml is missing; compose-patch must run before pack')
if (pkg.dsh?.bundle?.patch !== './cordis.generated.yml') errors.push('dsh.bundle.patch must point at the generated patch')

const host = fs.readFileSync(path.join(root, 'lib', 'index.js'), 'utf8')
if (!host.includes('@deepseek-ai/dsh-tools')) errors.push('host bundle no longer externalizes DSH tools')
if (host.includes('class ToolRuntime') || host.includes('function defineTool(options)')) errors.push('host bundle appears to contain DSH runtime code')

if (errors.length) {
  console.error('[check-package] FAILED:\n  - ' + errors.join('\n  - '))
  process.exit(1)
}
console.log('[check-package] exports, DSH patch and externals OK')
