/**
 * 已安装 profile 的宿主冒烟：只读文件，不启动宿主、不发请求。
 *
 * 用法：node scripts/host-smoke.mjs [--profile <dir>] [--json]
 * 默认 profile：%USERPROFILE%\.dsh\profiles\desktop（DSH Desktop 的默认位置）。
 *
 * 它回答的是「打出来的包装进真实宿主后是否自洽」：版本三处一致、bundles 里有它、
 * schemastery 已内联、locale/icon 随包、client inject 能解析。真正的运行期验证
 * 仍然要走 scripts/real-host-acceptance.mjs。
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const argv = process.argv.slice(2)
const arg = (name, fallback) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : fallback }
const root = resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const profile = resolve(arg('--profile', join(homedir(), '.dsh', 'profiles', 'desktop')))
const asJson = argv.includes('--json')

const checks = []
const pass = (name, detail) => checks.push({ name, status: 'PASS', detail })
const warn = (name, detail) => checks.push({ name, status: 'WARN', detail })
const fail = (name, reason) => checks.push({ name, status: 'FAIL', reason })
const run = (name, fn) => {
  try { pass(name, fn()) } catch (error) { fail(name, error instanceof Error ? error.message : String(error)) }
}

const profilePkgPath = join(profile, 'package.json')
run('profile 存在', () => {
  if (!existsSync(profilePkgPath)) throw new Error(`没有 ${profilePkgPath}`)
  return profile
})
const profilePkg = existsSync(profilePkgPath) ? JSON.parse(readFileSync(profilePkgPath, 'utf8')) : undefined

const installed = join(profile, 'node_modules', pkg.name)
const installedPkgPath = join(installed, 'package.json')
run('插件已安装', () => {
  if (!existsSync(installedPkgPath)) throw new Error(`profile 里没有 ${pkg.name}`)
  return installed
})
const installedPkg = existsSync(installedPkgPath) ? JSON.parse(readFileSync(installedPkgPath, 'utf8')) : undefined

run('版本一致', () => {
  if (!installedPkg) throw new Error('插件未安装，无法比对版本')
  if (installedPkg.version !== pkg.version) throw new Error(`安装 ${installedPkg.version} ≠ 仓库 ${pkg.version}（先 pnpm build && pack && install-tgz）`)
  return pkg.version
})

run('profile bundles 含插件', () => {
  const bundles = profilePkg?.dsh?.profile?.bundles ?? []
  if (!bundles.includes(pkg.name)) throw new Error(`dsh.profile.bundles 未列出 ${pkg.name}`)
  return `${bundles.length} 个 bundle`
})

run('schemastery 已内联', () => {
  const file = join(installed, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('lib/index.js 缺失')
  const source = readFileSync(file, 'utf8')
  if (/from\s+['"]schemastery['"]|require\(\s*['"]schemastery['"]\s*\)/.test(source)) {
    throw new Error('宿主包仍把 schemastery 当外部依赖，profile 里会多一份 3.18 副本')
  }
  return '无 bare schemastery specifier'
})

run('发布元数据随包', () => {
  const missing = ['locale/en.json', 'locale/zh.json', 'icon.svg'].filter(file => !existsSync(join(installed, file)))
  if (missing.length) throw new Error(`缺 ${missing.join(', ')}`)
  const meta = JSON.parse(readFileSync(join(installed, 'locale', 'zh.json'), 'utf8')).meta
  if (!meta?.title || !meta?.description) throw new Error('locale/zh.json 缺 meta.title/description')
  return meta.title
})

{
  const inject = pkg.dsh?.client?.inject ?? []
  const roots = [join(profile, 'node_modules'), join(installed, 'node_modules')]
  const missing = inject.filter(name => !roots.some(base => existsSync(join(base, name, 'package.json'))))
  if (missing.length) warn('client inject 可解析', `宿主的 bundle 可能内部 hoist，以下包在 profile 顶层找不到：${missing.join(', ')}`)
  else pass('client inject 可解析', `${inject.length} 个包`)
}

// 信息项：两套 schema 库并存的事实，不进 PASS/FAIL。
const schemaCopies = ['schemastery', '@deepseek-ai/schemastery']
  .map(name => {
    const file = join(profile, 'node_modules', name, 'package.json')
    return existsSync(file) ? `${name}@${JSON.parse(readFileSync(file, 'utf8')).version}` : undefined
  })
  .filter(Boolean)

const failed = checks.filter(check => check.status === 'FAIL')
if (asJson) console.log(JSON.stringify({ profile, version: pkg.version, checks, schemaCopies }, null, 2))
else {
  for (const check of checks) console.log(`${check.status.padEnd(4)} ${check.name}${check.detail ? ` — ${check.detail}` : ''}${check.reason ? ` — ${check.reason}` : ''}`)
  if (schemaCopies.length) console.log(`INFO profile 里的 schema 库：${schemaCopies.join(' + ')}`)
  console.log(failed.length ? `\n[host-smoke] ${failed.length} 项失败` : '\n[host-smoke] OK')
}
if (failed.length) process.exit(1)