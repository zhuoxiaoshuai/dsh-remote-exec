import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

interface TrustFile { version: 1; hosts: Record<string, string> }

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

  constructor(path = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'remote-exec', 'ssh-hosts.json')) {
    this.path = path
    try {
      if (!existsSync(path)) return
      const value = JSON.parse(readFileSync(path, 'utf8')) as TrustFile
      if (value.version !== 1 || !value.hosts || typeof value.hosts !== 'object') throw new Error('invalid trust file')
      for (const [key, fingerprint] of Object.entries(value.hosts)) if (typeof fingerprint === 'string') this.hosts.set(key, normalizeFingerprint(fingerprint))
    } catch (error) { this.loadError = new Error(`Could not read SSH host trust: ${error instanceof Error ? error.message : String(error)}`) }
  }

  verify(key: string, fingerprint: string): boolean {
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

  pendingFingerprint(key: string): string | undefined { return this.pending.get(key) }
  isChanged(key: string): boolean { return this.changed.has(key) }

  confirm(key: string, fingerprint: string): void {
    if (this.pending.get(key) !== fingerprint) throw new Error('SSH host confirmation has expired')
    const hosts = new Map(this.hosts).set(key, fingerprint)
    mkdirSync(dirname(this.path), { recursive: true })
    const temp = `${this.path}.${createHash('sha256').update(`${key}:${fingerprint}:${Date.now()}`).digest('hex').slice(0, 12)}.tmp`
    writeFileSync(temp, JSON.stringify({ version: 1, hosts: Object.fromEntries(hosts) }), { mode: 0o600 })
    renameSync(temp, this.path)
    this.hosts.set(key, fingerprint)
    this.pending.delete(key)
    this.changed.delete(key)
  }

  remove(key: string): void {
    this.hosts.delete(key)
    this.pending.delete(key)
    this.changed.delete(key)
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileSync(this.path, JSON.stringify({ version: 1, hosts: Object.fromEntries(this.hosts) }), { mode: 0o600 })
  }
}
