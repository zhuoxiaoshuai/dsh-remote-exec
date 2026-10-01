import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const files = ['test/*.test.mjs']
if (existsSync(resolve('private/test'))) files.push('private/test/*.test.mjs')
const child = spawn(process.execPath, ['--experimental-strip-types', '--test', '--test-concurrency=1', ...files], { stdio: 'inherit', shell: false })
child.on('exit', code => process.exit(code ?? 1))
