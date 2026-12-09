import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { remoteExecDir } from './dsh-home.ts'
import { dirname } from 'node:path'

interface TrustFile { version: 1; hosts: Record<string, string> }
function serverKey(key: string): string {
  const parts = key.split('\u0000')
  return parts.length >= 2 ? `${parts[0].toLowerCase()}\u0000${parts[1]}` : key
}

// Older releases stored ssh2's hex digest with the SHA256 prefix. Convert only
// that exact format; the bytes (and therefore the trusted key) stay unchanged.
function normalizeFingerprint(fingerprint: string): string {
  return /^SHA256:[a-fA-F0-9]{64}$/.test(fingerprint)
    ? `SHA256:${Buffer.from(fingerprint.slice(7), 'hex').toString('base64').replace(/=+$/, '')}`
    : fingerprint
}

/** Small TOFU store: public fingerprints only. */
export class SshHostTrust {
  private readonly path: string
  private readonly hosts = new Map<string, string>()
  private readonly pending = new Map<string, string>()
  private readonly changed = new Set<string>()
  private loadError?: Error

  constructor(path = remoteExecDir('ssh-hosts.json')) {
    this.path = path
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

  // 首次连接保持 TOFU：未知主机静默信任；只有已知主机的指纹变化才需要用户显式确认。
  verify(key: string, fingerprint: string): boolean {
    key = serverKey(key)
    if (this.loadError) throw this.loadError
    const trusted = this.hosts.get(key)
    if (trusted === fingerprint) return true
    if (trusted === undefined) {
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
