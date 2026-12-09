import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const files = ['test/*.test.mjs']
if (existsSync(resolve('private/test'))) files.push('private/test/*.test.mjs')
// transform-types 而非 strip-types：后者是纯擦除，遇到 constructor 参数属性这类
// 需要真正编译的语法会直接抛 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX，整份用例跑不起来。
// 文件级并发：测试文件之间互不共享进程，默认 4 路；DSH_TEST_CONCURRENCY 可覆盖。
// 单个文件内部仍按 node:test 的规则串行，长尾由最长的那份文件决定。
const concurrency = process.env.DSH_TEST_CONCURRENCY ?? '4'
// 单测超时兜底：挂死的等待必须自己失败，而不是让整次 check 无限期停住。
// 注意 node:test 把整个测试文件也当作一个待超时的单元，而 connection-tree-drag-e2e
// 一个文件串行跑 26 个真实手势用例就要 2 分钟，所以下限必须留足。
const testTimeout = process.env.DSH_TEST_TIMEOUT ?? '300000'
const child = spawn(process.execPath, [
  '--experimental-transform-types', '--test',
  `--test-concurrency=${concurrency}`, `--test-timeout=${testTimeout}`,
  ...files,
], { stdio: 'inherit', shell: false })
child.on('exit', code => process.exit(code ?? 1))
