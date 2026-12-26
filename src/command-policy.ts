/**
 * 命令门禁：只维护一份灾难性操作黑名单。
 * 命中即拒绝（没有审批通道），其余全部直接执行；人类手敲的命令不经过这里。
 *
 * 判定单位是 shell 的「段」，不是词：
 *  - `;`、`&&`、`||`、`&` 与换行都是命令分隔符，换行后是另一条命令；
 *  - `|` / `|&` 之后的段标记为 piped，stdin 来自上一条命令；
 *  - `<`、`<<`、`<<<` 只记录该段的 stdin 目标，不再让整条命令一律命中；
 *  - heredoc 正文是数据，跳过不判定；
 *  - stdin 被喂给解释器（sh、python、node 等）时无法静态审核，fail-closed。
 *
 * 删除语义与 README 对齐：普通文件和目录删除放行，只拒绝根目标、Windows 盘根与批量销毁。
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

/** 真正删除文件的命令；只在命中根目标或盘根时拒绝。 */
const DELETE_VERBS = new Set(['rm', 'rmdir', 'rd', 'del', 'erase', 'unlink', 'remove-item'])
/** 从 stdin 读取脚本并执行：内容不可见，喂进去就拒绝。 */
const INTERPRETERS = /^(?:sh|bash|zsh|dash|ksh|fish|ash|mksh|cmd|powershell|pwsh|python(?:\d+(?:\.\d+)?)?|pypy\d?|perl|ruby|node|nodejs|deno|bun|php|lua|luajit|awk|gawk|mawk|nawk|tclsh|rscript|osascript|cscript|wscript)$/i
/** 只查询或空跑，不会真正删除。 */
const QUERY_ONLY = /^(?:-n|--dry-run|--help|--version|-V|\/\?|\?)$/
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'])
const DOCKER_VALUE_OPTIONS = new Set(['-H', '--host', '-c', '--context', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey'])
/** `ssh` 的带值选项：跳过它们才能拿到目的主机和远端命令。 */
const SSH_VALUE_OPTIONS = new Set(['-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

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
  'proxychains', 'proxychains4', 'torsocks', 'busybox',
])

interface ParsedSegment {
  words: string[]
  /** stdin 来自上一条命令（`|` / `|&`）。 */
  piped: boolean
  /** 该段的 stdin 目标：`<` 的文件、heredoc 分隔符或 here-string。 */
  stdin?: string
  stdinKind?: 'file' | 'heredoc' | 'string'
}

interface ParsedCommand {
  segments: ParsedSegment[]
  redirects: string[]
}

/** 粗略 shell 词法：引号成词、反斜杠转义、按 ; | && & 与换行分段，并收集重定向目标。 */
function parseCommand(command: string): ParsedCommand {
  const segments: ParsedSegment[] = []
  const redirects: string[] = []
  const heredocs: string[] = []
  let words: string[] = []
  let word = ''
  let started = false
  let quote: string | null = null
  let nextPiped = false
  let stdin: string | undefined
  let stdinKind: ParsedSegment['stdinKind']

  const flushWord = () => { if (started) { words.push(word); word = ''; started = false } }
  const flushSegment = () => {
    flushWord()
    if (words.length) {
      segments.push({ words, piped: nextPiped, stdin, stdinKind })
      words = []
    }
    nextPiped = false
    stdin = undefined
    stdinKind = undefined
  }
  const readWord = (start: number): { value: string; end: number } => {
    let at = start
    while (at < command.length && /[ \t]/.test(command[at])) at++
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
      // `<<<` here-string：数据直接进 stdin，不产生文件。
      if (command[i + 1] === '<' && command[i + 2] === '<') {
        const { value, end } = readWord(i + 3)
        stdin = value
        stdinKind = 'string'
        i = end - 1
        continue
      }
      // heredoc：目标是分隔符，正文由 skipHeredocBodies 整段跳过。
      if (command[i + 1] === '<') {
        let at = i + 2
        if (command[at] === '-') at++
        const { value, end } = readWord(at)
        if (value) heredocs.push(value)
        stdin = value
        stdinKind = 'heredoc'
        i = end - 1
        continue
      }
      const { value, end } = readWord(i + 1)
      stdin = value
      stdinKind = 'file'
      i = end - 1
      continue
    }
    if (char === '\n' || char === '\r') {
      flushSegment()
      if (char === '\r' && command[i + 1] === '\n') i++
      if (heredocs.length) i = skipHeredocBodies(command, i + 1, heredocs) - 1
      continue
    }
    if (char === '|') {
      // `||` 是或运算；`|`、`|&` 才把上一条的输出送进下一条的 stdin。
      const carries = command[i + 1] !== '|'
      flushSegment()
      nextPiped = carries
      if (command[i + 1] === '|' || command[i + 1] === '&') i++
      continue
    }
    if (char === ';' || char === '&') {
      flushSegment()
      if (char === '&' && command[i + 1] === '&') i++
      continue
    }
    if (/[ \t\f\v]/.test(char)) { flushWord(); continue }
    word += char
    started = true
  }
  flushSegment()
  return { segments, redirects }
}

/** 跳过 heredoc 正文：每段正文到对应分隔符行为止，内容一律不参与判定。 */
function skipHeredocBodies(command: string, from: number, delimiters: string[]): number {
  let at = from
  for (const delimiter of delimiters) {
    while (at <= command.length) {
      const lineEnd = command.indexOf('\n', at)
      const end = lineEnd === -1 ? command.length : lineEnd
      const line = command.slice(at, end).replace(/\r$/, '')
      at = lineEnd === -1 ? command.length : lineEnd + 1
      if (line.trim() === delimiter || lineEnd === -1) break
    }
  }
  delimiters.length = 0
  return Math.min(at, command.length)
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

/**
 * 把 `~`、`$HOME`、`.`、`..` 收敛成同一种形态，避免 `rm -rf /./*`、`/../*`、
 * `${HOME}/` 这类等价写法漏判。相对路径统一加 `./` 前缀，不会被当成根。
 */
function canonicalTarget(target: string): string {
  let value = target.trim().replace(/^(['"])(.*)\1$/, '$2')
  value = value.replace(/\$\{HOME(?::[^}]*)?\}/gi, '~').replace(/\$HOME(?![A-Za-z0-9_])/gi, '~')
  const tilde = value === '~' || value.startsWith('~/')
  const absolute = value.startsWith('/')
  const stack: string[] = []
  for (const part of value.split('/')) {
    if (!part || part === '.' || part === '~') continue
    if (part === '..') { stack.pop(); continue }
    stack.push(part)
  }
  const joined = stack.join('/')
  if (tilde) return joined ? `~/${joined}` : '~'
  if (absolute) return `/${joined}`
  return joined ? `./${joined}` : '.'
}

/** 根目标：整机根目录、根家目录，以及它们的一级通配。 */
function isRootTarget(target: string): boolean {
  const value = canonicalTarget(target)
  return value === '/' || value === '/*' || value === '~' || value === '~/*' || value === '/root' || value === '/root/*'
}

/**
 * Windows 盘根：`C:`、`C:\`、`C:\*` 都是整盘范围。
 * 词法层按 POSIX 规则吃掉反斜杠，所以 `C:\*` 到这里已经是 `C:*`；`C:\ >nul` 还会留下尾随空格，
 * 所以先 trim、去引号、折叠斜杠再匹配，两种形态都要认。
 */
function isWindowsRoot(target: string): boolean {
  const clean = target.trim().replace(/^['"]|['"]$/g, '')
  const normalized = clean.replace(/^\\\\\?\\/, '').replace(/[\\/]+/g, '\\')
  return /^[A-Za-z]:\\?\*?$/.test(normalized) || normalized === '\\*'
}

/** 目标里的命令替换 / 变量展开无法静态求值；`$HOME` 先归一到 `~`（与 canonicalTarget 一致）。 */
function hasDynamicTarget(target: string): boolean {
  const value = target
    .replace(/\$\{HOME(?::[^}]*)?\}/gi, '~')
    .replace(/\$HOME(?![A-Za-z0-9_])/gi, '~')
  return /[$`]/.test(value)
}

/** 相对目标是否直指当前目录层级：首段是通配符，或被归一成 `.` / `..`。 */
function targetsCurrentLevel(target: string): boolean {
  const value = target.trim().replace(/^(['"])(.*)\1$/, '$2')
  if (!value || value.startsWith('/') || value.startsWith('~') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) return false
  if (hasDynamicTarget(value)) return false
  const parts = value.split(/[\\/]+/).filter(part => part.length > 0)
  while (parts[0] === '.') parts.shift()
  if (parts.length === 0 || parts[0] === '..') return true
  return parts[0].includes('*') || parts[0].includes('?') || parts[0].includes('[')
}

/** 基于 Windows 盘符目录拼接相对路径，折叠 `.` / `..`。 */
function joinWindows(drivePath: string, relative: string): string {
  const drive = drivePath.slice(0, 2)
  const parts = drivePath.slice(2).split(/[\\/]+/).filter(Boolean)
  for (const part of relative.replace(/\//g, '\\').split(/\\+/).filter(Boolean)) {
    if (part === '.') continue
    if (part === '..') { parts.pop(); continue }
    parts.push(part)
  }
  return `${drive}\\${parts.join('\\')}`
}

/** 把 `cd` / `pushd` 的目标归成可比较的绝对形态；无法静态确定时返回 undefined。 */
function applyCd(cwd: string | undefined, target: string | undefined): string | undefined {
  if (target === undefined) return '~'
  const raw = target.trim().replace(/^(['"])(.*)\1$/, '$2')
  if (!raw || raw === '-') return undefined
  if (hasDynamicTarget(raw)) return undefined
  if (raw.startsWith('~')) {
    const rest = raw.slice(1).replace(/^[\\/]+/, '')
    return rest ? canonicalTarget(`~/${rest}`) : '~'
  }
  if (/^[A-Za-z]:/.test(raw)) return joinWindows(`${raw.slice(0, 2).toUpperCase()}\\`, raw.slice(2))
  if (raw.startsWith('/')) return canonicalTarget(raw)
  if (raw.startsWith('\\')) return undefined
  if (cwd === undefined) return undefined
  if (/^[A-Za-z]:/.test(cwd)) return joinWindows(cwd, raw)
  if (cwd.startsWith('~')) return canonicalTarget(`${cwd}/${raw.replace(/^\.\//, '')}`)
  return canonicalTarget(`${cwd.replace(/\/+$/, '')}/${raw}`)
}

/** 从一段命令里提取 cd 后的 cwd；不改变目录的段返回原 cwd。 */
function trackCd(cwd: string | undefined, words: string[]): string | undefined {
  let index = 0
  while (index < words.length && ASSIGNMENT.test(words[index])) index++
  let verb = baseName(words[index] ?? '')
  for (let guard = 0; guard < 4 && ['builtin', 'command', 'exec', 'nohup'].includes(verb); guard++) {
    index = skipWrapper(words, index, verb)
    verb = baseName(words[index] ?? '')
  }
  if (verb === 'popd') return undefined
  if (verb !== 'cd' && verb !== 'pushd' && verb !== 'chdir') return cwd
  // 跳过 POSIX 选项与 cmd 的 `/d`；多个位置参数时无法判断最终目录。
  const positionals = words.slice(index + 1).filter(arg => arg !== '--' && !/^-[A-Za-z]+$/.test(arg) && !/^\/[A-Za-z]$/.test(arg))
  if (positionals.length > 1) return undefined
  return applyCd(cwd, positionals[0])
}

/** 相对目标按已跟踪的 cwd 解析成标准形态，便于与根目标比较。 */
function resolveTarget(target: string, cwd: string | undefined): string {
  const raw = target.trim().replace(/^(['"])(.*)\1$/, '$2')
  const canonical = canonicalTarget(raw)
  if (canonical.startsWith('/') || canonical.startsWith('~')) return canonical
  if (/^[A-Za-z]:/.test(raw)) return raw
  if (cwd === undefined) return canonical
  const relative = canonical.replace(/^\.\//, '')
  if (/^[A-Za-z]:/.test(cwd)) return joinWindows(cwd, relative)
  if (cwd.startsWith('~')) return canonicalTarget(relative === '.' ? cwd : `${cwd}/${relative}`)
  return canonicalTarget(relative === '.' ? cwd : `${cwd.replace(/\/+$/, '')}/${relative}`)
}

/**
 * 删除 / 递归改写的主目标判定：
 *  - 目标含动态展开一律拒绝；
 *  - 命中根目标或 Windows 盘根拒绝；
 *  - cwd 不可静态确定时，相对目标的当前目录级通配 / `.` / `..` 无法证明安全，拒绝。
 */
function isDangerousTarget(target: string, cwd: string | undefined): boolean {
  if (hasDynamicTarget(target)) return true
  if (isRootTarget(target) || isWindowsRoot(target)) return true
  if (cwd === undefined) return targetsCurrentLevel(target)
  const resolved = resolveTarget(target, cwd)
  return isRootTarget(resolved) || isWindowsRoot(resolved)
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

/**
 * `ssh [options] host [command...]`：返回远端命令的词表。
 * 之前的实现只看最后一个含空格的参数，`ssh host rm -rf /` 直接漏掉。
 */
function sshRemoteWords(args: string[]): string[] | undefined {
  let index = 0
  while (index < args.length && args[index].startsWith('-')) {
    index += SSH_VALUE_OPTIONS.has(args[index]) ? 2 : 1
  }
  if (index >= args.length) return undefined
  return args.slice(index + 1)
}

/** 批量销毁：工作区清理与容器/镜像批量 prune，不属于普通删除。 */
function deniesBulkDelete(verb: string, args: string[]): boolean {
  if (verb === 'git') {
    const words = subcommand(args, GIT_VALUE_OPTIONS)
    if (words[0] === 'rm') return !queryOnly(words.slice(1)) && !words.includes('--cached')
    return words[0] === 'clean' && !queryOnly(words.slice(1))
  }
  if (verb === 'docker') {
    const words = subcommand(args, DOCKER_VALUE_OPTIONS)
    return words.includes('prune') && !queryOnly(words)
  }
  return false
}

/** find 的起始路径只出现在全局选项与首个表达式（`-` / `!` / `(` 开头）之前。 */
function findStartPaths(args: string[]): string[] {
  let index = 0
  while (index < args.length) {
    if (args[index] === '-H' || args[index] === '-L' || args[index] === '-P') { index++; continue }
    if (args[index] === '-D') { index += 2; continue }
    break
  }
  const paths: string[] = []
  for (; index < args.length; index++) {
    const arg = args[index]
    if (arg.startsWith('-') || arg === '!' || arg === '(') break
    paths.push(arg)
  }
  return paths
}

/** 普通删除只有在命中根目标、盘根、动态目标或无 cwd 时的当前目录级通配才拒绝。 */
function deniesFileDelete(args: string[], cwd: string | undefined): boolean {
  if (args.includes('--no-preserve-root')) return true
  if (queryOnly(args)) return false
  return positional(args).some(target => isDangerousTarget(target, cwd))
}

/** 解释器从 stdin 读脚本时无法静态审核内容，直接拒绝。 */
function readsScriptFromStdin(verb: string, args: string[], segment: ParsedSegment): boolean {
  if (!INTERPRETERS.test(verb)) return false
  // 内联脚本（`-c`/`-e`/`-Command`）已经给出了要执行的程序，stdin 只是它的输入数据。
  const inline = SHELLS.test(verb)
    ? args.some(arg => /^-[A-Za-z]*c/.test(arg))
    : /^(?:cmd|powershell|pwsh)$/i.test(verb)
      ? args.some(arg => /^(?:\/|-)(?:c|command)$/i.test(arg))
      : args.some(arg => /^-[A-Za-z]*[ce]/.test(arg) || /^--(?:eval|command)$/.test(arg))
  if (inline) return false
  if (segment.stdin !== undefined) return true
  if (!segment.piped) return false
  // 管道末端：有脚本文件参数时不是从 stdin 读程序。
  const hasScript = args.some(arg => !arg.startsWith('-') && arg !== '--')
  return !hasScript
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
    if (ASSIGNMENT.test(word) || positionalLeft > 0) {
      if (positionalLeft > 0) positionalLeft--
      index++
      continue
    }
    break
  }
  return index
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

function deniesVerb(verb: string, args: string[], depth: number, cwd: string | undefined): boolean {
  // 动态命令名与进程替换无法静态证明安全，直接拒绝而不是继续猜。
  if (verb.includes('$') || verb.includes('`')) return true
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
  // Windows 解释器：`cmd /c`、`powershell -Command` 后面的载荷同样是命令文本。
  if (/^(?:cmd|powershell|pwsh)$/i.test(verb)) {
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]
      if (!/^(?:\/|-)(?:c|command)$/i.test(arg)) continue
      if (args[index + 1] !== undefined) return deniesText(args[index + 1], depth + 1)
    }
    return false
  }
  if (verb === 'su') {
    const at = args.findIndex(arg => /^-[A-Za-z]*c$/.test(arg))
    return at >= 0 && args[at + 1] !== undefined ? deniesText(args[at + 1], depth + 1) : false
  }
  if (verb === 'ssh') {
    const remote = sshRemoteWords(args)
    if (!remote || remote.length === 0) return false
    // `ssh host 'rm -rf /'`：远端命令是被引号包成的一个词，重新按命令文本解析。
    if (remote.length === 1 && /\s/.test(remote[0])) return deniesText(remote[0], depth + 1)
    // 多词形式按词表判定，不重新拼字符串：拼回去会丢掉引号边界。
    return deniesSegment({ words: remote, piped: false }, depth + 1, undefined)
  }
  if (verb === 'dd') {
    return args.some(arg => {
      const match = arg.match(/^of=(.*)$/)
      return match !== null && deviceKind(match[1]) === 'block'
    })
  }
  if (FORMATTERS.test(verb)) return positional(args).length > 0
  if (DEVICE_TOOLS.test(verb)) return deniesDeviceTool(verb, args)
  if (DELETE_VERBS.has(verb)) return deniesFileDelete(args, cwd)
  if (verb === 'tee') return positional(args).some(target => deviceKind(target) === 'block')
  if (/^(?:chmod|chown|chgrp)$/.test(verb)) return isRecursive(args) && positional(args).some(target => isDangerousTarget(target, cwd))
  // `-delete` 与 `-exec 删除` 只在搜索起点危险或无法静态确定时拒绝；普通目录清理放行。
  if (verb === 'find') {
    const rootStart = findStartPaths(args).some(target => isDangerousTarget(target, cwd))
    if (args.includes('-delete') && rootStart) return true
    for (let index = 0; index < args.length; index++) {
      if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[index])) continue
      let end = index + 1
      while (end < args.length && args[end] !== ';' && args[end] !== '+') end++
      const inner = args.slice(index + 1, end)
      if (inner.length && deniesSegment({ words: inner, piped: false }, depth + 1, cwd)) return true
      // `find / -exec rm {}` 删的是搜索命中的全部条目，目标文本看不出来，按根范围拒绝。
      if (rootStart && DELETE_VERBS.has(baseName(inner[0] ?? ''))) return true
    }
    return false
  }
  return deniesBulkDelete(verb, args)
}

function deniesSegment(segment: ParsedSegment, depth: number, cwd: string | undefined): boolean {
  const words = segment.words
  let index = 0
  // 跳过 `FOO=bar` 赋值前缀。
  while (index < words.length && ASSIGNMENT.test(words[index])) index++
  let viaXargs = false
  for (let guard = 0; guard < 8; guard++) {
    const verb = baseName(words[index] ?? '')
    if (!verb) return false
    const args = words.slice(index + 1)
    // `command -v/-V name` 只查询命令路径，不执行。
    if (verb === 'command' && (args[0] === '-v' || args[0] === '-V')) return false
    if (verb === 'env') {
      const split = words.findIndex((word, at) => at > index && (word === '-S' || word === '--split-string'))
      if (split >= 0 && words[split + 1] && deniesText(words[split + 1], depth + 1)) return true
      const attached = words.find((word, at) => at > index && word.startsWith('--split-string='))
      if (attached && deniesText(attached.slice('--split-string='.length), depth + 1)) return true
    }
    if (!WRAPPERS.has(verb)) {
      // `xargs rm` 的文件列表在 stdin 里，看不到目标就按删除处理。
      if (viaXargs && DELETE_VERBS.has(verb)) return true
      if (readsScriptFromStdin(verb, args, segment)) return true
      return deniesVerb(verb, args, depth, cwd)
    }
    if (verb === 'xargs') viaXargs = true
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
  for (const target of parsed.redirects) if (deviceKind(target) === 'block') return true
  // 同一命令行内按段跟踪 cwd：`cd / && rm -rf *` 的删除目标按 `/` 解析。
  let cwd: string | undefined
  for (const segment of parsed.segments) {
    cwd = trackCd(cwd, segment.words)
    if (deniesSegment(segment, depth, cwd)) return true
  }
  return false
}

/**
 * 交互输入累计：把本次输入接在未提交行后面，按换行拆出完整行与新的未提交尾行。
 * `enter` 表示本次是否带回车（回车后整行成为完整行）。
 */
export function advanceAgentLine(pending: string, text: string, enter: boolean): { completed: string[]; pending: string } {
  const parts = (pending + text + (enter ? '\n' : '')).split(/\r\n|\r|\n/)
  const tail = parts.pop() ?? ''
  return { completed: parts.filter(line => line.trim().length > 0), pending: tail }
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