/**
 * Command policy: decide whether a command issued by the AGENT may run without
 * approval. Human-typed terminal commands never go through this gate.
 *
 *   'allow-all'   -> always run
 *   'approve-all' -> always require approval
 *   'auto'        -> deny wins over dangerous; dangerous wins over read-only;
 *                    else a read-only match runs; anything unknown requires
 *                    approval (fail closed). Compound commands (pipes, &&, ;)
 *                    are split and judged segment by segment; the strictest
 *                    segment decides the whole chain.
 */

import { parseBlacklistCommand, blacklistDangerous, unwrapPrefix } from './blacklist-policy.ts'

export type CommandDecision = 'run' | 'approve' | 'deny'
export type CommandPolicy = 'blacklist' | 'auto' | 'approve-all' | 'allow-all'

export interface CommandPolicyConfig {
  policy: CommandPolicy
  /** Extra case-insensitive regexes treated as read-only. */
  readOnlyPatterns?: string[]
  /** Extra case-insensitive regexes that force approval (win over read-only). */
  dangerousPatterns?: string[]
  /** Extra case-insensitive regexes that hard-reject (win over everything). */
  denyPatterns?: string[]
}

export interface CompiledCommandPolicyConfig {
  policy: CommandPolicy
  readOnlyPatterns: RegExp[]
  dangerousPatterns: RegExp[]
  denyPatterns: RegExp[]
}

// Read-only commands an agent may run without approval. Every pattern matches
// the WHOLE command and (together with SHELL_COMPOSITION and DANGEROUS_BUILTIN)
// exposes no interpreter, network client or filesystem mutation primitive.
//
// Note `ls`/`cat`/`grep` accept free arguments on purpose: shell composition
// is already rejected upstream, so leftover risk is argument-level only, which
// SENSITIVE_PATH and the DANGEROUS list cover.
const READONLY_BUILTIN: RegExp[] = [
  /^(pwd|uptime|hostname|date|id|who|w|users|whoami)$/,
  /^uname(?:\s+-(?:a|s|n|r|v|m|p|i|o)+)?$/,
  /^free(?:\s+(?:-[bkmghtw]|--bytes|--kibi|--mebi|--gibi|--tebi|--wide|--total))*$/,
  /^df(?:\s+(?:-[hiTPakm]|--human-readable|--inodes|--print-type|--all|--local|--total|--sync|--no-sync|[^\s-][^\s]*))*$/,
  /^ps(?:\s+(?:aux|-ef|-e|-f|-A|--forest))*$/,
  /^systemctl\s+(status|is-active|is-enabled|show)(?:\s+[A-Za-z0-9_.@:-]+)?$/,
  /^service\s+[A-Za-z0-9_.@:-]+\s+status$/,
  /^systemctl\s+(list-units|list-timers|list-sockets)$/,
  /^(timedatectl|hostnamectl)\s+status$/,
  // Filesystem inspection
  /^ls(?:\s+\S+)*$/,
  /^cat(?:\s+\S+)+$/,
  /^head(?:\s+(?:-\S+|\S+))+$/,
  /^tail(?:\s+(?:-\S+|\S+))+$/,
  /^wc(?:\s+\S+)+$/,
  /^stat(?:\s+\S+)+$/,
  /^file(?:\s+\S+)+$/,
  /^du(?:\s+\S+)*$/,
  /^find(?:\s+\S+)+$/,
  /^grep(?:\s+\S+)+$/,
  /^zcat(?:\s+\S+)+$/,
  // Logs and containers
  /^journalctl(?:\s+(?:--no-pager|--utc|--reverse|-r|-b|--boot|-k|--dmesg|--disk-usage|--list-boots|(?:-n|--lines)\s+\d+|(?:-u|--unit)\s+[A-Za-z0-9_.@:-]+))*$/,
  /^dmesg(?:\s+(?:--color=never|--ctime|--decode|--human|--kernel|--userspace|--reltime|--notime|-T|-x|-H|-k|-u|-d|-t))*$/,
  /^last(?:\s+\S+)*$/,
  /^(docker|podman)\s+(ps|logs|inspect|stats|images|top|version|info)(?:\s+\S+)*$/,
  // Network introspection
  /^(ss|netstat)(?:\s+\S+)*$/,
  /^ip(?:\s+-(?:4|6|br|brief|o|oneline|s|stats))*\s+(?:a|addr|address|link|route|rule|neigh|neighbour)(?:\s+(?:show|list)(?:\s+dev\s+[A-Za-z0-9_.:-]+)?)?$/,
  /^ifconfig(?:\s+-a|\s+[A-Za-z0-9_.:-]+)?$/,
  // Environment and orchestration
  /^(env|printenv)$/,
  /^(kubectl|oc)\s+(get|describe|logs|top|version|cluster-info|api-resources)(?:\s+\S+)*$/,
  // Git diff/log/show can invoke external diff drivers, textconv and pagers.
  // Disable those explicitly; unknown options (including output files) need approval.
  /^git\s+status(?:\s+(?:--short|-s|--branch|-b|--porcelain(?:=v[12])?))*$/,
  /^git\s+branch(?:\s+(?:--list|-l|--all|-a|--remotes|-r|--verbose|-v|-vv|--show-current))*$/,
  /^git\s+remote\s+-v$/,
  /^git\s+rev-parse\s+(?:HEAD|--show-toplevel|--git-dir|--is-inside-work-tree|--abbrev-ref\s+HEAD)$/,
  /^git\s+--no-pager\s+(?:diff|log|show)\s+--no-ext-diff\s+--no-textconv(?:\s+(?:--stat|--name-only|--name-status|--oneline|--shortstat|--numstat|--cached|--staged|--no-color|-\d+|HEAD(?:~\d+)?))*$/,
  // Toolchain and interpreter version probes. `npm version`/`git version` are
  // deliberately absent: `npm version` rewrites package.json.
  /^(node|npm|npx|pnpm|yarn|bun|deno|python3?|pip3?|go|java|javac|mvn|gradle|rustc|cargo|ruby|perl|php|docker|podman|kubectl|oc|git|nginx|redis-cli|psql|mysql|openssl|curl|wget|tar|zip|unzip|jq|yq|awk|gawk)\s+(?:-v|-V|--version)$/,
  /^(which|type)(?:\s+(?:-a|-p))?(?:\s+[A-Za-z0-9_.:@/-]+)+$/,
  /^command\s+-[vV]\s+[A-Za-z0-9_.:@/-]+$/,
  /^(arch|nproc|lscpu|lsblk|lsb_release)(?:\s+-\S+)*$/,
  /^tree(?:\s+\S+)*$/,
  /^(realpath|readlink|basename|dirname)\s+(?:-\S+\s+)*\S+$/,
  // `sed -n '5,10p' file` only prints a line range; every other sed form
  // (including `-i` and the `w` command, which writes files) still asks.
  /^sed\s+-n\s+['"][0-9]+(?:,[0-9]+)?p['"]\s+\S+$/,
]

// Commands that are rejected outright, without an approval prompt. The bar for
// this list is deliberately high: irreversible system-level destruction that no
// reasonable operator would let an agent run on a whim. Everything merely risky
// stays in DANGEROUS_BUILTIN so a human can still approve it.
const DENY_BUILTIN: RegExp[] = [
  // Filesystem / disk destruction
  /\bmkfs(?:\.[a-z0-9]+)?\b\s+\S/,
  /\bwipefs\b\s+\S/,
  /\bblkdiscard\b\s+\S/,
  /\b(fdisk|parted|sfdisk|cfdisk)\b[^|;&]*\/dev\//,
  /\bdd\b[^|;&]*\bof=\/dev\//,
  /(?:^|\s)>{1,2}\s*\/dev\//,
  // Recursive destruction of the filesystem root or home
  /\brm\s+(?:-{1,2}[^\s]+\s+)*(?:\/|~|\$HOME)(?:\/\*|\*|\/)?\s*$/,
  /\brm\b[^|;&]*--no-preserve-root/,
  /\bchmod\s+-R\b[^|;&]*\s\/(?:\s|$)/,
  /\bchown\s+-R\b[^|;&]*\s\/(?:\s|$)/,
  // Fork bomb
  /:\s*\(\s*\)\s*\{/,
]

/**
 * Paths that must never be auto-read, even by an otherwise read-only command.
 * Deliberately concrete: broad words like "password" would reject ordinary
 * source-code searches.
 */
const SENSITIVE_PATH =
  /(?:\/etc\/(?:shadow|gshadow|sudoers|master\.passwd)|\.ssh\b|id_(?:rsa|dsa|ecdsa|ed25519)\b|\.env\b|\.pem\b|\.p12\b|\.pfx\b|\.aws\/credentials|\.docker\/config\.json|\.npmrc|\.netrc|\.git-credentials|\.htpasswd)/i

const ROOT_REMOVAL = [
  /\brm\s+(?:-{1,2}[^\s]+\s+)*(?:\/|~|\$HOME)(?:\/\*|\*|\/)?\s*$/,
  /\brm\b[^|;&]*--no-preserve-root/,
]

// Constructs that defeat per-segment analysis outright. They are rejected on
// the WHOLE command, before any splitting, because they can smuggle an
// arbitrary command past whatever the segments themselves look like.
const UNSAFE_ANYWHERE = [
  /[\r\n\0]/, // a second line is a second command
  /`/, // backtick substitution
  /\$\(/, // command substitution
  /\$\{/, // variable expansion (${IFS} and friends)
  /[<>]\(/, // process substitution
  /<</, // heredoc / herestring
  /\b(sh|bash|zsh|dash|ksh|fish)\s+-\w*c\b/, // `-c` wrapper hides the payload
]

// File-descriptor duplication (`2>&1`, `>&2`, `1>&-`) reads as a redirect but
// writes nothing, so it is stripped before looking for real write redirects.
const FD_DUPLICATION = /\d*>>?\s*&\s*[0-9-]+/g

const WRITE_REDIRECT = />>?/
const BACKGROUND_JOB = /(?:^|\s)&(?:\s|$)/

// A leading `FOO=bar cmd` prefix can retarget an otherwise read-only verb.
const ENV_ASSIGNMENT_PREFIX = /^\s*[A-Za-z_][A-Za-z0-9_]*=/

/**
 * Split a compound command the way a shell would, honouring quotes so that
 * `grep 'a|b' file` stays one segment. Returns the trimmed, non-empty pieces.
 */
function splitSegments(command: string): string[] {
  const segments: string[] = []
  let buffer = ''
  let quote: string | null = null
  for (let index = 0; index < command.length; index++) {
    const char = command[index]
    if (quote) {
      buffer += char
      if (char === '\\' && quote === '"') buffer += command[++index] ?? ''
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === '\'') {
      quote = char
      buffer += char
      continue
    }
    if (char === '\\') {
      buffer += char + (command[++index] ?? '')
      continue
    }
    if (char === ';' || char === '|' || (char === '&' && command[index + 1] === '&')) {
      // Swallow the second character of `||`, `&&` and `|&`.
      if (char !== ';' && (command[index + 1] === char || command[index + 1] === '&')) index++
      segments.push(buffer)
      buffer = ''
      continue
    }
    buffer += char
  }
  segments.push(buffer)
  return segments.map(segment => segment.trim()).filter(Boolean)
}

/** Blank out quoted literals so operators hidden inside them are not judged. */
function stripQuotedLiterals(segment: string): string {
  let out = ''
  let quote: string | null = null
  for (let index = 0; index < segment.length; index++) {
    const char = segment[index]
    if (quote) {
      if (char === '\\' && quote === '"') index++
      else if (char === quote) quote = null
      out += ' '
      continue
    }
    if (char === '"' || char === '\'') {
      quote = char
      out += ' '
      continue
    }
    out += char
  }
  return out
}

const DANGEROUS_BUILTIN: RegExp[] = [
  /\brm\b/, /\bmv\b/, /\bcp\b/, /\binstall\b/, /\bmkdir\b/, /\brmdir\b/, /\btouch\b/, /\bln\b/, /\btruncate\b/,
  /\bchmod\b/, /\bchown\b/, /\bchgrp\b/, /\bchattr\b/,
  /\bkill\b/, /\bpkill\b/, /\bkillall\b/, /\breboot\b/, /\bshutdown\b/, /\bpoweroff\b/, /\bhalt\b/, /\binit\b/,
  /\bdd\b/, /\bmkfs/, /\bfdisk\b/, /\bparted\b/, /\bmount\b/, /\bumount\b/, /\bswapoff\b/,
  /\bsudo\b/, /\bsu\b/, /\bsed\s+(-i|--in-place)/, /\btee\b/,
  /\bvi(m)?\b/, /\bnano\b/, /\bemacs\b/, /\bed\b/, /\bex\b/,
  /\bgit\s+(commit|push|checkout|reset|rebase|merge|clean|stash\s+drop|cherry-pick)\b/,
  /\b(kubectl|oc)\s+(apply|delete|edit|exec|create|replace|scale|rollout|set|patch|run|attach|port-forward|proxy)\b/,
  /\b(docker|podman)\s+(rm|rmi|run|create|exec|start|stop|restart|kill|pause|unpause|build|commit|push|pull|save|load|network\s+(create|connect|disconnect|rm)|volume\s+(create|rm)|compose\s+(up|down|build|restart|stop|start|run|rm|exec))\b/,
  /\b(systemctl|service)\s+(start|stop|restart|reload|enable|disable|mask|unmask|kill|reset-failed|set-property|edit|daemon-reload)\b/,
  /\b(apt|apt-get|dnf|yum|zypper|apk|pacman|brew)\s+(install|remove|purge|upgrade|update|dist-upgrade|autoremove|clean|autoclean)\b/,
  /\b(npm|pnpm|yarn|bun)\s+(install|add|remove|update|upgrade|publish|link|unlink|init|create|exec)\b/,
  /(^|\s)(>|>>|2>)\s/, /\|+\s*(sh|bash|zsh|dash|sudo|tee)\b/, /;/, /&&/, /\bexport\b/,
  // `find` turns mutating with these primaries, even though the verb itself is
  // in the read-only list.
  /\bfind\b.*?-(?:delete|exec|execdir|ok|okdir|fls|fprint)/,
  // Follow modes never return on their own; they would hang until the exec
  // timeout kills the session, so they always go to a human first.
  /\btail\b.*?(?:-[a-zA-Z]*f\b|--follow)/,
  /\b(docker|podman)\s+logs\b.*?(?:-[a-zA-Z]*f\b|--follow)/,
]

function matchesAny(command: string, re: RegExp[]): boolean {
  return re.some(pattern => {
    pattern.lastIndex = 0
    return pattern.test(command)
  })
}

/** Compile user regexes once during plugin startup; invalid config fails early. */
export function compileCommandPolicy(config: CommandPolicyConfig): CompiledCommandPolicyConfig {
  const compile = (patterns: string[], field: string): RegExp[] => patterns.map((pattern, index) => {
    try {
      return new RegExp(pattern, 'i')
    } catch (error) {
      throw new Error(`${field}[${index}] is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`)
    }
  })
  return {
    policy: config.policy,
    readOnlyPatterns: compile(config.readOnlyPatterns ?? [], 'readOnlyPatterns'),
    dangerousPatterns: compile(config.dangerousPatterns ?? [], 'dangerousPatterns'),
    denyPatterns: compile(config.denyPatterns ?? [], 'denyPatterns'),
  }
}

function isCompiled(config: CommandPolicyConfig | CompiledCommandPolicyConfig): config is CompiledCommandPolicyConfig {
  return Array.isArray(config.readOnlyPatterns) && config.readOnlyPatterns.every(value => value instanceof RegExp)
    && Array.isArray(config.dangerousPatterns) && config.dangerousPatterns.every(value => value instanceof RegExp)
    && Array.isArray(config.denyPatterns) && config.denyPatterns.every(value => value instanceof RegExp)
}

/**
 * Judge a single segment. Structural checks run on the quote-stripped form so
 * that `grep 'a > b' file` is not mistaken for a redirect; the verb allowlists
 * keep seeing the original text, preserving the previous argument handling.
 */
function decideSegment(segment: string, config: CompiledCommandPolicyConfig): CommandDecision {
  const bare = stripQuotedLiterals(segment).replace(FD_DUPLICATION, ' ')
  // Hard denial wins over every other consideration.
  if (matchesAny(segment, [...DENY_BUILTIN, ...config.denyPatterns])) return 'deny'
  // Redirects that write to a file, background jobs and `FOO=bar cmd` prefixes
  // are rejected before any allowlist is consulted.
  if (WRITE_REDIRECT.test(bare) || BACKGROUND_JOB.test(bare)) return 'approve'
  if (ENV_ASSIGNMENT_PREFIX.test(bare)) return 'approve'
  const dangerous = [...DANGEROUS_BUILTIN, ...config.dangerousPatterns]
  if (matchesAny(segment, dangerous)) return 'approve'
  // Credentials and secret material are never auto-read, even by `cat`.
  if (SENSITIVE_PATH.test(segment)) return 'approve'
  const readonly = [...READONLY_BUILTIN, ...config.readOnlyPatterns]
  return matchesAny(segment, readonly) ? 'run' : 'approve'
}

/** Whether an agent command may run without approval. */
export function decideCommand(command: string, input: CommandPolicyConfig | CompiledCommandPolicyConfig): CommandDecision {
  const config = isCompiled(input) ? input : compileCommandPolicy(input)
  const normalized = command.trim()
  if (!normalized) return 'approve'
  if (config.policy === 'blacklist') {
    if (matchesAny(normalized, config.denyPatterns)) return 'deny'
    const parsed = parseBlacklistCommand(normalized)
    let approval = false
    for (const segment of parsed.segments) {
      let words = segment
      for (let depth = 0; depth < 8; depth++) {
        const inner = unwrapPrefix(words)
        if (!inner) break
        if (!inner.length) { words = inner; break }
        words = inner
      }
      if (!words.length) continue
      const verb = (words[0] ?? '').split('/').pop() ?? ''
      const canonical = [verb, ...words.slice(1)].join(' ')
      if (/^(?:sh|bash|zsh|dash|ksh|fish)$/.test(verb)) {
        const flag = words.findIndex(word => /^-[a-z]*c$/i.test(word) || /^(?:--command|-command)$/i.test(word))
        const payload = flag > 0 ? words[flag + 1] : undefined
        if (payload) {
          const inner = decideCommand(payload, config)
          if (inner === 'deny') return 'deny'
          if (inner === 'approve') approval = true
        }
      }
      // Only wiping the filesystem root is refused. Other deletion still asks.
      if (verb === 'rm' && matchesAny(canonical, ROOT_REMOVAL)) return 'deny'
      if (blacklistDangerous(words)) approval = true
    }
    if (matchesAny(normalized, config.dangerousPatterns)) approval = true
    return approval ? 'approve' : 'run'
  }
  // Deny survives every policy mode, even allow-all: no administrator choice
  // can whitelist outright destruction. Checked on the raw text so a compound
  // wrapper cannot hide it from the per-segment pass below.
  const deny = [...DENY_BUILTIN, ...config.denyPatterns]
  if (matchesAny(normalized, deny)) return 'deny'
  if (config.policy === 'allow-all') return 'run'
  if (config.policy === 'approve-all') return 'approve'
  if (matchesAny(normalized, UNSAFE_ANYWHERE)) return 'approve'
  const segments = splitSegments(normalized)
  if (!segments.length) return 'approve'
  // deny beats approve beats run: the strictest segment decides the chain.
  const verdicts = segments.map(segment => decideSegment(segment, config))
  if (verdicts.includes('deny')) return 'deny'
  return verdicts.every(verdict => verdict === 'run') ? 'run' : 'approve'
}

/** AI declarations may raise risk; configured allowlists cannot lower the built-in verdict. */
export function decideAgentCommand(command: string, policy: CompiledCommandPolicyConfig): CommandDecision {
  if (policy.policy === 'blacklist') return decideCommand(command, policy)
  const strict = decideCommand(command, {...policy, policy:'auto', readOnlyPatterns:[]})
  const configured = decideCommand(command, policy)
  if (strict === 'deny' || configured === 'deny') return 'deny'
  return strict === 'approve' || configured === 'approve' ? 'approve' : 'run'
}
