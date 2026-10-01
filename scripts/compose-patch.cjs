'use strict'
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const base = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
const overlay = path.join(root, 'private', 'cordis.patch.yml')
let out = base
if (fs.existsSync(overlay)) {
  const extra = fs.readFileSync(overlay, 'utf8')
  const match = extra.match(/\n(\s+config:\r?\n)([\s\S]*)$/)
  if (match) {
    const extras = match[2].replace(/\s+$/, '')
    if (extras) out = base.replace(/(\r?\n)(\s+commandPolicy:)/, `$1${extras}$1$2`)
  }
}
fs.writeFileSync(path.join(root, 'cordis.generated.yml'), out)
