import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isIP } from 'node:net'

export type SshAuthKind = 'password' | 'publickey' | 'keyboard-interactive'

export interface SshJumpInput {
  host: string
  port?: number
  user?: string
  authKind?: SshAuthKind
  password?: string
  identityFile?: string
  passphrase?: string
  keyboardInteractive?: string
}

export interface SshConfigInput {
  host: string
  port?: number
  user?: string
  password?: string
  authKind?: SshAuthKind
  identityFile?: string
  passphrase?: string
  keyboardInteractive?: string
  jump?: SshJumpInput
}

interface ConfigBlock { patterns: string[]; values: Record<string, string> }

const KEPT = new Set(['hostname', 'user', 'port', 'identityfile', 'proxyjump'])

/** Expand a leading ~. Other paths stay as written. */
export function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

/** Host, HostName, User, Port, IdentityFile, ProxyJump only. First obtained value wins. */
export function parseSshConfig(text: string): ConfigBlock[] {
  const blocks: ConfigBlock[] = []
  // Options before the first Host line apply to every host, like `Host *`.
  let current: ConfigBlock | undefined = { patterns: ['*'], values: {} }
  blocks.push(current)
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    if (!line) continue
    // ssh_config accepts both `Key value` and `Key=value`.
    const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(\S(?:.*\S)?)$/.exec(line)
    if (!match) continue
    const key = match[1].toLowerCase()
    const value = match[2].trim().replace(/^"(.*)"$/, '$1')
    if (key === 'host') {
      current = { patterns: value.split(/\s+/), values: {} }
      blocks.push(current)
      continue
    }
    // Match criteria are not evaluated; its options must not leak into the
    // preceding Host block.
    if (key === 'match') { current = undefined; continue }
    if (!current || !KEPT.has(key) || current.values[key] !== undefined) continue
    current.values[key] = value
  }
  const [defaults, ...hosts] = blocks
  return Object.keys(defaults.values).length ? blocks : hosts
}

function glob(pattern: string, value: string): boolean {
  const body = pattern.split('').map(char => char === '*' ? '.*' : char === '?' ? '.' : char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')
  return new RegExp(`^${body}$`, 'i').test(value)
}

function matches(alias: string, patterns: string[]): boolean {
  let ok = false
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!')
    const body = negated ? pattern.slice(1) : pattern
    if (!body || !glob(body, alias)) continue
    if (negated) return false
    ok = true
  }
  return ok
}

function parseDestination(value: string): { host: string; port?: number; user?: string } {
  let rest = value.trim()
  let user: string | undefined
  const at = rest.lastIndexOf('@')
  if (at >= 0) {
    user = rest.slice(0, at)
    rest = rest.slice(at + 1)
  }
  if (!rest) throw new Error('Invalid ProxyJump')
  if (rest.startsWith('[')) {
    const end = rest.indexOf(']')
    if (end < 1) throw new Error('Invalid ProxyJump')
    const host = rest.slice(1, end)
    const tail = rest.slice(end + 1)
    if (!tail) return { host, user }
    if (!/^:\d+$/.test(tail)) throw new Error('Invalid ProxyJump')
    return { host, port: Number(tail.slice(1)), user }
  }
  const colon = rest.lastIndexOf(':')
  if (colon > 0 && /^\d+$/.test(rest.slice(colon + 1))) return { host: rest.slice(0, colon), port: Number(rest.slice(colon + 1)), user }
  return { host: rest, user }
}

function configValues(alias: string, blocks: ConfigBlock[]): Record<string, string> {
  const values: Record<string, string> = {}
  for (const block of blocks) {
    if (!matches(alias, block.patterns)) continue
    for (const [key, value] of Object.entries(block.values)) if (values[key] === undefined) values[key] = value
  }
  return values
}

function proxyJump(value: string, blocks: ConfigBlock[]): SshJumpInput {
  if (value.includes(',')) throw new Error('仅支持一级跳板')
  const spec = parseDestination(value)
  const values = configValues(spec.host, blocks)
  if (values.proxyjump) throw new Error('仅支持一级跳板')
  const identityFile = values.identityfile ? expandHome(values.identityfile) : undefined
  const portText = values.port
  const aliasPort = portText !== undefined ? Number(portText) : undefined
  if (aliasPort !== undefined && (!Number.isInteger(aliasPort) || aliasPort < 1 || aliasPort > 65535)) throw new Error('Invalid ProxyJump')
  return {
    host: values.hostname || spec.host,
    port: spec.port ?? aliasPort,
    user: spec.user || values.user,
    identityFile,
    authKind: identityFile ? 'publickey' : undefined,
  }
}

function readConfig(text?: string, reader = () => readFileSync(join(homedir(), '.ssh', 'config'), 'utf8')): ConfigBlock[] {
  if (text !== undefined) return parseSshConfig(text)
  try { return parseSshConfig(reader()) }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return []
    throw new Error('无法读取 SSH 配置')
  }
}

/**
 * UI values win. Port 22, user root, an empty key path and no jump are the form
 * defaults, so config may fill those. An exact Host alias replaces HostName.
 */
export function applySshConfig<T extends SshConfigInput>(input: T, text?: string, reader?: () => string): T {
  let blocks: ConfigBlock[]
  try { blocks = readConfig(text, reader) }
  catch (error) {
    // A complete literal address can work without a personal config. Short
    // aliases must fail visibly rather than connecting to an unintended host.
    const host = input.host.trim().replace(/^\[|\]$/g, '')
    const direct = isIP(host) !== 0 || host.toLowerCase() === 'localhost' || host.includes('.')
    if (!direct) throw error
    return { ...input }
  }
  const values: Record<string, string> = {}
  let exact = false
  for (const block of blocks) {
    if (!matches(input.host, block.patterns)) continue
    if (block.patterns.some(pattern => pattern.toLowerCase() === input.host.toLowerCase())) exact = true
  }
  Object.assign(values, configValues(input.host, blocks))
  if (!Object.keys(values).length) return input
  const portText = values.port !== undefined ? Number(values.port) : undefined
  if (portText !== undefined && (!Number.isInteger(portText) || portText < 1 || portText > 65535)) throw new Error('Invalid SSH port')
  const identityFile = values.identityfile ? expandHome(values.identityfile) : undefined
  const useIdentity = !input.identityFile && input.authKind !== 'keyboard-interactive' && input.password === undefined && !!identityFile
  const host = exact && values.hostname ? values.hostname : input.host
  const port = (input.port === undefined || input.port === 22) && portText ? portText : input.port
  const user = (!input.user || input.user === 'root') && values.user ? values.user : input.user
  const jump = input.jump || (values.proxyjump ? proxyJump(values.proxyjump, blocks) : undefined)
  return {
    ...input,
    host,
    port,
    user,
    identityFile: input.identityFile || (useIdentity ? identityFile : input.identityFile),
    authKind: useIdentity ? 'publickey' : input.authKind,
    jump,
  }
}
