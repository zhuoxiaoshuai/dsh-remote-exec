/**
 * 命令门禁：只维护一份灾难性操作黑名单。
 * 命中即拒绝（没有审批通道），其余全部直接执行；人类手敲的命令不经过这里。
 */

export type CommandDecision = 'run' | 'deny'

export interface CommandPolicyConfig {
  /** 追加的硬拒绝正则（不区分大小写，按原文匹配）。 */
  denyPatterns?: string[]
}

export interface CompiledCommandPolicyConfig {
  denyPatterns: RegExp[]
}

/** 块设备：写入即可能毁掉整块磁盘。 */
const BLOCK_DEVICE = /^\/dev\/(?:(?:[hsv]d|xvd)[a-z]+\d*|nvme\d+n\d+(?:p\d+)?|mmcblk\d+(?:p\d+)?|loop\d+|dm-\d+|md\d+|dasd[a-z]+\d*|mapper\/|disk\/)/i
const SAFE_DEVICE = /^\/dev\/(?:null|zero|full|random|urandom|stdin|stdout|stderr|tty|ptmx|console|core|kmsg|fd(?:\/\d+)?|pts(?:\/.*)?|shm(?:\/.*)?)$/i

/** 只读或空跑的格式化形态。 */
const DRY_RUN = /^(?:-[A-Za-z]*n|--no-act|-l|--list|print)$/

/** 实际删除/清理命令：只看命令名，输出、参数或查询串里的同名字样不触发。 */
const DELETE_VERBS = new Set(['rm', 'rmdir', 'del', 'erase', 'unlink', 'remove-item'])
/** 只查询或空跑，不会真正删除。 */
const QUERY_ONLY = /^(?:-n|--dry-run|--help|--version|-V|\/\?|\?)$/
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'])
const DOCKER_VALUE_OPTIONS = new Set(['-H', '--host', '-c', '--context', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey'])

const SHELLS = /^(?:sh|bash|zsh|dash|ksh|fish|ash|mksh)$/
const FORMATTERS = /^(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|mke4fs|mkdosfs|mkntfs|mkexfat|mkvfat|mkswap)$/
const DEVICE_TOOLS = /^(?:wipefs|blkdiscard|fdisk|sfdisk|cfdisk|gdisk|sgdisk|parted|nvme|cryptsetup|badblocks|hdparm|mdadm|shred)$/

/** 透明前缀：剥掉后继续判定内层命令。 */
const WRAPPER_VALUES: Record<string, readonly string[]> = {
  sudo: ['-u', '--user', '-g', '--group', '-p', '--prompt', '-C', '--close-from', '-h', '--host', '-r', '--role', '-t', '--type', '-T', '--command-timeout', '-U', '--other-user', '-D', '--chdir'],
  doas: ['-u', '-C'],
  env: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'],
  nice: ['-n', '--adjustment'],
  ionice: ['-c', '--class', '-n', '--classdata'],
  stdbuf: ['-i', '-o', '-e'],
  taskset: ['-c', '--cpu-list'],
  strace: ['-o', '-p', '-e', '-u', '-s'],
  ltrace: ['-o', '-p', '-e', '-u', '-s'],
  nsenter: ['-t', '--target', '-S', '--setuid', '-G', '--setgid'],
  unshare: ['--setuid', '--setgid', '-w', '--wd'],
  setpriv: ['--reuid', '--regid', '--groups', '--inh-caps', '--ambient-caps', '--bounding-set'],
  runuser: ['-u', '--user', '-g', '--group', '-s', '--shell'],
  xargs: ['-I', '-n', '-L', '-P', '-s', '-E', '-d', '-a', '-e', '-l', '-i'],
  timeout: ['-s', '--signal', '-k', '--kill-after'],
}

/** 带一个位置参数（非选项）后才是真正命令的包装器。 */
const WRAPPER_POSITIONAL: Record<string, number> = { timeout: 1, chroot: 1 }

const WRAPPERS = new Set([
  ...Object.keys(WRAPPER_VALUES), ...Object.keys(WRAPPER_POSITIONAL),
  'pkexec', 'command', 'builtin', 'exec', 'nohup', 'time', 'fakeroot', 'xvfb-run', 'firejail',
  'proxychains', 'proxychains4', 'torsocks',
])

interface ParsedCommand {
  segments: string[][]
  redirects: string[]
  inputRedirect: boolean
}

/** 粗略 shell 词法：引号成词、反斜杠转义、按 ; | && & 分段，并收集输出重定向目标。 */
function parseCommand(command: string): ParsedCommand {
  const segments: string[][] = []
  const redirects: string[] = []
  let inputRedirect = false
  let words: string[] = []
  let word = ''
  let started = false
  let quote: string | null = null

  const flushWord = () => { if (started) { words.push(word); word = ''; started = false } }
  const flushSegment = () => { flushWord(); if (words.length) { segments.push(words); words = [] } }
  const readWord = (start: number): { value: string; end: number } => {
    let at = start
    while (at < command.length && /\s/.test(command[at])) at++
    let value = ''
    let targetQuote: string | null = null
    while (at < command.length) {
      const char = command[at]
      if (targetQuote) {
        if (char === targetQuote) targetQuote = null
        else value += char
        at++
        continue
      }
      if (char === '"' || char === "'") { targetQuote = char; at++; continue }
      if (/[\s|;&<>()]/.test(char)) break
      value += char
      at++
    }
    return { value, end: at }
  }

  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (quote) {
      if (char === quote) quote = null
      else if (char === '\\' && quote === '"') { const next = command[++i]; if (next !== undefined) word += next }
      else word += char
      continue
    }
    if (char === '\\') { const next = command[++i]; if (next !== undefined) word += next; started = true; continue }
    if (char === '"' || char === "'") { quote = char; started = true; continue }
    if (char === '>' || (char === '&' && command[i + 1] === '>')) {
      // 紧贴运算符的纯数字是 fd 前缀（`2>`），不是命令词。
      if (char === '>' && started && /^\d+$/.test(word)) { word = ''; started = false }
      else flushWord()
      const operator = char === '&' ? i + 1 : i
      let at = operator + 1
      if (command[at] === '>') at++
      else if (char === '>' && command[at] === '|') at++
      else if (char === '>' && command[at] === '&') {
        at++
        while (at < command.length && /[0-9-]/.test(command[at])) at++
      }
      const { value, end } = readWord(at)
      if (value) redirects.push(value)
      i = end - 1
      continue
    }
    if (char === '<') {
      inputRedirect = true
      flushWord()
      const { end } = readWord(i + 1)
      i = end - 1
      continue
    }
    if (char === ';' || char === '|' || char === '&') {
      flushSegment()
      // 吞掉 `||`、`&&`、`|&` 的第二个字符。
      if (char !== ';' && (command[i + 1] === char || command[i + 1] === '&')) i++
      continue
    }
    if (/\s/.test(char)) { flushWord(); continue }
    word += char
    started = true
  }
  flushSegment()
  return { segments, redirects, inputRedirect }
}

/** 去掉引号与路径前缀，得到命令名。 */
function baseName(word: string): string {
  return (word.split('/').pop() ?? '').toLowerCase()
}

function deviceKind(path: string): 'block' | 'other' | undefined {
  const clean = path.replace(/^['"]/, '').replace(/['"]$/, '')
  if (!clean.startsWith('/dev/')) return undefined
  if (BLOCK_DEVICE.test(clean)) return 'block'
  return SAFE_DEVICE.test(clean) ? undefined : 'other'
}

function isRootTarget(target: string): boolean {
  const value = target.replace(/\/+$/, '')
  if (value === '' || value === '/*' || value === '~' || value === '~/*' || value === '$HOME' || value === '/root') return true
  return /^\$\{HOME(?::[^}]*)?\}$/.test(target)
}

function isRecursive(args: string[]): boolean {
  return args.some(arg => arg === '--recursive' || /^-[A-Za-z]*[rR][A-Za-z]*$/.test(arg))
}

function positional(args: string[]): string[] {
  return args.filter(arg => !arg.startsWith('-') && arg !== '--')
}

function queryOnly(args: string[]): boolean {
  return args.some(arg => QUERY_ONLY.test(arg))
}

/** 跳过带值的全局选项，返回子命令及其位置参数。 */
function subcommand(args: string[], valueOptions: Set<string>): string[] {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--') return args.slice(index + 1)
    if (!arg.startsWith('-')) return args.slice(index)
    if (valueOptions.has(arg)) index++
  }
  return []
}

/** 真正会删除文件的命令形态；`git rm --cached` 与各种 dry-run/帮助不算。 */
function deniesDeleteVerb(verb: string, args: string[]): boolean {
  if (DELETE_VERBS.has(verb)) return !queryOnly(args)
  if (verb === 'git') {
    const words = subcommand(args, GIT_VALUE_OPTIONS)
    if (words[0] === 'rm') return !queryOnly(words.slice(1)) && !words.includes('--cached')
    return words[0] === 'clean' && !queryOnly(words.slice(1))
  }
  if (verb === 'docker') {
    const words = subcommand(args, DOCKER_VALUE_OPTIONS)
    return words[0] === 'prune' || words[0] === 'rm' || words[0] === 'rmi' || words[1] === 'prune' || words[1] === 'rm'
      ? !queryOnly(words)
      : false
  }
  return false
}

/** 剥掉透明包装器（sudo/env/timeout 等），返回真正命令的起始下标。 */
function skipWrapper(words: string[], at: number, verb: string): number {
  const values = new Set(WRAPPER_VALUES[verb] ?? [])
  let index = at + 1
  let positionalLeft = WRAPPER_POSITIONAL[verb] ?? 0
  while (index < words.length) {
    const word = words[index]
    if (word === '--') return index + 1
    if (word.startsWith('-')) {
      index += values.has(word) ? 2 : 1
      continue
    }
    // `env FOO=bar cmd` 的赋值前缀与位置参数都不是命令本身。
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || positionalLeft > 0) {
      if (positionalLeft > 0) positionalLeft--
      index++
      continue
    }
    break
  }
  return index
}

function deniesRm(verb: string, args: string[]): boolean {
  if (args.includes('--no-preserve-root')) return true
  const targets = positional(args)
  if (verb === 'rmdir') return targets.some(isRootTarget)
  return isRecursive(args) && targets.some(isRootTarget)
}

function deniesDeviceTool(verb: string, args: string[]): boolean {
  const targets = positional(args)
  switch (verb) {
    case 'wipefs':
    case 'blkdiscard':
      return targets.length > 0 && !args.some(arg => DRY_RUN.test(arg))
    case 'fdisk':
    case 'sfdisk':
      return !args.some(arg => DRY_RUN.test(arg)) && targets.some(target => deviceKind(target) === 'block')
    case 'parted':
      return !args.includes('print') && targets.some(target => deviceKind(target) === 'block')
    case 'cfdisk':
    case 'gdisk':
      return true
    case 'nvme':
      return args.some(arg => /^(?:format|write|write-zeroes|write-uncor|sanitize|fw-download|fw-commit|delete-ns)$/.test(arg))
    case 'badblocks':
      return args.some(arg => /^-[A-Za-z]*w/.test(arg))
    case 'sgdisk':
      return args.some(arg => /^-[A-Za-z]*[Zzod]/.test(arg) || /^--(?:zap-all|zap|clear|delete)$/.test(arg))
    case 'cryptsetup':
      return args.some(arg => /^(?:erase|luksErase|luksFormat)$/.test(arg))
    case 'hdparm':
      return args.some(arg => /^--(?:security-(?:erase|erase-enhanced|set-pass|disable)|sanitize|make-bad-sector|write-sector|trim-sector|fwdownload|dco-restore)/.test(arg))
    case 'mdadm':
      return args.some(arg => /^--zero(?:-superblo(?:c(?:k)?)?)?$/.test(arg))
    case 'shred':
      return targets.some(target => deviceKind(target) === 'block')
    default:
      return false
  }
}

function deniesVerb(verb: string, args: string[], depth: number): boolean {
  // 动态命令名与进程替换无法静态证明安全，直接拒绝而不是继续猜。
  if (verb.includes('$') || verb.includes('`')) return true
  if (verb === 'busybox') {
    const applet = baseName(args[0] ?? '')
    return applet ? deniesVerb(applet, args.slice(1), depth + 1) : false
  }
  // 内联脚本与 `-c` 载荷：取出文本继续按命令判定。
  if (verb === 'eval') return deniesText(args.join(' '), depth + 1)
  if (SHELLS.test(verb)) {
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]
      const attached = arg.match(/^-[A-Za-z]*c(.+)$/)
      if (attached) return deniesText(attached[1], depth + 1)
      if (/^-[A-Za-z]*c$/.test(arg) && args[index + 1] !== undefined) return deniesText(args[index + 1], depth + 1)
    }
    return false
  }
  if (verb === 'su' || verb === 'ssh') {
    const at = args.findIndex(arg => /^-[A-Za-z]*c$/.test(arg))
    if (at >= 0 && args[at + 1] !== undefined) return deniesText(args[at + 1], depth + 1)
    const last = args[args.length - 1]
    return verb === 'ssh' && last !== undefined && /\s/.test(last) ? deniesText(last, depth + 1) : false
  }
  if (verb === 'dd') {
    return args.some(arg => {
      const match = arg.match(/^of=(.*)$/)
      return match !== null && deviceKind(match[1]) === 'block'
    })
  }
  if (FORMATTERS.test(verb)) return positional(args).length > 0
  if (DEVICE_TOOLS.test(verb)) return deniesDeviceTool(verb, args)
  if (deniesDeleteVerb(verb, args)) return true
  if (verb === 'rm' || verb === 'rmdir') return deniesRm(verb, args)
  if (/^(?:chmod|chown|chgrp)$/.test(verb)) return isRecursive(args) && positional(args).some(isRootTarget)
  // `-delete` 无论目标是什么都会删除匹配项；查询/输出不会带这个动作。
  if (verb === 'find') {
    if (args.includes('-delete')) return true
    for (let index = 0; index < args.length; index++) {
      if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[index])) continue
      let end = index + 1
      while (end < args.length && args[end] !== ';' && args[end] !== '+') end++
      if (deniesText(args.slice(index + 1, end).join(' '), depth + 1)) return true
    }
    return false
  }
  return false
}

function deniesSegment(words: string[], depth: number): boolean {
  let index = 0
  // 跳过 `FOO=bar` 赋值前缀。
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) index++
  for (let guard = 0; guard < 8; guard++) {
    const verb = baseName(words[index] ?? '')
    if (!verb) return false
    // `command -v/-V name` 只查询命令路径，不执行。
    if (verb === 'command' && (words[index + 1] === '-v' || words[index + 1] === '-V')) return false
    if (verb === 'env') {
      const split = words.findIndex((word, at) => at > index && (word === '-S' || word === '--split-string'))
      if (split >= 0 && words[split + 1] && deniesText(words[split + 1], depth + 1)) return true
      const attached = words.find((word, at) => at > index && word.startsWith('--split-string='))
      if (attached && deniesText(attached.slice('--split-string='.length), depth + 1)) return true
    }
    if (!WRAPPERS.has(verb)) return deniesVerb(verb, words.slice(index + 1), depth)
    index = skipWrapper(words, index, verb)
  }
  return false
}

/** 命令文本判定：命令替换、fork bomb、重定向，再逐段检查。 */
function deniesText(command: string, depth: number): boolean {
  if (!command.trim() || depth > 8) return false
  if (/:\s*\(\s*\)\s*\{/.test(command)) return true
  // 进程替换会启动额外进程，现有词法无法可靠跟踪其参数。
  if (/(?:^|[^\\])[<>]\(/.test(command)) return true
  // `$(...)` 与反引号里的内容同样按命令判定。
  for (const match of command.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) {
    const inner = match[1] ?? match[2]
    if (inner && deniesText(inner, depth + 1)) return true
  }
  const parsed = parseCommand(command)
  // 输入重定向可把不可见脚本喂给 shell，黑名单无法静态审核其内容。
  if (parsed.inputRedirect) return true
  for (const target of parsed.redirects) if (deviceKind(target) === 'block') return true
  return parsed.segments.some(segment => deniesSegment(segment, depth))
}

/** 编译配置一次，避免每条命令重复构造正则。 */
export function compileCommandPolicy(config: CommandPolicyConfig = {}): CompiledCommandPolicyConfig {
  return {
    denyPatterns: (config.denyPatterns ?? []).map((pattern, index) => {
      try {
        return new RegExp(pattern, 'i')
      } catch (error) {
        throw new Error(`denyPatterns[${index}] is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`)
      }
    }),
  }
}

function isCompiled(config: CommandPolicyConfig | CompiledCommandPolicyConfig): config is CompiledCommandPolicyConfig {
  return Array.isArray(config.denyPatterns) && config.denyPatterns.every(value => value instanceof RegExp)
}

/** AI 命令是否可以执行：只有灾难性操作会被拒绝。 */
export function decideCommand(command: string, input: CommandPolicyConfig | CompiledCommandPolicyConfig = {}): CommandDecision {
  const config = isCompiled(input) ? input : compileCommandPolicy(input)
  const denied = config.denyPatterns.some(pattern => {
    pattern.lastIndex = 0
    return pattern.test(command)
  })
  return denied || deniesText(command.trim(), 0) ? 'deny' : 'run'
}
