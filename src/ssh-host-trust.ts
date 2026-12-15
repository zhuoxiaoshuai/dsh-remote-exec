import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { remoteExecDir } from './dsh-home.ts'

interface TrustFile { version: 1; hosts: Record<string, string> }

/** 未知主机策略：tofu 与 OpenSSH 的 accept-new 一致；strict 要求先有可信记录。 */
export type HostKeyPolicy = 'tofu' | 'strict'

export interface SshHostTrustOptions {
  /** known_hosts 路径；传 false 关闭。默认 ~/.ssh/known_hosts。 */
  knownHostsPath?: string | false
  /** 未知主机策略，默认 tofu。 */
  policy?: HostKeyPolicy
}

/** known_hosts 的一行。hashed 为 |1|salt|hash 形式（HashKnownHosts yes 的默认产物）。 */
export interface KnownHostRow {
  names: string[]
  hashed?: { salt: Buffer; mac: Buffer }
  fingerprint: string
  revoked: boolean
}

export function fingerprintOf(raw: Buffer): string {
  return `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
}

/**
 * 解析 OpenSSH known_hosts。只读：证书行（@cert-authority）跳过，
 * @revoked 保留为吊销标记，真正匹配到再拒绝。
 */
export function parseKnownHosts(text: string): KnownHostRow[] {
  const rows: KnownHostRow[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const fields = trimmed.split(/\s+/)
    let index = 0
    let revoked = false
    if (fields[0] === '@revoked') { revoked = true; index = 1 }
    else if (fields[0].startsWith('@')) continue
    const hostField = fields[index], keyType = fields[index + 1], encoded = fields[index + 2]
    if (!hostField || !keyType || !encoded) continue
    if (!/^(ssh-|ecdsa-|sk-)/.test(keyType)) continue
    const raw = Buffer.from(encoded, 'base64')
    if (raw.length === 0) continue
    const row: KnownHostRow = { names: [], fingerprint: fingerprintOf(raw), revoked }
    if (hostField.startsWith('|1|')) {
      const [, , salt, mac] = hostField.split('|')
      if (!salt || !mac) continue
      row.hashed = { salt: Buffer.from(salt, 'base64'), mac: Buffer.from(mac, 'base64') }
    } else row.names = hostField.split(',')
    rows.push(row)
  }
  return rows
}

function serverKey(key: string): string {
  const parts = key.split('\u0000')
  return parts.length >= 2 ? `${parts[0].toLowerCase()}\u0000${parts[1]}` : key
}

function hostOf(key: string): string {
  const [host, port] = key.split('\u0000')
  return port ? `${host}:${port}` : host
}

// Older releases stored ssh2's hex digest with the SHA256 prefix. Convert only
// that exact format; the bytes (and therefore the trusted key) stay unchanged.
function normalizeFingerprint(fingerprint: string): string {
  return /^SHA256:[a-fA-F0-9]{64}$/.test(fingerprint)
    ? `SHA256:${Buffer.from(fingerprint.slice(7), 'hex').toString('base64').replace(/=+$/, '')}`
    : fingerprint
}

/**
 * TOFU store (public fingerprints only) with an optional read-only overlay from
 * OpenSSH's known_hosts. known_hosts 命中即视为已核实；不一致直接拒绝，不再走
 * 用户确认流程——已记录的主机换钥匙是 MITM 信号，不是待确认事项。
 */
export class SshHostTrust {
  private readonly path: string
  private readonly policy: HostKeyPolicy
  private readonly knownHostsPath: string | false
  private readonly hosts = new Map<string, string>()
  private readonly pending = new Map<string, string>()
  private readonly changed = new Set<string>()
  private knownHosts?: KnownHostRow[]
  private loadError?: Error

  constructor(path = remoteExecDir('ssh-hosts.json'), options: SshHostTrustOptions = {}) {
    this.path = path
    this.policy = options.policy === 'strict' ? 'strict' : 'tofu'
    this.knownHostsPath = options.knownHostsPath === false
      ? false
      : options.knownHostsPath ?? join(homedir(), '.ssh', 'known_hosts')
    try {
      if (!existsSync(path)) return
      const value = JSON.parse(readFileSync(path, 'utf8')) as TrustFile
      if (value.version !== 1 || !value.hosts || typeof value.hosts !== 'object') throw new Error('invalid trust file')
      for (const [key, fingerprint] of Object.entries(value.hosts)) if (typeof fingerprint === 'string') {
        const canonical = serverKey(key), normalized = normalizeFingerprint(fingerprint)
        const existing = this.hosts.get(canonical)
        if (existing !== undefined && existing !== normalized) throw new Error('Conflicting legacy SSH host keys require explicit repair')
        this.hosts.set(canonical, normalized)
      }
    } catch (error) { this.loadError = new Error(`Could not read SSH host trust: ${error instanceof Error ? error.message : String(error)}`) }
  }

  verify(key: string, fingerprint: string): boolean {
    key = serverKey(key)
    if (this.loadError) throw this.loadError
    const trusted = this.hosts.get(key)
    if (trusted === fingerprint) return true
    if (trusted === undefined) {
      const known = this.lookupKnownHost(key)
      if (known) {
        if (known.revoked) throw new Error(`HOST_KEY_REVOKED: ${hostOf(key)} 的主机密钥已在 known_hosts 中被标记为吊销`)
        if (known.fingerprint !== fingerprint) {
          throw new Error(`HOST_KEY_MISMATCH: ${hostOf(key)} 的指纹与 known_hosts 不一致（known_hosts ${known.fingerprint}，本次 ${fingerprint}）`)
        }
        // 与 OpenSSH 已信任的一致：直接落到本地记录，不再打扰用户。
        this.pending.set(key, fingerprint)
        this.confirm(key, fingerprint)
        return true
      }
      if (this.policy === 'strict') {
        throw new Error(`HOST_KEY_UNKNOWN: ${hostOf(key)} 不在 known_hosts 中，hostKeyPolicy=strict 要求先确认指纹`)
      }
      this.pending.set(key, fingerprint)
      this.confirm(key, fingerprint)
      return true
    }
    this.pending.set(key, fingerprint)
    if (trusted) this.changed.add(key)
    return false
  }

  pendingFingerprint(key: string): string | undefined { return this.pending.get(serverKey(key)) }
  /** 已信任的旧指纹；指纹变化时用来和新指纹一起展示。 */
  trustedFingerprint(key: string): string | undefined { return this.hosts.get(serverKey(key)) }
  isChanged(key: string): boolean { return this.changed.has(serverKey(key)) }

  confirm(key: string, fingerprint: string): void {
    key = serverKey(key)
    if (this.loadError) throw this.loadError
    if (this.pending.get(key) !== fingerprint) throw new Error('SSH host confirmation has expired')
    this.persist(new Map(this.hosts).set(key, fingerprint), `${key}:${fingerprint}`)
    this.hosts.set(key, fingerprint)
    this.pending.delete(key)
    this.changed.delete(key)
  }

  remove(key: string): void {
    key = serverKey(key)
    // An unreadable trust file must not be replaced by an empty one.
    if (this.loadError) throw this.loadError
    const hosts = new Map(this.hosts)
    hosts.delete(key)
    this.persist(hosts, `${key}:removed`)
    this.hosts.delete(key)
    this.pending.delete(key)
    this.changed.delete(key)
  }

  /** known_hosts 读不了就当没有：TOFU 仍可连接，strict 会因此拒绝未知主机。 */
  private readKnownHosts(): KnownHostRow[] {
    if (this.knownHostsPath === false) return []
    try {
      if (!existsSync(this.knownHostsPath)) return []
      return parseKnownHosts(readFileSync(this.knownHostsPath, 'utf8'))
    } catch { return [] }
  }

  private lookupKnownHost(key: string): KnownHostRow | undefined {
    this.knownHosts ??= this.readKnownHosts()
    const [host, portText] = key.split('\u0000')
    const port = Number(portText) || 22
    const token = port === 22 ? host : `[${host}]:${port}`
    let found: KnownHostRow | undefined
    for (const row of this.knownHosts) {
      if (row.hashed) {
        const mac = createHmac('sha1', row.hashed.salt).update(token).digest()
        if (mac.length === row.hashed.mac.length && timingSafeEqual(mac, row.hashed.mac)) found = row
      } else if (row.names.includes(token)) found = row
    }
    return found
  }

  /** Write-then-rename so a crash never leaves a half-written trust file. */
  private persist(hosts: Map<string, string>, seed: string): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const temp = `${this.path}.${createHash('sha256').update(`${seed}:${Date.now()}`).digest('hex').slice(0, 12)}.tmp`
    try {
      writeFileSync(temp, JSON.stringify({ version: 1, hosts: Object.fromEntries(hosts) }), { mode: 0o600 })
      renameSync(temp, this.path)
    } finally { rmSync(temp, { force: true }) }
  }
}