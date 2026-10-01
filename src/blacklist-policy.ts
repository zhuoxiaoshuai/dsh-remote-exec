/** Conservative shell lexer for blacklist mode; no shell evaluation occurs here. */
export function parseBlacklistCommand(command: string): { segments: string[][]; uncertain: boolean; destructiveRedirect: boolean } {
  const segments: string[][] = [], words: string[] = []
  let word = '', started = false, quote = '', uncertain = false, destructiveRedirect = false, paramDepth = 0
  const flush = () => { if (started) words.push(word); word = ''; started = false }
  const split = () => { flush(); if (!words.length) uncertain = true; else segments.push(words.splice(0)) }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (/[\r\n\0]/.test(c)) uncertain = true
    if (quote === "'") { if (c === quote) quote = ''; else word += c; continue }
    if (c === '\\') {
      const next = command[++i]
      if (next === undefined || /[\r\n]/.test(next)) uncertain = true
      if (quote === '"' && next && !/[$`"\\]/.test(next)) word += '\\'
      word += next ?? ''; started = true; continue
    }
    // `$VAR` and `${VAR}` are ordinary reads. `$(...)` and backticks hide another command.
    if (c === '`' || (c === '$' && command[i + 1] === '(')) uncertain = true
    if (quote) { if (c === quote) quote = ''; else word += c; continue }
    if (c === "'" || c === '"') { quote = c; started = true; continue }
    if (/\s/.test(c)) { flush(); continue }
    if (c === '>' || c === '<') {
      if (c === '>' && /^>{1,2}\s*['"]?\/dev\//.test(command.slice(i))) destructiveRedirect = true
      // Only literal descriptor duplication is recognized, never file redirects.
      const dup = command.slice(i).match(/^>&[0-9-]+(?=\s|[|;&]|$)/)
      if (dup && (!started || /^\d+$/.test(word))) { word = ''; started = false; i += dup[0].length - 1; continue }
      uncertain = true
    }
    if (c === ';' || c === '|' || c === '&') {
      if (c === '&' && command[i + 1] !== '&') uncertain = true
      split()
      if (c !== ';' && (command[i + 1] === c || command[i + 1] === '&')) i++
      continue
    }
    if (c === '{' && word.endsWith('$')) paramDepth++
    else if (c === '}' && paramDepth) paramDepth--
    else if (/[(){}]/.test(c)) uncertain = true
    word += c; started = true
  }
  if (quote) uncertain = true
  flush()
  if (words.length) segments.push(words)
  else if (/[|&]\s*$/.test(command)) uncertain = true
  return { segments, uncertain, destructiveRedirect }
}

// Blacklist only looks at deletion. One concrete target runs; a tree, a glob
// or several targets ask. Everything else runs.
const GLOB = /[*?\[\]]/

/** One concrete path runs; recursion, globs and several targets ask. */
function broadRemoval(args: string[]): boolean {
  const paths: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') { paths.push(...args.slice(i + 1)); break }
    if (arg.startsWith('-') && arg.length > 1) {
      if (arg === '--recursive' || arg === '--no-preserve-root' || (!arg.startsWith('--') && /[rR]/.test(arg.slice(1)))) return true
      continue
    }
    paths.push(arg)
  }
  return paths.length !== 1 || GLOB.test(paths[0])
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const verbOf = (word: string) => word.split('/').pop() ?? word

function afterOptions(args: string[], valueFlags: Set<string>): string[] {
  let i = 0
  while (i < args.length) {
    const arg = args[i]
    if (arg === '--') return args.slice(i + 1)
    if (valueFlags.has(arg)) { i += 2; continue }
    if (arg.startsWith('-') && arg.length > 1) { i++; continue }
    break
  }
  return args.slice(i)
}

/**
 * Words after a daily wrapper. undefined means the words are not a wrapper.
 * An empty array means the wrapper has no inner command.
 */
export function unwrapPrefix(words: string[]): string[] | undefined {
  if (!words.length) return undefined
  const verb = verbOf(words[0])
  if (ASSIGNMENT.test(words[0]) || ASSIGNMENT.test(verb)) {
    let i = 0
    while (i < words.length && ASSIGNMENT.test(verbOf(words[i]))) i++
    return words.slice(i)
  }
  if (verb === 'sudo') return afterOptions(words.slice(1), new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-a', '-U', '--user', '--group', '--host', '--prompt', '--close-from', '--chdir', '--chroot', '--command-timeout', '--auth-type', '--other-user', '--role']))
  if (verb === 'doas') return afterOptions(words.slice(1), new Set(['-u', '-C']))
  if (verb === 'nohup') return afterOptions(words.slice(1), new Set())
  if (verb === 'nice') {
    let i = 0
    const args = words.slice(1)
    while (i < args.length) {
      const arg = args[i]
      if (arg === '--') return args.slice(i + 1)
      if (arg === '-n' || arg === '--adjustment') { i += 2; continue }
      if (/^-\d+$/.test(arg) || (arg.startsWith('-') && arg.length > 1)) { i++; continue }
      break
    }
    return args.slice(i)
  }
  if (verb === 'timeout') {
    const rest = afterOptions(words.slice(1), new Set(['-s', '--signal', '-k', '--kill-after']))
    return rest.slice(1)
  }
  if (verb === 'env') {
    let i = 0
    const args = words.slice(1)
    const values = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])
    while (i < args.length) {
      const arg = args[i]
      if (arg === '--') return args.slice(i + 1)
      if (values.has(arg)) { i += 2; continue }
      if (ASSIGNMENT.test(arg) || (arg.startsWith('-') && arg.length > 1)) { i++; continue }
      break
    }
    return args.slice(i)
  }
  return undefined
}

/** One named object runs; --all, a selector, a file or several names ask. */
function massDelete(args: string[], names: string[]): boolean {
  if (args.some(arg => /^(?:--all|--all-namespaces|-l|--selector|-f|--filename)$/.test(arg) || /^(?:--selector|--filename)=/.test(arg))) return true
  if (names.length === 1 && names[0].includes('/') && !GLOB.test(names[0]) && !names[0].includes(',')) return false
  return !(names.length === 2 && names[0] !== 'all' && !names[0].includes(',') && !GLOB.test(names[0]) && !GLOB.test(names[1]))
}

/** True only for deletion that is recursive, globbed, or aimed at more than one target. */
export function blacklistDangerous(words: string[]): boolean {
  const [raw = '', ...args] = words
  const verb = raw.split('/').pop() ?? raw
  if (verb === 'rm' || verb === 'rmdir') return broadRemoval(args)
  const has = (pattern: RegExp) => args.some(arg => pattern.test(arg))
  const actions: string[] = []
  const valueOptions = new Set(['-C', '--git-dir', '--work-tree', '-H', '--host', '--context', '--config', '-n', '--namespace', '--kubeconfig', '--cluster', '--user', '--server'])
  for (let i = 0; i < args.length; i++) {
    if (valueOptions.has(args[i])) { i++; continue }
    if (!args[i].startsWith('-')) actions.push(args[i])
  }
  const action = actions[0] ?? ''

  if (verb === 'find') return has(/^--?delete$/)
  if (verb === 'git' && action === 'clean') return !has(/^(?:-n|--dry-run)$/) && !args.some(arg => /^-[^-]*n/.test(arg))
  if (verb === 'git' && action === 'rm') {
    const at = args.indexOf('rm')
    return broadRemoval(at >= 0 ? args.slice(at + 1) : actions.slice(1))
  }
  if (/^(?:docker|podman)$/.test(verb)) {
    const single = action === 'rm' || action === 'rmi' ? actions.slice(1)
      : /^(?:container|image|network|volume)$/.test(action) && actions[1] === 'rm' ? actions.slice(2) : undefined
    if (single) return single.length !== 1 || GLOB.test(single[0])
    if (action === 'compose') return actions[1] === 'rm'
    if (action === 'system') return actions[1] === 'prune'
    return action === 'prune'
  }
  if (/^(?:kubectl|oc)$/.test(verb)) return action === 'delete' && massDelete(args, actions.slice(1))
  if (verb === 'ip') return has(/^(?:del|delete)$/)
  if (verb === 'journalctl') return has(/^--vacuum-/)
  if (verb === 'dmesg') return has(/^--(?:clear|read-clear)(?:=|$)|^-[^-]*[Cc]/)
  return false
}
