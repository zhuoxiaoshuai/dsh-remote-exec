'use strict'
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const tsconfig = path.join(root, 'private', 'tsconfig.json')
if (!fs.existsSync(tsconfig)) process.exit(0)
const result = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', tsconfig, '--pretty', 'false'], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
