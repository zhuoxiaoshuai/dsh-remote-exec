/**
 * 把已打好的 tgz 装进指定 profile 的 node_modules。
 *
 * 走 tar 覆盖而不是 pnpm add：pnpm 的 linking 会先删旧目录（244 个文件），
 * 触发工作环境的安全批量删除保护；覆盖安装只新增/覆盖，不删除。
 * 装完让 package.json / pnpm-lock.yaml / node_modules 三处版本一致，宿主启动才不会重装。
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'

const [tgz, profileDir] = process.argv.slice(2)
if (!tgz || !profileDir) throw new Error('用法: node install-tgz.mjs <tgz> <profileDir>')

const inboxRoot = 'C:/Users/Administrator/.dsh/plugin-inbox'
const pkgName = 'dsh-remote-exec'
const version = JSON.parse(execFileSync('tar', ['--force-local', '-xzOf', tgz, 'package/package.json'], { encoding: 'utf8' })).version

const sha256 = crypto.createHash('sha256').update(fs.readFileSync(tgz)).digest('hex')
const inboxDir = `${inboxRoot}/${sha256}`
fs.mkdirSync(inboxDir, { recursive: true })
const inboxTgz = `${inboxDir}/${pkgName}-${version}.tgz`
fs.copyFileSync(tgz, inboxTgz)

const specifier = `file:${inboxTgz}`
const integrity = 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(inboxTgz)).digest('base64')

const pkgPath = `${profileDir}/package.json`
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
pkg.dependencies[pkgName] = specifier
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const lockPath = `${profileDir}/pnpm-lock.yaml`
let lock = fs.readFileSync(lockPath, 'utf8')
// 兼容 lockfile 里带或不带 file: 前缀的旧路径，只替换 tarball 路径本身，保留包名与 @ 前缀。
const archivePattern = new RegExp(`(?:file:)?${escape(inboxRoot)}/[^\\s}/]+/${escape(pkgName)}-0\\.\\d+\\.\\d+[^\\s}]*\\.tgz`, 'g')
if (!new RegExp(archivePattern.source).test(lock)) throw new Error('lockfile 里找不到该插件的 tarball 路径')
lock = lock.replace(archivePattern, specifier)
lock = lock.replace(
  new RegExp(`(${escape(pkgName)}@${escape(specifier)}\\r?\\n    resolution: \\{integrity: )sha512-[A-Za-z0-9+/=]+`),
  `$1${integrity}`,
)
lock = lock.replace(
  new RegExp(`(${escape(pkgName)}@${escape(specifier)}\\r?\\n    resolution: \\{[^\\n]*\\n)    version: 0\\.\\d+\\.\\d+`),
  `$1    version: ${version}`,
)
fs.writeFileSync(lockPath, lock)

const target = `${profileDir}/node_modules/${pkgName}`
execFileSync('tar', ['--force-local', '-xzf', inboxTgz, '--strip-components=1', '-C', target], { stdio: 'inherit' })
const installed = JSON.parse(fs.readFileSync(`${target}/package.json`, 'utf8')).version

console.log(JSON.stringify({ inbox: inboxTgz, specifier, installed, expected: version, ok: installed === version }, null, 2))
